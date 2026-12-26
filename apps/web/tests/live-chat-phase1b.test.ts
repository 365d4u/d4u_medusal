import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { sanitizeAccountNextPath } from '../src/lib/account-api.ts'
import {
  LiveChatTokenManager,
  applyStreamEvent,
  buildApiMessageContext,
  buildLoginRedirectForLiveChat,
  buildMessagesUrlWithContext,
  buildReplyToPreview,
  computeMaxSequenceId,
  consumeChatEventStream,
  createSseFrameParser,
  evaluateLiveChatAutoProbe,
  formatChannelFilterLabel,
  formatExternalChannelBadge,
  formatReplyChannelBadge,
  formatReplyPreviewText,
  formatReplySenderLabel,
  isCopyFreeOfTechnicalJargon,
  isLiveChatPaymentRoute,
  markOptimisticFailed,
  mergeMessages,
  parseProductContextFromSearchParams,
  readLiveChatAuthHint,
  requestChatSession,
  resolveOptimisticMessage,
  sanitizeLiveChatUrl,
  sanitizeProductContext,
  sendChatMessage,
  setLiveChatAuthHint,
  upsertOptimisticMessage,
  type ChatReplyTo,
  type ClientChatMessage,
  type OmniChatMessage,
} from '../src/lib/live-chat/index.ts'
import {
  MOBILE_TABBAR_MESSAGES_LIVE_HREF,
  getActiveMobileTabId,
} from '../src/lib/mobile-tabbar.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_SRC = path.resolve(__dirname, '../src')

function makeMessage(overrides: Partial<OmniChatMessage> = {}): OmniChatMessage {
  return {
    id: 'msg_server_1',
    channel: 'live_chat',
    direction: 'inbound',
    senderRole: 'customer',
    senderDisplayName: 'Alex',
    kind: 'text',
    text: 'Hello',
    attachments: [],
    context: null,
    deliveryStatus: 'sent',
    occurredAt: '2026-12-25T10:00:00.000Z',
    sequenceId: '10',
    ...overrides,
  }
}

describe('Phase 1B Live Chat: Message Merging, Optimistic Send, Retry & Stream Events', () => {
  it('merges the web host into message context without replacing product and order IDs', async (t) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const location = new URL('https://testmedusa.365d4u.com:8443/account/messages?private=1')
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { location } })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, 'window', previous)
      else Reflect.deleteProperty(globalThis, 'window')
    })
    const manager = new LiveChatTokenManager()
    const bodies: Array<Record<string, unknown>> = []
    t.mock.method(manager, 'fetchAuthorized', async (_path: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)))
      return Response.json(makeMessage())
    })
    const context = { orderId: 'ord_1', productId: 'prod_1' }
    const source = { client_platform: 'web', client_origin: 'testmedusa.365d4u.com:8443' }
    const payload = { client_message_id: 'source', text: 'Hello', upload_ids: [], context }
    await sendChatMessage(manager, payload)
    await sendChatMessage(manager, payload)
    await sendChatMessage(manager, { ...payload, client_message_id: 'plain', context: null })
    assert.deepEqual(context, { orderId: 'ord_1', productId: 'prod_1' })
    assert.deepEqual(bodies[0].context, { ...context, ...source })
    assert.deepEqual(bodies[1], bodies[0])
    assert.deepEqual(bodies[2].context, source)
  })

  it('reconciles optimistic sends, retries failed sends with same clientMessageId, and deduplicates chronologically', () => {
    const existing: ClientChatMessage[] = [
      makeMessage({
        id: 'm1',
        occurredAt: '2026-12-25T09:58:00.000Z',
        sequenceId: '5',
        text: 'Earlier message',
      }),
    ]

    const optimistic: ClientChatMessage = {
      ...makeMessage({
        id: 'client_abc',
        deliveryStatus: 'queued',
        occurredAt: '2026-12-25T10:00:00.000Z',
        sequenceId: '0',
        text: 'Can I customize this chain?',
      }),
      clientMessageId: 'client_abc',
      localStatus: 'sending',
      localProductCard: {
        productId: 'prod_1',
        title: '14K Cuban Chain',
        handle: '14k-cuban-chain',
      },
    }

    const withOptimistic = upsertOptimisticMessage(existing, optimistic)
    assert.equal(withOptimistic.length, 2)
    assert.equal(withOptimistic[1]?.localStatus, 'sending')

    const failed = markOptimisticFailed(withOptimistic, 'client_abc', 'Message not sent')
    assert.equal(failed[1]?.localStatus, 'failed')
    assert.equal(failed[1]?.deliveryStatus, 'failed')
    assert.equal(failed[1]?.clientMessageId, 'client_abc')

    const confirmed = makeMessage({
      id: 'srv_99',
      deliveryStatus: 'sent',
      occurredAt: '2026-12-25T10:00:01.000Z',
      sequenceId: '11',
      text: 'Can I customize this chain?',
      context: { productId: 'prod_1' },
    })

    const resolved = resolveOptimisticMessage(failed, 'client_abc', confirmed)
    assert.equal(resolved.length, 2)
    assert.equal(resolved[1]?.id, 'srv_99')
    assert.equal(resolved[1]?.localStatus, undefined)
    assert.equal(resolved[1]?.localProductCard?.title, '14K Cuban Chain')
    assert.equal(computeMaxSequenceId(resolved), '11')

    // Idempotent duplicate arrival via SSE keeps exact single row
    const deduped = mergeMessages(resolved, [confirmed])
    assert.equal(deduped.length, 2)
  })

  it('handles message.upserted, message.status, message.deleted, unread.updated, and resync.required', () => {
    const m1 = makeMessage({ id: 'm1', sequenceId: '10', deliveryStatus: 'sent' })
    const m2 = makeMessage({
      id: 'm2',
      channel: 'whatsapp',
      direction: 'outbound',
      senderRole: 'support',
      senderDisplayName: '365D4U Support',
      text: 'Reply on WhatsApp',
      occurredAt: '2026-12-25T10:02:00.000Z',
      sequenceId: '12',
    })

    let state = { messages: [m1] as ClientChatMessage[], unreadCount: 0, needsResync: false }

    // Upsert respecting active channel filter ('live_chat' ignores whatsapp)
    const filteredOut = applyStreamEvent(state, { type: 'message.upserted', message: m2 }, 'live_chat')
    assert.equal(filteredOut.messages.length, 1)

    // Upsert on 'all' adds message
    state = applyStreamEvent(state, { type: 'message.upserted', message: m2 }, 'all')
    assert.equal(state.messages.length, 2)
    assert.equal(formatExternalChannelBadge(state.messages[1]!.channel), 'via WhatsApp')
    assert.equal(formatChannelFilterLabel('live_chat'), 'Live Chat')
    assert.equal(formatExternalChannelBadge('live_chat'), 'via Live Chat')

    // Status update
    state = applyStreamEvent(state, { type: 'message.status', id: 'm1', deliveryStatus: 'delivered' }, 'all')
    assert.equal(state.messages[0]?.deliveryStatus, 'delivered')

    // Unread updated
    state = applyStreamEvent(state, { type: 'unread.updated', unreadCount: 3 }, 'all')
    assert.equal(state.unreadCount, 3)

    // Deleted
    state = applyStreamEvent(state, { type: 'message.deleted', id: 'm2' }, 'all')
    assert.equal(state.messages.length, 1)
    assert.equal(state.messages[0]?.id, 'm1')

    // Resync required
    state = applyStreamEvent(state, { type: 'resync.required' }, 'all')
    assert.equal(state.needsResync, true)
  })

  it('supports bidirectional replyTo: optimistic preview, failed retry preservation, SSE upsert, and deleted redaction', async () => {
    const originalSupportMsg = makeMessage({
      id: 'srv_wa_original',
      channel: 'whatsapp',
      direction: 'outbound',
      senderRole: 'support',
      senderDisplayName: '365D4U Support',
      text: 'Your 18K cushion ring CAD is ready for review. ' + 'x'.repeat(260),
      occurredAt: '2026-12-25T09:50:00.000Z',
      sequenceId: '8',
    })

    // Unsent local optimistic messages cannot be quoted
    assert.equal(
      buildReplyToPreview({ ...originalSupportMsg, localStatus: 'sending' }),
      null
    )

    // Persisted messages build a 240-char bounded ChatReplyTo preview
    const preview = buildReplyToPreview(originalSupportMsg)
    assert.ok(preview)
    assert.equal(preview.id, 'srv_wa_original')
    assert.equal(preview.channel, 'whatsapp')
    assert.equal(preview.senderRole, 'support')
    assert.equal(preview.deleted, false)
    assert.equal(preview.text?.length, 240)
    assert.equal(formatReplySenderLabel(preview), '365D4U Support')
    assert.equal(formatReplyChannelBadge(preview.channel), 'via WhatsApp')
    assert.equal(formatReplyChannelBadge('live_chat'), null)

    // Optimistic send carries replyTo preview -> failure preserves it -> retry confirms with server replyTo
    const optimisticReply: ClientChatMessage = {
      ...makeMessage({
        id: 'client_reply_1',
        deliveryStatus: 'queued',
        occurredAt: '2026-12-25T10:05:00.000Z',
        sequenceId: '0',
        text: 'Can we make the band 2mm wider?',
        replyTo: preview,
      }),
      clientMessageId: 'client_reply_1',
      localStatus: 'sending',
    }

    const withOptimistic = upsertOptimisticMessage([originalSupportMsg], optimisticReply)
    assert.equal(withOptimistic[1]?.replyTo?.id, 'srv_wa_original')

    const failed = markOptimisticFailed(withOptimistic, 'client_reply_1', 'Message not sent')
    assert.equal(failed[1]?.localStatus, 'failed')
    assert.equal(failed[1]?.replyTo?.id, 'srv_wa_original')

    // Verify wire request transmits replyToMessageId and parses server replyTo
    const sentBodies: Array<Record<string, unknown>> = []
    const manager = new LiveChatTokenManager({
      fetchImpl: async (input, init) => {
        const url = String(input)
        if (url === '/account/api/chat-session') {
          return Response.json({
            enabled: true,
            token: 'tok_reply_test',
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            chat_api_base_url: 'https://chat.365d4u.com',
          })
        }
        sentBodies.push(JSON.parse(String(init?.body ?? '{}')))
        return Response.json(
          makeMessage({
            id: 'srv_reply_1',
            text: 'Can we make the band 2mm wider?',
            occurredAt: '2026-12-25T10:05:01.000Z',
            sequenceId: '15',
            deliveryStatus: 'sent',
            replyTo: preview,
          }),
          { status: 201 }
        )
      },
    })

    const confirmed = await sendChatMessage(manager, {
      client_message_id: 'client_reply_1',
      replyToMessageId: preview.id,
      text: 'Can we make the band 2mm wider?',
      upload_ids: [],
      context: null,
    })
    assert.equal(sentBodies[0]?.replyToMessageId, 'srv_wa_original')
    assert.equal(sentBodies[0]?.client_message_id, 'client_reply_1')
    assert.equal(confirmed.replyTo?.id, 'srv_wa_original')

    const resolved = resolveOptimisticMessage(failed, 'client_reply_1', confirmed)
    assert.equal(resolved.length, 2)
    assert.equal(resolved[1]?.id, 'srv_reply_1')
    assert.equal(resolved[1]?.replyTo?.id, 'srv_wa_original')

    // SSE upsert with support message quoting customer's message
    const supportReplyMsg = makeMessage({
      id: 'srv_support_reply_2',
      direction: 'outbound',
      senderRole: 'support',
      senderDisplayName: '365D4U Support',
      text: 'Yes, we can widen the band by 2mm.',
      occurredAt: '2026-12-25T10:06:00.000Z',
      sequenceId: '16',
      deliveryStatus: 'delivered',
      replyTo: {
        id: 'srv_reply_1',
        channel: 'live_chat',
        senderRole: 'customer',
        senderDisplayName: 'Alex',
        kind: 'text',
        text: 'Can we make the band 2mm wider?',
        deleted: false,
        attachmentCount: 0,
      },
    })
    let state = applyStreamEvent(
      { messages: resolved, unreadCount: 0, needsResync: false },
      { type: 'message.upserted', message: supportReplyMsg },
      'all'
    )
    assert.equal(state.messages.length, 3)
    assert.equal(state.messages[2]?.replyTo?.id, 'srv_reply_1')
    assert.equal(formatReplySenderLabel(state.messages[2]!.replyTo!), 'You')

    // SSE deletion of quoted message redacts replyTo cleanly
    state = applyStreamEvent(
      state,
      { type: 'message.deleted', id: 'srv_reply_1' },
      'all'
    )
    assert.equal(state.messages.length, 2)
    const quotingMsg = state.messages.find((m) => m.id === 'srv_support_reply_2')
    assert.equal(quotingMsg?.replyTo?.deleted, true)
    assert.equal(quotingMsg?.replyTo?.text, null)
    assert.equal(quotingMsg?.replyTo?.attachmentCount, 0)
    assert.deepEqual(formatReplyPreviewText(quotingMsg!.replyTo!), {
      text: 'Original message unavailable',
      isDeleted: true,
    })

    // Media / attachment fallbacks when text is null
    const mediaReply: ChatReplyTo = {
      id: 'srv_photo_1',
      channel: 'instagram',
      senderRole: 'customer',
      senderDisplayName: 'Alex',
      kind: 'media',
      text: null,
      deleted: false,
      attachmentCount: 2,
    }
    assert.deepEqual(formatReplyPreviewText(mediaReply), {
      text: 'Photo',
      isDeleted: false,
    })
    assert.deepEqual(
      formatReplyPreviewText({ ...mediaReply, kind: 'text', attachmentCount: 1 }),
      { text: 'Attachment', isDeleted: false }
    )

    // Source checks for jump-to-message, reply UI, and retry preservation
    const omniSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/OmniLiveChat.tsx'),
      'utf8'
    )
    const hookSrc = readFileSync(path.join(WEB_SRC, 'hooks/useOmniChat.ts'), 'utf8')
    assert.ok(omniSrc.includes('data-message-id={message.id}'))
    assert.ok(omniSrc.includes("scrollIntoView({ behavior: 'smooth', block: 'center' })"))
    assert.ok(omniSrc.includes('Replying to {formatReplySenderLabel(replyingTo)}'))
    assert.ok(hookSrc.includes('replyToMessageId: record.replyToMessageId'))
  })
})

describe('Phase 1B Live Chat: SSE Stream Parser, Auth Renewal & Graceful Degradation', () => {
  it('parses chunked SSE frames, ignores heartbeat comments, and streams with Bearer header (never in URL)', async () => {
    const frames: Array<{ id?: string; event?: string; data: string }> = []
    const parser = createSseFrameParser((frame) => frames.push(frame))
    parser.push(': ping\n\nid: 42\nevent: unread.updated\ndata: {"type":"unread.updated","unreadCount":2}\n\n')
    parser.push('event: ping\ndata: {"type":"ping"}\r\n\r\n')
    parser.end()

    assert.equal(frames.length, 2)
    assert.equal(frames[0]?.id, '42')
    assert.equal(frames[0]?.event, 'unread.updated')

    let requestedUrl = ''
    let authHeader = ''
    let lastEventIdHeader = ''
    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url === '/account/api/chat-session') {
        return Response.json({
          enabled: true,
          token: 'secret_jwt_value',
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          chat_api_base_url: 'https://chat.365d4u.com',
        })
      }
      requestedUrl = url
      const headers = new Headers(init?.headers)
      authHeader = headers.get('authorization') ?? ''
      lastEventIdHeader = headers.get('last-event-id') ?? ''
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              ': ping\n\nid: 55\nevent: unread.updated\ndata: {"type":"unread.updated","unreadCount":4}\n\n'
            )
          )
          controller.close()
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }

    const manager = new LiveChatTokenManager({ fetchImpl: fetchMock })
    const received: unknown[] = []
    await consumeChatEventStream(manager, {
      lastEventId: '41',
      signal: new AbortController().signal,
      onEvent: (event, id) => received.push({ event, id }),
    })

    assert.equal(requestedUrl, 'https://chat.365d4u.com/v1/chat/stream')
    assert.equal(requestedUrl.includes('secret_jwt_value'), false)
    assert.equal(authHeader, 'Bearer secret_jwt_value')
    assert.equal(lastEventIdHeader, '41')
    assert.deepEqual(received, [
      { event: { type: 'unread.updated', unreadCount: 4 }, id: '55' },
    ])
  })

  it('gracefully handles enabled=false, 401 guest, network errors, and retries once after 401 refresh', async () => {
    const disabled = await requestChatSession(async () =>
      Response.json({
        enabled: false,
        token: null,
        expires_at: null,
        chat_api_base_url: null,
      })
    )
    assert.deepEqual(disabled, { status: 'disabled' })

    const guest = await requestChatSession(async () => new Response(null, { status: 401 }))
    assert.deepEqual(guest, { status: 'unauthenticated' })

    const networkDown = await requestChatSession(async () => {
      throw new TypeError('offline')
    })
    assert.deepEqual(networkDown, { status: 'unavailable' })

    let sessionCalls = 0
    let apiCalls = 0
    const manager = new LiveChatTokenManager({
      fetchImpl: async (input, init) => {
        const url = String(input)
        if (url === '/account/api/chat-session') {
          sessionCalls += 1
          return Response.json({
            enabled: true,
            token: `tok_${sessionCalls}`,
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            chat_api_base_url: 'https://chat.365d4u.com',
          })
        }
        apiCalls += 1
        const auth = new Headers(init?.headers).get('authorization')
        if (apiCalls === 1 && auth === 'Bearer tok_1') {
          return new Response(null, { status: 401 })
        }
        assert.equal(auth, 'Bearer tok_2')
        return Response.json({ ok: true })
      },
    })

    const res = await manager.fetchAuthorized('/bootstrap', { method: 'GET' })
    assert.equal(res.status, 200)
    assert.equal(sessionCalls, 2)
    assert.equal(apiCalls, 2)
  })

  it('tracks non-sensitive auth hint cleanly with zero guest probes when unset', () => {
    const mem = new Map<string, string>()
    const fakeStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v)
      },
      removeItem: (k: string) => {
        mem.delete(k)
      },
    }
    assert.equal(readLiveChatAuthHint(fakeStorage), false)
    setLiveChatAuthHint(true, fakeStorage)
    assert.equal(readLiveChatAuthHint(fakeStorage), true)
    setLiveChatAuthHint(false, fakeStorage)
    assert.equal(readLiveChatAuthHint(fakeStorage), false)
  })

  it('P0-1: distinguishes 403 forbidden from 401 guest and probes /account/* strictly once with zero infinite loop', async () => {
    const mem = new Map<string, string>()
    const fakeStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v)
      },
      removeItem: (k: string) => {
        mem.delete(k)
      },
    }
    setLiveChatAuthHint(true, fakeStorage)

    // 403 (e.g. CHAT_VERIFICATION_REQUIRED) maps to forbidden, not guest, and does not clear auth hint
    const forbidden = await requestChatSession(
      async () => Response.json({ code: 'CHAT_VERIFICATION_REQUIRED' }, { status: 403 }),
      undefined,
      { storage: fakeStorage }
    )
    assert.deepEqual(forbidden, { status: 'forbidden' })
    assert.equal(readLiveChatAuthHint(fakeStorage), true)

    // 401 maps to unauthenticated and clears auth hint
    const unauth = await requestChatSession(
      async () => Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 }),
      undefined,
      { storage: fakeStorage }
    )
    assert.deepEqual(unauth, { status: 'unauthenticated' })
    assert.equal(readLiveChatAuthHint(fakeStorage), false)

    // Simulate repeated render evaluations on /account/messages for BOTH 403 and 401 outcomes
    for (const outcome of ['forbidden', 'guest'] as const) {
      let probeCalls = 0
      let availability: 'idle' | 'loading' | 'forbidden' | 'guest' = 'idle'
      let lastProbedKey: string | null = null

      for (let cycle = 0; cycle < 5; cycle++) {
        const decision = evaluateLiveChatAutoProbe({
          pathname: '/account/messages',
          browserPathname: '/account/messages',
          sessionVersion: 0,
          hasAuthHint: outcome === 'forbidden',
          availability,
          lastProbedKey,
        })
        if (decision.action === 'probe') {
          probeCalls += 1
          lastProbedKey = decision.probeKey
          availability = outcome
        }
      }
      assert.equal(
        probeCalls,
        1,
        `Expected strictly 1 probe on /account/messages when outcome=${outcome}`
      )
    }

    // Re-probes only when sessionVersion changes (explicit login/session change)
    const afterSessionChange = evaluateLiveChatAutoProbe({
      pathname: '/account/messages',
      browserPathname: '/account/messages',
      sessionVersion: 1,
      hasAuthHint: true,
      availability: 'guest',
      lastProbedKey: '0:/account/messages',
    })
    assert.equal(afterSessionChange.action, 'probe')
    assert.equal(afterSessionChange.probeKey, '1:/account/messages')

    // Source guard: LiveChatProvider effect must not depend on availability; AccountMessagesClient must not re-probe guest/forbidden
    const providerSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/LiveChatProvider.tsx'),
      'utf8'
    )
    const autoProbeEffectMatch = providerSrc.match(
      /useEffect\(\(\)\s*=>\s*\{\s*const decision = evaluateLiveChatAutoProbe\([\s\S]*?\},\s*\[([^\]]*)\]\)/
    )
    assert.ok(
      autoProbeEffectMatch,
      'LiveChatProvider must gate auto-probing via evaluateLiveChatAutoProbe'
    )
    assert.equal(
      /\bavailability\b/.test(autoProbeEffectMatch[1] ?? ''),
      false,
      'LiveChatProvider auto-probe effect must not depend on availability'
    )
    const messagesClientSrc = readFileSync(
      path.join(WEB_SRC, 'components/account/AccountMessagesClient.tsx'),
      'utf8'
    )
    assert.equal(
      messagesClientSrc.includes("liveChat.availability === 'guest'") &&
        /if\s*\([^)]*availability === 'guest'[^)]*\)\s*\{\s*void liveChat\.refreshAvailability/.test(
          messagesClientSrc
        ),
      false,
      'AccountMessagesClient must not re-probe when availability is guest'
    )
  })

  it('P0-2: discards slow Customer A chat-session response after clear() on logout and account switch to Customer B', async () => {
    const mem = new Map<string, string>()
    const fakeStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v)
      },
      removeItem: (k: string) => {
        mem.delete(k)
      },
    }

    // Scenario 1: Logout while Customer A refresh is in-flight (even if fetch ignores AbortSignal)
    let resolveCustomerA!: (res: Response) => void
    let customerASignalAborted = false
    const logoutManager = new LiveChatTokenManager({
      storage: fakeStorage,
      fetchImpl: async (_input, init) => {
        init?.signal?.addEventListener('abort', () => {
          customerASignalAborted = true
        })
        return new Promise<Response>((resolve) => {
          resolveCustomerA = resolve
        })
      },
    })

    const customerAPromise = logoutManager.ensureSession()
    assert.equal(logoutManager.currentGeneration, 0)

    logoutManager.clear()
    assert.equal(customerASignalAborted, true, 'clear() must abort in-flight refresh signal')
    assert.equal(logoutManager.currentGeneration, 1)
    assert.equal(logoutManager.current, null)
    assert.equal(readLiveChatAuthHint(fakeStorage), false)

    // Slow Customer A response arrives AFTER clear() — must be discarded completely
    resolveCustomerA(
      Response.json({
        enabled: true,
        token: 'jwt_customer_A_stale',
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        chat_api_base_url: 'https://chat.365d4u.com',
      })
    )
    const staleResult = await customerAPromise
    assert.equal(staleResult.status, 'unauthenticated')
    assert.equal(logoutManager.current, null, 'Stale Customer A JWT must never be stored after clear()')
    assert.equal(
      readLiveChatAuthHint(fakeStorage),
      false,
      'Stale Customer A response must never re-enable auth hint after clear()'
    )

    // Scenario 2: Account switch Customer A -> clear() -> Customer B (A finishes AFTER B)
    let resolveSwitchA!: (res: Response) => void
    let sessionCallNum = 0
    const seenAuthHeaders: string[] = []
    const switchManager = new LiveChatTokenManager({
      storage: fakeStorage,
      fetchImpl: async (input, init) => {
        const url = String(input)
        if (url === '/account/api/chat-session') {
          sessionCallNum += 1
          if (sessionCallNum === 1) {
            // Slow Customer A fetch that intentionally resolves late
            return new Promise<Response>((resolve) => {
              resolveSwitchA = resolve
            })
          }
          // Fast Customer B fetch
          return Response.json({
            enabled: true,
            token: 'jwt_customer_B_fresh',
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            chat_api_base_url: 'https://chat.365d4u.com',
          })
        }
        seenAuthHeaders.push(new Headers(init?.headers).get('authorization') ?? '')
        return Response.json({ ok: true })
      },
    })

    const slowA = switchManager.ensureSession()
    switchManager.clear()
    const fastB = await switchManager.ensureSession()
    assert.equal(fastB.status, 'enabled')
    assert.equal(switchManager.current?.token, 'jwt_customer_B_fresh')

    // Now Customer A's slow response finally resolves — must NOT clobber Customer B!
    resolveSwitchA(
      Response.json({
        enabled: true,
        token: 'jwt_customer_A_leak',
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        chat_api_base_url: 'https://chat.365d4u.com',
      })
    )
    const resolvedA = await slowA
    assert.equal(resolvedA.status, 'unauthenticated')
    assert.equal(
      switchManager.current?.token,
      'jwt_customer_B_fresh',
      'Customer A stale token must NEVER overwrite Customer B session'
    )

    // Subsequent authorized API call MUST carry Customer B's JWT, never Customer A's
    const apiRes = await switchManager.fetchAuthorized('/bootstrap', { method: 'GET' })
    assert.equal(apiRes.status, 200)
    assert.deepEqual(seenAuthHeaders, ['Bearer jwt_customer_B_fresh'])
  })
})

describe('Phase 1B Live Chat: Payment Route Avoidance, XSS URL Defense & Mobile TabBar', () => {
  it('strictly detects all payment and checkout routes including /pay/deposit/[handle]', () => {
    for (const blocked of [
      '/checkout',
      '/checkout/',
      '/checkout/return',
      '/pay/tok_abc123',
      '/pay/inv_123.secret/thank-you',
      '/pay/deposit/custom-cuban-chain',
      '/payit/42/secret-token',
      '/account/checkout-resume',
      '/account/preview-orders/view_123',
      '/preview/landing/draft_1',
    ]) {
      assert.equal(
        isLiveChatPaymentRoute(blocked),
        true,
        `Expected payment avoidance on ${blocked}`
      )
    }

    assert.equal(
      isLiveChatPaymentRoute('/_not-found', '/pay/deposit/custom-ring'),
      true
    )

    for (const allowed of [
      '/',
      '/shop',
      '/product/custom-cuban-chain',
      '/account/messages',
      '/account/chat-history',
      '/account/orders',
    ]) {
      assert.equal(
        isLiveChatPaymentRoute(allowed),
        false,
        `Did not expect payment avoidance on ${allowed}`
      )
    }
  })

  it('blocks javascript:, data:, protocol-relative, and credentialed URLs while allowing safe https and relative paths', () => {
    for (const bad of [
      'javascript:alert(1)',
      'JAVASCRIPT:void(0)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      '//evil.example/payload.png',
      'https://user:pass@evil.example/pic.jpg',
      'http://insecure.example/pic.jpg',
      '/product/bad\\path',
      'blob:https://www.365d4u.com/abc',
    ]) {
      assert.equal(sanitizeLiveChatUrl(bad), null, `Must reject unsafe URL: ${bad}`)
    }

    assert.equal(
      sanitizeLiveChatUrl('blob:https://www.365d4u.com/abc', { allowBlob: true }),
      'blob:https://www.365d4u.com/abc'
    )
    assert.equal(
      sanitizeLiveChatUrl('https://img.365d4u.com/c365/chain.webp'),
      'https://img.365d4u.com/c365/chain.webp'
    )
    assert.equal(sanitizeLiveChatUrl('/product/custom-chain'), '/product/custom-chain')

    const cleanCtx = sanitizeProductContext({
      productId: 'prod_123',
      handle: 'custom-chain',
      title: 'Custom Moissanite Chain',
      imageUrl: 'javascript:alert(1)',
      href: 'javascript:evil()',
    })
    assert.deepEqual(cleanCtx, {
      productId: 'prod_123',
      handle: 'custom-chain',
      title: 'Custom Moissanite Chain',
      href: '/product/custom-chain',
    })
    assert.deepEqual(buildApiMessageContext(cleanCtx), { productId: 'prod_123' })

    const url = buildMessagesUrlWithContext(cleanCtx)
    const parsed = parseProductContextFromSearchParams(
      new URL(url, 'https://www.365d4u.com').searchParams
    )
    assert.equal(parsed?.productId, 'prod_123')
    assert.equal(parsed?.handle, 'custom-chain')
    assert.equal(parsed?.title, 'Custom Moissanite Chain')

    // Return-path sanitizer allows /account/messages + safe query params, rejects unsafe params
    assert.equal(sanitizeAccountNextPath('/account/messages'), '/account/messages')
    assert.equal(
      sanitizeAccountNextPath('/account/messages?productId=prod_123&handle=custom-chain'),
      '/account/messages?productId=prod_123&handle=custom-chain'
    )
    assert.equal(
      sanitizeAccountNextPath('/account/messages?productId=javascript:1'),
      '/account'
    )

    const loginHref = buildLoginRedirectForLiveChat(cleanCtx)
    assert.ok(loginHref.startsWith('/account/login?next=%2Faccount%2Fmessages'))
    assert.equal(getActiveMobileTabId(MOBILE_TABBAR_MESSAGES_LIVE_HREF), 'message')
    assert.equal(getActiveMobileTabId('/account/chat-history'), 'message')
  })

  it('enforces zero backdrop-blur, zero dangerouslySetInnerHTML, zero technical jargon, and preview/PDP isolation', () => {
    const liveChatUiFiles = [
      'components/live-chat/LiveChatProvider.tsx',
      'components/live-chat/LiveChatDesktopDrawer.tsx',
      'components/live-chat/OmniLiveChat.tsx',
      'components/account/AccountMessagesClient.tsx',
      'components/storefront/ContactChannelMenuPanel.tsx',
      'components/storefront/FloatingContactWidget.tsx',
      'components/layout/MobileBottomTabBar.tsx',
    ]

    for (const rel of liveChatUiFiles) {
      const src = readFileSync(path.join(WEB_SRC, rel), 'utf8')
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${rel} must never use backdrop-blur or backdrop-filter`
      )
      assert.equal(
        /dangerouslySetInnerHTML/i.test(src),
        false,
        `${rel} must never use dangerouslySetInnerHTML`
      )
    }

    // Verify rendered user copy in OmniLiveChat contains zero technical jargon
    const omniSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/OmniLiveChat.tsx'),
      'utf8'
    )
    const userVisibleLiterals = [
      '365D4U Support',
      'All your conversations in one place',
      'Reconnecting…',
      'Other ways to reach us',
      'Earlier messages',
      'How can we help today?',
      'Ask about custom designs, sizing, pricing, or your order updates.',
      'Write a message…',
      'Message not sent',
      'Retry',
    ]
    for (const copy of userVisibleLiterals) {
      assert.equal(isCopyFreeOfTechnicalJargon(copy), true, `Jargon in copy: ${copy}`)
      assert.ok(
        omniSrc.includes(copy) || copy === 'Message not sent',
        `Expected copy present: ${copy}`
      )
    }

    // Verify StorefrontProviders skips LiveChatProvider for preview routes
    const providersSrc = readFileSync(
      path.join(WEB_SRC, 'components/layout/StorefrontProviders.tsx'),
      'utf8'
    )
    assert.ok(providersSrc.indexOf('isStorefrontPreviewPath(pathname)') < providersSrc.indexOf('<LiveChatProvider>'))

    // Verify AccountChatHistory keeps readOnlyPreview strictly isolated from Live Chat
    const historySrc = readFileSync(
      path.join(WEB_SRC, 'components/account/AccountChatHistory.tsx'),
      'utf8'
    )
    assert.ok(historySrc.includes('!readCtx.readOnlyPreview && liveChat?.enabled'))

    // Verify PDP components still never call openFloatingContactWidget
    for (const pdpRel of [
      'components/pdp/CustomProductDetailClient.tsx',
      'components/pdp/ProductDetailClient.tsx',
      'components/pdp/ProductStickyActionBar.tsx',
    ]) {
      const pdpSrc = readFileSync(path.join(WEB_SRC, pdpRel), 'utf8')
      assert.equal(
        pdpSrc.includes('openFloatingContactWidget'),
        false,
        `${pdpRel} must keep ContactChannelMenuPanel anchored in place`
      )
      assert.ok(pdpSrc.includes('productContext='), `${pdpRel} must pass productContext`)
    }
  })
})

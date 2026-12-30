import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { sanitizeAccountNextPath } from '../src/lib/account-api.ts'
import {
  CHAT_EMOJI_CATEGORIES,
  CHAT_IMAGE_DEFAULT_HEIGHT,
  CHAT_IMAGE_DEFAULT_WIDTH,
  CHAT_IMAGE_MAX_HEIGHT,
  CHAT_IMAGE_MAX_WIDTH,
  CHAT_IMAGE_MIN_HEIGHT,
  CHAT_IMAGE_MIN_WIDTH,
  CHAT_VIDEO_BOX_HEIGHT,
  CHAT_VIDEO_BOX_WIDTH,
  DEFAULT_EDIT_RECALL_CONFIG,
  DEFAULT_VIRTUAL_OVERSCAN,
  DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
  LIVE_CHAT_FILE_INPUT_ACCEPT,
  LiveChatTokenManager,
  QUICK_REACTION_EMOJIS,
  aggregateMessageReactions,
  applyStreamEvent,
  buildApiMessageContext,
  buildChatRowLayoutMetas,
  buildLoginRedirectForLiveChat,
  buildMessagesUrlWithContext,
  buildReplyToPreview,
  canEditChatMessage,
  canReactToMessage,
  canRecallChatMessage,
  clearChatMediaUrlCache,
  clearChatPlaybackUrlCache,
  clearLiveChatWarmCache,
  completeChatUpload,
  computeChatImageBox,
  computeMaxSequenceId,
  computeReactionToggle,
  computeScrollTopForIndex,
  computeVirtualWindow,
  consumeChatEventStream,
  createMonotonicUnreadTracker,
  createNotificationDeduper,
  createPresenceReporter,
  createSseFrameParser,
  editChatMessage,
  estimateChatRowHeight,
  evaluateLiveChatAutoProbe,
  extractCustomerMonogram,
  fetchChatBootstrap,
  fetchChatMediaPlaybackUrl,
  findVideoTransitionsToReady,
  formatChannelFilterLabel,
  formatChannelHeaderTag,
  formatChatFileSize,
  formatExternalChannelBadge,
  formatNotificationPreviewText,
  formatReplyChannelBadge,
  formatReplyPreviewText,
  formatReplySenderLabel,
  formatUnreadDocumentTitle,
  getCachedChatMediaUrl,
  getCachedChatPlaybackUrl,
  getCustomerReactionEmoji,
  getDesktopNotificationUiState,
  getFriendlyMutationError,
  getLiveChatWarmSnapshot,
  getWarmChannelSnapshot,
  invalidateCachedChatPlaybackUrl,
  isCopyFreeOfTechnicalJargon,
  isEligibleLiveChatReadReceiptTarget,
  isIncomingSupportMessage,
  isLiveChatFeatureEnabled,
  isLiveChatFullScreenMessagesRoute,
  isLiveChatPaymentRoute,
  markChatRead,
  markOptimisticFailed,
  maybeShowDesktopChatNotification,
  mergeMessages,
  normalizeChatReactionEmoji,
  parseProductContextFromSearchParams,
  prepareChatUpload,
  readCustomerIdentityFromChatToken,
  readDesktopNotificationsEnabled,
  readLiveChatAuthHint,
  readMessageSoundEnabled,
  recallChatMessage,
  requestChatSession,
  resolveChatUploadMime,
  resolveOptimisticMessage,
  revokeCachedChatMediaUrl,
  runOptimisticReactionToggle,
  sanitizeLiveChatUrl,
  sanitizeProductContext,
  selectVisibleReadPayload,
  sendChatMessage,
  sendChatPresence,
  setCachedChatMediaUrl,
  setCachedChatPlaybackUrl,
  setLiveChatAuthHint,
  setWarmBootstrapSnapshot,
  setWarmChannelSnapshot,
  shouldGroupChatMessages,
  shouldShowDesktopAccountLiveChatLauncher,
  stripUnreadTitlePrefix,
  updateChatMessageReaction,
  upsertOptimisticMessage,
  validateChatUploadBatch,
  writeDesktopNotificationsEnabled,
  writeMessageSoundEnabled,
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
    reactions: [],
    isEdited: false,
    editedAt: null,
    isDeleted: false,
    recalledAt: null,
    context: null,
    deliveryStatus: 'sent',
    occurredAt: '2026-12-25T10:00:00.000Z',
    sequenceId: '10',
    ...overrides,
  }
}

describe('Phase 1B Live Chat: Message Merging, Optimistic Send, Retry & Stream Events', () => {
  it('negotiates attribution, uses the active touch and never reads cookies on isolated pages', async (t) => {
    const location = new URL('https://shop.test/products/ring?email=private#secret')
    const fbc = 'fb.1.' + (Date.now() - 1000) + '.click_id'
    const attr = encodeURIComponent(JSON.stringify({
      f: { utm_campaign: 'first', gclid: 'stale' },
      l: { utm_source: 'meta', landing_page: '/sale?token=private', referrer: 'https://ads.test/x#secret',
        utm_adset: 'ignore', captured_at: '2026-12-25T10:00:00Z' },
    }))
    let cookies = '_d4u_aid=aid; _d4u_bind=aid; _d4u_attr=' + attr + '; _fbp=fb.1.123.45; _fbc=' + fbc + '; _ttp=tt'
    let reads = 0
    const doc = { get cookie() {
      reads++
      if (!cookies) throw Error('denied')
      return cookies
    } }
    for (const [key, value] of Object.entries({ window: { location }, document: doc })) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key)
      Object.defineProperty(globalThis, key, { configurable: true, value })
      t.after(() => {
        if (previous) Object.defineProperty(globalThis, key, previous)
        else Reflect.deleteProperty(globalThis, key)
      })
    }
    const manager = new LiveChatTokenManager()
    let enabled = false
    let context: unknown
    t.mock.method(manager, 'fetchAuthorized', async (path: string, init: RequestInit) => {
      if (path.startsWith('/bootstrap')) {
        assert.match(path, /attribution=1/)
        return Response.json({ unreadCount: 0, channels: ['live_chat'], realtime: true,
          uploads: { mimeTypes: [], maxBytes: 10, maxAttachments: 1 }, ...(enabled ? { attribution: true } : {}) })
      }
      context = JSON.parse(String(init.body)).context
      return Response.json(makeMessage())
    })
    const source = { productId: 'prod_1', client_origin: 'shop.test', client_platform: 'web' }
    const send = async () => {
      await sendChatMessage(manager, { text: 'Hello', client_message_id: 'key', upload_ids: [],
        context: { productId: 'prod_1', attribution: { anonymous_id: 'untrusted' } } })
      return context
    }
    await fetchChatBootstrap(manager)
    assert.deepEqual(await send(), source)
    enabled = true
    await fetchChatBootstrap(manager)
    for (const path of ['/sms-consent', '/SmS-CoNsEnT/info/', '/%73ms-consent/', '/checkout', '/pay/a', '/payit/x/y']) {
      location.pathname = path
      assert.deepEqual(await send(), source)
    }
    assert.equal(reads, 0)
    location.pathname = '/products/ring'
    assert.deepEqual(await send(), { ...source, page_url: 'https://shop.test/products/ring',
      attribution: { anonymous_id: 'aid', utm_source: 'meta', fbp: 'fb.1.123.45', fbc, ttp: 'tt',
        landing_page: 'https://shop.test/sale', referrer: 'https://ads.test/x', captured_at: '2026-12-25T10:00:00.000Z' } })
    cookies += '; _d4u_attr_iso=1'
    assert.deepEqual(await send(), source)
    cookies = ''
    assert.deepEqual(await send(), source)
  })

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

    // SSE deletion of quoted live_chat message retains redacted tombstone in-place and redacts replyTo cleanly
    state = applyStreamEvent(
      state,
      { type: 'message.deleted', id: 'srv_reply_1', isDeleted: true, recalledAt: '2026-12-25T10:07:00.000Z' },
      'all'
    )
    assert.equal(state.messages.length, 3)
    const recalledMsg = state.messages.find((m) => m.id === 'srv_reply_1')
    assert.equal(recalledMsg?.isDeleted, true)
    assert.equal(recalledMsg?.text, null)
    assert.deepEqual(recalledMsg?.attachments, [])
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
      'components/live-chat/LiveChatToast.tsx',
      'components/live-chat/OmniLiveChat.tsx',
      'components/live-chat/ChatEmojiPicker.tsx',
      'components/live-chat/ChatIcons.tsx',
      'components/live-chat/LiveChatMessageSkeleton.tsx',
      'components/account/AccountMessagesClient.tsx',
      'components/storefront/ContactChannelMenuPanel.tsx',
      'components/storefront/FloatingContactWidget.tsx',
      'components/layout/MobileBottomTabBar.tsx',
    ]

    for (const rel of liveChatUiFiles) {
      const src = readFileSync(path.join(WEB_SRC, rel), 'utf8')
      if (rel !== 'components/layout/MobileBottomTabBar.tsx') {
        assert.equal(
          /backdrop-blur|backdrop-filter/i.test(src),
          false,
          `${rel} must never use backdrop-blur or backdrop-filter`
        )
      }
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
      'Private Client Messaging',
      'Unified history across all channels',
      'All Channels',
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

describe('Item 769 Live Chat: Lightweight Emoji Picker & Bidirectional Message Reactions', () => {
  it('provides a lightweight (< 3 KB) local emoji catalog with 4 curated categories and zero third-party emoji deps', () => {
    const emojiCatalogPath = path.join(WEB_SRC, 'lib/live-chat/emoji.ts')
    const catalogBytes = Buffer.byteLength(readFileSync(emojiCatalogPath, 'utf8'), 'utf8')
    assert.ok(catalogBytes < 3072, `Emoji catalog must stay under 3 KB (actual ${catalogBytes} B)`)

    assert.deepEqual(
      CHAT_EMOJI_CATEGORIES.map((c) => c.label),
      ['Popular', 'Jewelry & Gifts', 'Hands & OK', 'Time & Shipping']
    )
    const allEmojis = CHAT_EMOJI_CATEGORIES.flatMap((c) => [...c.emojis])
    assert.ok(allEmojis.length >= 80 && allEmojis.length <= 105, `Expected ~90 emojis, got ${allEmojis.length}`)
    for (const emoji of allEmojis) {
      const normalized = normalizeChatReactionEmoji(emoji)
      assert.equal(normalized, emoji, `Catalog emoji must be pre-normalized: ${emoji}`)
    }
    assert.deepEqual([...QUICK_REACTION_EMOJIS], ['\u2764\uFE0F', '👍', '😂', '😮', '😢', '🙏'])

    const webPkg = JSON.parse(
      readFileSync(path.resolve(WEB_SRC, '../package.json'), 'utf8')
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    const allDeps = [
      ...Object.keys(webPkg.dependencies ?? {}),
      ...Object.keys(webPkg.devDependencies ?? {}),
    ]
    assert.equal(
      allDeps.some((dep) => /emoji/i.test(dep)),
      false,
      'Must not introduce any third-party emoji package'
    )
  })

  it('normalizes ❤ to ❤️ and aggregates reaction pills cleanly (shared count 2 vs distinct emojis)', () => {
    assert.equal(normalizeChatReactionEmoji('\u2764'), '\u2764\uFE0F')
    assert.equal(normalizeChatReactionEmoji(' \u2764 '), '\u2764\uFE0F')
    assert.equal(normalizeChatReactionEmoji('💎'), '💎')
    assert.equal(normalizeChatReactionEmoji('   '), null)
    assert.equal(normalizeChatReactionEmoji('bad emoji'), null)

    // Same emoji (with raw ❤ on customer side and ❤️ on support side) -> single pill count 2
    const combinedPills = aggregateMessageReactions([
      { emoji: '\u2764\uFE0F', actorRole: 'support', reactedAt: '2026-12-26T10:00:00.000Z' },
      { emoji: '\u2764', actorRole: 'customer', reactedAt: '2026-12-26T10:01:00.000Z' },
    ])
    assert.deepEqual(combinedPills, [
      {
        emoji: '\u2764\uFE0F',
        count: 2,
        reactedByCustomer: true,
        reactedBySupport: true,
      },
    ])

    // Distinct emojis from support and customer -> two separate pills with count 1
    const distinctPills = aggregateMessageReactions([
      { emoji: '👍', actorRole: 'support', reactedAt: '2026-12-26T10:00:00.000Z' },
      { emoji: '💎', actorRole: 'customer', reactedAt: '2026-12-26T10:01:00.000Z' },
    ])
    assert.deepEqual(distinctPills, [
      { emoji: '👍', count: 1, reactedByCustomer: false, reactedBySupport: true },
      { emoji: '💎', count: 1, reactedByCustomer: true, reactedBySupport: false },
    ])
  })

  it('supports optimistic add, replace, toggle-remove, and failure rollback while keeping support reactions intact', async () => {
    const supportReaction = {
      emoji: '👍',
      actorRole: 'support' as const,
      reactedAt: '2026-12-26T09:55:00.000Z',
    }
    let messages: ClientChatMessage[] = [
      makeMessage({
        id: 'srv_react_1',
        channel: 'live_chat',
        reactions: [supportReaction],
        sequenceId: '20',
      }),
    ]
    const getMessages = () => messages
    const setMessages = (updater: (prev: ClientChatMessage[]) => ClientChatMessage[]) => {
      messages = updater(messages)
    }

    // 1. Optimistic add with raw ❤ normalizes to ❤️ and sends { action: 'add', emoji: '❤️' }
    const sentRequests: Array<{ id: string; action: string; emoji: string }> = []
    let observedOptimisticDuringFlight: ClientChatMessage['reactions'] = []
    const addRes = await runOptimisticReactionToggle({
      getMessages,
      setMessages,
      messageId: 'srv_react_1',
      emoji: '\u2764',
      nowIso: '2026-12-26T10:00:00.000Z',
      sendReaction: async (id, req) => {
        sentRequests.push({ id, action: req.action, emoji: req.emoji })
        observedOptimisticDuringFlight = messages[0]!.reactions
        return {
          message: makeMessage({
            id,
            sequenceId: '20',
            reactions: [
              supportReaction,
              { emoji: '\u2764\uFE0F', actorRole: 'customer', reactedAt: '2026-12-26T10:00:01.000Z' },
            ],
          }),
        }
      },
    })
    assert.equal(addRes.ok, true)
    assert.deepEqual(sentRequests[0], { id: 'srv_react_1', action: 'add', emoji: '\u2764\uFE0F' })
    assert.equal(observedOptimisticDuringFlight.length, 2)
    assert.deepEqual(observedOptimisticDuringFlight[0], supportReaction)
    assert.equal(observedOptimisticDuringFlight[1]?.emoji, '\u2764\uFE0F')
    assert.equal(getCustomerReactionEmoji(messages[0]), '\u2764\uFE0F')

    // 2. Replace customer reaction with 👍 (shares support emoji -> count 2, support untouched)
    const replaceRes = await runOptimisticReactionToggle({
      getMessages,
      setMessages,
      messageId: 'srv_react_1',
      emoji: '👍',
      nowIso: '2026-12-26T10:01:00.000Z',
      sendReaction: async (id, req) => {
        sentRequests.push({ id, action: req.action, emoji: req.emoji })
        return {
          message: makeMessage({
            id,
            sequenceId: '20',
            reactions: [
              supportReaction,
              { emoji: '👍', actorRole: 'customer', reactedAt: '2026-12-26T10:01:01.000Z' },
            ],
          }),
        }
      },
    })
    assert.equal(replaceRes.ok, true)
    assert.deepEqual(sentRequests[1], { id: 'srv_react_1', action: 'add', emoji: '👍' })
    assert.deepEqual(aggregateMessageReactions(messages[0]!.reactions), [
      { emoji: '👍', count: 2, reactedByCustomer: true, reactedBySupport: true },
    ])

    // 3. Click same emoji 👍 again -> sends { action: 'remove', emoji: '👍' }, keeps support 👍 intact
    const removeRes = await runOptimisticReactionToggle({
      getMessages,
      setMessages,
      messageId: 'srv_react_1',
      emoji: '👍',
      sendReaction: async (id, req) => {
        sentRequests.push({ id, action: req.action, emoji: req.emoji })
        // During flight, customer reaction already removed optimistically, support still present
        assert.deepEqual(messages[0]!.reactions, [supportReaction])
        return {
          message: makeMessage({
            id,
            sequenceId: '20',
            reactions: [supportReaction],
          }),
        }
      },
    })
    assert.equal(removeRes.ok, true)
    assert.deepEqual(sentRequests[2], { id: 'srv_react_1', action: 'remove', emoji: '👍' })
    assert.deepEqual(messages[0]!.reactions, [supportReaction])

    // 4. Request failure smoothly rolls back to pre-click snapshot without touching support reaction
    const failRes = await runOptimisticReactionToggle({
      getMessages,
      setMessages,
      messageId: 'srv_react_1',
      emoji: '💎',
      nowIso: '2026-12-26T10:02:00.000Z',
      sendReaction: async () => {
        // Optimistic state is visible before failure
        assert.equal(getCustomerReactionEmoji(messages[0]), '💎')
        assert.equal(messages[0]!.reactions.length, 2)
        throw new Error('network_error')
      },
    })
    assert.equal(failRes.ok, false)
    assert.equal(failRes.reason, 'error')
    assert.deepEqual(messages[0]!.reactions, [supportReaction])
    assert.equal(getCustomerReactionEmoji(messages[0]), null)
  })

  it('forbids reaction requests on external channels and unsent/failed messages while displaying external reactions read-only', async () => {
    const whatsappMsg = makeMessage({
      id: 'srv_wa_react_1',
      channel: 'whatsapp',
      direction: 'outbound',
      senderRole: 'support',
      senderDisplayName: '365D4U Support',
      reactions: [
        { emoji: '\u2764', actorRole: 'support', reactedAt: '2026-12-26T09:00:00.000Z' },
      ],
      sequenceId: '30',
    })
    const instagramMsg = makeMessage({
      id: 'srv_ig_react_1',
      channel: 'instagram',
      reactions: [],
      sequenceId: '31',
    })
    const optimisticLocalMsg: ClientChatMessage = {
      ...makeMessage({
        id: 'local_tmp_1',
        channel: 'live_chat',
        sequenceId: '0',
        deliveryStatus: 'queued',
      }),
      clientMessageId: 'local_tmp_1',
      localStatus: 'sending',
    }
    const failedLiveMsg = makeMessage({
      id: 'srv_failed_1',
      channel: 'live_chat',
      deliveryStatus: 'failed',
      sequenceId: '32',
    })

    for (const ineligible of [whatsappMsg, instagramMsg, optimisticLocalMsg, failedLiveMsg]) {
      assert.equal(canReactToMessage(ineligible), false)
      assert.equal(computeReactionToggle(ineligible, '❤️'), null)
    }

    let messages: ClientChatMessage[] = [whatsappMsg, instagramMsg]
    let networkCalls = 0
    const res = await runOptimisticReactionToggle({
      getMessages: () => messages,
      setMessages: (updater) => {
        messages = updater(messages)
      },
      messageId: 'srv_wa_react_1',
      emoji: '👍',
      sendReaction: async () => {
        networkCalls += 1
        throw new Error('Must never be called for external channel')
      },
    })
    assert.equal(res.ok, false)
    assert.equal(res.reason, 'ineligible')
    assert.equal(networkCalls, 0)

    // External channel reactions still aggregate cleanly for read-only display
    assert.deepEqual(aggregateMessageReactions(whatsappMsg.reactions), [
      { emoji: '\u2764\uFE0F', count: 1, reactedByCustomer: false, reactedBySupport: true },
    ])
  })

  it('sends POST /v1/chat/messages/:id/reaction and syncs reactions from SSE message.upserted', async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = []
    const manager = new LiveChatTokenManager({
      fetchImpl: async (input, init) => {
        const url = String(input)
        if (url === '/account/api/chat-session') {
          return Response.json({
            enabled: true,
            token: 'tok_react_wire',
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            chat_api_base_url: 'https://chat.365d4u.com',
          })
        }
        calls.push({
          url,
          method: init?.method ?? 'GET',
          body: JSON.parse(String(init?.body ?? '{}')),
        })
        return Response.json({
          message: makeMessage({
            id: 'srv_wire_1',
            reactions: [
              { emoji: '\u2764\uFE0F', actorRole: 'customer', reactedAt: '2026-12-26T10:10:00.000Z' },
            ],
            sequenceId: '40',
          }),
        })
      },
    })

    const wireRes = await updateChatMessageReaction(manager, 'srv_wire_1', {
      action: 'add',
      emoji: '\u2764\uFE0F',
    })
    assert.deepEqual(calls, [
      {
        url: 'https://chat.365d4u.com/v1/chat/messages/srv_wire_1/reaction',
        method: 'POST',
        body: { action: 'add', emoji: '\u2764\uFE0F' },
      },
    ])
    assert.equal(wireRes.message.reactions.length, 1)
    assert.equal(wireRes.message.reactions[0]?.emoji, '\u2764\uFE0F')

    // SSE message.upserted updates reactions on existing message without duplicating
    const initialMsg = makeMessage({ id: 'srv_wire_1', sequenceId: '40', reactions: [] })
    const sseUpdated = applyStreamEvent(
      { messages: [initialMsg], unreadCount: 0, needsResync: false },
      {
        type: 'message.upserted',
        message: makeMessage({
          id: 'srv_wire_1',
          sequenceId: '40',
          reactions: [
            { emoji: '\u2764', actorRole: 'support', reactedAt: '2026-12-26T10:11:00.000Z' },
            { emoji: '\u2764\uFE0F', actorRole: 'customer', reactedAt: '2026-12-26T10:10:00.000Z' },
          ],
        }),
      },
      'all'
    )
    assert.equal(sseUpdated.messages.length, 1)
    assert.equal(sseUpdated.messages[0]?.reactions[0]?.emoji, '\u2764\uFE0F')
    assert.deepEqual(aggregateMessageReactions(sseUpdated.messages[0]?.reactions), [
      { emoji: '\u2764\uFE0F', count: 2, reactedByCustomer: true, reactedBySupport: true },
    ])
  })

  it('renders React button & interactive pills only for live_chat messages and read-only pills for external messages', () => {
    const liveChatSource = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/OmniLiveChat.tsx'),
      'utf8'
    )
    const { outputText } = ts.transpileModule(liveChatSource, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
      },
    })

    const liveMsg = makeMessage({
      id: 'msg_live_render',
      channel: 'live_chat',
      text: 'Custom ring photo',
      sequenceId: '50',
      reactions: [
        { emoji: '\u2764\uFE0F', actorRole: 'customer', reactedAt: '2026-12-26T10:00:00.000Z' },
        { emoji: '\u2764\uFE0F', actorRole: 'support', reactedAt: '2026-12-26T10:01:00.000Z' },
      ],
    })
    const whatsappMsg = makeMessage({
      id: 'msg_wa_render',
      channel: 'whatsapp',
      direction: 'outbound',
      senderRole: 'support',
      senderDisplayName: '365D4U Support',
      text: 'Sent via WhatsApp',
      sequenceId: '51',
      reactions: [
        { emoji: '👍', actorRole: 'support', reactedAt: '2026-12-26T10:02:00.000Z' },
      ],
    })

    const mocks: Record<string, unknown> = {
      react: React,
      'next/link': { default: ({ children }: { children: React.ReactNode }) => children },
      'next/navigation': { useRouter: () => ({}), usePathname: () => '/account/messages' },
      'lucide-react': new Proxy({}, { get: () => () => null }),
      '@/components/contact/ContactChannelsProvider': {
        useContactChannels: () => ({ surfaces: { quick: [] } }),
      },
      '@/components/layout/BrandLogo': { BRAND_LOGO_INTRINSIC_SIZE: { width: 12, height: 12 } },
      '@/components/live-chat/ChatEmojiPicker': { ChatEmojiPicker: () => null },
      '@/components/live-chat/ChatIcons': new Proxy({}, { get: () => () => null }),
      '@/components/live-chat/LiveChatMessageSkeleton': { LiveChatMessageSkeleton: () => null },
      '@/components/live-chat/LiveChatProvider': { useOptionalLiveChat: () => null },
      '@/lib/site-assets': { SITE_BRAND_ASSETS: { logoLight: '/logo.png' } },
      '@/lib/store-api': { subscribeSessionChanges: () => () => {} },
      '@/lib/live-chat': {
        CHAT_VIDEO_BOX_HEIGHT,
        CHAT_VIDEO_BOX_WIDTH,
        DEFAULT_EDIT_RECALL_CONFIG,
        DEFAULT_VIRTUAL_OVERSCAN,
        DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
        LIVE_CHAT_FILE_INPUT_ACCEPT,
        QUICK_REACTION_EMOJIS,
        aggregateMessageReactions,
        buildChatRowLayoutMetas,
        buildReplyToPreview,
        canEditChatMessage,
        canReactToMessage,
        canRecallChatMessage,
        clearChatMediaUrlCache,
        clearChatPlaybackUrlCache,
        computeChatImageBox,
        computeScrollTopForIndex,
        computeVirtualWindow,
        estimateChatRowHeight,
        extractCustomerMonogram,
        formatChannelFilterLabel,
        formatChannelHeaderTag,
        formatChatFileSize,
        formatDateDivider: () => 'Today',
        formatExternalChannelBadge,
        formatMessageTime: () => '10:00 AM',
        formatReplyChannelBadge,
        formatReplyPreviewText,
        formatReplySenderLabel,
        getCachedChatMediaUrl,
        getCachedChatPlaybackUrl,
        getCustomerReactionEmoji,
        getDateKey: () => '2026-12-26',
        invalidateCachedChatPlaybackUrl,
        lookupCachedProductContext: () => null,
        readCustomerIdentityFromChatToken,
        sanitizeLiveChatUrl,
        sanitizeProductContext,
        shouldGroupChatMessages,
      },
      '@/hooks/useOmniChat': {
        useOmniChat: () => ({
          availableChannels: ['live_chat', 'whatsapp'],
          channel: 'all',
          setChannel: () => {},
          messages: [liveMsg, whatsappMsg],
          pendingUploads: [],
          maxAttachments: 5,
          editRecall: DEFAULT_EDIT_RECALL_CONFIG,
          loading: false,
          loadingOlder: false,
          hasMore: false,
          unreadCount: 0,
          error: null,
          uploadError: null,
          reactionError: null,
          connectionState: 'live',
          toggleReaction: async () => true,
          clearReactionError: () => {},
          editMessage: async () => ({ ok: true }),
          recallMessage: async () => ({ ok: true }),
          resolveMediaUrl: async () => '',
          resolveVideoPlaybackUrl: async () => ({ url: '', mimeType: 'video/mp4' }),
          retryPendingUpload: async () => {},
          markVisibleRead: async () => {},
        }),
      },
    }

    const exportsObj = {} as { OmniLiveChat: React.FC<{ variant: string; enabled: boolean }> }
    new Function('require', 'exports', 'React', outputText)(
      (name: string) => mocks[name] ?? {},
      exportsObj,
      React
    )

    const html = renderToStaticMarkup(
      React.createElement(exportsObj.OmniLiveChat, { variant: 'drawer', enabled: true })
    )

    // Composer emoji picker trigger button present
    assert.match(html, /data-testid="live-chat-emoji-btn"/)

    // Split rendered message blocks by data-message-id
    const liveIdx = html.indexOf('data-message-id="msg_live_render"')
    const waIdx = html.indexOf('data-message-id="msg_wa_render"')
    assert.ok(liveIdx > 0 && waIdx > liveIdx)
    const liveHtml = html.slice(liveIdx, waIdx)
    const waHtml = html.slice(waIdx)

    // At rest (no hover/active message): ZERO hidden floating action buttons in DOM!
    assert.doesNotMatch(html, /data-testid="live-chat-message-actions"/)
    assert.doesNotMatch(html, /data-testid="live-chat-react-btn"/)
    assert.doesNotMatch(html, /data-testid="live-chat-quick-reaction-/)
    assert.doesNotMatch(html, /data-testid="live-chat-reply-btn"/)

    // Reaction pills render inside pure-white outer isolation shell: interactive <button> on live_chat, read-only <span> on whatsapp
    assert.match(liveHtml, /data-testid="live-chat-reaction-pill-shell"/)
    assert.match(liveHtml, /<button[^>]*data-testid="live-chat-reaction-pill"[^>]*data-mine="true"/)
    assert.match(liveHtml, />2<\/span>/)
    assert.match(waHtml, /data-testid="live-chat-reaction-pill-shell"/)
    assert.match(waHtml, /<span[^>]*data-testid="live-chat-reaction-pill"[^>]*data-readonly="true"/)
    assert.doesNotMatch(waHtml, /<button[^>]*data-testid="live-chat-reaction-pill"/)

    // When activeActionMessageId activates a single message, ONLY that message mounts the floating capsule:
    const renderWithActive = (activeId: string) => {
      const patched = liveChatSource.replace(
        'const [activeActionMessageId, setActiveActionMessageId] = useState<string | null>(null)',
        `const [activeActionMessageId, setActiveActionMessageId] = useState<string | null>('${activeId}')`
      )
      const compiled = ts.transpileModule(patched, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.React,
        },
      })
      const exp = {} as { OmniLiveChat: React.FC<{ variant: string; enabled: boolean }> }
      new Function('require', 'exports', 'React', compiled.outputText)(
        (name: string) => mocks[name] ?? {},
        exp,
        React
      )
      return renderToStaticMarkup(
        React.createElement(exp.OmniLiveChat, { variant: 'drawer', enabled: true })
      )
    }

    // Active live_chat message: mounts React + quick reactions + Reply ONLY on msg_live_render
    const activeLiveFull = renderWithActive('msg_live_render')
    const activeLiveSplit = activeLiveFull.indexOf('data-message-id="msg_wa_render"')
    const activeLiveSection = activeLiveFull.slice(
      activeLiveFull.indexOf('data-message-id="msg_live_render"'),
      activeLiveSplit
    )
    const inactiveWaSection = activeLiveFull.slice(activeLiveSplit)
    assert.match(activeLiveSection, /data-testid="live-chat-react-btn"/)
    assert.match(activeLiveSection, /data-testid="live-chat-quick-reaction-/)
    assert.match(activeLiveSection, /data-testid="live-chat-reply-btn"/)
    assert.doesNotMatch(inactiveWaSection, /data-testid="live-chat-message-actions"/)

    // Active whatsapp message: mounts Reply-only (NO React button or quick reactions) ONLY on msg_wa_render
    const activeWaFull = renderWithActive('msg_wa_render')
    const activeWaIdx = activeWaFull.indexOf('data-message-id="msg_wa_render"')
    const inactiveLiveSection = activeWaFull.slice(
      activeWaFull.indexOf('data-message-id="msg_live_render"'),
      activeWaIdx
    )
    const activeWaSection = activeWaFull.slice(activeWaIdx)
    assert.doesNotMatch(inactiveLiveSection, /data-testid="live-chat-message-actions"/)
    assert.doesNotMatch(activeWaSection, /data-testid="live-chat-react-btn"/)
    assert.doesNotMatch(activeWaSection, /data-testid="live-chat-quick-reaction-/)
    assert.match(activeWaSection, /data-testid="live-chat-reply-btn"/)
  })
})

describe('Item 791 Live Chat: Haute Atelier UI, 1.5px Vector Icon Suite & Message Grouping', () => {
  it('groups consecutive messages from the same sender and channel within 5 minutes and splits otherwise', () => {
    const base = makeMessage({
      id: 'g1',
      senderRole: 'support',
      channel: 'instagram',
      occurredAt: '2026-12-26T15:15:00.000Z',
    })
    assert.equal(
      shouldGroupChatMessages(base, makeMessage({
        ...base,
        id: 'g2',
        occurredAt: '2026-12-26T15:19:59.000Z',
      })),
      true
    )
    assert.equal(
      shouldGroupChatMessages(base, makeMessage({
        ...base,
        id: 'g3',
        occurredAt: '2026-12-26T15:20:01.000Z',
      })),
      false
    )
    assert.equal(
      shouldGroupChatMessages(base, makeMessage({
        ...base,
        id: 'g4',
        senderRole: 'customer',
        occurredAt: '2026-12-26T15:16:00.000Z',
      })),
      false
    )
    assert.equal(
      shouldGroupChatMessages(base, makeMessage({
        ...base,
        id: 'g5',
        channel: 'live_chat',
        occurredAt: '2026-12-26T15:16:00.000Z',
      })),
      false
    )
    assert.equal(formatChannelHeaderTag('live_chat'), null)
    assert.equal(formatChannelHeaderTag('instagram'), 'Instagram')
  })

  it('uses custom 1.5px SVG icons in ChatIcons.tsx with zero lucide dependency in OmniLiveChat and Haute Atelier layout', () => {
    const iconsSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/ChatIcons.tsx'),
      'utf8'
    )
    assert.ok(iconsSrc.includes("viewBox: '0 0 20 20'"))
    assert.ok(iconsSrc.includes('strokeWidth = 1.5'))
    assert.ok(iconsSrc.includes('strokeWidth = 1.75'))
    for (const exportName of [
      'PhotoIcon',
      'SpinnerIcon',
      'EmojiIcon',
      'SendArrowIcon',
      'MoreHorizontalIcon',
      'ExpandIcon',
      'CloseIcon',
      'ChevronDownIcon',
      'ReplyIcon',
      'ReactSmilePlusIcon',
      'CheckIcon',
      'StatusSendingIcon',
      'StatusSentIcon',
      'StatusDeliveredIcon',
      'StatusFailedIcon',
      'UserAvatarIcon',
    ]) {
      assert.ok(
        iconsSrc.includes(`export function ${exportName}`),
        `ChatIcons.tsx must export ${exportName}`
      )
    }

    const omniSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/OmniLiveChat.tsx'),
      'utf8'
    )
    assert.equal(
      omniSrc.includes("from 'lucide-react'"),
      false,
      'OmniLiveChat should use unified ChatIcons instead of lucide-react'
    )
    assert.ok(omniSrc.includes('data-testid="live-chat-composer-box"'))
    assert.ok(omniSrc.includes('data-testid="live-chat-channel-filter-trigger"'))
    assert.ok(omniSrc.includes('365D4U Support'))
    assert.equal(/concierge/i.test(omniSrc), false, 'OmniLiveChat must use 365D4U Support instead of Concierge')
    assert.ok(omniSrc.includes('Private Client Messaging'))
    assert.ok(omniSrc.includes('Unified history across all channels'))

    const pickerSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/ChatEmojiPicker.tsx'),
      'utf8'
    )
    for (const label of ['POPULAR', 'JEWELRY', 'HANDS', 'STATUS']) {
      assert.ok(pickerSrc.includes(`'${label}'`), `ChatEmojiPicker must include tab ${label}`)
    }
  })

  it('supports mobile full-viewport in-place Live Chat drawer with body scroll lock, active TabBar state, and strict payment/full-screen guards', () => {
    // Active tab highlights Message when the Live Chat drawer is open on any storefront/PDP route
    assert.equal(getActiveMobileTabId('/', { liveChatOpen: true }), 'message')
    assert.equal(getActiveMobileTabId('/product/cuban-chain', { liveChatOpen: true }), 'message')
    assert.equal(getActiveMobileTabId('/shop', { liveChatOpen: false }), null)

    // LiveChatDesktopDrawer renders on mobile (< md) as full-viewport opaque drawer + desktop floating drawer
    const drawerSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/LiveChatDesktopDrawer.tsx'),
      'utf8'
    )
    assert.equal(drawerSrc.includes('hidden md:flex'), false, 'Drawer must not hide on mobile')
    assert.ok(drawerSrc.includes('fixed inset-0'))
    assert.ok(drawerSrc.includes('h-[100dvh]'))
    assert.ok(drawerSrc.includes('bg-white'))
    assert.ok(drawerSrc.includes("document.body.style.overflow = 'hidden'"))
    assert.ok(drawerSrc.includes('document.body.style.overflow = prevOverflow'))
    assert.equal(/backdrop-blur|backdrop-filter/i.test(drawerSrc), false)
    assert.equal(/concierge/i.test(drawerSrc), false, 'LiveChatDesktopDrawer must use 365D4U Support instead of Concierge')

    // LiveChatProvider opens drawer in-place on both desktop & mobile without redirecting mobile away,
    // while strictly blocking payment routes and preventing duplicate drawers on /account/messages
    const providerSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/LiveChatProvider.tsx'),
      'utf8'
    )
    assert.equal(
      providerSrc.includes('isMobile || onFullScreenMessagesRoute'),
      false,
      'LiveChatProvider.openLiveChat must open drawer in-place on mobile instead of redirecting'
    )
    assert.ok(providerSrc.includes('isLiveChatPaymentRoute(pathname, liveBrowserPath)'))
    assert.ok(providerSrc.includes('availabilityRef.current !== \'enabled\''))
    assert.ok(providerSrc.includes('!onPaymentRoute && !onFullScreenMessagesRoute'))

    // MobileBottomTabBar opens drawer in-place when logged-in & enabled, falls back to /account/chat-history when disabled,
    // preserves guest contact/sign-in sheet, and does not stack drawer on /account/messages
    const tabBarSrc = readFileSync(
      path.join(WEB_SRC, 'components/layout/MobileBottomTabBar.tsx'),
      'utf8'
    )
    assert.ok(tabBarSrc.includes('liveChat.openLiveChat(null)'))
    assert.ok(tabBarSrc.includes('liveChatOpen: liveChatDrawerOpen'))
    assert.ok(tabBarSrc.includes("liveChat.availability === 'disabled'"))
    assert.ok(tabBarSrc.includes('MOBILE_TABBAR_MESSAGE_HREF'))
    assert.ok(tabBarSrc.includes('MobileMessageGuestSheet'))
  })

  it('locks deterministic chat image container dimensions (0px layout shift), caches private media URLs safely, and floats Other ways to reach us outside message flow', () => {
    // Missing or invalid dimensions lock a deterministic 4:3 (216x162) fixed box
    for (const [w, h] of [
      [undefined, undefined],
      [null, null],
      [0, 100],
      [100, -5],
      [Number.NaN, 200],
    ] as const) {
      assert.deepEqual(computeChatImageBox(w, h), {
        width: CHAT_IMAGE_DEFAULT_WIDTH,
        height: CHAT_IMAGE_DEFAULT_HEIGHT,
      })
    }

    // Valid dimensions preserve aspect ratio within [120..224] x [96..240]
    assert.deepEqual(computeChatImageBox(1600, 1200), { width: 224, height: 168 })
    assert.deepEqual(computeChatImageBox(1000, 2000), { width: 120, height: 240 })
    assert.deepEqual(computeChatImageBox(1000, 1000), { width: 224, height: 224 })
    assert.deepEqual(computeChatImageBox(160, 120), { width: 160, height: 120 })

    // Extreme aspect ratios clamp strictly inside min/max bounds (never collapse or overflow)
    const ultraWide = computeChatImageBox(4000, 400)
    assert.equal(ultraWide.width, CHAT_IMAGE_MAX_WIDTH)
    assert.equal(ultraWide.height, CHAT_IMAGE_MIN_HEIGHT)

    const ultraTall = computeChatImageBox(400, 4000)
    assert.equal(ultraTall.width, CHAT_IMAGE_MIN_WIDTH)
    assert.equal(ultraTall.height, CHAT_IMAGE_MAX_HEIGHT)

    // Module-level private media URL cache persists across re-renders and clears cleanly on session reset
    clearChatMediaUrlCache()
    assert.equal(getCachedChatMediaUrl('up_img_1'), null)
    setCachedChatMediaUrl('up_img_1', 'blob:https://www.365d4u.com/img-1')
    assert.equal(getCachedChatMediaUrl('up_img_1'), 'blob:https://www.365d4u.com/img-1')
    clearChatMediaUrlCache()
    assert.equal(getCachedChatMediaUrl('up_img_1'), null)

    // Source guards in OmniLiveChat.tsx:
    // 1) PrivateChatMediaItem locks exact inline pixel box (width & height) for loading/ready/failed/unavailable states
    // 2) QuickChannelsPopover ("Other ways to reach us") renders as an absolute floating popover anchored to header,
    //    never inserted in-flow above the transcript scroller, and dismisses on outside click + Escape
    const omniSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/OmniLiveChat.tsx'),
      'utf8'
    )
    assert.ok(omniSrc.includes('computeChatImageBox('))
    assert.ok(omniSrc.includes('width: `${box.width}px`'))
    assert.ok(omniSrc.includes('height: `${box.height}px`'))
    assert.ok(
      omniSrc.includes(
        'className="absolute right-3 top-full z-30 mt-1.5 w-[296px] max-w-[calc(100%-24px)] rounded-[14px] border border-[#dfd9cf] bg-white p-3 shadow-[0_14px_34px_rgba(11,11,11,0.12)]"'
      ),
      'Other ways to reach us must be an absolute floating solid white popover'
    )
    assert.ok(omniSrc.includes('externalChannelsPopoverRef.current?.contains(target)'))
    assert.ok(omniSrc.includes('if (showExternalChannels) {'))
    assert.equal(/backdrop-blur|backdrop-filter/i.test(omniSrc), false)
  })

  it('Option B delivery status: renders 4 custom 1.5px micro-icons outside bottom-left of customer bubbles only, removes standalone status text row, and keeps failed Retry clickable', () => {
    const iconsSource = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/ChatIcons.tsx'),
      'utf8'
    )
    const iconsTranspiled = ts.transpileModule(iconsSource, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
      },
    })
    const chatIconsExports: Record<string, unknown> = {}
    new Function('require', 'exports', 'React', iconsTranspiled.outputText)(
      (name: string) => (name === 'react' ? React : {}),
      chatIconsExports,
      React
    )

    const liveChatSource = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/OmniLiveChat.tsx'),
      'utf8'
    )
    const { outputText } = ts.transpileModule(liveChatSource, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
      },
    })

    const sendingMsg: ClientChatMessage = {
      ...makeMessage({
        id: 'msg_optb_sending',
        text: 'Sending now',
        deliveryStatus: 'queued',
        sequenceId: '0',
      }),
      clientMessageId: 'cli_sending_1',
      localStatus: 'sending',
    }
    const sentMsg = makeMessage({
      id: 'msg_optb_sent',
      text: 'Reached site',
      deliveryStatus: 'sent',
      sequenceId: '61',
    })
    const deliveredMsg = makeMessage({
      id: 'msg_optb_delivered',
      text: 'Reached support with reactions',
      deliveryStatus: 'delivered',
      sequenceId: '62',
      reactions: [
        { emoji: '\u2764\uFE0F', actorRole: 'support', reactedAt: '2026-12-26T10:01:00.000Z' },
      ],
    })
    const failedMsg: ClientChatMessage = {
      ...makeMessage({
        id: 'msg_optb_failed',
        text: 'Offline message',
        deliveryStatus: 'failed',
        sequenceId: '0',
      }),
      clientMessageId: 'cli_failed_1',
      localStatus: 'failed',
      localError: 'Message not sent',
    }
    const supportMsg = makeMessage({
      id: 'msg_optb_support',
      direction: 'outbound',
      senderRole: 'support',
      senderDisplayName: '365D4U Support',
      text: 'Support reply',
      deliveryStatus: 'delivered',
      sequenceId: '63',
    })

    const mocks: Record<string, unknown> = {
      react: React,
      'next/link': { default: ({ children }: { children: React.ReactNode }) => children },
      'next/navigation': { useRouter: () => ({}), usePathname: () => '/account/messages' },
      '@/components/contact/ContactChannelsProvider': {
        useContactChannels: () => ({ surfaces: { quick: [] } }),
      },
      '@/components/layout/BrandLogo': { BRAND_LOGO_INTRINSIC_SIZE: { width: 12, height: 12 } },
      '@/components/live-chat/ChatEmojiPicker': { ChatEmojiPicker: () => null },
      '@/components/live-chat/ChatIcons': chatIconsExports,
      '@/components/live-chat/LiveChatMessageSkeleton': { LiveChatMessageSkeleton: () => null },
      '@/components/live-chat/LiveChatProvider': { useOptionalLiveChat: () => null },
      '@/lib/site-assets': { SITE_BRAND_ASSETS: { logoLight: '/logo.png' } },
      '@/lib/store-api': { subscribeSessionChanges: () => () => {} },
      '@/lib/live-chat': {
        CHAT_VIDEO_BOX_HEIGHT,
        CHAT_VIDEO_BOX_WIDTH,
        DEFAULT_EDIT_RECALL_CONFIG,
        DEFAULT_VIRTUAL_OVERSCAN,
        DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
        LIVE_CHAT_FILE_INPUT_ACCEPT,
        QUICK_REACTION_EMOJIS,
        aggregateMessageReactions,
        buildChatRowLayoutMetas,
        buildReplyToPreview,
        canEditChatMessage,
        canReactToMessage,
        canRecallChatMessage,
        clearChatMediaUrlCache,
        clearChatPlaybackUrlCache,
        computeChatImageBox,
        computeScrollTopForIndex,
        computeVirtualWindow,
        estimateChatRowHeight,
        extractCustomerMonogram,
        formatChannelFilterLabel,
        formatChannelHeaderTag,
        formatChatFileSize,
        formatDateDivider: () => 'Today',
        formatExternalChannelBadge,
        formatMessageTime: () => '10:00 AM',
        formatReplyChannelBadge,
        formatReplyPreviewText,
        formatReplySenderLabel,
        getCachedChatMediaUrl,
        getCachedChatPlaybackUrl,
        getCustomerReactionEmoji,
        getDateKey: () => '2026-12-26',
        invalidateCachedChatPlaybackUrl,
        lookupCachedProductContext: () => null,
        readCustomerIdentityFromChatToken,
        sanitizeLiveChatUrl,
        sanitizeProductContext,
        shouldGroupChatMessages: () => false,
      },
      '@/hooks/useOmniChat': {
        useOmniChat: () => ({
          availableChannels: ['live_chat'],
          channel: 'all',
          setChannel: () => {},
          messages: [sendingMsg, sentMsg, deliveredMsg, failedMsg, supportMsg],
          pendingUploads: [],
          maxAttachments: 5,
          editRecall: DEFAULT_EDIT_RECALL_CONFIG,
          loading: false,
          loadingOlder: false,
          hasMore: false,
          unreadCount: 0,
          error: null,
          uploadError: null,
          reactionError: null,
          connectionState: 'live',
          toggleReaction: async () => true,
          clearReactionError: () => {},
          editMessage: async () => ({ ok: true }),
          recallMessage: async () => ({ ok: true }),
          resolveMediaUrl: async () => '',
          resolveVideoPlaybackUrl: async () => ({ url: '', mimeType: 'video/mp4' }),
          retryPendingUpload: async () => {},
          markVisibleRead: async () => {},
          retryMessage: async () => true,
        }),
      },
    }

    const exportsObj = {} as { OmniLiveChat: React.FC<{ variant: string; enabled: boolean }> }
    new Function('require', 'exports', 'React', outputText)(
      (name: string) => mocks[name] ?? {},
      exportsObj,
      React
    )

    const html = renderToStaticMarkup(
      React.createElement(exportsObj.OmniLiveChat, { variant: 'drawer', enabled: true })
    )

    // No standalone plain-text delivery status lines below bubbles
    assert.doesNotMatch(html, />Delivered<\/span>/)
    assert.doesNotMatch(html, />Sent<\/span>/)
    assert.doesNotMatch(html, />Sending…<\/span>/)

    const sliceFor = (id: string, nextId?: string) => {
      const start = html.indexOf(`data-message-id="${id}"`)
      assert.ok(start > 0, `Expected message ${id} in rendered HTML`)
      const end = nextId ? html.indexOf(`data-message-id="${nextId}"`) : html.length
      assert.ok(end > start)
      return html.slice(start, end)
    }

    // 1. Sending: warm gray rotating arc with motion-reduce guard + Sending… label
    const sendingHtml = sliceFor('msg_optb_sending', 'msg_optb_sent')
    assert.match(sendingHtml, /data-testid="live-chat-delivery-status"[^>]*data-status="sending"/)
    assert.match(sendingHtml, /title="Sending…"/)
    assert.match(sendingHtml, /aria-label="Sending…"/)
    assert.match(sendingHtml, /text-\[#9a9389\]/)
    assert.match(sendingHtml, /motion-reduce:animate-none/)
    assert.ok(sendingHtml.indexOf('live-chat-delivery-status') < sendingHtml.indexOf('Sending now'))

    // 2. Sent: warm gray 1.5px single checkmark + Sent & time
    const sentHtml = sliceFor('msg_optb_sent', 'msg_optb_delivered')
    assert.match(sentHtml, /data-testid="live-chat-delivery-status"[^>]*data-status="sent"/)
    assert.match(sentHtml, /title="Sent · 10:00 AM"/)
    assert.match(sentHtml, /aria-label="Sent · 10:00 AM"/)
    assert.match(sentHtml, /text-\[#9a9389\]/)
    assert.ok(sentHtml.indexOf('live-chat-delivery-status') < sentHtml.indexOf('Reached site'))

    // 3. Delivered: champagne gold (#9c7b43) 1.5px double checkmark + Delivered & time, anchored before bubble & reaction pills
    const deliveredHtml = sliceFor('msg_optb_delivered', 'msg_optb_failed')
    assert.match(deliveredHtml, /data-testid="live-chat-delivery-status"[^>]*data-status="delivered"/)
    assert.match(deliveredHtml, /title="Delivered · 10:00 AM"/)
    assert.match(deliveredHtml, /aria-label="Delivered · 10:00 AM"/)
    assert.match(deliveredHtml, /text-\[#9c7b43\]/)
    assert.ok(
      deliveredHtml.indexOf('live-chat-delivery-status') <
        deliveredHtml.indexOf('Reached support with reactions')
    )
    assert.ok(
      deliveredHtml.indexOf('live-chat-delivery-status') <
        deliveredHtml.indexOf('live-chat-reaction-pills')
    )

    // 4. Failed: compact warm crimson Retry pill outside bottom-left of bubble with Retry text + onRetry handler
    const failedHtml = sliceFor('msg_optb_failed', 'msg_optb_support')
    assert.match(failedHtml, /<button[^>]*data-testid="live-chat-retry-btn"[^>]*data-delivery-status="failed"/)
    assert.match(failedHtml, /text-\[#b42318\]/)
    assert.match(failedHtml, /bg-\[#fff5f4\]/)
    assert.match(failedHtml, /border-\[#efc8c4\]/)
    assert.match(failedHtml, />Retry<\/span>/)
    assert.ok(failedHtml.indexOf('live-chat-retry-btn') < failedHtml.indexOf('Offline message'))

    // 5. Support message: never renders delivery status icon or retry button
    const supportHtml = sliceFor('msg_optb_support')
    assert.doesNotMatch(supportHtml, /data-testid="live-chat-delivery-status"/)
    assert.doesNotMatch(supportHtml, /data-testid="live-chat-retry-btn"/)
  })

  it('Haute Atelier loading skeleton & 28px bubble avatars: renders aligned skeleton with circular avatars, brand logo on support bubbles, monogram on customer bubbles, and spacers on grouped follow-ups', () => {
    // Monogram extraction & JWT claim decoding (zero network requests)
    assert.equal(extractCustomerMonogram({ displayName: 'Demo Phase4' }), 'DP')
    assert.equal(extractCustomerMonogram({ displayName: 'Wilson' }), 'W')
    assert.equal(extractCustomerMonogram({ displayName: 'You', email: 'alex@example.com' }), 'A')
    assert.equal(extractCustomerMonogram({ displayName: 'vip@365d4u.com' }), 'V')
    assert.equal(extractCustomerMonogram({ displayName: 'You', email: null }), null)

    const fakePayload = Buffer.from(
      JSON.stringify({
        display_name: 'Demo Phase4',
        verified_email: 'demo@365d4u.com',
      })
    ).toString('base64url')
    assert.deepEqual(readCustomerIdentityFromChatToken(`hdr.${fakePayload}.sig`), {
      displayName: 'Demo Phase4',
      email: 'demo@365d4u.com',
    })
    assert.deepEqual(readCustomerIdentityFromChatToken('not-a-jwt'), {})

    const compileModule = (relPath: string, reqMocks: Record<string, unknown>) => {
      const src = readFileSync(path.join(WEB_SRC, relPath), 'utf8')
      const { outputText } = ts.transpileModule(src, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.React,
        },
      })
      const exp: Record<string, unknown> = {}
      new Function('require', 'exports', 'React', outputText)(
        (name: string) => reqMocks[name] ?? {},
        exp,
        React
      )
      return exp
    }

    const chatIconsMod = compileModule('components/live-chat/ChatIcons.tsx', { react: React })
    const skeletonMod = compileModule('components/live-chat/LiveChatMessageSkeleton.tsx', {
      react: React,
    })

    let mockChatState = {
      availableChannels: ['live_chat', 'instagram'] as const,
      channel: 'all' as const,
      setChannel: () => {},
      messages: [] as ClientChatMessage[],
      pendingUploads: [],
      maxAttachments: 5,
      loading: true,
      loadingOlder: false,
      hasMore: false,
      unreadCount: 0,
      error: null,
      uploadError: null,
      reactionError: null,
      connectionState: 'live' as const,
      toggleReaction: async () => true,
      clearReactionError: () => {},
      resolveMediaUrl: async () => '',
      markReadToLatest: async () => {},
      retryMessage: async () => true,
    }

    const omniMod = compileModule('components/live-chat/OmniLiveChat.tsx', {
      react: React,
      'next/link': { default: ({ children }: { children: React.ReactNode }) => children },
      'next/navigation': { useRouter: () => ({}), usePathname: () => '/account/messages' },
      '@/components/contact/ContactChannelsProvider': {
        useContactChannels: () => ({ surfaces: { quick: [] } }),
      },
      '@/components/layout/BrandLogo': { BRAND_LOGO_INTRINSIC_SIZE: { width: 12, height: 12 } },
      '@/components/live-chat/ChatEmojiPicker': { ChatEmojiPicker: () => null },
      '@/components/live-chat/ChatIcons': chatIconsMod,
      '@/components/live-chat/LiveChatMessageSkeleton': skeletonMod,
      '@/components/live-chat/LiveChatProvider': { useOptionalLiveChat: () => null },
      '@/lib/site-assets': { SITE_BRAND_ASSETS: { logoLight: '/brand-logo-light.png' } },
      '@/lib/store-api': { subscribeSessionChanges: () => () => {} },
      '@/lib/live-chat': {
        CHAT_VIDEO_BOX_HEIGHT,
        CHAT_VIDEO_BOX_WIDTH,
        DEFAULT_EDIT_RECALL_CONFIG,
        DEFAULT_VIRTUAL_OVERSCAN,
        DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
        LIVE_CHAT_FILE_INPUT_ACCEPT,
        QUICK_REACTION_EMOJIS,
        aggregateMessageReactions,
        buildChatRowLayoutMetas,
        buildReplyToPreview,
        canEditChatMessage,
        canReactToMessage,
        canRecallChatMessage,
        clearChatMediaUrlCache,
        clearChatPlaybackUrlCache,
        computeChatImageBox,
        computeScrollTopForIndex,
        computeVirtualWindow,
        estimateChatRowHeight,
        extractCustomerMonogram,
        formatChannelFilterLabel,
        formatChannelHeaderTag,
        formatChatFileSize,
        formatDateDivider: () => 'Today',
        formatExternalChannelBadge,
        formatMessageTime: () => '10:00 AM',
        formatReplyChannelBadge,
        formatReplyPreviewText,
        formatReplySenderLabel,
        getCachedChatMediaUrl,
        getCachedChatPlaybackUrl,
        getCustomerReactionEmoji,
        getDateKey: () => '2026-12-26',
        invalidateCachedChatPlaybackUrl,
        lookupCachedProductContext: () => null,
        readCustomerIdentityFromChatToken,
        sanitizeLiveChatUrl,
        sanitizeProductContext,
        shouldGroupChatMessages,
      },
      '@/hooks/useOmniChat': {
        useOmniChat: () => ({
          ...mockChatState,
          editRecall: DEFAULT_EDIT_RECALL_CONFIG,
          editMessage: async () => ({ ok: true }),
          recallMessage: async () => ({ ok: true }),
          markVisibleRead: async () => {},
          resolveVideoPlaybackUrl: async () => ({ url: '', mimeType: 'video/mp4' }),
          retryPendingUpload: async () => {},
        }),
      },
    }) as {
      OmniLiveChat: React.FC<{
        variant: string
        enabled: boolean
        tokenManager?: { current?: { token?: string } | null }
      }>
    }

    // 1. Initial loading renders Haute Atelier dialogue skeleton with 28px circular avatar placeholders & sr-only status (zero visible spinner/text)
    const loadingHtml = renderToStaticMarkup(
      React.createElement(omniMod.OmniLiveChat, {
        variant: 'drawer',
        enabled: true,
        tokenManager: { current: { token: `hdr.${fakePayload}.sig` } },
      })
    )
    assert.match(loadingHtml, /data-testid="live-chat-loading-skeleton"/)
    assert.match(loadingHtml, /role="status"/)
    assert.match(loadingHtml, /aria-busy="true"/)
    assert.match(loadingHtml, /aria-label="Loading messages"/)
    assert.match(loadingHtml, /<span class="sr-only">Loading messages<\/span>/)
    assert.doesNotMatch(loadingHtml, /Loading messages…/)
    assert.match(loadingHtml, /data-testid="live-chat-skeleton-avatar"/)
    assert.match(loadingHtml, /data-testid="live-chat-skeleton-avatar-spacer"/)

    // 2. Loaded state swaps to real messages with grouped 28px avatars + spacers + older pagination skeleton
    mockChatState = {
      ...mockChatState,
      loading: false,
      hasMore: true,
      loadingOlder: true,
      messages: [
        makeMessage({
          id: 'av_sup_1',
          channel: 'instagram',
          direction: 'outbound',
          senderRole: 'support',
          senderDisplayName: 'Alice Staff PII',
          text: 'First support message',
          occurredAt: '2026-12-26T15:15:00.000Z',
          sequenceId: '70',
        }),
        makeMessage({
          id: 'av_sup_2',
          channel: 'instagram',
          direction: 'outbound',
          senderRole: 'support',
          senderDisplayName: 'Alice Staff PII',
          text: 'Second grouped support message',
          occurredAt: '2026-12-26T15:16:00.000Z',
          sequenceId: '71',
        }),
        makeMessage({
          id: 'av_cus_1',
          channel: 'live_chat',
          direction: 'inbound',
          senderRole: 'customer',
          senderDisplayName: 'Demo Phase4',
          text: 'First customer message',
          deliveryStatus: 'delivered',
          occurredAt: '2026-12-26T15:17:00.000Z',
          sequenceId: '72',
        }),
        makeMessage({
          id: 'av_cus_2',
          channel: 'live_chat',
          direction: 'inbound',
          senderRole: 'customer',
          senderDisplayName: 'Demo Phase4',
          text: 'Second grouped customer message',
          deliveryStatus: 'sent',
          occurredAt: '2026-12-26T15:18:00.000Z',
          sequenceId: '73',
        }),
      ],
    }

    const loadedHtml = renderToStaticMarkup(
      React.createElement(omniMod.OmniLiveChat, {
        variant: 'drawer',
        enabled: true,
        tokenManager: { current: { token: `hdr.${fakePayload}.sig` } },
      })
    )
    assert.doesNotMatch(loadedHtml, /data-testid="live-chat-loading-skeleton"/)
    assert.match(loadedHtml, /data-testid="live-chat-loading-older-skeleton"/)
    // Zero employee PII leaked
    assert.equal(loadedHtml.includes('Alice Staff PII'), false)

    const slice = (id: string, nextId?: string) => {
      const s = loadedHtml.indexOf(`data-message-id="${id}"`)
      const e = nextId ? loadedHtml.indexOf(`data-message-id="${nextId}"`) : loadedHtml.length
      assert.ok(s > 0 && e > s)
      return loadedHtml.slice(s, e)
    }

    // Support group: 1st shows 365D4U brand medallion, 2nd shows spacer only
    const sup1 = slice('av_sup_1', 'av_sup_2')
    assert.match(sup1, /data-testid="live-chat-support-avatar"/)
    assert.match(sup1, /src="\/brand-logo-light\.png"/)
    const sup2 = slice('av_sup_2', 'av_cus_1')
    assert.doesNotMatch(sup2, /data-testid="live-chat-support-avatar"/)
    assert.match(sup2, /data-testid="live-chat-avatar-spacer"/)

    // Customer group: 1st shows DP monogram medallion + champagne gold delivered check, 2nd shows spacer + sent check
    const cus1 = slice('av_cus_1', 'av_cus_2')
    assert.match(cus1, /data-testid="live-chat-customer-avatar"/)
    assert.match(cus1, />DP<\/span>/)
    assert.match(cus1, /data-status="delivered"/)
    const cus2 = slice('av_cus_2')
    assert.doesNotMatch(cus2, /data-testid="live-chat-customer-avatar"/)
    assert.match(cus2, /data-testid="live-chat-avatar-spacer"/)
    assert.match(cus2, /data-status="sent"/)
  })
})

describe('Item 816 Live Chat: Three-State Presence, Unread Title, Toast & Optional Notifications', () => {
  it('passes surface/visibility/client_platform on SSE stream, captures ready connection_id, reports visibility/surface without disconnecting SSE, and sends keepalive leaving=true on pagehide', async () => {
    const requests: Array<{
      url: string
      method: string
      keepalive?: boolean
      auth?: string | null
      body?: Record<string, unknown>
    }> = []

    const encoder = new TextEncoder()
    const manager = new LiveChatTokenManager({
      fetchImpl: async (input, init) => {
        const url = String(input)
        if (url === '/account/api/chat-session') {
          return Response.json({
            enabled: true,
            token: 'tok_presence_816',
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            chat_api_base_url: 'https://chat.365d4u.com',
          })
        }
        const headers = new Headers(init?.headers)
        if (url.includes('/v1/chat/stream')) {
          requests.push({
            url,
            method: init?.method ?? 'GET',
            auth: headers.get('authorization'),
          })
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  'event: ready\ndata: {"type":"ready","connection_id":"11111111-1111-4111-8111-111111111111"}\n\n'
                )
              )
              controller.enqueue(
                encoder.encode(
                  'id: 99\nevent: unread.updated\ndata: {"type":"unread.updated","unreadCount":1}\n\n'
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
        if (url.includes('/v1/chat/presence')) {
          const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          requests.push({
            url,
            method: init?.method ?? 'POST',
            keepalive: init?.keepalive,
            auth: headers.get('authorization'),
            body: parsedBody,
          })
          // Simulate silent 404 resilience on stale connection IDs
          if (parsedBody.connection_id === '22222222-2222-4222-8222-222222222222') {
            return new Response('not found', { status: 404 })
          }
          return Response.json({ ok: true })
        }
        return Response.json({ ok: true })
      },
    })

    const streamController = new AbortController()
    const receivedEvents: Array<{ type: string; connection_id?: string }> = []
    await consumeChatEventStream(manager, {
      surface: 'site',
      visibility: 'visible',
      clientPlatform: 'web',
      signal: streamController.signal,
      onEvent: (event) => {
        if (event.type === 'ready') {
          receivedEvents.push({ type: 'ready', connection_id: event.connection_id })
        } else {
          receivedEvents.push({ type: event.type })
        }
      },
    })

    // Stream query params carry surface, visibility, client_platform=web and Bearer header
    const streamReq = requests[0]
    assert.ok(streamReq)
    assert.equal(
      streamReq.url,
      'https://chat.365d4u.com/v1/chat/stream?surface=site&visibility=visible&client_platform=web'
    )
    assert.equal(streamReq.auth, 'Bearer tok_presence_816')
    assert.deepEqual(receivedEvents, [
      { type: 'ready', connection_id: '11111111-1111-4111-8111-111111111111' },
      { type: 'unread.updated' },
    ])

    // Presence reporter deduplicates identical state, reports visibilitychange & surface switches,
    // tolerates 404, and sends keepalive leaving=true immediately on pagehide/unmount
    const reporter = createPresenceReporter(manager, { debounceMs: 0 })
    reporter.setConnectionId('11111111-1111-4111-8111-111111111111', {
      surface: 'site',
      visibility: 'visible',
    })
    // Same state is deduplicated (zero extra POST)
    reporter.reportState('site', 'visible', { immediate: true })
    assert.equal(requests.length, 1)

    // Tab moves to background (away) -> POST /v1/chat/presence without closing SSE
    reporter.reportState('site', 'hidden', { immediate: true })
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(requests.length, 2)
    assert.deepEqual(requests[1]?.body, {
      connection_id: '11111111-1111-4111-8111-111111111111',
      visibility: 'hidden',
      surface: 'site',
      client_platform: 'web',
    })

    // Tab returns to foreground + switches to chat surface
    reporter.reportState('chat', 'visible', { immediate: true })
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(requests.length, 3)
    assert.deepEqual(requests[2]?.body, {
      connection_id: '11111111-1111-4111-8111-111111111111',
      visibility: 'visible',
      surface: 'chat',
      client_platform: 'web',
    })

    // pagehide / unmount sends keepalive=true leaving=true and clears connectionId
    reporter.reportLeaving('chat')
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(requests.length, 4)
    assert.equal(requests[3]?.keepalive, true)
    assert.equal(requests[3]?.auth, 'Bearer tok_presence_816')
    assert.deepEqual(requests[3]?.body, {
      connection_id: '11111111-1111-4111-8111-111111111111',
      visibility: 'hidden',
      surface: 'chat',
      client_platform: 'web',
      leaving: true,
    })

    // 404 expired connection is ignored silently without throwing
    const staleOk = await sendChatPresence(manager, {
      connection_id: '22222222-2222-4222-8222-222222222222',
      visibility: 'hidden',
      surface: 'site',
      client_platform: 'web',
    })
    assert.deepEqual(staleOk, { ok: false, status: 404 })
    reporter.dispose()

    // Source checks: visibilitychange NEVER disconnects SSE in LiveChatProvider or useOmniChat,
    // and both wire pagehide keepalive leaving + pageshow BFCache recovery
    const providerSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/LiveChatProvider.tsx'),
      'utf8'
    )
    const hookSrc = readFileSync(path.join(WEB_SRC, 'hooks/useOmniChat.ts'), 'utf8')
    assert.ok(providerSrc.includes("presence.reportState('site', nextVis)"))
    assert.ok(providerSrc.includes("presence.reportLeaving('site')"))
    assert.ok(providerSrc.includes("window.addEventListener('pagehide', onPageHide)"))
    assert.ok(providerSrc.includes("window.addEventListener('pageshow', onPageShow)"))
    assert.ok(hookSrc.includes("presence.reportState('chat', nextVis)"))
    assert.ok(hookSrc.includes("presence.reportLeaving('chat')"))
    assert.ok(hookSrc.includes("window.addEventListener('pagehide', handlePageHide)"))
    assert.ok(hookSrc.includes("window.addEventListener('pageshow', handlePageShow)"))
    assert.equal(
      hookSrc.includes("document.visibilityState === 'hidden') {\n        streamController?.abort()"),
      false,
      'useOmniChat must never abort SSE when moving to background'
    )
  })

  it('formats browser <title> unread prefix cleanly, prevents (1) (1) nesting across route updates, restores cleanly, and skips payment routes', () => {
    assert.equal(
      formatUnreadDocumentTitle('Custom Rings | 365D4U', 1),
      '(1) New message · Custom Rings | 365D4U'
    )
    assert.equal(
      formatUnreadDocumentTitle('Custom Rings | 365D4U', 3),
      '(3) New messages · Custom Rings | 365D4U'
    )
    assert.equal(
      formatUnreadDocumentTitle('(1) New message · Custom Rings | 365D4U', 2),
      '(2) New messages · Custom Rings | 365D4U'
    )
    assert.equal(
      stripUnreadTitlePrefix('(1) New message · (4) New messages · 365D4U'),
      '365D4U'
    )
    assert.equal(
      formatUnreadDocumentTitle('(2) New messages · Custom Rings | 365D4U', 0),
      'Custom Rings | 365D4U'
    )
    assert.equal(formatUnreadDocumentTitle('', 1), '(1) New message')

    // Source verification for MutationObserver route-title tracking & payment route guard
    const providerSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/LiveChatProvider.tsx'),
      'utf8'
    )
    assert.ok(providerSrc.includes('new MutationObserver('))
    assert.ok(providerSrc.includes('!onPaymentRoute &&'))
    assert.ok(providerSrc.includes('stripUnreadTitlePrefix('))
    assert.ok(providerSrc.includes('formatUnreadDocumentTitle('))
  })

  it('renders Haute Atelier solid white in-page Toast (zero backdrop-blur) with photo/attachment fallbacks, deduplicates live messages, never triggers on history load, and blocks payment routes', () => {
    const incomingText = makeMessage({
      id: 'toast_msg_1',
      direction: 'outbound',
      senderRole: 'support',
      senderDisplayName: 'Staff Secret Name',
      text: 'Your 18K cushion ring CAD is ready for review.',
    })
    const incomingPhoto = makeMessage({
      id: 'toast_msg_2',
      direction: 'outbound',
      senderRole: 'support',
      kind: 'media',
      text: null,
      attachments: [
        {
          uploadId: 'up_1',
          type: 'image',
          mimeType: 'image/jpeg',
          sizeBytes: 12000,
          mediaState: 'ready',
        },
      ],
    })
    const incomingFile = makeMessage({
      id: 'toast_msg_3',
      direction: 'outbound',
      senderRole: 'support',
      kind: 'media',
      text: '',
      attachments: [
        {
          uploadId: 'up_2',
          type: 'file',
          mimeType: 'application/pdf',
          sizeBytes: 24000,
          mediaState: 'ready',
        },
      ],
    })
    const customerOutbound = makeMessage({
      id: 'toast_cus_1',
      direction: 'inbound',
      senderRole: 'customer',
      text: 'Hi',
    })

    assert.equal(isIncomingSupportMessage(incomingText), true)
    assert.equal(isIncomingSupportMessage(customerOutbound), false)
    assert.equal(
      formatNotificationPreviewText(incomingText),
      'Your 18K cushion ring CAD is ready for review.'
    )
    assert.equal(formatNotificationPreviewText(incomingPhoto), 'Sent a photo')
    assert.equal(formatNotificationPreviewText(incomingFile), 'Sent an attachment')

    // Compile and render LiveChatToast
    const iconsSrc = readFileSync(path.join(WEB_SRC, 'components/live-chat/ChatIcons.tsx'), 'utf8')
    const iconsOut = ts.transpileModule(iconsSrc, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
      },
    })
    const iconsMod: Record<string, unknown> = {}
    new Function('require', 'exports', 'React', iconsOut.outputText)(
      (name: string) => (name === 'react' ? React : {}),
      iconsMod,
      React
    )

    const toastSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/LiveChatToast.tsx'),
      'utf8'
    )
    const toastOut = ts.transpileModule(toastSrc, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
      },
    })
    const toastMod = {} as {
      LiveChatToast: React.FC<{
        message: OmniChatMessage
        onOpen: () => void
        onDismiss: () => void
      }>
    }
    new Function('require', 'exports', 'React', toastOut.outputText)(
      (name: string) => {
        if (name === 'react') return React
        if (name === '@/components/live-chat/ChatIcons') return iconsMod
        if (name === '@/components/layout/BrandLogo') {
          return { BRAND_LOGO_INTRINSIC_SIZE: { width: 12, height: 12 } }
        }
        if (name === '@/lib/site-assets') {
          return { SITE_BRAND_ASSETS: { logoLight: '/logo-light.png' } }
        }
        if (name === '@/lib/live-chat') {
          return { formatNotificationPreviewText }
        }
        return {}
      },
      toastMod,
      React
    )

    const toastHtml = renderToStaticMarkup(
      React.createElement(toastMod.LiveChatToast, {
        message: incomingText,
        onOpen: () => {},
        onDismiss: () => {},
      })
    )
    assert.match(toastHtml, /data-testid="live-chat-toast"/)
    assert.match(toastHtml, /data-testid="live-chat-toast-body"/)
    assert.match(toastHtml, /data-testid="live-chat-toast-close"/)
    assert.match(toastHtml, /bg-white/)
    assert.match(toastHtml, /border-\[#e5dfd6\]/)
    assert.match(toastHtml, /365D4U Support/)
    assert.match(toastHtml, /Just now/)
    assert.match(toastHtml, /Your 18K cushion ring CAD is ready for review\./)
    assert.equal(toastHtml.includes('Staff Secret Name'), false, 'Toast must never leak staff PII')
    assert.equal(/backdrop-blur|backdrop-filter/i.test(toastHtml), false)

    const photoToastHtml = renderToStaticMarkup(
      React.createElement(toastMod.LiveChatToast, {
        message: incomingPhoto,
        onOpen: () => {},
        onDismiss: () => {},
      })
    )
    assert.match(photoToastHtml, /Sent a photo/)

    // Source guards: Toast blocked on payment routes & history loads seed deduper
    const providerSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/LiveChatProvider.tsx'),
      'utf8'
    )
    const hookSrc = readFileSync(path.join(WEB_SRC, 'hooks/useOmniChat.ts'), 'utf8')
    assert.ok(providerSrc.includes('if (onPaymentRouteRef.current) return'))
    assert.ok(providerSrc.includes('!onPaymentRoute &&'))
    assert.ok(providerSrc.includes('<LiveChatToast'))
    assert.ok(hookSrc.includes('onKnownMessagesLoadedRef.current?.('))
  })

  it('never auto-requests Notification permission, fires desktop notification only when hidden+granted+enabled, deduplicates by message.id, and renders notification toggles in OmniLiveChat popover', () => {
    // 1. Deduper suppresses seeded historical IDs and duplicate live IDs
    const deduper = createNotificationDeduper(50)
    deduper.seed(['hist_1', 'hist_2'])
    assert.equal(deduper.markAndCheckNew('hist_1'), false)
    assert.equal(deduper.markAndCheckNew('live_1'), true)
    assert.equal(deduper.markAndCheckNew('live_1'), false)

    // 2. LocalStorage preference round-trip (sound defaults to ON, desktop defaults to OFF)
    const store = new Map<string, string>()
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v)
      },
      removeItem: (k: string) => {
        store.delete(k)
      },
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as Storage
    assert.equal(readDesktopNotificationsEnabled(fakeStorage), false)
    assert.equal(readMessageSoundEnabled(fakeStorage), true)
    writeDesktopNotificationsEnabled(true, fakeStorage)
    writeMessageSoundEnabled(false, fakeStorage)
    assert.equal(readDesktopNotificationsEnabled(fakeStorage), true)
    assert.equal(readMessageSoundEnabled(fakeStorage), false)

    // 3. Desktop notification gating & zero automatic requestPermission
    let requestPermissionCalls = 0
    let focusCalls = 0
    let openChatCalls = 0
    const createdNotifications: Array<{
      title: string
      options?: { body?: string; tag?: string }
      instance: FakeNotification
    }> = []
    class FakeNotification {
      static permission: NotificationPermission = 'default'
      static requestPermission = async () => {
        requestPermissionCalls += 1
        return 'granted' as NotificationPermission
      }
      onclick: ((event: unknown) => void) | null = null
      closed = false
      close() {
        this.closed = true
      }
      constructor(title: string, options?: { body?: string; tag?: string }) {
        createdNotifications.push({ title, options, instance: this })
      }
    }

    const msg = makeMessage({
      id: 'desk_1',
      direction: 'outbound',
      senderRole: 'support',
      text: 'Hello from 365D4U Support',
    })

    // Permission 'default' -> NEVER calls requestPermission, returns false
    assert.equal(
      maybeShowDesktopChatNotification({
        message: msg,
        isDocumentHidden: true,
        preferenceEnabled: true,
        onOpenChat: () => {
          openChatCalls += 1
        },
        NotificationImpl: FakeNotification,
      }),
      false
    )
    assert.equal(requestPermissionCalls, 0)
    assert.equal(createdNotifications.length, 0)

    // Granted + foreground (isDocumentHidden=false) -> suppressed
    FakeNotification.permission = 'granted'
    assert.equal(
      maybeShowDesktopChatNotification({
        message: msg,
        isDocumentHidden: false,
        preferenceEnabled: true,
        onOpenChat: () => {
          openChatCalls += 1
        },
        NotificationImpl: FakeNotification,
      }),
      false
    )
    assert.equal(createdNotifications.length, 0)

    // Granted + hidden + preference off -> suppressed
    assert.equal(
      maybeShowDesktopChatNotification({
        message: msg,
        isDocumentHidden: true,
        preferenceEnabled: false,
        onOpenChat: () => {
          openChatCalls += 1
        },
        NotificationImpl: FakeNotification,
      }),
      false
    )
    assert.equal(createdNotifications.length, 0)

    // Granted + hidden + preference on -> fires cleanly with tag 'd4u-live-chat' and click focuses + opens chat
    assert.equal(
      maybeShowDesktopChatNotification({
        message: msg,
        isDocumentHidden: true,
        preferenceEnabled: true,
        onOpenChat: () => {
          openChatCalls += 1
        },
        focusWindow: () => {
          focusCalls += 1
        },
        NotificationImpl: FakeNotification,
      }),
      true
    )
    assert.equal(requestPermissionCalls, 0)
    assert.equal(createdNotifications.length, 1)
    assert.equal(createdNotifications[0]?.title, '365D4U Support')
    assert.equal(createdNotifications[0]?.options?.body, 'Hello from 365D4U Support')
    assert.equal(createdNotifications[0]?.options?.tag, 'd4u-live-chat')
    createdNotifications[0]?.instance.onclick?.({})
    assert.equal(focusCalls, 1)
    assert.equal(openChatCalls, 1)
    assert.equal(createdNotifications[0]?.instance.closed, true)

    // UI state helper
    assert.equal(getDesktopNotificationUiState(true, FakeNotification), 'on')
    assert.equal(getDesktopNotificationUiState(false, FakeNotification), 'off')
    FakeNotification.permission = 'denied'
    assert.equal(getDesktopNotificationUiState(true, FakeNotification), 'blocked')

    // Verify requestPermission only exists inside explicit user-triggered toggleDesktopNotifications
    const providerSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/LiveChatProvider.tsx'),
      'utf8'
    )
    const notifSrc = readFileSync(
      path.join(WEB_SRC, 'lib/live-chat/notifications.ts'),
      'utf8'
    )
    const notifCodeOnly = notifSrc
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
    assert.equal(
      notifCodeOnly.includes('requestPermission'),
      false,
      'notifications.ts must never invoke Notification.requestPermission()'
    )
    const reqMatches = providerSrc.match(/Notification\.requestPermission/g) ?? []
    assert.equal(reqMatches.length, 1, 'Only user-clicked toggleDesktopNotifications may call requestPermission')

    // Verify OmniLiveChat `...` popover includes both notification toggles
    const omniSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/OmniLiveChat.tsx'),
      'utf8'
    )
    assert.ok(omniSrc.includes('data-testid="live-chat-toggle-desktop-notif"'))
    assert.ok(omniSrc.includes('data-testid="live-chat-toggle-sound"'))
    assert.ok(omniSrc.includes('Desktop notifications'))
    assert.ok(omniSrc.includes('Message sound'))
  })
})

describe('Item 826 Live Chat: Bidirectional Video Playback & Direct R2 Video Upload', () => {
  it('requests bootstrap?video=1, presigns/completes via /media/*, fetches short-lived /media/:id/url without JWT in URL, and respects 30s cache lead', async () => {
    const requests: Array<{ url: string; method: string; auth: string | null; body?: unknown }> = []
    const expiresAt = new Date(Date.now() + 300_000).toISOString()

    const manager = new LiveChatTokenManager({
      fetchImpl: async (input, init) => {
        const url = String(input)
        if (url === '/account/api/chat-session') {
          return Response.json({
            enabled: true,
            token: 'tok_video_826',
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            chat_api_base_url: 'https://chat.365d4u.com',
          })
        }
        const headers = new Headers(init?.headers)
        requests.push({
          url,
          method: init?.method ?? 'GET',
          auth: headers.get('authorization'),
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        if (url.includes('/v1/chat/bootstrap')) {
          return Response.json({
            unreadCount: 0,
            channels: ['live_chat', 'instagram'],
            realtime: true,
            uploads: {
              mimeTypes: [
                'image/jpeg',
                'image/png',
                'image/webp',
                'image/gif',
                'video/mp4',
                'video/quicktime',
                'video/webm',
              ],
              maxBytes: 10 * 1024 * 1024,
              maxAttachments: 5,
              maxVideoBytes: 50 * 1024 * 1024,
              maxVideos: 1,
            },
          })
        }
        if (url.endsWith('/v1/chat/media/presign')) {
          return Response.json({
            uploadId: 'up_vid_1',
            putUrl: 'https://r2.example.com/signed-put?X-Amz-Signature=abc',
            headers: {
              'Content-Type': 'video/mp4',
              'If-None-Match': '*',
            },
          })
        }
        if (url.endsWith('/v1/chat/media/up_vid_1/complete')) {
          return Response.json({
            uploadId: 'up_vid_1',
            type: 'video',
            mimeType: 'video/mp4',
            sizeBytes: 12_500_000,
          })
        }
        if (url.endsWith('/v1/chat/media/up_vid_1/url')) {
          return Response.json({
            url: 'https://r2.example.com/private/up_vid_1.mp4?X-Amz-Signature=xyz',
            expires_at: expiresAt,
            mime_type: 'video/mp4',
            type: 'video',
          })
        }
        if (url.endsWith('/v1/chat/media/up_ext_vid_2/url')) {
          return Response.json({
            url: '/chat-api/v1/chat/media/up_ext_vid_2/play?ticket=hdr123.sig456',
            expires_at: expiresAt,
            mime_type: 'video/mp4',
            type: 'video',
          })
        }
        return Response.json({ ok: true })
      },
    })

    const boot = await fetchChatBootstrap(manager)
    assert.equal(requests[0]?.url, 'https://chat.365d4u.com/v1/chat/bootstrap?video=1&read_version=1&attribution=1')
    assert.equal(boot.uploads.maxVideoBytes, 50 * 1024 * 1024)
    assert.equal(boot.uploads.maxVideos, 1)
    assert.ok(boot.uploads.mimeTypes.includes('video/mp4'))
    assert.ok(boot.uploads.mimeTypes.includes('video/quicktime'))
    assert.ok(boot.uploads.mimeTypes.includes('video/webm'))

    const prepared = await prepareChatUpload(manager, {
      file_name: 'ring-video.mp4',
      mime_type: 'video/mp4',
      size_bytes: 12_500_000,
    })
    assert.equal(requests[1]?.url, 'https://chat.365d4u.com/v1/chat/media/presign')
    assert.equal(prepared.uploadId, 'up_vid_1')

    const completed = await completeChatUpload(manager, 'up_vid_1')
    assert.equal(requests[2]?.url, 'https://chat.365d4u.com/v1/chat/media/up_vid_1/complete')
    assert.deepEqual(requests[2]?.body, {})
    assert.equal(completed.type, 'video')

    // Customer R2 presigned playback URL
    const directRes = await fetchChatMediaPlaybackUrl(manager, 'up_vid_1')
    assert.equal(requests[3]?.url, 'https://chat.365d4u.com/v1/chat/media/up_vid_1/url')
    assert.equal(requests[3]?.auth, 'Bearer tok_video_826')
    assert.ok(directRes.url.startsWith('https://r2.example.com/private/up_vid_1.mp4'))
    assert.equal(directRes.url.includes('tok_video_826'), false)

    // Support / external channel signed ticket playback URL
    const externalRes = await fetchChatMediaPlaybackUrl(manager, 'up_ext_vid_2')
    assert.equal(
      externalRes.url,
      '/chat-api/v1/chat/media/up_ext_vid_2/play?ticket=hdr123.sig456'
    )
    assert.equal(externalRes.url.includes('tok_video_826'), false)

    // Short-lived playback URL memory cache reuses until 30s before expiry, then refreshes
    clearChatPlaybackUrlCache()
    const baseNow = 1_700_000_000_000
    setCachedChatPlaybackUrl('up_vid_1', {
      url: directRes.url,
      mimeType: 'video/mp4',
      expiresAtMs: baseNow + 300_000,
    })
    assert.equal(getCachedChatPlaybackUrl('up_vid_1', baseNow + 269_000)?.url, directRes.url)
    assert.equal(getCachedChatPlaybackUrl('up_vid_1', baseNow + 271_000), null)

    setCachedChatPlaybackUrl('up_vid_1', {
      url: directRes.url,
      mimeType: 'video/mp4',
      expiresAtMs: baseNow + 300_000,
    })
    invalidateCachedChatPlaybackUrl('up_vid_1')
    assert.equal(getCachedChatPlaybackUrl('up_vid_1', baseNow), null)
    clearChatPlaybackUrlCache()
  })

  it('validates video uploads (MP4/MOV/WebM, empty browser MIME fallback, 50 MiB limit, single video, no photo+video mixing) and keeps video summaries human-friendly', () => {
    assert.equal(
      LIVE_CHAT_FILE_INPUT_ACCEPT,
      'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm'
    )
    assert.equal(resolveChatUploadMime({ type: 'video/mp4', name: 'clip.mp4' }), 'video/mp4')
    assert.equal(resolveChatUploadMime({ type: '', name: 'IMG_001.MOV' }), 'video/quicktime')
    assert.equal(
      resolveChatUploadMime({ type: 'application/octet-stream', name: 'preview.webm' }),
      'video/webm'
    )
    assert.equal(resolveChatUploadMime({ type: 'video/x-msvideo', name: 'bad.avi' }), null)
    assert.equal(formatChatFileSize(12.4 * 1024 * 1024), '12.4 MB')
    assert.equal(formatChatFileSize(820 * 1024), '820 KB')

    const makeFile = (name: string, type: string, size: number) => ({ name, type, size })

    // Single valid video <= 50 MiB accepted
    const okVideo = validateChatUploadBatch({
      incomingFiles: [makeFile('custom-ring.mov', '', 18 * 1024 * 1024)],
      existingUploads: [],
    })
    assert.equal(okVideo.error, null)
    assert.equal(okVideo.accepted.length, 1)
    assert.equal(okVideo.accepted[0]?.mimeType, 'video/quicktime')
    assert.equal(okVideo.accepted[0]?.mediaType, 'video')

    // Over 50 MiB rejected cleanly
    const tooLarge = validateChatUploadBatch({
      incomingFiles: [makeFile('huge.mp4', 'video/mp4', 50 * 1024 * 1024 + 1)],
      existingUploads: [],
    })
    assert.equal(tooLarge.accepted.length, 0)
    assert.match(tooLarge.error ?? '', /50 MB/i)
    assert.equal(isCopyFreeOfTechnicalJargon(tooLarge.error ?? ''), true)

    // Multiple videos rejected cleanly
    const twoVideos = validateChatUploadBatch({
      incomingFiles: [
        makeFile('a.mp4', 'video/mp4', 1024),
        makeFile('b.mp4', 'video/mp4', 1024),
      ],
      existingUploads: [],
    })
    assert.equal(twoVideos.accepted.length, 0)
    assert.match(twoVideos.error ?? '', /one video/i)

    // Photo + video mixed in same batch or against existing upload rejected cleanly
    const mixedBatch = validateChatUploadBatch({
      incomingFiles: [
        makeFile('a.jpg', 'image/jpeg', 1024),
        makeFile('b.mp4', 'video/mp4', 1024),
      ],
      existingUploads: [],
    })
    assert.equal(mixedBatch.accepted.length, 0)
    assert.match(mixedBatch.error ?? '', /separate messages/i)

    const videoAfterPhoto = validateChatUploadBatch({
      incomingFiles: [makeFile('b.mp4', 'video/mp4', 1024)],
      existingUploads: [{ status: 'ready', mediaType: 'image' }],
    })
    assert.equal(videoAfterPhoto.accepted.length, 0)
    assert.match(videoAfterPhoto.error ?? '', /separate messages/i)

    // Notification Toast & Reply preview summaries for videos
    const videoMsg = makeMessage({
      id: 'srv_vid_1',
      direction: 'outbound',
      senderRole: 'support',
      kind: 'media',
      text: null,
      attachments: [
        {
          uploadId: 'up_vid_summary',
          type: 'video',
          mediaState: 'ready',
          mimeType: 'video/mp4',
          sizeBytes: 4_200_000,
        },
      ],
    })
    assert.equal(formatNotificationPreviewText(videoMsg), 'Sent a video')
    const replyPreview = buildReplyToPreview(videoMsg)!
    assert.deepEqual(formatReplyPreviewText(replyPreview, videoMsg), {
      text: 'Video',
      isDeleted: false,
    })

    // Source checks: useOmniChat strictly bypasses Canvas compression for videos and extends timeout to 240s
    const hookSrc = readFileSync(path.join(WEB_SRC, 'hooks/useOmniChat.ts'), 'utf8')
    assert.ok(hookSrc.includes("if (mediaType === 'image') {\n          const processed = await preprocessImageForDirectUpload(file)"))
    assert.ok(hookSrc.includes('VIDEO_UPLOAD_TIMEOUT_MS = 240_000'))
    assert.ok(hookSrc.includes("timeoutMs: mediaType === 'video' ? VIDEO_UPLOAD_TIMEOUT_MS : 60_000"))
  })

  it('renders native streaming <video> player, pending/unavailable states, decode fallback card, and composer video tray without dead Video attachment text', () => {
    const compileModule = (relPath: string, reqMocks: Record<string, unknown>) => {
      const src = readFileSync(path.join(WEB_SRC, relPath), 'utf8')
      const { outputText } = ts.transpileModule(src, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.React,
        },
      })
      const exp: Record<string, unknown> = {}
      new Function('require', 'exports', 'React', outputText)(
        (name: string) => reqMocks[name] ?? {},
        exp,
        React
      )
      return exp
    }

    const iconsMod = compileModule('components/live-chat/ChatIcons.tsx', { react: React })
    clearChatPlaybackUrlCache()
    setCachedChatPlaybackUrl('up_vid_ready', {
      url: '/chat-api/v1/chat/media/up_vid_ready/play?ticket=abc.def',
      mimeType: 'video/mp4',
      expiresAtMs: Date.now() + 300_000,
    })

    const readyVideoMsg = makeMessage({
      id: 'msg_vid_ready',
      direction: 'outbound',
      senderRole: 'support',
      senderDisplayName: '365D4U Support',
      kind: 'media',
      text: null,
      attachments: [
        {
          uploadId: 'up_vid_ready',
          type: 'video',
          mediaState: 'ready',
          mimeType: 'video/mp4',
          sizeBytes: 9_800_000,
        },
      ],
      sequenceId: '81',
    })
    const pendingVideoMsg = makeMessage({
      id: 'msg_vid_pending',
      direction: 'outbound',
      senderRole: 'support',
      kind: 'media',
      text: null,
      attachments: [
        {
          uploadId: 'up_vid_pending',
          type: 'video',
          mediaState: 'pending',
          mimeType: 'video/mp4',
        },
      ],
      sequenceId: '82',
    })
    const unavailableVideoMsg = makeMessage({
      id: 'msg_vid_unavail',
      direction: 'outbound',
      senderRole: 'support',
      kind: 'media',
      text: null,
      attachments: [
        {
          uploadId: 'up_vid_unavail',
          type: 'video',
          mediaState: 'unavailable',
          mimeType: 'video/mp4',
        },
      ],
      sequenceId: '83',
    })

    const omniMod = compileModule('components/live-chat/OmniLiveChat.tsx', {
      react: React,
      'next/link': { default: ({ children }: { children: React.ReactNode }) => children },
      'next/navigation': { useRouter: () => ({}), usePathname: () => '/account/messages' },
      '@/components/contact/ContactChannelsProvider': {
        useContactChannels: () => ({ surfaces: { quick: [] } }),
      },
      '@/components/layout/BrandLogo': { BRAND_LOGO_INTRINSIC_SIZE: { width: 12, height: 12 } },
      '@/components/live-chat/ChatEmojiPicker': { ChatEmojiPicker: () => null },
      '@/components/live-chat/ChatIcons': iconsMod,
      '@/components/live-chat/LiveChatMessageSkeleton': { LiveChatMessageSkeleton: () => null },
      '@/components/live-chat/LiveChatProvider': { useOptionalLiveChat: () => null },
      '@/lib/site-assets': { SITE_BRAND_ASSETS: { logoLight: '/logo.png' } },
      '@/lib/store-api': { subscribeSessionChanges: () => () => {} },
      '@/lib/live-chat': {
        CHAT_VIDEO_BOX_HEIGHT,
        CHAT_VIDEO_BOX_WIDTH,
        DEFAULT_EDIT_RECALL_CONFIG,
        DEFAULT_VIRTUAL_OVERSCAN,
        DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
        LIVE_CHAT_FILE_INPUT_ACCEPT,
        QUICK_REACTION_EMOJIS,
        aggregateMessageReactions,
        buildChatRowLayoutMetas,
        buildReplyToPreview,
        canEditChatMessage,
        canReactToMessage,
        canRecallChatMessage,
        clearChatMediaUrlCache,
        clearChatPlaybackUrlCache,
        computeChatImageBox,
        computeScrollTopForIndex,
        computeVirtualWindow,
        estimateChatRowHeight,
        extractCustomerMonogram,
        formatChannelFilterLabel,
        formatChannelHeaderTag,
        formatChatFileSize,
        formatDateDivider: () => 'Today',
        formatExternalChannelBadge,
        formatMessageTime: () => '10:00 AM',
        formatReplyChannelBadge,
        formatReplyPreviewText,
        formatReplySenderLabel,
        getCachedChatMediaUrl,
        getCachedChatPlaybackUrl,
        getCustomerReactionEmoji,
        getDateKey: () => '2026-12-26',
        invalidateCachedChatPlaybackUrl,
        lookupCachedProductContext: () => null,
        readCustomerIdentityFromChatToken,
        sanitizeLiveChatUrl,
        sanitizeProductContext,
        shouldGroupChatMessages: () => false,
      },
      '@/hooks/useOmniChat': {
        useOmniChat: () => ({
          availableChannels: ['live_chat'],
          channel: 'all',
          setChannel: () => {},
          messages: [readyVideoMsg, pendingVideoMsg, unavailableVideoMsg],
          pendingUploads: [
            {
              localId: 'pending_vid_1',
              fileName: 'emerald-ring-360.mov',
              mimeType: 'video/quicktime',
              mediaType: 'video',
              sizeBytes: Math.round(12.4 * 1024 * 1024),
              previewUrl: 'blob:https://www.365d4u.com/vid-preview-1',
              status: 'uploading',
              progress: 48,
            },
          ],
          maxAttachments: 5,
          editRecall: DEFAULT_EDIT_RECALL_CONFIG,
          loading: false,
          loadingOlder: false,
          hasMore: false,
          unreadCount: 0,
          error: null,
          uploadError: null,
          reactionError: null,
          connectionState: 'live',
          toggleReaction: async () => true,
          clearReactionError: () => {},
          editMessage: async () => ({ ok: true }),
          recallMessage: async () => ({ ok: true }),
          resolveMediaUrl: async () => '',
          resolveVideoPlaybackUrl: async () => ({
            url: '/chat-api/v1/chat/media/up_vid_ready/play?ticket=abc.def',
            mimeType: 'video/mp4',
          }),
          retryPendingUpload: async () => {},
          removePendingUpload: () => {},
          markVisibleRead: async () => {},
        }),
      },
    }) as { OmniLiveChat: React.FC<{ variant: string; enabled: boolean }> }

    const html = renderToStaticMarkup(
      React.createElement(omniMod.OmniLiveChat, { variant: 'drawer', enabled: true })
    )

    // Dead text "Video attachment" is completely eliminated
    assert.equal(html.includes('Video attachment'), false)

    // Ready video renders native <video controls playsInline preload="metadata"> with signed URL
    assert.match(html, /data-testid="live-chat-media-video"/)
    assert.match(
      html,
      /<video[^>]*src="\/chat-api\/v1\/chat\/media\/up_vid_ready\/play\?ticket=abc\.def"[^>]*controls=""[^>]*playsInline=""[^>]*preload="metadata"/
    )

    // Pending & unavailable video frames render cleanly with zero jargon
    assert.match(html, /data-testid="live-chat-video-pending"/)
    assert.match(html, /Preparing video…/)
    assert.match(html, /data-testid="live-chat-video-unavailable"/)
    assert.match(html, /Video unavailable/)

    // Composer supports photo + video selection & renders pending video card
    assert.match(html, /aria-label="Attach photo or video"/)
    assert.match(
      html,
      /accept="image\/jpeg,image\/png,image\/webp,image\/gif,video\/mp4,video\/quicktime,video\/webm"/
    )
    assert.match(html, /data-testid="live-chat-pending-video"/)
    assert.match(html, /emerald-ring-360\.mov/)
    assert.match(html, /12\.4 MB/)
    assert.match(html, /Uploading 48%/)

    // Source verification: video onError refreshes /url once before switching to Open video fallback card
    const omniSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/OmniLiveChat.tsx'),
      'utf8'
    )
    assert.ok(omniSrc.includes('invalidateCachedChatPlaybackUrl(attachment.uploadId)'))
    assert.ok(omniSrc.includes('void loadVideoUrl(true)'))
    assert.ok(omniSrc.includes('data-testid="live-chat-video-fallback"'))
    assert.ok(omniSrc.includes('data-testid="live-chat-video-download-link"'))
    assert.ok(omniSrc.includes('Open video'))
    assert.equal(/backdrop-blur|backdrop-filter/i.test(omniSrc), false)

    clearChatPlaybackUrlCache()
  })

  it('Track 2 video transcode lifecycle: keeps pending video off /url, force-refreshes cache/state on pending->ready even with unchanged mime/size, guards against ready->pending regression, and recovers on SSE reconnect', () => {
    // 1. findVideoTransitionsToReady detects same-uploadId pending -> ready even with identical mimeType & sizeBytes
    const pendingCustomerVideo = makeMessage({
      id: 'msg_t2_vid_1',
      channel: 'live_chat',
      direction: 'inbound',
      senderRole: 'customer',
      text: null,
      attachments: [
        {
          uploadId: 'up_t2_same_id',
          type: 'video',
          mediaState: 'pending',
          mimeType: 'video/mp4',
          sizeBytes: 2_400_000,
        },
      ],
      sequenceId: '200',
    })
    const readySameMetaVideo = makeMessage({
      ...pendingCustomerVideo,
      attachments: [
        {
          uploadId: 'up_t2_same_id',
          type: 'video',
          mediaState: 'ready',
          mimeType: 'video/mp4',
          sizeBytes: 2_400_000,
        },
      ],
    })
    const unavailableVideo = makeMessage({
      ...pendingCustomerVideo,
      attachments: [
        {
          uploadId: 'up_t2_same_id',
          type: 'video',
          mediaState: 'unavailable',
          mimeType: 'video/mp4',
          sizeBytes: 2_400_000,
        },
      ],
    })

    assert.deepEqual(
      findVideoTransitionsToReady([pendingCustomerVideo], [readySameMetaVideo]),
      ['up_t2_same_id']
    )
    assert.deepEqual(
      findVideoTransitionsToReady([readySameMetaVideo], [readySameMetaVideo]),
      []
    )
    assert.deepEqual(
      findVideoTransitionsToReady([pendingCustomerVideo], [unavailableVideo]),
      []
    )

    // 2. Optimistic customer video cleanly reconciles to server `pending` transcode state
    const optimisticCustomerVideo: ClientChatMessage = {
      ...makeMessage({
        id: 'local-t2-1',
        channel: 'live_chat',
        direction: 'inbound',
        senderRole: 'customer',
        text: null,
        attachments: [
          {
            uploadId: 'up_t2_same_id',
            type: 'video',
            mediaState: 'ready',
            mimeType: 'video/quicktime',
            sizeBytes: 2_400_000,
          },
        ],
        sequenceId: '0',
      }),
      clientMessageId: 'cli_t2_1',
      localStatus: 'sending',
      localPreviews: [
        { uploadId: 'up_t2_same_id', objectUrl: 'blob:https://www.365d4u.com/t2-raw' },
      ],
    }
    const reconciledPending = resolveOptimisticMessage(
      [optimisticCustomerVideo],
      'cli_t2_1',
      pendingCustomerVideo
    )
    assert.equal(reconciledPending.length, 1)
    assert.equal(reconciledPending[0]?.id, 'msg_t2_vid_1')
    assert.equal(reconciledPending[0]?.localStatus, undefined)
    assert.equal(reconciledPending[0]?.attachments[0]?.mediaState, 'pending')

    // 3. SSE message.upserted transitions server-confirmed pending -> ready
    let streamState = applyStreamEvent(
      { messages: reconciledPending, unreadCount: 0, needsResync: false },
      { type: 'message.upserted', message: readySameMetaVideo },
      'all'
    )
    assert.equal(streamState.messages[0]?.attachments[0]?.mediaState, 'ready')

    // 4. Monotonic anti-regression: late stale `pending` echo MUST NOT regress a confirmed `ready` attachment
    streamState = applyStreamEvent(
      streamState,
      { type: 'message.upserted', message: pendingCustomerVideo },
      'all'
    )
    assert.equal(streamState.messages[0]?.attachments[0]?.mediaState, 'ready')

    const mergedAfterStaleRefresh = mergeMessages(
      streamState.messages,
      [pendingCustomerVideo]
    )
    assert.equal(mergedAfterStaleRefresh[0]?.attachments[0]?.mediaState, 'ready')

    // 5. Recalled video message (`isDeleted: true`) strictly ignores late active echo
    const recalledState = applyStreamEvent(
      streamState,
      {
        type: 'message.deleted',
        id: 'msg_t2_vid_1',
        isDeleted: true,
        recalledAt: '2026-12-27T05:00:00.000Z',
      },
      'all'
    )
    const afterLateVideoEcho = applyStreamEvent(
      recalledState,
      { type: 'message.upserted', message: readySameMetaVideo },
      'all'
    )
    assert.equal(afterLateVideoEcho.messages[0]?.isDeleted, true)
    assert.equal(afterLateVideoEcho.messages[0]?.attachments.length, 0)

    // 6. Client playback URL cache force-clear on transition works reliably
    clearChatPlaybackUrlCache()
    setCachedChatPlaybackUrl('up_t2_same_id', {
      url: '/chat-api/v1/chat/media/up_t2_same_id/play?ticket=stale.1',
      mimeType: 'video/mp4',
      expiresAtMs: Date.now() + 300_000,
    })
    assert.ok(getCachedChatPlaybackUrl('up_t2_same_id'))
    invalidateCachedChatPlaybackUrl('up_t2_same_id')
    assert.equal(getCachedChatPlaybackUrl('up_t2_same_id'), null)

    // 7. Source contract verification across OmniLiveChat.tsx & useOmniChat.ts:
    // - Pending video never fetches /url
    // - pending -> ready resets decodeFailed, fetchFailed, refreshedOnErrorRef, clears cache, and calls loadVideoUrl(true)
    // - useOmniChat invalidates caches + revokes local previews on loadInitial / syncIncremental / SSE message.upserted
    // - SSE reconnect calls loadInitial(channelRef.current, true) and merges against prev (preserving monotonic guards)
    const omniSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/OmniLiveChat.tsx'),
      'utf8'
    )
    const hookSrc = readFileSync(
      path.join(WEB_SRC, 'hooks/useOmniChat.ts'),
      'utf8'
    )

    assert.ok(omniSrc.includes("prevState === 'pending'"))
    assert.ok(omniSrc.includes('refreshedOnErrorRef.current = false'))
    assert.ok(omniSrc.includes('setDecodeFailed(false)'))
    assert.ok(omniSrc.includes('setFetchFailed(false)'))
    assert.ok(omniSrc.includes('setVideoUrl(null)'))
    assert.ok(omniSrc.includes('void loadVideoUrl(true)'))
    assert.equal(/backdrop-blur|backdrop-filter/i.test(omniSrc), false)

    assert.ok(hookSrc.includes('findVideoTransitionsToReady(prevMessages, incoming)'))
    assert.ok(hookSrc.includes('invalidateTransitionedVideoCaches(prev, page.messages)'))
    assert.ok(hookSrc.includes('invalidateTransitionedVideoCaches(prev, [event.message])'))
    assert.ok(hookSrc.includes('const base = silent ? prev : prev.filter((m) => Boolean(m.localStatus))'))
    assert.ok(hookSrc.includes('void loadInitial(channelRef.current, true)'))
  })
})

describe('Item 839 Live Chat: True-Read Visibility Gate & Versioned Unread Sync', () => {
  it('enforces BigInt monotonic unread version rejection against stale snapshots and sends read_version=1 on bootstrap and stream', async () => {
    const tracker = createMonotonicUnreadTracker()
    // Initial versioned snapshot accepted
    assert.deepEqual(tracker.accept(2, '10'), { accepted: true, unreadCount: 2 })
    // Higher version clearing unread accepted
    assert.deepEqual(tracker.accept(0, '11'), { accepted: true, unreadCount: 0 })
    // Stale bootstrap/reconnect with lower version strictly rejected
    assert.deepEqual(tracker.accept(3, '10'), { accepted: false, unreadCount: 0 })
    assert.equal(tracker.getVersion(), '11')
    // Legacy unversioned update also rejected once a version has been established
    assert.deepEqual(tracker.accept(4, undefined), { accepted: false, unreadCount: 0 })
    // Huge 64-bit decimal version compared accurately via BigInt
    assert.deepEqual(tracker.accept(1, '900719925474099301'), {
      accepted: true,
      unreadCount: 1,
    })
    assert.deepEqual(tracker.accept(5, '900719925474099300'), {
      accepted: false,
      unreadCount: 1,
    })
    tracker.reset()
    assert.equal(tracker.getVersion(), null)
    assert.deepEqual(tracker.accept(2, '1'), { accepted: true, unreadCount: 2 })

    // Verify wire query params on bootstrap & stream + POST /v1/chat/read payload
    const urls: string[] = []
    const readBodies: Array<Record<string, unknown>> = []
    const encoder = new TextEncoder()
    const manager = new LiveChatTokenManager({
      fetchImpl: async (input, init) => {
        const url = String(input)
        if (url === '/account/api/chat-session') {
          return Response.json({
            enabled: true,
            token: 'tok_read_839',
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            chat_api_base_url: 'https://chat.365d4u.com',
          })
        }
        urls.push(url)
        if (url.includes('/v1/chat/bootstrap')) {
          return Response.json({
            unreadCount: 1,
            version: '42',
            channels: ['live_chat', 'whatsapp'],
            realtime: true,
            uploads: { mimeTypes: ['image/jpeg'], maxBytes: 10 * 1024 * 1024, maxAttachments: 5 },
          })
        }
        if (url.includes('/v1/chat/stream')) {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  'event: unread.updated\ndata: {"type":"unread.updated","unreadCount":0,"version":"43"}\n\n'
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
        if (url.endsWith('/v1/chat/read')) {
          readBodies.push(JSON.parse(String(init?.body ?? '{}')))
          return Response.json({
            lastReadSequenceId: '25',
            unreadCount: 0,
            version: '44',
          })
        }
        return Response.json({ ok: true })
      },
    })

    const boot = await fetchChatBootstrap(manager)
    assert.equal(boot.version, '42')
    assert.equal(urls[0], 'https://chat.365d4u.com/v1/chat/bootstrap?video=1&read_version=1&attribution=1')

    const seenStreamEvents: Array<{ type: string; version?: string }> = []
    const streamCtrl = new AbortController()
    await consumeChatEventStream(manager, {
      surface: 'chat',
      visibility: 'visible',
      clientPlatform: 'web',
      readVersion: true,
      signal: streamCtrl.signal,
      onEvent: (ev) => {
        if (ev.type === 'unread.updated') {
          seenStreamEvents.push({ type: ev.type, version: ev.version })
        }
      },
    })
    assert.ok(urls[1]?.includes('read_version=1'))
    assert.deepEqual(seenStreamEvents, [{ type: 'unread.updated', version: '43' }])

    const supportUuid = '33333333-3333-4333-8333-333333333333'
    const readRes = await markChatRead(manager, {
      lastReadSequenceId: '25',
      seenLiveChatMessageId: supportUuid,
      clientPlatform: 'web',
    })
    assert.equal(readRes.version, '44')
    assert.deepEqual(readBodies[0], {
      last_read_sequence_id: '25',
      seen_live_chat_message_id: supportUuid,
      client_platform: 'web',
    })
  })

  it('submits seen_live_chat_message_id ONLY for visible live_chat support messages, omits it for external/customer messages, and enforces foreground IntersectionObserver dwell guard', () => {
    const supportLiveUuid = '44444444-4444-4444-8444-444444444444'
    const supportLiveUuid2 = '55555555-5555-4555-8555-555555555555'
    const customerLiveUuid = '66666666-6666-4666-8666-666666666666'
    const waSupportUuid = '77777777-7777-4777-8777-777777777777'

    const customerMsg = makeMessage({
      id: customerLiveUuid,
      channel: 'live_chat',
      direction: 'inbound',
      senderRole: 'customer',
      sequenceId: '20',
    })
    const waSupportMsg = makeMessage({
      id: waSupportUuid,
      channel: 'whatsapp',
      direction: 'outbound',
      senderRole: 'support',
      sequenceId: '21',
    })
    const deletedSupportMsg = makeMessage({
      id: '88888888-8888-4888-8888-888888888888',
      channel: 'live_chat',
      direction: 'outbound',
      senderRole: 'support',
      isDeleted: true,
      recalledAt: '2026-12-26T10:01:00.000Z',
      text: null,
      sequenceId: '22',
    })
    const liveSupportMsg = makeMessage({
      id: supportLiveUuid,
      channel: 'live_chat',
      direction: 'outbound',
      senderRole: 'support',
      sequenceId: '23',
    })
    const newerLiveSupportMsg = makeMessage({
      id: supportLiveUuid2,
      channel: 'live_chat',
      direction: 'outbound',
      senderRole: 'support',
      sequenceId: '24',
    })

    assert.equal(isEligibleLiveChatReadReceiptTarget(customerMsg), false)
    assert.equal(isEligibleLiveChatReadReceiptTarget(waSupportMsg), false)
    assert.equal(isEligibleLiveChatReadReceiptTarget(deletedSupportMsg), false)
    assert.equal(isEligibleLiveChatReadReceiptTarget(liveSupportMsg), true)

    // External-only visible messages advance local sequence WITHOUT seenLiveChatMessageId
    const extOnly = selectVisibleReadPayload({
      visibleMessages: [customerMsg, waSupportMsg],
      lastSubmittedSeq: '10',
      lastSubmittedSeenSeq: '0',
    })
    assert.deepEqual(extOnly, {
      lastReadSequenceId: '21',
      clientPlatform: 'web',
    })

    // Visible live_chat support message submits seenLiveChatMessageId
    const liveSeen = selectVisibleReadPayload({
      visibleMessages: [customerMsg, waSupportMsg, liveSupportMsg],
      lastSubmittedSeq: '21',
      lastSubmittedSeenSeq: '0',
    })
    assert.deepEqual(liveSeen, {
      lastReadSequenceId: '23',
      seenLiveChatMessageId: supportLiveUuid,
      seenLiveChatSequenceId: '23',
      clientPlatform: 'web',
    })

    // Even if local cursor was already at 25 (e.g. from external channel), seeing a live_chat support msg at 24 still submits seenLiveChatMessageId
    const catchupSeen = selectVisibleReadPayload({
      visibleMessages: [newerLiveSupportMsg],
      lastSubmittedSeq: '25',
      lastSubmittedSeenSeq: '23',
    })
    assert.deepEqual(catchupSeen, {
      lastReadSequenceId: '25',
      seenLiveChatMessageId: supportLiveUuid2,
      seenLiveChatSequenceId: '24',
      clientPlatform: 'web',
    })

    // Already submitted -> returns null (no redundant POST)
    assert.equal(
      selectVisibleReadPayload({
        visibleMessages: [newerLiveSupportMsg],
        lastSubmittedSeq: '25',
        lastSubmittedSeenSeq: '24',
      }),
      null
    )

    // Source guards: IntersectionObserver + 300ms dwell + visibilityState === 'visible' + /account/chat-history block
    const omniSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/OmniLiveChat.tsx'),
      'utf8'
    )
    const providerSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/LiveChatProvider.tsx'),
      'utf8'
    )
    assert.ok(omniSrc.includes("const isLegacyChatHistoryRoute = pathname === '/account/chat-history'"))
    assert.ok(omniSrc.includes('new IntersectionObserver('))
    assert.ok(omniSrc.includes("document.visibilityState !== 'visible'"))
    assert.ok(omniSrc.includes('}, 300)'))
    assert.equal(omniSrc.includes('markReadToLatest'), false)
    assert.ok(providerSrc.includes('readVersion: true'))
    assert.ok(providerSrc.includes('createMonotonicUnreadTracker'))
  })
})

describe('Item 841 Live Chat: Bidirectional Timed Edit (15m) & Recall/Unsend (2m)', () => {
  it('enforces editRecall.enabled gate, 15m edit / 2m recall windows with 5s early hide buffer, wire endpoints, and friendly errors', async () => {
    const baseMs = Date.parse('2026-12-26T12:00:00.000Z')
    const enabledCfg = {
      enabled: true,
      editWindowSeconds: 900,
      recallWindowSeconds: 120,
      maxEditChars: 2000 as const,
    }
    const disabledCfg = { ...enabledCfg, enabled: false }

    const plainCustomerMsg = makeMessage({
      id: 'msg_edit_1',
      channel: 'live_chat',
      direction: 'inbound',
      senderRole: 'customer',
      kind: 'text',
      text: 'Can we change the ring size to 7?',
      occurredAt: '2026-12-26T12:00:00.000Z',
    })
    const photoCustomerMsg = makeMessage({
      ...plainCustomerMsg,
      id: 'msg_photo_1',
      kind: 'media',
      attachments: [{ uploadId: 'up_1', type: 'image', mediaState: 'ready' }],
    })
    const productCardCustomerMsg = makeMessage({
      ...plainCustomerMsg,
      id: 'msg_prod_1',
      context: { productId: 'prod_1' },
    })
    const supportMsg = makeMessage({
      id: 'msg_sup_1',
      channel: 'live_chat',
      direction: 'outbound',
      senderRole: 'support',
      occurredAt: '2026-12-26T12:00:00.000Z',
    })
    const externalMsg = makeMessage({
      ...plainCustomerMsg,
      id: 'msg_wa_1',
      channel: 'whatsapp',
    })

    // Feature flag OFF -> completely hidden
    assert.equal(canEditChatMessage(plainCustomerMsg, disabledCfg, baseMs + 10_000), false)
    assert.equal(canRecallChatMessage(plainCustomerMsg, disabledCfg, baseMs + 10_000), false)

    // 15m edit window hides 5s early (895s allowed, 896s hidden)
    assert.equal(canEditChatMessage(plainCustomerMsg, enabledCfg, baseMs + 895_000), true)
    assert.equal(canEditChatMessage(plainCustomerMsg, enabledCfg, baseMs + 896_000), false)

    // 2m recall window hides 5s early (115s allowed, 116s hidden)
    assert.equal(canRecallChatMessage(plainCustomerMsg, enabledCfg, baseMs + 115_000), true)
    assert.equal(canRecallChatMessage(plainCustomerMsg, enabledCfg, baseMs + 116_000), false)

    // Media & product-card messages cannot be edited, but CAN be unsent within 2m
    assert.equal(canEditChatMessage(photoCustomerMsg, enabledCfg, baseMs + 10_000), false)
    assert.equal(canRecallChatMessage(photoCustomerMsg, enabledCfg, baseMs + 10_000), true)
    assert.equal(canEditChatMessage(productCardCustomerMsg, enabledCfg, baseMs + 10_000), false)
    assert.equal(canRecallChatMessage(productCardCustomerMsg, enabledCfg, baseMs + 10_000), true)

    // Support, external, and already-deleted messages are never editable or recallable by customer
    assert.equal(canEditChatMessage(supportMsg, enabledCfg, baseMs + 10_000), false)
    assert.equal(canRecallChatMessage(supportMsg, enabledCfg, baseMs + 10_000), false)
    assert.equal(canEditChatMessage(externalMsg, enabledCfg, baseMs + 10_000), false)
    assert.equal(canRecallChatMessage(externalMsg, enabledCfg, baseMs + 10_000), false)

    // Wire endpoints: PATCH /v1/chat/messages/:id & POST /v1/chat/messages/:id/recall (no body)
    const calls: Array<{ url: string; method: string; body: unknown }> = []
    const manager = new LiveChatTokenManager({
      fetchImpl: async (input, init) => {
        const url = String(input)
        if (url === '/account/api/chat-session') {
          return Response.json({
            enabled: true,
            token: 'tok_mut_841',
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            chat_api_base_url: 'https://chat.365d4u.com',
          })
        }
        calls.push({
          url,
          method: init?.method ?? 'GET',
          body: init?.body !== undefined ? JSON.parse(String(init.body)) : undefined,
        })
        if (init?.method === 'PATCH') {
          return Response.json({
            message: makeMessage({
              id: 'msg_edit_1',
              text: 'Can we change the ring size to 7.5?',
              isEdited: true,
              editedAt: '2026-12-26T12:02:00.000Z',
            }),
          })
        }
        return Response.json({
          message: makeMessage({
            id: 'msg_edit_1',
            text: null,
            attachments: [],
            reactions: [],
            isEdited: false,
            editedAt: null,
            isDeleted: true,
            recalledAt: '2026-12-26T12:01:00.000Z',
          }),
        })
      },
    })

    const edited = await editChatMessage(manager, 'msg_edit_1', {
      text: 'Can we change the ring size to 7.5?',
    })
    assert.equal(calls[0]?.method, 'PATCH')
    assert.equal(calls[0]?.url, 'https://chat.365d4u.com/v1/chat/messages/msg_edit_1')
    assert.deepEqual(calls[0]?.body, { text: 'Can we change the ring size to 7.5?' })
    assert.equal(edited.message.isEdited, true)

    const recalled = await recallChatMessage(manager, 'msg_edit_1')
    assert.equal(calls[1]?.method, 'POST')
    assert.equal(calls[1]?.url, 'https://chat.365d4u.com/v1/chat/messages/msg_edit_1/recall')
    assert.equal(calls[1]?.body, undefined)
    assert.equal(recalled.message.isDeleted, true)

    // Friendly error mapping contains zero technical jargon
    for (const sample of [
      { status: 403, code: 'FEATURE_DISABLED' },
      { status: 400, code: 'EDIT_NOT_SUPPORTED' },
      { status: 404, code: 'MESSAGE_UNAVAILABLE' },
      { status: 409, code: 'WINDOW_EXPIRED' },
      { status: 409, code: 'MESSAGE_RECALLED' },
    ]) {
      const msg = getFriendlyMutationError(sample, 'edit')
      assert.ok(msg.length > 0)
      assert.equal(isCopyFreeOfTechnicalJargon(msg), true, `Jargon leaked in: ${msg}`)
    }
  })

  it('syncs SSE edits into quotes, keeps recalled live_chat messages as tombstones, ignores late non-deleted echoes, hides deleted external messages, and evicts media caches', () => {
    const supportOrig = makeMessage({
      id: 'sup_m1',
      channel: 'live_chat',
      direction: 'outbound',
      senderRole: 'support',
      senderDisplayName: '365D4U Support',
      text: 'Original quote $1,200',
      sequenceId: '30',
    })
    const customerQuotingSupport = makeMessage({
      id: 'cus_m2',
      channel: 'live_chat',
      direction: 'inbound',
      senderRole: 'customer',
      text: 'Got it!',
      replyTo: {
        id: 'sup_m1',
        channel: 'live_chat',
        senderRole: 'support',
        senderDisplayName: '365D4U Support',
        kind: 'text',
        text: 'Original quote $1,200',
        deleted: false,
        attachmentCount: 0,
      },
      sequenceId: '31',
    })
    const waExt = makeMessage({
      id: 'wa_m3',
      channel: 'whatsapp',
      direction: 'outbound',
      senderRole: 'support',
      text: 'WhatsApp note',
      sequenceId: '32',
    })

    // 1. Support edits message -> updates text, isEdited, AND quoting replyTo preview text
    let state = applyStreamEvent(
      { messages: [supportOrig, customerQuotingSupport, waExt], unreadCount: 0, needsResync: false },
      {
        type: 'message.upserted',
        message: {
          ...supportOrig,
          text: 'Updated quote $1,150',
          isEdited: true,
          editedAt: '2026-12-26T12:03:00.000Z',
        },
      },
      'all'
    )
    assert.equal(state.messages[0]?.text, 'Updated quote $1,150')
    assert.equal(state.messages[0]?.isEdited, true)
    assert.equal(state.messages[1]?.replyTo?.text, 'Updated quote $1,150')

    // 2. Support recalls live_chat message -> stays in place as tombstone & redacts quoting replyTo
    state = applyStreamEvent(
      state,
      {
        type: 'message.deleted',
        id: 'sup_m1',
        isDeleted: true,
        recalledAt: '2026-12-26T12:04:00.000Z',
      },
      'all'
    )
    assert.equal(state.messages.length, 3)
    assert.equal(state.messages[0]?.isDeleted, true)
    assert.equal(state.messages[0]?.text, null)
    assert.equal(state.messages[1]?.replyTo?.deleted, true)
    assert.equal(state.messages[1]?.replyTo?.text, null)

    // 3. Late non-deleted echo arriving after recall MUST be strictly ignored!
    state = applyStreamEvent(
      state,
      {
        type: 'message.upserted',
        message: {
          ...supportOrig,
          text: 'Stale late echo text',
          isDeleted: false,
        },
      },
      'all'
    )
    assert.equal(state.messages[0]?.isDeleted, true)
    assert.equal(state.messages[0]?.text, null)

    // 4. External channel deletion hides the message completely
    state = applyStreamEvent(
      state,
      {
        type: 'message.deleted',
        id: 'wa_m3',
        isDeleted: true,
        recalledAt: '2026-12-26T12:05:00.000Z',
      },
      'all'
    )
    assert.equal(state.messages.some((m) => m.id === 'wa_m3'), false)

    // 5. Media cache eviction on recall
    clearChatMediaUrlCache()
    clearChatPlaybackUrlCache()
    setCachedChatMediaUrl('up_rec_img', 'blob:https://www.365d4u.com/rec-img')
    setCachedChatPlaybackUrl('up_rec_vid', {
      url: 'https://r2.example.com/rec-vid.mp4',
      mimeType: 'video/mp4',
      expiresAtMs: Date.now() + 300_000,
    })
    revokeCachedChatMediaUrl('up_rec_img')
    invalidateCachedChatPlaybackUrl('up_rec_vid')
    assert.equal(getCachedChatMediaUrl('up_rec_img'), null)
    assert.equal(getCachedChatPlaybackUrl('up_rec_vid'), null)
  })

  it('renders Edited badges, recalled tombstones, and feature-gated Edit/Unsend more button without breaking avatars, Option B status icons, or zero backdrop-blur', () => {
    const compileModule = (relPath: string, reqMocks: Record<string, unknown>) => {
      const src = readFileSync(path.join(WEB_SRC, relPath), 'utf8')
      const { outputText } = ts.transpileModule(src, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.React,
        },
      })
      const exp: Record<string, unknown> = {}
      new Function('require', 'exports', 'React', outputText)(
        (name: string) => reqMocks[name] ?? {},
        exp,
        React
      )
      return exp
    }

    const iconsMod = compileModule('components/live-chat/ChatIcons.tsx', { react: React })
    const recentIso = new Date().toISOString()

    const editedSupport = makeMessage({
      id: 'ren_sup_edited',
      channel: 'live_chat',
      direction: 'outbound',
      senderRole: 'support',
      senderDisplayName: '365D4U Support',
      text: 'Updated pricing details',
      isEdited: true,
      editedAt: recentIso,
      occurredAt: recentIso,
      sequenceId: '90',
    })
    const editedCustomer = makeMessage({
      id: 'ren_cus_edited',
      channel: 'live_chat',
      direction: 'inbound',
      senderRole: 'customer',
      senderDisplayName: 'Demo Phase4',
      text: 'Size 7.5 please',
      isEdited: true,
      editedAt: recentIso,
      deliveryStatus: 'delivered',
      occurredAt: recentIso,
      sequenceId: '91',
    })
    const recalledCustomer = makeMessage({
      id: 'ren_cus_recalled',
      channel: 'live_chat',
      direction: 'inbound',
      senderRole: 'customer',
      text: null,
      attachments: [],
      reactions: [],
      isDeleted: true,
      recalledAt: recentIso,
      occurredAt: recentIso,
      sequenceId: '92',
    })
    const recalledSupport = makeMessage({
      id: 'ren_sup_recalled',
      channel: 'live_chat',
      direction: 'outbound',
      senderRole: 'support',
      text: null,
      attachments: [],
      reactions: [],
      isDeleted: true,
      recalledAt: recentIso,
      occurredAt: recentIso,
      sequenceId: '93',
    })

    const renderWithEditRecallEnabled = (
      flagEnabled: boolean,
      activeMessageId: string | null = null
    ) => {
      const omniSrcRaw = readFileSync(
        path.join(WEB_SRC, 'components/live-chat/OmniLiveChat.tsx'),
        'utf8'
      )
      const patchedSrc = activeMessageId
        ? omniSrcRaw.replace(
            'const [activeActionMessageId, setActiveActionMessageId] = useState<string | null>(null)',
            `const [activeActionMessageId, setActiveActionMessageId] = useState<string | null>('${activeMessageId}')`
          )
        : omniSrcRaw
      const { outputText } = ts.transpileModule(patchedSrc, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.React,
        },
      })
      const omniReqMocks: Record<string, unknown> = {
        react: React,
        'next/link': { default: ({ children }: { children: React.ReactNode }) => children },
        'next/navigation': { useRouter: () => ({}), usePathname: () => '/account/messages' },
        '@/components/contact/ContactChannelsProvider': {
          useContactChannels: () => ({ surfaces: { quick: [] } }),
        },
        '@/components/layout/BrandLogo': { BRAND_LOGO_INTRINSIC_SIZE: { width: 12, height: 12 } },
        '@/components/live-chat/ChatEmojiPicker': { ChatEmojiPicker: () => null },
        '@/components/live-chat/ChatIcons': iconsMod,
        '@/components/live-chat/LiveChatMessageSkeleton': { LiveChatMessageSkeleton: () => null },
        '@/components/live-chat/LiveChatProvider': { useOptionalLiveChat: () => null },
        '@/lib/site-assets': { SITE_BRAND_ASSETS: { logoLight: '/logo.png' } },
        '@/lib/store-api': { subscribeSessionChanges: () => () => {} },
        '@/lib/live-chat': {
          CHAT_VIDEO_BOX_HEIGHT,
          CHAT_VIDEO_BOX_WIDTH,
          DEFAULT_EDIT_RECALL_CONFIG,
          DEFAULT_VIRTUAL_OVERSCAN,
          DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
          LIVE_CHAT_FILE_INPUT_ACCEPT,
          QUICK_REACTION_EMOJIS,
          aggregateMessageReactions,
          buildChatRowLayoutMetas,
          buildReplyToPreview,
          canEditChatMessage,
          canReactToMessage,
          canRecallChatMessage,
          clearChatMediaUrlCache,
          clearChatPlaybackUrlCache,
          computeChatImageBox,
          computeScrollTopForIndex,
          computeVirtualWindow,
          estimateChatRowHeight,
          extractCustomerMonogram,
          formatChannelFilterLabel,
          formatChannelHeaderTag,
          formatChatFileSize,
          formatDateDivider: () => 'Today',
          formatExternalChannelBadge,
          formatMessageTime: () => '10:00 AM',
          formatReplyChannelBadge,
          formatReplyPreviewText,
          formatReplySenderLabel,
          getCachedChatMediaUrl,
          getCachedChatPlaybackUrl,
          getCustomerReactionEmoji,
          getDateKey: () => '2026-12-26',
          invalidateCachedChatPlaybackUrl,
          lookupCachedProductContext: () => null,
          readCustomerIdentityFromChatToken,
          sanitizeLiveChatUrl,
          sanitizeProductContext,
          shouldGroupChatMessages: () => false,
        },
        '@/hooks/useOmniChat': {
          useOmniChat: () => ({
            availableChannels: ['live_chat'],
            channel: 'all',
            setChannel: () => {},
            messages: [editedSupport, editedCustomer, recalledCustomer, recalledSupport],
            pendingUploads: [],
            maxAttachments: 5,
            editRecall: {
              enabled: flagEnabled,
              editWindowSeconds: 900,
              recallWindowSeconds: 120,
              maxEditChars: 2000,
            },
            loading: false,
            loadingOlder: false,
            hasMore: false,
            unreadCount: 0,
            error: null,
            uploadError: null,
            reactionError: null,
            connectionState: 'live',
            toggleReaction: async () => true,
            clearReactionError: () => {},
            editMessage: async () => ({ ok: true }),
            recallMessage: async () => ({ ok: true }),
            resolveMediaUrl: async () => '',
            resolveVideoPlaybackUrl: async () => ({ url: '', mimeType: 'video/mp4' }),
            retryPendingUpload: async () => {},
            removePendingUpload: () => {},
            markVisibleRead: async () => {},
          }),
        },
      }
      const omniMod = {} as { OmniLiveChat: React.FC<{ variant: string; enabled: boolean }> }
      new Function('require', 'exports', 'React', outputText)(
        (name: string) => omniReqMocks[name] ?? {},
        omniMod,
        React
      )

      return renderToStaticMarkup(
        React.createElement(omniMod.OmniLiveChat, { variant: 'drawer', enabled: true })
      )
    }

    // Feature flag OFF (even when customer message is activated): zero more-actions buttons
    const htmlOff = renderWithEditRecallEnabled(false, 'ren_cus_edited')
    assert.doesNotMatch(htmlOff, /data-testid="live-chat-msg-more-btn"/)

    // Feature flag ON + idle (no message hovered/activated): zero hidden floating capsules in DOM
    const htmlOnIdle = renderWithEditRecallEnabled(true, null)
    assert.doesNotMatch(htmlOnIdle, /data-testid="live-chat-message-actions"/)
    assert.doesNotMatch(htmlOnIdle, /data-testid="live-chat-msg-more-btn"/)

    // Feature flag ON + customer message activated: more button appears ONLY for eligible customer message; Edited badges & tombstones render cleanly
    const htmlOn = renderWithEditRecallEnabled(true, 'ren_cus_edited')
    const slice = (id: string, nextId?: string) => {
      const s = htmlOn.indexOf(`data-message-id="${id}"`)
      const e = nextId ? htmlOn.indexOf(`data-message-id="${nextId}"`) : htmlOn.length
      assert.ok(s > 0 && e > s)
      return htmlOn.slice(s, e)
    }

    const supEditedHtml = slice('ren_sup_edited', 'ren_cus_edited')
    assert.match(supEditedHtml, /data-testid="live-chat-edited-badge"/)
    assert.doesNotMatch(supEditedHtml, /data-testid="live-chat-msg-more-btn"/)

    const cusEditedHtml = slice('ren_cus_edited', 'ren_cus_recalled')
    assert.match(cusEditedHtml, /data-testid="live-chat-edited-badge"/)
    assert.match(cusEditedHtml, /data-testid="live-chat-msg-more-btn"/)
    assert.match(cusEditedHtml, /data-testid="live-chat-delivery-status"[^>]*data-status="delivered"/)

    // Activating support message with flag ON still never shows customer Edit/Unsend more button
    const htmlSupportActive = renderWithEditRecallEnabled(true, 'ren_sup_edited')
    assert.doesNotMatch(htmlSupportActive, /data-testid="live-chat-msg-more-btn"/)

    const cusRecalledHtml = slice('ren_cus_recalled', 'ren_sup_recalled')
    assert.match(cusRecalledHtml, /data-testid="live-chat-recalled-message"/)
    assert.match(cusRecalledHtml, /You unsent a message/)
    assert.doesNotMatch(cusRecalledHtml, /data-testid="live-chat-message-actions"/)
    assert.doesNotMatch(cusRecalledHtml, /data-testid="live-chat-delivery-status"/)

    const supRecalledHtml = slice('ren_sup_recalled')
    assert.match(supRecalledHtml, /data-testid="live-chat-recalled-message"/)
    assert.match(supRecalledHtml, /365D4U Support unsent a message/)
    assert.doesNotMatch(supRecalledHtml, /data-testid="live-chat-message-actions"/)

    assert.equal(/backdrop-blur|backdrop-filter/i.test(htmlOn), false)
  })

  it('replaces the floating action capsule in-place with a single floating Unsend confirmation pill (mutually exclusive with reactions/more menu, outside-click & Escape dismissable, zero in-flow expansion)', () => {
    const omniSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/OmniLiveChat.tsx'),
      'utf8'
    )
    const iconsSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/ChatIcons.tsx'),
      'utf8'
    )

    // Source structure guards:
    // 1. Unsend confirmation renders INSIDE the floating capsule root (`isConfirmingRecall ? ... : ...`), mutually exclusive with `live-chat-message-actions` & `live-chat-msg-more-menu`
    assert.ok(omniSrc.includes('isConfirmingRecall ? ('))
    assert.ok(omniSrc.includes('data-testid="live-chat-unsend-confirm"'))
    assert.ok(omniSrc.includes('Unsend?'))
    // 2. More menu opens UPWARD (`mb-1.5`) when `!flipFloatingBelow` so bottom-most message never gets clipped by composer
    assert.ok(omniSrc.includes('hasMutationActions && isMoreMenuOpen && !flipFloatingBelow'))
    // 3. Entering recall confirm immediately clears activeActionMessageId + moreMenuMessageId + reactionPickerExpanded
    assert.ok(
      omniSrc.includes(
        'setActiveActionMessageId(null)\n      setReactionPickerExpanded(false)\n      setMoreMenuMessageId(null)'
      )
    )
    // 4. Outside-click and Escape dismiss confirmRecallMessageId cleanly
    assert.ok(omniSrc.includes('confirmRecallMessageId !== null'))
    assert.ok(omniSrc.includes('setConfirmRecallMessageId(null)'))
    // 5. Confirmation stays permanently visible while active via isCapsuleMounted (does not vanish on mouseleave)
    assert.ok(
      omniSrc.includes('confirmRecallMessageId === msg.id')
    )

    // Render with confirmRecallMessageId active on a customer message -> ONLY the floating confirm pill renders inside the floating slot (ZERO live-chat-message-actions & ZERO live-chat-msg-more-menu on that message!)
    const recentIso = new Date().toISOString()
    const targetMsg = makeMessage({
      id: 'msg_float_confirm_1',
      channel: 'live_chat',
      direction: 'inbound',
      senderRole: 'customer',
      senderDisplayName: 'Demo Phase4',
      text: 'Latest message near composer',
      deliveryStatus: 'delivered',
      occurredAt: recentIso,
      sequenceId: '95',
    })

    const patchedSrc = omniSrc.replace(
      'const [confirmRecallMessageId, setConfirmRecallMessageId] = useState<string | null>(null)',
      "const [confirmRecallMessageId, setConfirmRecallMessageId] = useState<string | null>('msg_float_confirm_1')"
    )
    const compile = (src: string, reqMocks: Record<string, unknown>) => {
      const { outputText } = ts.transpileModule(src, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.React,
        },
      })
      const exp: Record<string, unknown> = {}
      new Function('require', 'exports', 'React', outputText)(
        (name: string) => reqMocks[name] ?? {},
        exp,
        React
      )
      return exp
    }

    const iconsMod = compile(iconsSrc, { react: React })
    const omniMod = compile(patchedSrc, {
      react: React,
      'next/link': { default: ({ children }: { children: React.ReactNode }) => children },
      'next/navigation': { useRouter: () => ({}), usePathname: () => '/account/messages' },
      '@/components/contact/ContactChannelsProvider': {
        useContactChannels: () => ({ surfaces: { quick: [] } }),
      },
      '@/components/layout/BrandLogo': { BRAND_LOGO_INTRINSIC_SIZE: { width: 12, height: 12 } },
      '@/components/live-chat/ChatEmojiPicker': { ChatEmojiPicker: () => null },
      '@/components/live-chat/ChatIcons': iconsMod,
      '@/components/live-chat/LiveChatMessageSkeleton': { LiveChatMessageSkeleton: () => null },
      '@/components/live-chat/LiveChatProvider': { useOptionalLiveChat: () => null },
      '@/lib/site-assets': { SITE_BRAND_ASSETS: { logoLight: '/logo.png' } },
      '@/lib/store-api': { subscribeSessionChanges: () => () => {} },
      '@/lib/live-chat': {
        CHAT_VIDEO_BOX_HEIGHT,
        CHAT_VIDEO_BOX_WIDTH,
        DEFAULT_EDIT_RECALL_CONFIG,
        DEFAULT_VIRTUAL_OVERSCAN,
        DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
        LIVE_CHAT_FILE_INPUT_ACCEPT,
        QUICK_REACTION_EMOJIS,
        aggregateMessageReactions,
        buildChatRowLayoutMetas,
        buildReplyToPreview,
        canEditChatMessage,
        canReactToMessage,
        canRecallChatMessage,
        clearChatMediaUrlCache,
        clearChatPlaybackUrlCache,
        computeChatImageBox,
        computeScrollTopForIndex,
        computeVirtualWindow,
        estimateChatRowHeight,
        extractCustomerMonogram,
        formatChannelFilterLabel,
        formatChannelHeaderTag,
        formatChatFileSize,
        formatDateDivider: () => 'Today',
        formatExternalChannelBadge,
        formatMessageTime: () => '10:00 AM',
        formatReplyChannelBadge,
        formatReplyPreviewText,
        formatReplySenderLabel,
        getCachedChatMediaUrl,
        getCachedChatPlaybackUrl,
        getCustomerReactionEmoji,
        getDateKey: () => '2026-12-27',
        invalidateCachedChatPlaybackUrl,
        lookupCachedProductContext: () => null,
        readCustomerIdentityFromChatToken,
        sanitizeLiveChatUrl,
        sanitizeProductContext,
        shouldGroupChatMessages: () => false,
      },
      '@/hooks/useOmniChat': {
        useOmniChat: () => ({
          availableChannels: ['live_chat'],
          channel: 'all',
          setChannel: () => {},
          messages: [targetMsg],
          pendingUploads: [],
          maxAttachments: 5,
          editRecall: {
            enabled: true,
            editWindowSeconds: 900,
            recallWindowSeconds: 120,
            maxEditChars: 2000,
          },
          loading: false,
          loadingOlder: false,
          hasMore: false,
          unreadCount: 0,
          error: null,
          uploadError: null,
          reactionError: null,
          connectionState: 'live',
          toggleReaction: async () => true,
          clearReactionError: () => {},
          editMessage: async () => ({ ok: true }),
          recallMessage: async () => ({ ok: true }),
          resolveMediaUrl: async () => '',
          resolveVideoPlaybackUrl: async () => ({ url: '', mimeType: 'video/mp4' }),
          retryPendingUpload: async () => {},
          removePendingUpload: () => {},
          markVisibleRead: async () => {},
        }),
      },
    }) as { OmniLiveChat: React.FC<{ variant: string; enabled: boolean }> }

    const html = renderToStaticMarkup(
      React.createElement(omniMod.OmniLiveChat, { variant: 'drawer', enabled: true })
    )
    const msgIdx = html.indexOf('data-message-id="msg_float_confirm_1"')
    assert.ok(msgIdx > 0)
    const msgHtml = html.slice(msgIdx)
    const popoverRootIdx = msgHtml.indexOf('data-reaction-popover-root="true"')
    const confirmIdx = msgHtml.indexOf('data-testid="live-chat-unsend-confirm"')
    const bubbleTextIdx = msgHtml.indexOf('Latest message near composer')

    // Confirm pill renders INSIDE the floating popover root (above bubble) and completely replaces message-actions & more-menu
    assert.ok(popoverRootIdx > 0 && confirmIdx > popoverRootIdx && confirmIdx < bubbleTextIdx)
    assert.doesNotMatch(msgHtml, /data-testid="live-chat-message-actions"/)
    assert.doesNotMatch(msgHtml, /data-testid="live-chat-msg-more-menu"/)
    assert.match(msgHtml, /opacity-100 pointer-events-auto/)
    assert.match(msgHtml, /data-testid="live-chat-unsend-cancel-btn"/)
    assert.match(msgHtml, /data-testid="live-chat-unsend-confirm-btn"/)
    assert.equal(/backdrop-blur|backdrop-filter/i.test(msgHtml), false)
  })
})

describe('Live Chat Performance & Craftsmanship: Crisp Reaction Pills, On-Demand Capsule, 500-Message Virtualization & Instant Preload/Warm Cache', () => {
  it('renders crisp h-6 reaction pills inside pure-white p-[2px] outer isolation shell and aligns Message actions selected border/fill with champagne gold (#c8a96e / #fdfaf2) and zero backdrop-blur', () => {
    const omniSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/OmniLiveChat.tsx'),
      'utf8'
    )
    const pickerSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/ChatEmojiPicker.tsx'),
      'utf8'
    )
    // Reaction pills under bubble
    assert.ok(omniSrc.includes('data-testid="live-chat-reaction-pill-shell"'))
    assert.ok(omniSrc.includes('inline-flex rounded-full bg-white p-[2px] shadow-[0_1px_3px_rgba(11,11,11,0.08)]'))
    assert.ok(omniSrc.includes('border-[#c8a96e] bg-[#fdfaf2] text-[#0b0b0b]'))
    assert.ok(omniSrc.includes('border-[#e3dcd2] bg-white text-[#4e4942]'))
    assert.ok(omniSrc.includes('inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[12px] leading-none antialiased'))

    // Floating Message actions toolbar aligns outer warm-stone border (#e3dcd2) and champagne-gold selected border/fill (#c8a96e / #fdfaf2)
    assert.ok(
      omniSrc.includes(
        'inline-flex items-center gap-0.5 rounded-full border border-[#e3dcd2] bg-white px-1.5 py-0.5 shadow-[0_8px_22px_rgba(11,11,11,0.09)]'
      )
    )
    assert.ok(omniSrc.includes("? 'border-[#c8a96e] bg-[#fdfaf2]'"))
    assert.ok(omniSrc.includes("? 'border-[#c8a96e] bg-[#fdfaf2] text-[#0b0b0b]'"))
    assert.equal(omniSrc.includes('ring-1 ring-[#0b0b0b]'), false)
    assert.ok(pickerSrc.includes("? 'border border-[#c8a96e] bg-[#fdfaf2]'"))
    assert.equal(/backdrop-blur|backdrop-filter/i.test(omniSrc), false)
    assert.equal(/backdrop-blur|backdrop-filter/i.test(pickerSrc), false)
  })

  it('virtualizes 500 messages into a bounded bottom-anchored DOM window with 0 hidden action capsules, 0px prepend offset math, and accurate off-viewport replyTo jump targeting', () => {
    const baseMs = Date.parse('2026-12-26T00:00:00.000Z')
    const msgs500: ClientChatMessage[] = Array.from({ length: 500 }, (_, i) =>
      makeMessage({
        id: `msg_v_${i}`,
        channel: 'live_chat',
        direction: i % 2 === 0 ? 'outbound' : 'inbound',
        senderRole: i % 2 === 0 ? 'support' : 'customer',
        senderDisplayName: i % 2 === 0 ? '365D4U Support' : 'Demo Phase4',
        text: `Message number ${i + 1} with jewelry sizing detail`,
        deliveryStatus: 'delivered',
        occurredAt: new Date(baseMs + i * 60_000).toISOString(),
        sequenceId: String(i + 1),
        reactions:
          i === 499
            ? [{ emoji: '🙏', actorRole: 'customer', reactedAt: new Date(baseMs + i * 60_000).toISOString() }]
            : [],
      })
    )

    const metas = buildChatRowLayoutMetas(msgs500)
    assert.equal(metas.length, 500)

    // Bottom-anchored initial window renders newest slice bounded to < 30 rows
    const bottomWin = computeVirtualWindow({
      count: msgs500.length,
      getItemHeight: (idx) => estimateChatRowHeight(msgs500[idx], metas[idx]),
      scrollTop: 0,
      viewportHeight: 540,
      overscan: DEFAULT_VIRTUAL_OVERSCAN,
      anchorBottom: true,
    })
    const renderedCount = bottomWin.endIndex - bottomWin.startIndex + 1
    assert.equal(bottomWin.endIndex, 499)
    assert.ok(renderedCount > 0 && renderedCount < 30, `Expected < 30 mounted rows, got ${renderedCount}`)
    assert.ok(bottomWin.topSpacerHeight > 10_000)
    assert.equal(bottomWin.bottomSpacerHeight, 0)

    // Cross-viewport replyTo jump to off-screen index 12 computes exact scrollTop that brings index 12 into the mounted window
    const jumpTop = computeScrollTopForIndex(bottomWin, 12, 540)
    const afterJumpWin = computeVirtualWindow({
      count: msgs500.length,
      getItemHeight: (idx) => estimateChatRowHeight(msgs500[idx], metas[idx]),
      scrollTop: jumpTop,
      viewportHeight: 540,
      overscan: DEFAULT_VIRTUAL_OVERSCAN,
      anchorBottom: false,
    })
    assert.ok(afterJumpWin.startIndex <= 12 && afterJumpWin.endIndex >= 12)
    assert.ok(afterJumpWin.endIndex - afterJumpWin.startIndex + 1 < 35)

    // Render actual OmniLiveChat with 500 messages -> bounded DOM rows (< 40), 0 hidden action bars, newest message #500 visible immediately!
    const omniSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/OmniLiveChat.tsx'),
      'utf8'
    )
    const iconsSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/ChatIcons.tsx'),
      'utf8'
    )
    const compile = (src: string, reqMocks: Record<string, unknown>) => {
      const { outputText } = ts.transpileModule(src, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.React,
        },
      })
      const exp: Record<string, unknown> = {}
      new Function('require', 'exports', 'React', outputText)(
        (name: string) => reqMocks[name] ?? {},
        exp,
        React
      )
      return exp
    }
    const iconsMod = compile(iconsSrc, { react: React })
    const omniMod = compile(omniSrc, {
      react: React,
      'next/link': { default: ({ children }: { children: React.ReactNode }) => children },
      'next/navigation': { useRouter: () => ({}), usePathname: () => '/account/messages' },
      '@/components/contact/ContactChannelsProvider': {
        useContactChannels: () => ({ surfaces: { quick: [] } }),
      },
      '@/components/layout/BrandLogo': { BRAND_LOGO_INTRINSIC_SIZE: { width: 12, height: 12 } },
      '@/components/live-chat/ChatEmojiPicker': { ChatEmojiPicker: () => null },
      '@/components/live-chat/ChatIcons': iconsMod,
      '@/components/live-chat/LiveChatMessageSkeleton': { LiveChatMessageSkeleton: () => null },
      '@/components/live-chat/LiveChatProvider': { useOptionalLiveChat: () => null },
      '@/lib/site-assets': { SITE_BRAND_ASSETS: { logoLight: '/logo.png' } },
      '@/lib/store-api': { subscribeSessionChanges: () => () => {} },
      '@/lib/live-chat': {
        CHAT_VIDEO_BOX_HEIGHT,
        CHAT_VIDEO_BOX_WIDTH,
        DEFAULT_EDIT_RECALL_CONFIG,
        DEFAULT_VIRTUAL_OVERSCAN,
        DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
        LIVE_CHAT_FILE_INPUT_ACCEPT,
        QUICK_REACTION_EMOJIS,
        aggregateMessageReactions,
        buildChatRowLayoutMetas,
        buildReplyToPreview,
        canEditChatMessage,
        canReactToMessage,
        canRecallChatMessage,
        clearChatMediaUrlCache,
        clearChatPlaybackUrlCache,
        computeChatImageBox,
        computeScrollTopForIndex,
        computeVirtualWindow,
        estimateChatRowHeight,
        extractCustomerMonogram,
        formatChannelFilterLabel,
        formatChannelHeaderTag,
        formatChatFileSize,
        formatDateDivider: () => 'Today',
        formatExternalChannelBadge,
        formatMessageTime: () => '10:00 AM',
        formatReplyChannelBadge,
        formatReplyPreviewText,
        formatReplySenderLabel,
        getCachedChatMediaUrl,
        getCachedChatPlaybackUrl,
        getCustomerReactionEmoji,
        invalidateCachedChatPlaybackUrl,
        lookupCachedProductContext: () => null,
        readCustomerIdentityFromChatToken,
        sanitizeLiveChatUrl,
        sanitizeProductContext,
      },
      '@/hooks/useOmniChat': {
        useOmniChat: () => ({
          availableChannels: ['live_chat'],
          channel: 'all',
          setChannel: () => {},
          messages: msgs500,
          pendingUploads: [],
          maxAttachments: 5,
          editRecall: {
            enabled: true,
            editWindowSeconds: 900,
            recallWindowSeconds: 120,
            maxEditChars: 2000,
          },
          loading: false,
          loadingOlder: false,
          hasMore: true,
          unreadCount: 0,
          error: null,
          uploadError: null,
          reactionError: null,
          connectionState: 'live',
          toggleReaction: async () => true,
          clearReactionError: () => {},
          editMessage: async () => ({ ok: true }),
          recallMessage: async () => ({ ok: true }),
          resolveMediaUrl: async () => '',
          resolveVideoPlaybackUrl: async () => ({ url: '', mimeType: 'video/mp4' }),
          retryPendingUpload: async () => {},
          removePendingUpload: () => {},
          markVisibleRead: async () => {},
          retryMessage: async () => true,
        }),
      },
    }) as { OmniLiveChat: React.FC<{ variant: string; enabled: boolean }> }

    const html500 = renderToStaticMarkup(
      React.createElement(omniMod.OmniLiveChat, { variant: 'drawer', enabled: true })
    )
    const mountedRows = (html500.match(/data-testid="live-chat-message"/g) ?? []).length
    assert.ok(mountedRows > 0 && mountedRows < 40, `Expected < 40 mounted DOM rows for 500 messages, got ${mountedRows}`)
    assert.match(html500, /data-total-count="500"/)
    assert.match(html500, /data-message-id="msg_v_499"/)
    assert.doesNotMatch(html500, /data-message-id="msg_v_0"/)
    assert.match(html500, /data-testid="live-chat-virtual-top-spacer"/)
    // ZERO hidden action bars / buttons in DOM at rest
    assert.equal((html500.match(/data-testid="live-chat-message-actions"/g) ?? []).length, 0)
    assert.equal((html500.match(/data-testid="live-chat-reply-btn"/g) ?? []).length, 0)
    assert.equal((html500.match(/data-testid="live-chat-quick-reaction-/g) ?? []).length, 0)
    // Composer is isolated in its own memo component & countdown timer only ticks while capsule active
    assert.ok(omniSrc.includes('const LiveChatComposer = memo(function LiveChatComposer'))
    assert.ok(omniSrc.includes('const hasActiveCapsuleForTimer ='))
  })

  it('preloads dynamic drawer chunk, caches session-scoped warm snapshots for 0ms reopen, and isolates cache across logout/clear', () => {
    const manager = new LiveChatTokenManager()
    assert.equal(getLiveChatWarmSnapshot(manager), null)
    assert.equal(getWarmChannelSnapshot(manager, 'all'), null)

    const gen = manager.currentGeneration
    setWarmBootstrapSnapshot(
      manager,
      {
        channels: ['live_chat', 'whatsapp'],
        realtime: true,
        unreadCount: 2,
        version: '42',
        uploads: {
          mimeTypes: ['image/jpeg', 'video/mp4'],
          maxBytes: 10_000_000,
          maxAttachments: 5,
          maxVideoBytes: 52_428_800,
          maxVideos: 1,
        },
        editRecall: DEFAULT_EDIT_RECALL_CONFIG,
      },
      gen
    )
    setWarmChannelSnapshot(
      manager,
      'all',
      {
        messages: [makeMessage({ id: 'warm_1', sequenceId: '55', text: 'Cached reply' })],
        hasMore: true,
        lastEventId: 'evt_55',
      },
      gen
    )

    const snap = getLiveChatWarmSnapshot(manager)
    assert.equal(snap?.bootstrap?.unreadCount, 2)
    assert.equal(snap?.maxSeq, '55')
    assert.equal(getWarmChannelSnapshot(manager, 'all')?.messages[0]?.id, 'warm_1')

    // Clearing token manager increments generation -> old session warm cache is immediately invisible & stale writes are ignored
    manager.clear()
    assert.equal(getLiveChatWarmSnapshot(manager), null)
    assert.equal(getWarmChannelSnapshot(manager, 'all'), null)
    setWarmChannelSnapshot(
      manager,
      'all',
      {
        messages: [makeMessage({ id: 'stale_after_clear', sequenceId: '99' })],
        hasMore: false,
      },
      gen
    )
    assert.equal(getWarmChannelSnapshot(manager, 'all'), null)

    // Explicit clear helper removes current generation snapshot cleanly
    setWarmChannelSnapshot(manager, 'all', {
      messages: [makeMessage({ id: 'warm_2', sequenceId: '60' })],
      hasMore: false,
    })
    assert.equal(getWarmChannelSnapshot(manager, 'all')?.messages[0]?.id, 'warm_2')
    clearLiveChatWarmCache(manager)
    assert.equal(getWarmChannelSnapshot(manager, 'all'), null)

    // Source verification: LiveChatProvider preloads drawer chunk on idle & exposes preloadLiveChat;
    // desktop/mobile triggers call preloadLiveChat on pointerEnter/focus; dynamic() has instant solid loading shell
    const providerSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/LiveChatProvider.tsx'),
      'utf8'
    )
    const widgetSrc = readFileSync(
      path.join(WEB_SRC, 'components/storefront/FloatingContactWidget.tsx'),
      'utf8'
    )
    const menuSrc = readFileSync(
      path.join(WEB_SRC, 'components/storefront/ContactChannelMenuPanel.tsx'),
      'utf8'
    )
    const tabBarSrc = readFileSync(
      path.join(WEB_SRC, 'components/layout/MobileBottomTabBar.tsx'),
      'utf8'
    )
    const hookSrc = readFileSync(
      path.join(WEB_SRC, 'hooks/useOmniChat.ts'),
      'utf8'
    )

    assert.ok(providerSrc.includes('export function preloadLiveChatDrawerChunk'))
    assert.ok(providerSrc.includes('loading: () => <LiveChatDrawerLoadingShell />'))
    assert.ok(providerSrc.includes('requestIdleCallback'))
    assert.ok(providerSrc.includes('setWarmBootstrapSnapshot'))
    assert.ok(providerSrc.includes('setWarmChannelSnapshot'))
    assert.ok(providerSrc.includes('clearLiveChatWarmCache(tokenManager)'))
    assert.equal(/backdrop-blur|backdrop-filter/i.test(providerSrc), false)
    assert.ok(widgetSrc.includes('liveChat?.preloadLiveChat()'))
    assert.ok(menuSrc.includes('liveChat?.preloadLiveChat()'))
    assert.ok(tabBarSrc.includes('liveChat?.preloadLiveChat()'))
    assert.ok(hookSrc.includes('getWarmChannelSnapshot(tokenManager, initialChannel)'))
  })
})

describe('Item 915 Master Switch: NEXT_PUBLIC_LIVE_CHAT_ENABLED (default false)', () => {
  it('defaults strictly to false unless NEXT_PUBLIC_LIVE_CHAT_ENABLED is literally "true" and uses static Next.js env lookup', () => {
    const prevEnv = process.env.NEXT_PUBLIC_LIVE_CHAT_ENABLED
    try {
      delete process.env.NEXT_PUBLIC_LIVE_CHAT_ENABLED
      assert.equal(isLiveChatFeatureEnabled(), false)

      for (const falsy of ['', 'false', '0', '1', 'TRUE', 'yes']) {
        process.env.NEXT_PUBLIC_LIVE_CHAT_ENABLED = falsy
        assert.equal(isLiveChatFeatureEnabled(), false, `Expected false for "${falsy}"`)
      }

      process.env.NEXT_PUBLIC_LIVE_CHAT_ENABLED = 'true'
      assert.equal(isLiveChatFeatureEnabled(), true)

      // Pure override check
      assert.equal(isLiveChatFeatureEnabled('false'), false)
      assert.equal(isLiveChatFeatureEnabled('true'), true)
    } finally {
      if (prevEnv === undefined) {
        delete process.env.NEXT_PUBLIC_LIVE_CHAT_ENABLED
      } else {
        process.env.NEXT_PUBLIC_LIVE_CHAT_ENABLED = prevEnv
      }
    }

    // Must use literal `process.env.NEXT_PUBLIC_LIVE_CHAT_ENABLED` for Next.js static client inlining
    const flagSrc = readFileSync(
      path.join(WEB_SRC, 'lib/live-chat/feature-flag.ts'),
      'utf8'
    )
    assert.ok(flagSrc.includes('process.env.NEXT_PUBLIC_LIVE_CHAT_ENABLED'))
    assert.equal(flagSrc.includes('process.env['), false)
  })

  it('hides all Live Chat entries & guest sign-in prompt in ContactChannelMenuPanel when flag is false, while preserving existing contact channels and restoring Live Chat when true', () => {
    const menuSrc = readFileSync(
      path.join(WEB_SRC, 'components/storefront/ContactChannelMenuPanel.tsx'),
      'utf8'
    )
    const { outputText } = ts.transpileModule(menuSrc, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
      },
    })

    let mockLiveChat: { enabled: boolean; isAuthenticated: boolean; openLiveChat: () => void; preloadLiveChat: () => void } | null = null
    let mockFlag = false

    const whatsappDef = {
      id: 'whatsapp',
      label: 'WhatsApp',
      subtitle: 'Fast reply on WhatsApp',
      href: 'https://wa.me/15551234567',
      external: true,
    }

    const mocks: Record<string, unknown> = {
      react: React,
      'next/link': {
        default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
          React.createElement('a', { href, ...rest }, children),
      },
      'lucide-react': new Proxy(
        {},
        { get: () => (props: Record<string, unknown>) => React.createElement('svg', props) }
      ),
      '@/components/live-chat/ChatIcons': new Proxy(
        {},
        { get: () => (props: Record<string, unknown>) => React.createElement('svg', props) }
      ),
      '@/components/contact/ContactChannelsProvider': {
        useContactChannels: () => ({
          surfaces: { quick: ['whatsapp'] },
          channels: { whatsapp: whatsappDef },
        }),
      },
      '@/components/live-chat/LiveChatProvider': {
        useOptionalLiveChat: () => mockLiveChat,
      },
      '@/components/tracking/TrackedContactLink': {
        TrackedContactLink: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
          React.createElement('a', { href, ...rest }, children),
      },
      '@/lib/contact-channels': {
        getResolvedChannelDefinition: (_ctx: unknown, id: string) =>
          id === 'whatsapp' ? whatsappDef : null,
      },
      '@/content/pages/contact-config': {
        PROTECTED_CONTACT_CONFIG: {
          smsConsent: { href: '/sms-consent' },
        },
      },
      '@/lib/live-chat': {
        buildLoginRedirectForLiveChat,
        isLiveChatFeatureEnabled: () => mockFlag,
        sanitizeProductContext,
      },
    }

    const mod = {} as {
      ContactChannelMenuPanel: React.FC<{
        id: string
        pageType: string
        trackingPlacement: string
        testIdPrefix?: string
      }>
    }
    new Function('require', 'exports', 'React', outputText)(
      (name: string) => mocks[name] ?? {},
      mod,
      React
    )

    const renderPanel = (flag: boolean, liveChatVal: typeof mockLiveChat) => {
      mockFlag = flag
      mockLiveChat = liveChatVal
      return renderToStaticMarkup(
        React.createElement(mod.ContactChannelMenuPanel, {
          id: 'panel-1',
          pageType: 'floating_contact_widget',
          trackingPlacement: 'floating_contact_widget',
          testIdPrefix: 'floating-contact',
        })
      )
    }

    // Flag OFF + Guest: ZERO guest login prompt, ZERO Start Live Chat, WhatsApp preserved!
    const offGuestHtml = renderPanel(false, null)
    assert.doesNotMatch(offGuestHtml, /floating-contact-signin-live-chat/)
    assert.doesNotMatch(offGuestHtml, /floating-contact-channel-live-chat/)
    assert.doesNotMatch(offGuestHtml, /Start Live Chat/)
    assert.doesNotMatch(offGuestHtml, /Sign in to Live Chat/)
    assert.match(offGuestHtml, /floating-contact-channel-whatsapp/)

    // Flag OFF + Authenticated (even if provider existed): ZERO Start Live Chat, WhatsApp preserved!
    const offAuthHtml = renderPanel(false, {
      enabled: true,
      isAuthenticated: true,
      openLiveChat: () => {},
      preloadLiveChat: () => {},
    })
    assert.doesNotMatch(offAuthHtml, /floating-contact-channel-live-chat/)
    assert.doesNotMatch(offAuthHtml, /floating-contact-signin-live-chat/)
    assert.match(offAuthHtml, /floating-contact-channel-whatsapp/)

    // Flag ON + Guest: shows guest login guide below displayed contact channels
    const onGuestHtml = renderPanel(true, null)
    assert.match(onGuestHtml, /floating-contact-signin-live-chat/)
    assert.doesNotMatch(onGuestHtml, /floating-contact-channel-live-chat/)
    assert.ok(
      onGuestHtml.indexOf('floating-contact-signin-live-chat') >
        onGuestHtml.indexOf('floating-contact-channel-whatsapp'),
      'Guest Sign in to Live Chat prompt must appear below displayed contact channels'
    )

    // Flag ON + Authenticated: shows Order Support Chat row
    const onAuthHtml = renderPanel(true, {
      enabled: true,
      isAuthenticated: true,
      openLiveChat: () => {},
      preloadLiveChat: () => {},
    })
    assert.match(onAuthHtml, /floating-contact-channel-live-chat/)
    assert.match(onAuthHtml, /Order Support Chat/)
    assert.match(onAuthHtml, /24\/7 Support · Order History/)
  })

  it('skips LiveChatProvider & chat-session probing when disabled, gates Account nav/fallback, and injects default-false env var in deploy-production.yml', () => {
    const storefrontProvidersSrc = readFileSync(
      path.join(WEB_SRC, 'components/layout/StorefrontProviders.tsx'),
      'utf8'
    )
    const providerSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/LiveChatProvider.tsx'),
      'utf8'
    )
    const accountShellSrc = readFileSync(
      path.join(WEB_SRC, 'components/account/AccountShell.tsx'),
      'utf8'
    )
    const overviewSrc = readFileSync(
      path.join(WEB_SRC, 'components/account/AccountOverviewClient.tsx'),
      'utf8'
    )
    const messagesClientSrc = readFileSync(
      path.join(WEB_SRC, 'components/account/AccountMessagesClient.tsx'),
      'utf8'
    )
    const chatHistorySrc = readFileSync(
      path.join(WEB_SRC, 'components/account/AccountChatHistory.tsx'),
      'utf8'
    )
    const workflowSrc = readFileSync(
      path.resolve(WEB_SRC, '../../../.github/workflows/deploy-production.yml'),
      'utf8'
    )

    // StorefrontProviders & LiveChatProvider both gate on isLiveChatFeatureEnabled()
    assert.ok(storefrontProvidersSrc.includes('isLiveChatFeatureEnabled()'))
    assert.ok(providerSrc.includes('if (!isLiveChatFeatureEnabled())'))
    assert.ok(providerSrc.includes('return <LiveChatProviderInner>{children}</LiveChatProviderInner>'))

    // Account nav, overview quick links, /account/messages, and /account/chat-history all gate on isLiveChatFeatureEnabled()
    assert.ok(accountShellSrc.includes('const liveChatNavEnabled = !previewMode && isLiveChatFeatureEnabled()'))
    assert.ok(overviewSrc.includes('isLiveChatFeatureEnabled()'))
    assert.ok(overviewSrc.includes("{ title: 'Chat History', href: '/account/chat-history' }"))
    assert.ok(messagesClientSrc.includes('if (!liveChatFeatureEnabled || liveChat?.availability === \'disabled\')'))
    assert.ok(chatHistorySrc.includes('const liveChat = isLiveChatFeatureEnabled() ? rawLiveChat : null'))

    // deploy-production.yml passes default-false NEXT_PUBLIC_LIVE_CHAT_ENABLED into production web build
    assert.ok(
      workflowSrc.includes(
        "NEXT_PUBLIC_LIVE_CHAT_ENABLED: ${{ vars.NEXT_PUBLIC_LIVE_CHAT_ENABLED || 'false' }}"
      )
    )
  })

  it('shows desktop bottom-right Live Chat launcher on /account/* subpages when enabled, hides on /account/messages, /account/chat-history, /checkout, payment routes, and when flag is false', () => {
    // 1. Enabled desktop /account/* routes show Live Chat launcher
    for (const route of [
      '/account',
      '/account/orders',
      '/account/orders/ord_01JXYZ',
      '/account/addresses',
      '/account/favorites',
      '/account/wishlist',
      '/account/settings',
      '/account/profile',
    ]) {
      assert.equal(
        shouldShowDesktopAccountLiveChatLauncher(route, route, { featureEnabled: true }),
        true,
        `Expected desktop account Live Chat launcher ON for ${route}`
      )
      // Strict OFF when NEXT_PUBLIC_LIVE_CHAT_ENABLED !== 'true'
      assert.equal(
        shouldShowDesktopAccountLiveChatLauncher(route, route, { featureEnabled: false }),
        false,
        `Expected desktop account Live Chat launcher OFF when flag=false for ${route}`
      )
    }

    // 2. Full-screen chat routes MUST NOT show duplicate floating launcher or drawer
    for (const fullScreenRoute of [
      '/account/messages',
      '/account/messages?productId=prod_1',
      '/account/chat-history',
    ]) {
      assert.equal(isLiveChatFullScreenMessagesRoute(fullScreenRoute), true)
      assert.equal(
        shouldShowDesktopAccountLiveChatLauncher(fullScreenRoute, fullScreenRoute, {
          featureEnabled: true,
        }),
        false,
        `Must suppress duplicate floating launcher on ${fullScreenRoute}`
      )
    }

    // 3. Payment, checkout, auth, preview, and non-account routes MUST stay false
    for (const blockedRoute of [
      '/checkout',
      '/pay/token_123',
      '/pay/deposit/custom-cuban',
      '/payit/42/secret',
      '/account/checkout-resume',
      '/account/preview-orders/view_1',
      '/preview/landing/1',
      '/account/login',
      '/account/reset-password',
      '/',
      '/shop',
    ]) {
      assert.equal(
        shouldShowDesktopAccountLiveChatLauncher(blockedRoute, blockedRoute, {
          featureEnabled: true,
        }),
        false,
        `Must stay false on ${blockedRoute}`
      )
    }

    // 4. Dual-source safety: browserPathname overrides stale routerPathname
    assert.equal(
      shouldShowDesktopAccountLiveChatLauncher('/account', '/account/messages', {
        featureEnabled: true,
      }),
      false
    )
    assert.equal(
      shouldShowDesktopAccountLiveChatLauncher('/account/orders', '/checkout', {
        featureEnabled: true,
      }),
      false
    )
    assert.equal(
      shouldShowDesktopAccountLiveChatLauncher('/_not-found', '/account/orders', {
        featureEnabled: true,
      }),
      true
    )

    // 5. Default unset env returns false
    const prevEnv = process.env.NEXT_PUBLIC_LIVE_CHAT_ENABLED
    try {
      delete process.env.NEXT_PUBLIC_LIVE_CHAT_ENABLED
      assert.equal(shouldShowDesktopAccountLiveChatLauncher('/account', '/account'), false)
      assert.equal(shouldShowDesktopAccountLiveChatLauncher('/account/orders', '/account/orders'), false)
    } finally {
      if (prevEnv === undefined) {
        delete process.env.NEXT_PUBLIC_LIVE_CHAT_ENABLED
      } else {
        process.env.NEXT_PUBLIC_LIVE_CHAT_ENABLED = prevEnv
      }
    }

    // 6. FloatingContactWidget & LiveChatProvider source wiring verification (zero backdrop-blur, desktop-only after mount -> 0 hydration mismatch)
    const widgetSrc = readFileSync(
      path.join(WEB_SRC, 'components/storefront/FloatingContactWidget.tsx'),
      'utf8'
    )
    const providerSrc = readFileSync(
      path.join(WEB_SRC, 'components/live-chat/LiveChatProvider.tsx'),
      'utf8'
    )
    assert.ok(widgetSrc.includes('shouldShowDesktopAccountLiveChatLauncher(pathname, browserPathname)'))
    assert.ok(widgetSrc.includes('const showContact = layoutMode !== \'hidden\' || showDesktopAccountLiveChat'))
    assert.ok(widgetSrc.includes('if (layoutMode === \'hidden\' && !showDesktopAccountLiveChat) return'))
    assert.ok(widgetSrc.includes('accountDesktopOnlyLauncher'))
    assert.ok(providerSrc.includes('isLiveChatFullScreenMessagesRoute('))
    assert.equal(/backdrop-blur|backdrop-filter/i.test(widgetSrc), false)
  })
})

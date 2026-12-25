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
  computeMaxSequenceId,
  consumeChatEventStream,
  createSseFrameParser,
  formatExternalChannelBadge,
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
  setLiveChatAuthHint,
  upsertOptimisticMessage,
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
    channel: 'web_live_chat',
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

    // Upsert respecting active channel filter ('web_live_chat' ignores whatsapp)
    const filteredOut = applyStreamEvent(state, { type: 'message.upserted', message: m2 }, 'web_live_chat')
    assert.equal(filteredOut.messages.length, 1)

    // Upsert on 'all' adds message
    state = applyStreamEvent(state, { type: 'message.upserted', message: m2 }, 'all')
    assert.equal(state.messages.length, 2)
    assert.equal(formatExternalChannelBadge(state.messages[1]!.channel), 'via WhatsApp')
    assert.equal(formatExternalChannelBadge('web_live_chat'), null)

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

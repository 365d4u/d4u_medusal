import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import ts from 'typescript'
import { preprocessImageForDirectUpload } from '../src/lib/browser-image-preprocess.ts'
import { GET as getNoticeGuest } from '../src/app/account/api/chat-notice/[token]/guest/route.ts'
import { POST as postNoticeGuestSession } from '../src/app/account/api/chat-notice/[token]/guest-session/route.ts'
import {
  consumeNoticeHandoff,
  readChatNoticeGuest,
  rememberNoticeHandoff,
} from '../src/lib/chat-notice.ts'
import {
  evaluateLiveChatAutoProbe,
  isCopyFreeOfTechnicalJargon,
  isLiveChatPaymentRoute,
} from '../src/lib/live-chat/guards.ts'
import {
  NoticeGuestApiError,
  NoticeGuestSessionManager,
  completeNoticeGuestUpload,
  consumeNoticeGuestStream,
  fetchNoticeGuestMediaUrl,
  fetchNoticeGuestMessages,
  isTerminalNoticeGuestError,
  mapNoticeGuestUiError,
  prepareNoticeGuestUpload,
  resolveNoticeDrawerHeaderSubtitle,
  resolveNoticeDrawerViewFromInfo,
  resolveNoticeGuestAnchorState,
  resolveNoticeTranscriptScrollAction,
  sendNoticeGuestMessage,
} from '../src/lib/live-chat/notice-guest-client.ts'
import { sanitizeGa4PageLocation } from '../src/lib/tracking/ga4.ts'

const TOKEN = 'G'.repeat(43)
const ORIGIN = 'https://www.365d4u.com'
const MASKED_EMAIL = 'a***@example.test'
const CHAT_API_BASE = 'https://chat.365d4u.com'

function createMemoryStorage() {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v)
    },
    removeItem: (k: string) => {
      map.delete(k)
    },
  }
}

test('GET /account/api/chat-notice/[token]/guest proxies ?guest=1 with no-store, no-referrer, and zero Set-Cookie', async (t) => {
  process.env.MEDUSA_PUBLISHABLE_KEY = 'pk_test_guest'
  process.env.MEDUSA_BACKEND_URL = 'http://127.0.0.1:9000'

  let upstreamStatus = 200
  let upstreamBody: Record<string, unknown> = {}
  let upstreamHeaders: Record<string, string> = {}
  let expectBearer: string | null = null

  const mockFetch = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, `http://127.0.0.1:9000/store/account/chat-notice/${TOKEN}?guest=1`)
    assert.equal(init.method, 'GET')
    const headers = new Headers(init.headers)
    assert.equal(headers.get('x-publishable-api-key'), 'pk_test_guest')
    assert.equal(headers.get('authorization'), expectBearer)
    return new Response(JSON.stringify(upstreamBody), {
      status: upstreamStatus,
      headers: { 'Content-Type': 'application/json', ...upstreamHeaders },
    })
  })

  const run = (tok = TOKEN, cookie?: string) =>
    getNoticeGuest(
      new Request(`${ORIGIN}/account/api/chat-notice/${tok}/guest`, {
        headers: cookie ? { cookie } : {},
      }),
      { params: Promise.resolve({ token: tok }) }
    )

  // Invalid token short-circuits without hitting upstream or setting cookies.
  const invalidRes = await run('short-bad-token')
  assert.equal(invalidRes.status, 200)
  assert.equal(invalidRes.headers.get('set-cookie'), null)
  assert.match(invalidRes.headers.get('cache-control') ?? '', /no-store/)
  assert.equal(invalidRes.headers.get('referrer-policy'), 'no-referrer')
  assert.deepEqual(await invalidRes.json(), {
    status: 'not_found',
    guest_access_mode: 'unavailable',
  })
  assert.equal(mockFetch.mock.callCount(), 0)

  // Unauthenticated guest_ready response.
  expectBearer = null
  upstreamStatus = 200
  upstreamBody = {
    status: 'valid',
    masked_email: MASKED_EMAIL,
    account_match: null,
    guest_access_mode: 'guest_ready',
    guest_expires_at: '2027-01-03T12:00:00Z',
    expires_at: '2027-01-07T12:00:00Z',
    anchor_message_id: 'msg_anchor_1',
  }
  const guestRes = await run()
  assert.equal(guestRes.status, 200)
  assert.equal(guestRes.headers.get('set-cookie'), null)
  assert.match(guestRes.headers.get('cache-control') ?? '', /no-store/)
  assert.equal(guestRes.headers.get('referrer-policy'), 'no-referrer')
  assert.deepEqual(await guestRes.json(), upstreamBody)

  // Existing customer cookie forwards Bearer; upstream 401 NEVER clears or writes cookies.
  expectBearer = 'Bearer expired_jwt'
  upstreamStatus = 401
  upstreamBody = { code: 'UNAUTHORIZED', message: 'Unauthorized' }
  const unauthRes = await run(TOKEN, 'd4u_cust_at=expired_jwt; d4u_cust_rt=rt_should_stay')
  assert.equal(unauthRes.status, 401)
  assert.equal(unauthRes.headers.get('set-cookie'), null)
  assert.deepEqual(await unauthRes.json(), { code: 'AUTH_REQUIRED' })

  // 429 forwards retry_after_seconds and Retry-After without Set-Cookie.
  expectBearer = null
  upstreamStatus = 429
  upstreamBody = { code: 'RATE_LIMITED', retry_after_seconds: 12 }
  upstreamHeaders = { 'Retry-After': '12' }
  const rateRes = await run()
  assert.equal(rateRes.status, 429)
  assert.equal(rateRes.headers.get('retry-after'), '12')
  assert.equal(rateRes.headers.get('set-cookie'), null)
  assert.deepEqual(await rateRes.json(), { code: 'RATE_LIMITED', retry_after_seconds: 12 })

  // Unvalidated extra fields fail closed with 503.
  upstreamStatus = 200
  upstreamHeaders = {}
  upstreamBody = { status: 'expired', guest_access_mode: 'unavailable', leaked: 'secret' }
  const badShapeRes = await run()
  assert.equal(badShapeRes.status, 503)
  assert.equal(badShapeRes.headers.get('set-cookie'), null)
})

test('POST /account/api/chat-notice/[token]/guest-session enforces CSRF, empty {}, zero Set-Cookie, and all error codes', async (t) => {
  process.env.MEDUSA_PUBLISHABLE_KEY = 'pk_test_guest'
  process.env.MEDUSA_BACKEND_URL = 'http://127.0.0.1:9000'

  let upstreamStatus = 200
  let upstreamBody: Record<string, unknown> = {}
  let upstreamHeaders: Record<string, string> = {}

  const mockFetch = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, `http://127.0.0.1:9000/store/account/chat-notice/${TOKEN}/guest-session`)
    assert.equal(init.method, 'POST')
    assert.equal(init.body, '{}')
    return new Response(JSON.stringify(upstreamBody), {
      status: upstreamStatus,
      headers: { 'Content-Type': 'application/json', ...upstreamHeaders },
    })
  })

  const post = (opts?: {
    token?: string
    origin?: string
    contentType?: string
    body?: string
    cookie?: string
  }) =>
    postNoticeGuestSession(
      new Request(`${ORIGIN}/account/api/chat-notice/${opts?.token ?? TOKEN}/guest-session`, {
        method: 'POST',
        headers: {
          origin: opts?.origin ?? ORIGIN,
          'content-type': opts?.contentType ?? 'application/json',
          ...(opts?.cookie ? { cookie: opts.cookie } : {}),
        },
        body: opts?.body ?? '{}',
      }),
      { params: Promise.resolve({ token: opts?.token ?? TOKEN }) }
    )

  // Cross-origin rejected (403).
  assert.equal((await post({ origin: 'https://evil.example' })).status, 403)
  // Non-JSON Content-Type rejected (415).
  assert.equal((await post({ contentType: 'text/plain' })).status, 415)
  // Non-empty body rejected (400).
  assert.equal((await post({ body: JSON.stringify({ customer_id: 'cus_1' }) })).status, 400)
  // Invalid token rejected (404).
  assert.equal((await post({ token: 'bad' })).status, 404)
  assert.equal(mockFetch.mock.callCount(), 0)

  // Valid 200 session exchange.
  upstreamStatus = 200
  upstreamBody = {
    token: 'scoped.jwt.value',
    expires_at: '2027-01-01T12:10:00Z',
    guest_expires_at: '2027-01-03T12:00:00Z',
    chat_api_base_url: CHAT_API_BASE,
    anchor_message_id: 'msg_anchor_1',
  }
  const okRes = await post()
  assert.equal(okRes.status, 200)
  assert.equal(okRes.headers.get('set-cookie'), null)
  assert.match(okRes.headers.get('cache-control') ?? '', /no-store/)
  assert.equal(okRes.headers.get('referrer-policy'), 'no-referrer')
  assert.deepEqual(await okRes.json(), upstreamBody)

  // 403 GUEST_WINDOW_EXPIRED, 403 WRONG_ACCOUNT, 410 NOTICE_REVOKED, 409 NOTICE_UNAVAILABLE, 401 AUTH_REQUIRED.
  for (const [status, code] of [
    [403, 'GUEST_WINDOW_EXPIRED'],
    [403, 'WRONG_ACCOUNT'],
    [410, 'NOTICE_REVOKED'],
    [410, 'NOTICE_EXPIRED'],
    [409, 'NOTICE_UNAVAILABLE'],
  ] as const) {
    upstreamStatus = status
    upstreamBody = { code, message: 'internal detail should not leak' }
    const res = await post({ cookie: 'd4u_cust_at=existing' })
    assert.equal(res.status, status)
    assert.equal(res.headers.get('set-cookie'), null)
    assert.deepEqual(await res.json(), { code })
  }

  // 401 keeps existing cookies untouched (zero Set-Cookie).
  upstreamStatus = 401
  upstreamBody = { code: 'UNAUTHORIZED' }
  const res401 = await post({ cookie: 'd4u_cust_at=stale; d4u_cust_rt=keepme' })
  assert.equal(res401.status, 401)
  assert.equal(res401.headers.get('set-cookie'), null)
  assert.deepEqual(await res401.json(), { code: 'AUTH_REQUIRED' })

  // 429 propagates Retry-After and retry_after_seconds.
  upstreamStatus = 429
  upstreamBody = { code: 'RATE_LIMITED', retry_after_seconds: 25 }
  upstreamHeaders = { 'Retry-After': '25' }
  const res429 = await post()
  assert.equal(res429.status, 429)
  assert.equal(res429.headers.get('retry-after'), '25')
  assert.equal(res429.headers.get('set-cookie'), null)
  assert.deepEqual(await res429.json(), { code: 'RATE_LIMITED', retry_after_seconds: 25 })
})

test('sessionStorage notice handoff is one-shot, TTL-bounded, never uses localStorage, and preserves GA4/payment guards', () => {
  const sessionStore = createMemoryStorage()
  const now = 1_700_000_000_000

  assert.equal(rememberNoticeHandoff(TOKEN, sessionStore, now), true)
  assert.equal(sessionStore.map.size, 1)
  assert.deepEqual(consumeNoticeHandoff(sessionStore, now + 10_000), {
    kind: 'token',
    token: TOKEN,
  })
  // One-shot consumption removes entry immediately.
  assert.equal(consumeNoticeHandoff(sessionStore, now + 10_000), null)

  // Expired handoff returns null.
  rememberNoticeHandoff(TOKEN, sessionStore, now)
  assert.equal(consumeNoticeHandoff(sessionStore, now + 121_000), null)

  // Invalid token writes safe marker without storing untrusted raw string.
  rememberNoticeHandoff('not-a-valid-token', sessionStore, now)
  assert.equal(
    sessionStore.map.get('d4u.chat.noticeHandoff')?.includes('not-a-valid-token'),
    false
  )
  assert.deepEqual(consumeNoticeHandoff(sessionStore, now + 1_000), {
    kind: 'invalid',
  })

  // Existing GA4 redaction, notice probe suppression, and payment route guards stay intact.
  const noticePath = `/account/messages/notice/${TOKEN}`
  assert.equal(
    sanitizeGa4PageLocation(noticePath).page_path,
    '/account/messages/notice/[redacted]'
  )
  assert.equal(
    evaluateLiveChatAutoProbe({
      pathname: noticePath,
      sessionVersion: 1,
      hasAuthHint: true,
      availability: 'idle',
      lastProbedKey: null,
    }).action,
    'skip'
  )
  assert.equal(isLiveChatPaymentRoute('/checkout'), true)
  assert.equal(isLiveChatPaymentRoute('/pay/tok123'), true)
  assert.equal(isLiveChatPaymentRoute('/payit/12/tok123'), true)
  assert.equal(isLiveChatPaymentRoute('/'), false)
})

test('resolveNoticeDrawerViewFromInfo covers all 5 homepage drawer states accurately', () => {
  // State 1: Logged-in matching account -> full OmniLiveChat with anchor focus.
  assert.deepEqual(
    resolveNoticeDrawerViewFromInfo(TOKEN, {
      status: 'valid',
      masked_email: MASKED_EMAIL,
      account_match: true,
      guest_access_mode: 'unavailable',
      guest_expires_at: '2027-01-03T12:00:00Z',
      expires_at: '2027-01-07T12:00:00Z',
      anchor_message_id: 'msg_42',
    }),
    { kind: 'matched_account', anchorMessageId: 'msg_42' }
  )

  // State 2: Unauthenticated within 72h -> guest_ready.
  assert.deepEqual(
    resolveNoticeDrawerViewFromInfo(TOKEN, {
      status: 'valid',
      masked_email: MASKED_EMAIL,
      account_match: null,
      guest_access_mode: 'guest_ready',
      guest_expires_at: '2027-01-03T12:00:00Z',
      expires_at: '2027-01-07T12:00:00Z',
      anchor_message_id: 'msg_42',
    }),
    {
      kind: 'guest_ready',
      token: TOKEN,
      maskedEmail: MASKED_EMAIL,
      anchorMessageId: 'msg_42',
      guestExpiresAt: '2027-01-03T12:00:00Z',
    }
  )

  // State 3: Unauthenticated after 72h within 7d -> otp_required.
  assert.deepEqual(
    resolveNoticeDrawerViewFromInfo(TOKEN, {
      status: 'valid',
      masked_email: MASKED_EMAIL,
      account_match: null,
      guest_access_mode: 'otp_required_guest_expired',
      guest_expires_at: '2026-12-30T00:00:00Z',
      expires_at: '2027-01-04T00:00:00Z',
      anchor_message_id: 'msg_42',
    }),
    {
      kind: 'otp_required',
      token: TOKEN,
      maskedEmail: MASKED_EMAIL,
      anchorMessageId: 'msg_42',
      reason: 'expired_window',
    }
  )

  // State 4: Logged-in different account -> wrong_account (never clears login).
  assert.deepEqual(
    resolveNoticeDrawerViewFromInfo(TOKEN, {
      status: 'valid',
      masked_email: MASKED_EMAIL,
      account_match: false,
      guest_access_mode: 'unavailable',
      guest_expires_at: '2027-01-03T12:00:00Z',
      expires_at: '2027-01-07T12:00:00Z',
      anchor_message_id: null,
    }),
    {
      kind: 'wrong_account',
      token: TOKEN,
      maskedEmail: MASKED_EMAIL,
    }
  )

  // State 5: Expired / revoked / not_found -> unavailable (no OTP).
  for (const status of ['expired', 'revoked', 'not_found'] as const) {
    assert.deepEqual(
      resolveNoticeDrawerViewFromInfo(TOKEN, {
        status,
        guest_access_mode: 'unavailable',
      }),
      {
        kind: 'unavailable',
        token: TOKEN,
        canRecheck: false,
        reason: status,
      }
    )
  }

  // Valid link whose anchor is not yet backfilled -> unavailable with recheck option.
  assert.deepEqual(
    resolveNoticeDrawerViewFromInfo(TOKEN, {
      status: 'valid',
      masked_email: MASKED_EMAIL,
      account_match: null,
      guest_access_mode: 'unavailable',
      guest_expires_at: '2027-01-03T12:00:00Z',
      expires_at: '2027-01-07T12:00:00Z',
      anchor_message_id: null,
    }),
    {
      kind: 'unavailable',
      token: TOKEN,
      canRecheck: true,
      reason: 'anchor_pending',
    }
  )
})

test('NoticeGuestSessionManager enforces single-flight renewal, no loop near guest_expires_at, and terminal degradation', async () => {
  let clock = Date.parse('2027-01-01T12:00:00Z')
  let exchangeCalls = 0
  let nextExchangeResponse = () =>
    Response.json({
      token: `jwt_${exchangeCalls}`,
      expires_at: new Date(clock + 600_000).toISOString(),
      guest_expires_at: '2027-01-01T12:15:00Z', // 15 min remaining
      chat_api_base_url: CHAT_API_BASE,
      anchor_message_id: 'msg_anchor_1',
    })

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    if (url.endsWith(`/account/api/chat-notice/${TOKEN}/guest-session`)) {
      exchangeCalls += 1
      assert.equal(init?.method, 'POST')
      assert.equal(init?.body, '{}')
      await new Promise((r) => setTimeout(r, 10))
      return nextExchangeResponse()
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const manager = new NoticeGuestSessionManager(TOKEN, {
    fetchImpl: fakeFetch,
    nowMs: () => clock,
  })

  // 3 concurrent calls trigger only 1 single-flight POST.
  const [r1, r2, r3] = await Promise.all([
    manager.ensureSession(false),
    manager.ensureSession(false),
    manager.ensureSession(false),
  ])
  assert.equal(exchangeCalls, 1)
  assert.equal(r1.status, 'ready')
  assert.equal(r2.status, 'ready')
  assert.equal(r3.status, 'ready')
  assert.equal(manager.computeNextRenewalDelayMs(), 570_000)

  // Advance to 20s before JWT exp (12:09:40); guest window ends at 12:15:00.
  // Next JWT caps at guest_expires_at (12:15:00).
  clock = Date.parse('2027-01-01T12:09:40Z')
  nextExchangeResponse = () =>
    Response.json({
      token: 'jwt_final',
      expires_at: '2027-01-01T12:15:00Z',
      guest_expires_at: '2027-01-01T12:15:00Z',
      chat_api_base_url: CHAT_API_BASE,
      anchor_message_id: 'msg_anchor_1',
    })
  const renewed = await manager.ensureSession(false)
  assert.equal(exchangeCalls, 2)
  assert.equal(renewed.status, 'ready')
  if (renewed.status === 'ready') assert.equal(renewed.session.token, 'jwt_final')

  // Near guest_expires_at (12:14:40, 20s left) where JWT already covers until guest_expires_at:
  // MUST NOT loop-renew!
  clock = Date.parse('2027-01-01T12:14:40Z')
  assert.equal(manager.computeNextRenewalDelayMs(), null)
  const cached = await manager.ensureSession(false)
  assert.equal(cached.status, 'ready')
  assert.equal(exchangeCalls, 2)

  // Past guest_expires_at (12:15:01): clears session and returns guest_window_expired immediately.
  clock = Date.parse('2027-01-01T12:15:01Z')
  const expired = await manager.ensureSession(false)
  assert.equal(expired.status, 'guest_window_expired')
  assert.equal(manager.current, null)
  assert.equal(exchangeCalls, 2)
})

test('restricted guest APIs isolate endpoints/credentials, support upload+media URL+SSE+resync, and degrade on 410', async () => {
  const clock = Date.parse('2027-01-01T12:00:00Z')
  const requests: Array<{ url: string; method: string; auth: string | null; credentials?: RequestCredentials; body?: string; lastEventId?: string | null }> = []

  const sampleMessage = {
    id: 'msg_anchor_1',
    channel: 'live_chat',
    direction: 'outbound',
    senderRole: 'support',
    senderDisplayName: '365D4U Support',
    kind: 'media',
    text: 'Your custom pendant wax model is ready for review.',
    attachments: [{ uploadId: 'up_img_1', type: 'image', mediaState: 'ready', mimeType: 'image/jpeg', sizeBytes: 120000 }],
    reactions: [],
    isEdited: false,
    editedAt: null,
    isDeleted: false,
    recalledAt: null,
    context: null,
    deliveryStatus: 'delivered',
    occurredAt: '2027-01-01T11:55:00Z',
    sequenceId: '10',
  }

  const sseBody = new ReadableStream({
    start(controller) {
      const enc = new TextEncoder()
      controller.enqueue(
        enc.encode(
          ': keepalive\n\n' +
            `id: 11\nevent: message.upserted\ndata: ${JSON.stringify({ type: 'message.upserted', message: { ...sampleMessage, id: 'msg_11', sequenceId: '11', text: 'Thanks, we received your note!' } })}\n\n` +
            `event: resync.required\ndata: ${JSON.stringify({ type: 'resync.required' })}\n\n`
        )
      )
      controller.close()
    },
  })

  let failNextWith410 = false

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    requests.push({
      url,
      method: init?.method ?? 'GET',
      auth: headers.get('authorization'),
      credentials: init?.credentials,
      body: typeof init?.body === 'string' ? init.body : undefined,
      lastEventId: headers.get('last-event-id'),
    })

    if (url.endsWith(`/account/api/chat-notice/${TOKEN}/guest-session`)) {
      return Response.json({
        token: 'guest_jwt_abc',
        expires_at: '2027-01-01T12:10:00Z',
        guest_expires_at: '2027-01-03T12:00:00Z',
        chat_api_base_url: CHAT_API_BASE,
        anchor_message_id: 'msg_anchor_1',
      })
    }

    assert.ok(url.startsWith(`${CHAT_API_BASE}/v1/chat/guest-notice/`), `Must stay in guest-notice scope: ${url}`)
    assert.equal(headers.get('authorization'), 'Bearer guest_jwt_abc')
    assert.equal(init?.credentials, 'omit')

    if (failNextWith410) {
      return Response.json({ code: 'NOTICE_REVOKED' }, { status: 410 })
    }

    if (url.includes('/messages') && init?.method === 'GET') {
      return Response.json({ messages: [sampleMessage], hasMore: false })
    }
    if (url.endsWith('/media/presign')) {
      return Response.json({
        uploadId: 'up_new_1',
        putUrl: 'https://r2.example.test/upload/up_new_1',
        headers: { 'Content-Type': 'image/jpeg', 'If-None-Match': '*' },
      })
    }
    if (url.endsWith('/media/complete')) {
      assert.deepEqual(JSON.parse(String(init?.body)), { upload_id: 'up_new_1' })
      return Response.json({ uploadId: 'up_new_1', type: 'image', mimeType: 'image/jpeg', sizeBytes: 4096 })
    }
    if (url.endsWith('/media/up_img_1/url')) {
      return Response.json({
        url: '/chat-api/v1/chat/media/up_img_1/play?ticket=hdr.sig',
        expires_at: '2027-01-01T12:05:00Z',
        mime_type: 'image/jpeg',
        type: 'image',
      })
    }
    if (url.endsWith('/messages') && init?.method === 'POST') {
      const parsed = JSON.parse(String(init?.body))
      assert.equal(parsed.context, undefined)
      assert.equal(parsed.replyToMessageId, undefined)
      assert.equal(headers.get('idempotency-key'), parsed.client_message_id)
      return Response.json(
        {
          ...sampleMessage,
          id: 'msg_12',
          direction: 'inbound',
          senderRole: 'customer',
          senderDisplayName: 'Customer',
          text: parsed.text,
          sequenceId: '12',
        },
        { status: 201 }
      )
    }
    if (url.includes('/stream')) {
      return new Response(sseBody, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }
    throw new Error(`Unhandled URL: ${url}`)
  }

  const manager = new NoticeGuestSessionManager(TOKEN, {
    fetchImpl: fakeFetch,
    nowMs: () => clock,
  })

  const page = await fetchNoticeGuestMessages(manager, { limit: 30 })
  assert.equal(page.messages.length, 1)

  const mediaUrl = await fetchNoticeGuestMediaUrl(manager, 'up_img_1')
  // Root-relative playback URL must be preserved directly without prepending chat_api_base_url.
  assert.equal(mediaUrl.url, '/chat-api/v1/chat/media/up_img_1/play?ticket=hdr.sig')

  const presigned = await prepareNoticeGuestUpload(manager, {
    mime_type: 'image/jpeg',
    file_name: 'photo.jpg',
    size_bytes: 4096,
  })
  assert.equal(presigned.uploadId, 'up_new_1')

  const completed = await completeNoticeGuestUpload(manager, 'up_new_1')
  assert.equal(completed.uploadId, 'up_new_1')

  const sent = await sendNoticeGuestMessage(manager, {
    client_message_id: 'cmid_guest_1',
    text: 'Looks great, please proceed!',
    upload_ids: ['up_new_1'],
  })
  assert.equal(sent.id, 'msg_12')

  const seenEvents: string[] = []
  const abortController = new AbortController()
  await consumeNoticeGuestStream(manager, {
    lastEventId: '10',
    signal: abortController.signal,
    onEvent: (event) => {
      seenEvents.push(event.type)
    },
  })
  assert.deepEqual(seenEvents, ['message.upserted', 'resync.required'])
  const streamReq = requests.find((r) => r.url.includes('/stream'))
  assert.equal(streamReq?.lastEventId, '10')

  // Runtime 410 immediately wipes in-memory guest session and classifies as terminal unavailable.
  failNextWith410 = true
  await assert.rejects(
    () => fetchNoticeGuestMessages(manager),
    (err: unknown) => {
      assert.equal(isTerminalNoticeGuestError(err), 'unavailable')
      return true
    }
  )
  assert.equal(manager.current, null)

  // Verify zero technical jargon in user-facing error copy.
  for (const code of [
    'RATE_LIMITED',
    'INVALID_INPUT',
    'INVALID_VIDEO',
    'UPLOAD_NOT_READY',
    'IDEMPOTENCY_CONFLICT',
    'MEDIA_UNAVAILABLE',
    'NOTICE_UNAVAILABLE',
    'CHAT_UNAVAILABLE',
  ]) {
    const msg = mapNoticeGuestUiError(new NoticeGuestApiError(400, code))
    assert.equal(isCopyFreeOfTechnicalJargon(msg), true, `Jargon detected in: ${msg}`)
  }
})

test('readChatNoticeGuest handles 401 without throwing and maps 429 Retry-After', async () => {
  const res401 = await readChatNoticeGuest(TOKEN, {
    fetchImpl: async () => Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 }),
  })
  assert.deepEqual(res401, { ok: false, kind: 'auth_error' })

  const res429 = await readChatNoticeGuest(TOKEN, {
    fetchImpl: async () =>
      new Response(JSON.stringify({ code: 'RATE_LIMITED' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '18' },
      }),
  })
  assert.deepEqual(res429, { ok: false, kind: 'rate_limited', retryAfterSeconds: 18 })
})

test('NoticeLiveChatDrawer renders multi-image attachments in a single-column vertical stack and uses solid Obsidian sign-in bar', () => {
  const drawerSource = readFileSync(
    path.join(
      process.cwd(),
      'src/components/live-chat/NoticeLiveChatDrawer.tsx'
    ),
    'utf8'
  )

  const galleryStart = drawerSource.indexOf('function NoticeGuestMediaGallery(')
  const galleryEnd = drawerSource.indexOf('function NoticeOtpStepForm(')
  assert.ok(galleryStart > 0 && galleryEnd > galleryStart)
  const gallerySection = drawerSource.slice(galleryStart, galleryEnd)

  // Multi-image messages must render one by one vertically (no 2-column grid collage split).
  assert.match(gallerySection, /data-testid="notice-guest-media-list"/)
  assert.match(gallerySection, /className="space-y-2"/)
  assert.match(gallerySection, /images\.map\(\(img\) => \(/)
  assert.doesNotMatch(gallerySection, /grid-cols-2/)
  assert.doesNotMatch(gallerySection, /col-span-2/)
  assert.doesNotMatch(gallerySection, /notice-guest-media-grid-3/)

  // Each image tile renders full-width at natural aspect ratio with click-to-zoom lightbox and zero backdrop-blur.
  assert.match(drawerSource, /className="block h-auto w-full/)
  assert.match(drawerSource, /data-testid="notice-guest-media-lightbox"/)
  assert.doesNotMatch(drawerSource, /backdrop-blur/)

  // Prominent Obsidian (#0b0b0b) sign-in bar with high-contrast white CTA and inline OTP unlock.
  const signInBarStart = drawerSource.indexOf('data-testid="notice-guest-signin-bar"')
  const signInBarEnd = drawerSource.indexOf('data-testid="notice-guest-transcript"')
  assert.ok(signInBarStart > 0 && signInBarEnd > signInBarStart)
  const signInBarSection = drawerSource.slice(signInBarStart, signInBarEnd)
  assert.match(signInBarSection, /bg-\[#0b0b0b\]/)
  assert.match(signInBarSection, /bg-white text-\[#0b0b0b\]/)
  assert.match(signInBarSection, /data-testid="notice-guest-signin-toggle"/)
  assert.match(signInBarSection, /data-testid="notice-guest-inline-otp"/)

  // Support naming consistency: NoticeLiveChatDrawer & ContactChannelMenuPanel use Support instead of Concierge.
  assert.match(drawerSource, /365D4U Support/)
  assert.doesNotMatch(drawerSource, /concierge/i)

  const contactMenuSource = readFileSync(
    path.join(
      process.cwd(),
      'src/components/storefront/ContactChannelMenuPanel.tsx'
    ),
    'utf8'
  )
  assert.match(contactMenuSource, /24\/7 Support · Order History/)
  assert.doesNotMatch(contactMenuSource, /24\/7 Concierge · View History/)

  // MobileBottomTabBar preserves floating pill capsule with transparent non-blocking outer wrapper and approved light frosted-glass pill dock.
  const tabBarSource = readFileSync(
    path.join(process.cwd(), 'src/components/layout/MobileBottomTabBar.tsx'),
    'utf8'
  )
  assert.match(tabBarSource, /data-testid="mobile-bottom-tabbar"/)
  assert.match(tabBarSource, /pointer-events-none fixed inset-x-0 bottom-0/)
  assert.match(tabBarSource, /bg-transparent px-3 pb-\[max\(0\.5rem,env\(safe-area-inset-bottom\)\)\] md:hidden/)
  assert.match(tabBarSource, /data-testid="mobile-bottom-tabbar-dock"/)
  assert.match(tabBarSource, /backdrop-blur-md backdrop-saturate-150/)
  assert.match(tabBarSource, /WebkitBackdropFilter:\s*'blur\(12px\) saturate\(150%\)'/)
  assert.match(tabBarSource, /bg-white\/95[\s\S]*supports-\[backdrop-filter:blur\(1px\)\]:bg-white\/76/)
  assert.doesNotMatch(tabBarSource, /pt-\[14px\]/)

  // OmniLiveChat (logged-in state) also stacks attachments vertically in a single column.
  const omniSource = readFileSync(
    path.join(process.cwd(), 'src/components/live-chat/OmniLiveChat.tsx'),
    'utf8'
  )
  assert.match(
    omniSource,
    /message\.attachments\.length > 0 \? \(\s*<div className="space-y-2">\s*\{message\.attachments\.map/
  )
})

test('NoticeLiveChatDrawer batch multi-anchor support preserves all 2–5 cards in order and pins first card to top on initial load', () => {
  // Single notice anchor detection
  const singleState = resolveNoticeGuestAnchorState(
    [{ id: 'msg_1', senderRole: 'support' }],
    'msg_1'
  )
  assert.deepEqual(singleState.anchorIds, ['msg_1'])
  assert.equal(singleState.isBatch, false)
  assert.equal(resolveNoticeDrawerHeaderSubtitle('guest_ready', singleState.isBatch), 'Order Update · Quick Reply')

  // Batch notice (3 orders) before customer reply -> all 3 preserved in order, isBatch=true
  const batchInitial = resolveNoticeGuestAnchorState(
    [
      { id: 'msg_1', senderRole: 'support' },
      { id: 'msg_2', senderRole: 'support' },
      { id: 'msg_3', senderRole: 'support' },
    ],
    'msg_1'
  )
  assert.deepEqual(batchInitial.anchorIds, ['msg_1', 'msg_2', 'msg_3'])
  assert.equal(batchInitial.isBatch, true)
  assert.equal(
    resolveNoticeDrawerHeaderSubtitle('guest_ready', batchInitial.isBatch),
    'Order Updates · Quick Reply'
  )

  // Batch notice after customer reply and subsequent support reply -> only leading 3 are anchors
  const batchWithReplies = resolveNoticeGuestAnchorState(
    [
      { id: 'msg_1', senderRole: 'support' },
      { id: 'msg_2', senderRole: 'support' },
      { id: 'msg_3', senderRole: 'support' },
      { id: 'msg_cust_4', senderRole: 'customer' },
      { id: 'msg_sup_5', senderRole: 'support' },
    ],
    'msg_1'
  )
  assert.deepEqual(batchWithReplies.anchorIds, ['msg_1', 'msg_2', 'msg_3'])
  assert.equal(batchWithReplies.isBatch, true)

  // Scroll behavior: initial load and resync ALWAYS pin to top (scrollTop = 0); only customer send / live reply scroll to bottom
  assert.equal(resolveNoticeTranscriptScrollAction('initial'), 'top')
  assert.equal(resolveNoticeTranscriptScrollAction('resync'), 'top')
  assert.equal(resolveNoticeTranscriptScrollAction('customer_send'), 'bottom')
  assert.equal(resolveNoticeTranscriptScrollAction('live_reply'), 'bottom')
  assert.equal(resolveNoticeTranscriptScrollAction('load_older'), 'preserve')

  // Drawer source verifies batch scope, top pinning, minimalist bubble (no Order Update badges or white sub-cards), and isolation from full-history endpoints
  const drawerSource = readFileSync(
    path.join(process.cwd(), 'src/components/live-chat/NoticeLiveChatDrawer.tsx'),
    'utf8'
  )
  assert.match(drawerSource, /resolveNoticeGuestAnchorState/)
  assert.match(drawerSource, /resolveNoticeTranscriptScrollAction/)
  assert.match(drawerSource, /resolveNoticeDrawerHeaderSubtitle/)
  assert.match(drawerSource, /data-notice-scope=\{isBatchNotice \? 'batch' : 'single'\}/)
  assert.doesNotMatch(drawerSource, /notice-batch-anchor-badge-/)
  assert.doesNotMatch(drawerSource, /notice-anchor-badge/)
  assert.doesNotMatch(drawerSource, /Order Update · \$\{anchorIndex/)
  assert.doesNotMatch(drawerSource, /msg\.cards\?\.map/)
  assert.doesNotMatch(drawerSource, /\/v1\/chat\/messages/)
  assert.doesNotMatch(drawerSource, /backdrop-blur/)
})

test('guest uploads sign and PUT optimized photos, preserve GIF/video bytes and respect cancellation', async () => {
  // Exercise the drawer callback without rendering the session, transcript or SSE hooks.
  const drawer = readFileSync('src/components/live-chat/NoticeLiveChatDrawer.tsx', 'utf8')
  const callback = drawer.slice(drawer.indexOf('const uploadSingleFile'), drawer.indexOf('const handleFileChange'))
  const { outputText } = ts.transpileModule(callback, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  })
  const photo = new File(['original photo'], 'photo.jpg', { type: 'image/jpeg' })
  const webp = new Blob(['small'], { type: 'image/webp' })
  const gif = new File(['GIF89a'], 'motion.gif', { type: 'image/gif' })
  const video = new File(['mp4'], 'clip.mp4', { type: 'video/mp4' })

  for (const file of [photo, gif, video]) {
    const controller = new AbortController()
    const calls: unknown[] = []
    const bindings = {
      useCallback: (fn: unknown) => fn,
      managerRef: { current: {} },
      pendingFilesRef: { current: new Map([['local', { file, controller }]]) },
      setPendingUploads: () => {},
      handleTerminalError: (err: unknown) => { throw err },
      preprocessImageForDirectUpload: async (input: File) => {
        calls.push('process')
        assert.equal(input, file)
        if (input === gif) return preprocessImageForDirectUpload(input)
        return { blob: webp, contentType: webp.type, filename: 'photo.webp', sizeBytes: webp.size }
      },
      prepareNoticeGuestUpload: async (_manager: unknown, metadata: unknown) => {
        calls.push(metadata)
        return { putUrl: 'signed', headers: {}, uploadId: 'upload' }
      },
      uploadBlobToPresignedUrl: async (url: string, _headers: unknown, body: Blob) => {
        assert.equal(body, file === photo ? webp : file)
        calls.push(url)
      },
      completeNoticeGuestUpload: async (_manager: unknown, id: string) => calls.push(id),
    }
    const upload = new Function(...Object.keys(bindings), outputText + '\nreturn uploadSingleFile')(
      ...Object.values(bindings)
    )
    const item = { localId: 'local', mimeType: file.type, mediaType: file === video ? 'video' : 'image' }
    await upload(item)
    const expected = file === photo ? webp : file
    assert.deepEqual(calls, [
      ...(file === video ? [] : ['process']),
      { mime_type: expected.type, file_name: file === photo ? 'photo.webp' : file.name, size_bytes: expected.size },
      'signed',
      'upload',
    ])

    if (file === photo) {
      calls.length = 0
      const pending = upload(item)
      controller.abort()
      await pending
      assert.deepEqual(calls, ['process'])
    }
  }
})

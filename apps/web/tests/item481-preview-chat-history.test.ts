import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import nextConfig from '../next.config.ts'
import { fetchChatHistory } from '../src/lib/account-api.ts'
import {
  handlePreviewExchange,
  handlePreviewResourceRead,
  PREVIEW_COOKIE_NAME_SECURE,
  resolvePreviewResourceUpstreamPath,
} from '../src/lib/preview-orders-bff.ts'
import {
  createPreviewChatMediaProbe,
  createPreviewScopedFetch,
  rewriteToPreviewApiPath,
} from '../src/lib/preview-orders-client.ts'
import {
  buildPreviewChatMediaUrl,
  isStorefrontPreviewApiPath,
  parsePreviewNavigateMessage,
  PREVIEW_HANDSHAKE_MESSAGE_TYPES,
  PRODUCTION_PREVIEW_PARENT_ORIGIN,
} from '../src/lib/preview-orders-path.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(THIS_DIR, '..')
const VALID_43_TOKEN = 'A'.repeat(43)
const VALID_43_VIEW = 'V'.repeat(43)
const VALID_43_CODE = 'C'.repeat(43)
const VALID_THREAD_KEY = 'T'.repeat(43)
const VALID_EARLIER_CURSOR = 'E'.repeat(64)
const VALID_MEDIA_KEY = 'M'.repeat(64)

const PROD_ENV = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://www.365d4u.com',
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
  STOREFRONT_PREVIEW_INTERNAL_SECRET: 'super-secret-internal-key',
}

describe('Item 481: Read-Only Preview Chat History BFF, Binary Media Proxy & Client Isolation', () => {
  it('Item 1210: reads all 426 Instagram-only messages in the scoped preview without a customer session', async () => {
    const history = Array.from({ length: 426 }, (_, i) => ({
      channel: 'instagram', side: i % 2 ? 'customer' : 'support',
      at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      text: 'message-' + i, attachment: null, media: [],
    }))
    let reads = 0
    const scoped = createPreviewScopedFetch(VALID_43_VIEW, async (input, init) => {
      const url = new URL(String(input), PROD_ENV.APP_ORIGIN)
      assert.equal(url.pathname, `/account/preview-orders/${VALID_43_VIEW}/api/chat-history`)
      assert.equal(init?.method, 'GET')
      assert.equal(init.cache, 'no-store')
      const headers = new Headers(init.headers)
      headers.set('cookie', `d4u_cust_at=customer; ${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}`)
      return handlePreviewResourceRead(new Request(url, { ...init, headers }),
        { view: VALID_43_VIEW, resource: ['chat-history'] },
        { env: PROD_ENV, fetchImpl: async (upstream, options) => {
          reads++
          const path = new URL(String(upstream))
          assert.equal(path.pathname, '/api/internal/storefront-preview/chat-history')
          assert.equal(options?.method, 'GET')
          const forwarded = new Headers(options.headers)
          assert.equal(forwarded.get('x-d4u-preview-session'), VALID_43_TOKEN)
          assert.equal(forwarded.has('authorization'), false)
          assert.equal(forwarded.has('cookie'), false)
          const channel = path.searchParams.get('channel') ?? 'all'
          const end = Number(path.searchParams.get('earlier') ?? history.length)
          const start = Math.max(0, end - 30)
          return Response.json({
            channel, messages: history.slice(start, end),
            earlier: start ? String(start).padStart(43, '0') : null,
          })
        } })
    })
    for (const channel of ['all', 'instagram']) {
      let cursor: string | null = null
      const messages = []
      do {
        const thread = !cursor && channel === 'all' ? null : channel
        const page = await fetchChatHistory(thread, cursor, new AbortController().signal, undefined, scoped)
        assert.equal(page.selected, channel)
        assert.ok(page.threads.some(row => row.channel === 'instagram'))
        messages.unshift(...page.messages)
        cursor = page.earlier
        assert.ok(reads <= 30)
      } while (cursor)
      assert.deepEqual(messages, history)
    }
    for (const path of ['/account/api/chat-session', '/v1/chat/messages', '/v1/chat/read',
      '/v1/chat/presence', '/v1/chat/stream', '/account/api/chat-history/read']) {
      for (const method of ['GET', 'POST']) assert.equal((await scoped(path, { method })).status, 403)
    }
    assert.equal(reads, 30)
  })

  it('Item 1210: bounds preview reads even when a WebView ignores abort and lacks throwIfAborted', async t => {
    t.mock.method(console, 'warn', () => {})
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
    const signal = new AbortController().signal
    Object.defineProperty(signal, 'throwIfAborted', { value: undefined })
    let calls = 0
    const scoped = createPreviewScopedFetch(VALID_43_VIEW, async () => {
      calls++
      return new Promise<Response>(() => {})
    })
    const result = fetchChatHistory(null, null, signal, undefined, scoped)
    t.mock.timers.tick(14_000)
    await Promise.resolve()
    t.mock.timers.tick(600)
    await Promise.resolve()
    t.mock.timers.tick(11_400)
    await assert.rejects(result, { code: 'TIMEOUT', transient: true })
    assert.equal(calls, 2)
  })

  it('explicitly preserves allowed_chat_history === true during exchange and fails closed when omitted or non-boolean', async () => {
    const nowMs = Date.parse('2026-12-22T08:00:00.000Z')
    const expiresAt = '2026-12-22T08:05:00.000Z'

    const exchangeWith = async (extra: Record<string, unknown>) =>
      handlePreviewExchange(
        new Request('https://www.365d4u.com/account/preview-orders/exchange', {
          method: 'POST',
          headers: {
            origin: 'https://www.365d4u.com',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ code: VALID_43_CODE }),
        }),
        {
          env: PROD_ENV,
          nowMs: () => nowMs,
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                preview_token: VALID_43_TOKEN,
                view_id: VALID_43_VIEW,
                expires_at: expiresAt,
                customer_summary: {
                  id: 'cus_elena',
                  email: 'elena@example.com',
                  first_name: 'Elena',
                  last_name: 'Vance',
                },
                authorized_order_kinds: ['standard', 'custom'],
                allowed_studio_orders: true,
                ...extra,
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            ),
        }
      )

    // Omitted -> false
    const omittedBody = (await (await exchangeWith({})).json()) as Record<string, unknown>
    assert.equal(omittedBody.allowed_chat_history, false)
    assert.equal('preview_token' in omittedBody, false)

    // Non-boolean truthy -> false
    const stringTrueBody = (await (await exchangeWith({ allowed_chat_history: 'true' })).json()) as Record<
      string,
      unknown
    >
    assert.equal(stringTrueBody.allowed_chat_history, false)

    // Explicit true -> true
    const allowedBody = (await (await exchangeWith({ allowed_chat_history: true })).json()) as Record<
      string,
      unknown
    >
    assert.equal(allowedBody.allowed_chat_history, true)
    assert.equal(allowedBody.allowed_studio_orders, true)
    assert.equal('preview_token' in allowedBody, false)
  })

  it('strictly allowlists ONLY GET chat-history and chat-history/media with tight query validation', async () => {
    // Valid chat-history queries
    const rootRes = resolvePreviewResourceUpstreamPath(['chat-history'], new URLSearchParams())
    assert.equal(rootRes.ok, true)
    if (rootRes.ok) {
      assert.equal(rootRes.upstreamPath, '/api/internal/storefront-preview/chat-history')
      assert.equal(rootRes.resourceKind, 'chat-history')
    }

    const threadRes = resolvePreviewResourceUpstreamPath(
      ['chat-history'],
      new URLSearchParams(`thread=${VALID_THREAD_KEY}`)
    )
    assert.equal(threadRes.ok, true)
    if (threadRes.ok) {
      assert.equal(
        threadRes.upstreamPath,
        `/api/internal/storefront-preview/chat-history?thread=${VALID_THREAD_KEY}`
      )
    }

    const earlierRes = resolvePreviewResourceUpstreamPath(
      ['chat-history'],
      new URLSearchParams(`thread=${VALID_THREAD_KEY}&earlier=${VALID_EARLIER_CURSOR}`)
    )
    assert.equal(earlierRes.ok, true)
    if (earlierRes.ok) {
      assert.equal(
        earlierRes.upstreamPath,
        `/api/internal/storefront-preview/chat-history?thread=${VALID_THREAD_KEY}&earlier=${VALID_EARLIER_CURSOR}`
      )
    }

    // Invalid chat-history queries -> 400 INVALID_PREVIEW_REQUEST
    for (const badQs of [
      `earlier=${VALID_EARLIER_CURSOR}`,
      `thread=too_short`,
      `thread=${VALID_THREAD_KEY}&thread=${VALID_THREAD_KEY}`,
      `thread=${VALID_THREAD_KEY}&earlier=bad`,
      `email=elena@example.com`,
      `customer_id=cus_1`,
      `crm_id=12345`,
      `channel=unknown`,
      `channel=instagram&channel=all`,
      `channel=all&thread=${VALID_THREAD_KEY}`,
      `limit=10`,
      `offset=0`,
      `thread=${VALID_THREAD_KEY}&extra=1`,
    ]) {
      const check = resolvePreviewResourceUpstreamPath(['chat-history'], new URLSearchParams(badQs))
      assert.equal(check.ok, false, `Expected 400 for chat-history?${badQs}`)
      if (!check.ok) {
        assert.equal(check.response.status, 400)
        assert.equal(((await check.response.json()) as { code?: string }).code, 'INVALID_PREVIEW_REQUEST')
      }
    }

    // Valid media query
    const mediaRes = resolvePreviewResourceUpstreamPath(
      ['chat-history', 'media'],
      new URLSearchParams(`key=${VALID_MEDIA_KEY}`)
    )
    assert.equal(mediaRes.ok, true)
    if (mediaRes.ok) {
      assert.equal(
        mediaRes.upstreamPath,
        `/api/internal/storefront-preview/chat-history/media?key=${VALID_MEDIA_KEY}`
      )
      assert.equal(mediaRes.resourceKind, 'chat-media')
    }

    // Invalid media queries -> 400 INVALID_PREVIEW_REQUEST
    for (const badMediaQs of [
      '',
      'key=short',
      `key=${VALID_MEDIA_KEY}&key=${VALID_MEDIA_KEY}`,
      `key=${VALID_MEDIA_KEY}&extra=1`,
      `url=https://img.3654u.top/a.jpg`,
    ]) {
      const check = resolvePreviewResourceUpstreamPath(
        ['chat-history', 'media'],
        new URLSearchParams(badMediaQs)
      )
      assert.equal(check.ok, false, `Expected 400 for chat-history/media?${badMediaQs}`)
      if (!check.ok) {
        assert.equal(check.response.status, 400)
        assert.equal(((await check.response.json()) as { code?: string }).code, 'INVALID_PREVIEW_REQUEST')
      }
    }

    // Unknown subpaths -> 403
    for (const badResource of [
      ['chat-history', 'send'],
      ['chat-history', 'media', 'extra'],
      ['chat-history', 'read'],
    ]) {
      const check = resolvePreviewResourceUpstreamPath(badResource, new URLSearchParams())
      assert.equal(check.ok, false)
      if (!check.ok) assert.equal(check.response.status, 403)
    }

    // Non-GET methods -> 403
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
      for (const [resource, suffix] of [
        [['chat-history'], 'chat-history'],
        [['chat-history', 'media'], `chat-history/media?key=${VALID_MEDIA_KEY}`],
      ] as const) {
        const res = await handlePreviewResourceRead(
          new Request(
            `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/${suffix}`,
            { method }
          ),
          { view: VALID_43_VIEW, resource: [...resource] },
          { env: PROD_ENV }
        )
        assert.equal(res.status, 403, `Expected 403 for ${method} ${suffix}`)
      }
    }
  })

  it('proxies chat-history JSON safely, strips customer auth & arbitrary upstream error fields, and preserves 400/401/403/404/409/429+Retry-After/503', async () => {
    // 200 success projection strips extra unknown fields and ignores customer cookies
    const captured: { headers: Headers | null } = { headers: null }
    const okRes = await handlePreviewResourceRead(
      new Request(
        `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/chat-history?thread=${VALID_THREAD_KEY}`,
        {
          method: 'GET',
          headers: {
            cookie: `d4u_cust_at=custA_jwt; ${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}`,
            authorization: 'Bearer custA_jwt',
            'x-d4u-preview-internal-secret': 'forged',
            'x-d4u-preview-session': 'forged',
            'x-chat-request-id': '01234567abcdef89',
            'x-chat-attempt': '1',
          },
        }
      ),
      { view: VALID_43_VIEW, resource: ['chat-history'] },
      {
        env: PROD_ENV,
        fetchImpl: async (url, init) => {
          assert.equal(
            String(url),
            `http://127.0.0.1:9000/api/internal/storefront-preview/chat-history?thread=${VALID_THREAD_KEY}`
          )
          captured.headers = new Headers(init?.headers)
          return new Response(
            JSON.stringify({
              threads: [
                {
                  key: VALID_THREAD_KEY,
                  channel: 'instagram',
                  instagram_handle: '365d4u',
                  last_at: '2026-12-20T12:00:00.000Z',
                  crm_internal_id: 'LEAK_ME_NOT',
                  account_label: 'support@custom365d.com',
                  avatar_url: 'https://private.example.test/agent.jpg',
                },
                {
                  key: 'W'.repeat(43), channel: 'whatsapp', instagram_handle: 'custom365d',
                  account_label: '+1 (617) 309-7363', last_at: '2026-12-19T12:00:00.000Z',
                },
                {
                  key: 'F'.repeat(43), channel: 'facebook', account_label: 'private@example.test',
                  last_at: '2026-12-18T12:00:00.000Z',
                },
              ],
              selected: VALID_THREAD_KEY,
              messages: [
                {
                  side: 'customer',
                  at: '2026-12-20T11:55:00.000Z',
                  text: 'Can I see the CAD render?',
                  attachment: 'image',
                  media: [
                    { type: 'image', key: VALID_MEDIA_KEY, originalUrl: 'https://secret.internal/x.jpg' },
                  ],
                  internal_note: 'SHOULD_BE_STRIPPED',
                },
              ],
              earlier: VALID_EARLIER_CURSOR,
              secret_debug: 'SHOULD_BE_STRIPPED',
            }),
            {
              status: 200,
              headers: {
                'content-type': 'application/json',
                'set-cookie': 'evil=1; Path=/',
              },
            }
          )
        },
      }
    )

    assert.equal(okRes.status, 200)
    assert.equal(okRes.headers.get('set-cookie'), null)
    assert.equal(okRes.headers.get('cache-control'), 'private, no-store')
    assert.equal(okRes.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(okRes.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(captured.headers?.get('cookie'), null)
    assert.equal(captured.headers?.get('authorization'), null)
    assert.equal(captured.headers?.get('x-d4u-preview-internal-secret'), 'super-secret-internal-key')
    assert.equal(captured.headers?.get('x-d4u-preview-session'), VALID_43_TOKEN)
    assert.equal(captured.headers?.get('x-d4u-preview-view'), VALID_43_VIEW)

    const okBody = (await okRes.json()) as Record<string, unknown>
    assert.equal('secret_debug' in okBody, false)
    assert.deepEqual(okBody, {
      threads: [
        {
          key: VALID_THREAD_KEY,
          channel: 'instagram',
          instagram_handle: '365d4u',
          last_at: '2026-12-20T12:00:00.000Z',
        },
        {
          key: 'W'.repeat(43), channel: 'whatsapp', instagram_handle: null,
          account_label: '+1 (617) 309-7363', last_at: '2026-12-19T12:00:00.000Z',
        },
        {
          key: 'F'.repeat(43), channel: 'facebook', instagram_handle: null,
          last_at: '2026-12-18T12:00:00.000Z',
        },
      ],
      selected: VALID_THREAD_KEY,
      messages: [
        {
          side: 'customer',
          at: '2026-12-20T11:55:00.000Z',
          text: 'Can I see the CAD render?',
          attachment: 'image',
          media: [{ type: 'image', key: VALID_MEDIA_KEY }],
        },
      ],
      earlier: VALID_EARLIER_CURSOR,
    })

    // Keep all authorized slots of a 30-file reply and still bound the response.
    const expanded = await handlePreviewResourceRead(
      new Request(`https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/chat-history`, {
        headers: { cookie: `${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}` },
      }),
      { view: VALID_43_VIEW, resource: ['chat-history'] },
      { env: PROD_ENV, fetchImpl: async () => Response.json({
        ...okBody,
        messages: [{
          ...okBody.messages[0], side: 'support',
          media: Array.from({length:31}, (_,i) => ({ type: 'image', key: VALID_MEDIA_KEY+i, originalUrl:'private' })),
        }],
      }) }
    )
    const reply = (await expanded.json()).messages[0]
    assert.equal(reply.side,'support')
    assert.equal(reply.media.length,30)
    assert.deepEqual(reply.media[29],{type:'image',key:VALID_MEDIA_KEY+'29'})

    // Empty missing_customer_email passes through cleanly
    const missingEmailRes = await handlePreviewResourceRead(
      new Request(
        `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/chat-history`,
        {
          method: 'GET',
          headers: { cookie: `${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}` },
        }
      ),
      { view: VALID_43_VIEW, resource: ['chat-history'] },
      {
        env: PROD_ENV,
        fetchImpl: async () =>
          Response.json({
            threads: [],
            selected: null,
            messages: [],
            earlier: null,
            empty_reason: 'missing_customer_email',
          }),
      }
    )
    assert.equal(missingEmailRes.status, 200)
    assert.deepEqual(await missingEmailRes.json(), {
      threads: [],
      selected: null,
      messages: [],
      earlier: null,
      empty_reason: 'missing_customer_email',
    })

    // Strict error code pass-through without leaking upstream body or Set-Cookie
    for (const [status, upstreamCode, expectedCode, upstreamHeaders, expectedRetryAfter] of [
      [400, 'INVALID_PREVIEW_REQUEST', 'INVALID_PREVIEW_REQUEST', {}, null],
      [401, 'PREVIEW_EXPIRED', 'PREVIEW_EXPIRED', {}, null],
      [403, 'READ_ONLY_PREVIEW_FORBIDDEN', 'READ_ONLY_PREVIEW_FORBIDDEN', {}, null],
      [404, 'CHAT_UNAVAILABLE', 'CHAT_UNAVAILABLE', {}, null],
      [404, 'CUSTOMER_NOT_FOUND', 'CUSTOMER_NOT_FOUND', {}, null],
      [409, 'CHAT_ACCOUNT_CONFLICT', 'CHAT_ACCOUNT_CONFLICT', {}, null],
      [429, 'RATE_LIMITED', 'RATE_LIMITED', { 'Retry-After': '15' }, '15'],
      [503, 'CHAT_UNAVAILABLE', 'CHAT_UNAVAILABLE', {}, null],
      [503, 'PREVIEW_UNAVAILABLE', 'PREVIEW_UNAVAILABLE', {}, null],
      [500, 'INTERNAL_STACK', 'PREVIEW_UNAVAILABLE', {}, null],
    ] as const) {
      const res = await handlePreviewResourceRead(
        new Request(
          `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/chat-history`,
          {
            method: 'GET',
            headers: { cookie: `${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}` },
          }
        ),
        { view: VALID_43_VIEW, resource: ['chat-history'] },
        {
          env: PROD_ENV,
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                code: upstreamCode,
                stack: 'PRIVATE_STACK_TRACE_MUST_NOT_LEAK',
                message: 'PRIVATE_DB_DETAIL',
              }),
              {
                status,
                headers: {
                  'content-type': 'application/json',
                  'set-cookie': 'evil=1',
                  ...upstreamHeaders,
                },
              }
            ),
        }
      )
      assert.equal(res.status, status === 500 ? 503 : status)
      assert.equal(res.headers.get('set-cookie'), null)
      assert.equal(res.headers.get('retry-after'), expectedRetryAfter)
      const json = (await res.json()) as Record<string, unknown>
      assert.equal(json.code, expectedCode)
      assert.equal('stack' in json, false)
      assert.equal(JSON.stringify(json).includes('PRIVATE_'), false)
    }
  })

  it('streams binary chat media BEFORE JSON parsing with strict Range, headers, CORP/CSP, and content-type checks', async () => {
    // 200 raw binary PNG bytes (non-JSON!)
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00])
    const mediaCaptured: { headers: Headers | null } = { headers: null }
    const imgRes = await handlePreviewResourceRead(
      new Request(
        `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/chat-history/media?key=${VALID_MEDIA_KEY}`,
        {
          method: 'GET',
          headers: {
            cookie: `d4u_cust_at=custA_secret; ${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}`,
            authorization: 'Bearer custA_secret',
          },
        }
      ),
      { view: VALID_43_VIEW, resource: ['chat-history', 'media'] },
      {
        env: PROD_ENV,
        fetchImpl: async (url, init) => {
          assert.equal(
            String(url),
            `http://127.0.0.1:9000/api/internal/storefront-preview/chat-history/media?key=${VALID_MEDIA_KEY}`
          )
          mediaCaptured.headers = new Headers(init?.headers)
          return new Response(pngBytes, {
            status: 200,
            headers: {
              'content-type': 'image/png',
              'content-length': String(pngBytes.byteLength),
              'accept-ranges': 'bytes',
              'set-cookie': 'evil=1',
            },
          })
        },
      }
    )

    assert.equal(imgRes.status, 200)
    assert.equal(mediaCaptured.headers?.get('accept-encoding'), 'identity')
    assert.equal(mediaCaptured.headers?.get('cookie'), null)
    assert.equal(mediaCaptured.headers?.get('authorization'), null)
    assert.equal(mediaCaptured.headers?.get('x-d4u-preview-session'), VALID_43_TOKEN)
    assert.equal(mediaCaptured.headers?.get('x-d4u-preview-view'), VALID_43_VIEW)
    assert.equal(imgRes.headers.get('content-type'), 'image/png')
    assert.equal(imgRes.headers.get('content-length'), String(pngBytes.byteLength))
    assert.equal(imgRes.headers.get('accept-ranges'), 'bytes')
    assert.equal(imgRes.headers.get('cache-control'), 'private, no-store')
    assert.equal(imgRes.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(imgRes.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(imgRes.headers.get('cross-origin-resource-policy'), 'same-origin')
    assert.equal(
      imgRes.headers.get('content-security-policy'),
      "default-src 'none'; media-src 'self'; sandbox"
    )
    assert.equal(imgRes.headers.get('set-cookie'), null)
    assert.deepEqual(new Uint8Array(await imgRes.arrayBuffer()), pngBytes)

    // 206 Partial Content video Range proxy
    const mp4Slice = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])
    let rangeForwarded: string | null = null
    const videoRes = await handlePreviewResourceRead(
      new Request(
        `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/chat-history/media?key=${VALID_MEDIA_KEY}`,
        {
          method: 'GET',
          headers: {
            cookie: `${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}`,
            range: 'bytes=0-7',
          },
        }
      ),
      { view: VALID_43_VIEW, resource: ['chat-history', 'media'] },
      {
        env: PROD_ENV,
        fetchImpl: async (_, init) => {
          rangeForwarded = new Headers(init?.headers).get('range')
          return new Response(mp4Slice, {
            status: 206,
            headers: {
              'content-type': 'video/mp4',
              'content-length': String(mp4Slice.byteLength),
              'content-range': 'bytes 0-7/1024',
              'accept-ranges': 'bytes',
            },
          })
        },
      }
    )

    assert.equal(rangeForwarded, 'bytes=0-7')
    assert.equal(videoRes.status, 206)
    assert.equal(videoRes.headers.get('content-type'), 'video/mp4')
    assert.equal(videoRes.headers.get('content-range'), 'bytes 0-7/1024')
    assert.equal(videoRes.headers.get('accept-ranges'), 'bytes')
    assert.deepEqual(new Uint8Array(await videoRes.arrayBuffer()), mp4Slice)

    // Invalid / multi-range / inverted Range headers rejected with 416 INVALID_RANGE before upstream fetch
    let upstreamTouched = false
    for (const badRange of ['bytes=0-10,20-30', 'bytes=500-100', 'items=0-5', 'bytes=-', 'bytes=-0', 'bytes=-000', '']) {
      const badRangeRes = await handlePreviewResourceRead(
        new Request(
          `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/chat-history/media?key=${VALID_MEDIA_KEY}`,
          {
            method: 'GET',
            headers: {
              cookie: `${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}`,
              range: badRange,
            },
          }
        ),
        { view: VALID_43_VIEW, resource: ['chat-history', 'media'] },
        {
          env: PROD_ENV,
          fetchImpl: async () => {
            upstreamTouched = true
            return new Response(pngBytes, { status: 200 })
          },
        }
      )
      assert.equal(badRangeRes.status, 416, `Expected 416 for Range: ${badRange}`)
      assert.equal(((await badRangeRes.json()) as { code?: string }).code, 'INVALID_RANGE')
    }
    assert.equal(upstreamTouched, false)

    // Disallowed content-type (SVG / HTML) rejected with 404 MEDIA_UNAVAILABLE
    for (const badType of ['image/svg+xml', 'text/html', 'application/octet-stream']) {
      const res = await handlePreviewResourceRead(
        new Request(
          `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/chat-history/media?key=${VALID_MEDIA_KEY}`,
          {
            method: 'GET',
            headers: { cookie: `${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}` },
          }
        ),
        { view: VALID_43_VIEW, resource: ['chat-history', 'media'] },
        {
          env: PROD_ENV,
          fetchImpl: async () =>
            new Response('<svg/>', {
              status: 200,
              headers: { 'content-type': badType, 'content-length': '6' },
            }),
        }
      )
      assert.equal(res.status, 404, `Expected 404 for ${badType}`)
      assert.equal(((await res.json()) as { code?: string }).code, 'MEDIA_UNAVAILABLE')
    }

    // Upstream 503 MEDIA_UNAVAILABLE & 409 CHAT_ACCOUNT_CONFLICT preserved
    for (const [status, code] of [
      [404, 'MEDIA_UNAVAILABLE'],
      [409, 'CHAT_ACCOUNT_CONFLICT'],
      [503, 'MEDIA_UNAVAILABLE'],
    ] as const) {
      const res = await handlePreviewResourceRead(
        new Request(
          `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/chat-history/media?key=${VALID_MEDIA_KEY}`,
          {
            method: 'GET',
            headers: { cookie: `${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}` },
          }
        ),
        { view: VALID_43_VIEW, resource: ['chat-history', 'media'] },
        {
          env: PROD_ENV,
          fetchImpl: async () =>
            Response.json({ code, extra: 'NO_LEAK' }, { status }),
        }
      )
      assert.equal(res.status, status)
      assert.deepEqual(await res.json(), { code })
    }
  })

  it('checks 206 bounds, declared length and the requested interval including suffixes and EOF clipping', async () => {
    for (const [range, partial, length, expected] of [
      ['bytes=0-3', 'bytes 8-5/4', '4', 404],
      ['bytes=1-4', 'bytes 1-4/4', '4', 404],
      ['bytes=0-3', 'bytes 0-3/8', '3', 404],
      ['bytes=0-3', 'bytes 0-3/8', null, 404],
      ['bytes=0-3', 'bytes 1-4/8', '4', 404],
      ['bytes=4-', 'bytes 4-7/9', '4', 404],
      ['bytes=-4', 'bytes 0-3/8', '4', 404],
      ['bytes=-4', 'bytes 4-7/8', '4', 206],
      ['bytes=-20', 'bytes 0-3/4', '4', 206],
      ['bytes=4-', 'bytes 4-7/8', '4', 206],
      ['bytes=4-99', 'bytes 4-7/8', '4', 206],
    ] as const) {
      const url = buildPreviewChatMediaUrl(VALID_43_VIEW, VALID_MEDIA_KEY)!
      const result = await handlePreviewResourceRead(
        new Request('https://www.365d4u.com' + url, {
          headers: { cookie: `${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}`, range },
        }),
        { view: VALID_43_VIEW, resource: ['chat-history', 'media'] },
        {
          env: PROD_ENV,
          fetchImpl: async () => new Response('clip', {
            status: 206,
            headers: {
              'content-type': 'video/mp4', 'content-range': partial,
              ...(length ? { 'content-length': length } : {}),
            },
          }),
        }
      )
      assert.equal(result.status, expected, range + ' -> ' + partial)
      if (expected === 404) assert.deepEqual(await result.json(), { code: 'MEDIA_UNAVAILABLE' })
      else assert.equal(await result.text(), 'clip')
    }
  })

  it('rechecks a failed media ticket once and expires only on 401/403, leaving 404 retryable', async () => {
    for (const status of [401, 403, 404, 503, 200]) {
      const expired: number[] = []
      const requests: Array<{ url: string; init?: RequestInit }> = []
      let cancelled = false
      const probe = createPreviewChatMediaProbe(VALID_43_VIEW, s => expired.push(s), async (url, init) => {
        requests.push({ url: String(url), init })
        return new Response(new ReadableStream({ cancel() { cancelled = true } }), { status })
      })
      await Promise.all([probe.check(VALID_MEDIA_KEY), probe.check('Z'.repeat(64))])
      assert.equal(requests.length, 1)
      assert.equal(requests[0].url, buildPreviewChatMediaUrl(VALID_43_VIEW, VALID_MEDIA_KEY))
      assert.equal(new Headers(requests[0].init?.headers).get('range'), 'bytes=0-0')
      assert.equal(requests[0].init?.redirect, 'error')
      assert.equal(cancelled, true)
      assert.deepEqual(expired, status === 401 || status === 403 ? [status] : [])
      probe.dispose()
    }
  })

  it('aborts a prior customer probe and ignores its late 401 after the view changes', async () => {
    let resolveOld!: (response: Response) => void
    const late = new Promise<Response>(resolve => { resolveOld = resolve })
    const expired: string[] = []
    const signals: AbortSignal[] = []
    const previous = createPreviewChatMediaProbe(VALID_43_VIEW, () => expired.push('previous'), async (_, init) => {
      signals.push(init!.signal!)
      return late // Simulate a fetch implementation delivering a response even after abort.
    })
    const pending = previous.check(VALID_MEDIA_KEY)
    previous.dispose()
    const current = createPreviewChatMediaProbe('B'.repeat(43), () => expired.push('current'),
      async () => Response.json({ code: 'MEDIA_UNAVAILABLE' }, { status: 404 }))
    await current.check(VALID_MEDIA_KEY)
    resolveOld(Response.json({ code: 'PREVIEW_EXPIRED' }, { status: 401 }))
    await pending
    assert.equal(signals[0].aborted, true)
    assert.deepEqual(expired, [])
    current.dispose()
  })

  it('rewrites chat-history client calls into view-scoped URLs and never calls /account/api/chat-history*', async () => {
    assert.equal(
      rewriteToPreviewApiPath(VALID_43_VIEW, '/account/api/chat-history'),
      `/account/preview-orders/${VALID_43_VIEW}/api/chat-history`
    )
    assert.equal(
      rewriteToPreviewApiPath(
        VALID_43_VIEW,
        `/account/api/chat-history?thread=${VALID_THREAD_KEY}&earlier=${VALID_EARLIER_CURSOR}`
      ),
      `/account/preview-orders/${VALID_43_VIEW}/api/chat-history?thread=${VALID_THREAD_KEY}&earlier=${VALID_EARLIER_CURSOR}`
    )
    assert.equal(
      rewriteToPreviewApiPath(
        VALID_43_VIEW,
        `/account/api/chat-history/media?key=${VALID_MEDIA_KEY}`
      ),
      `/account/preview-orders/${VALID_43_VIEW}/api/chat-history/media?key=${VALID_MEDIA_KEY}`
    )
    assert.equal(
      rewriteToPreviewApiPath(VALID_43_VIEW, `/account/api/chat-history?earlier=${VALID_EARLIER_CURSOR}`),
      null
    )
    assert.equal(
      rewriteToPreviewApiPath(VALID_43_VIEW, `/account/api/chat-history?email=a@b.com`),
      null
    )
    assert.equal(
      rewriteToPreviewApiPath(VALID_43_VIEW, '/account/api/chat-history', 'POST'),
      null
    )

    assert.equal(
      buildPreviewChatMediaUrl(VALID_43_VIEW, VALID_MEDIA_KEY),
      `/account/preview-orders/${VALID_43_VIEW}/api/chat-history/media?key=${VALID_MEDIA_KEY}`
    )
    assert.equal(buildPreviewChatMediaUrl(VALID_43_VIEW, 'short'), null)
    assert.equal(buildPreviewChatMediaUrl('bad-view', VALID_MEDIA_KEY), null)

    // Injecting createPreviewScopedFetch into fetchChatHistory hits ONLY /account/preview-orders/<view>/api/chat-history
    const requestedUrls: string[] = []
    const scopedFetch = createPreviewScopedFetch(VALID_43_VIEW, async (input) => {
      requestedUrls.push(String(input))
      return Response.json({
        threads: [
          {
            key: VALID_THREAD_KEY,
            channel: 'whatsapp',
            instagram_handle: null,
            last_at: '2026-12-20T12:00:00.000Z',
          },
        ],
        selected: VALID_THREAD_KEY,
        messages: [],
        earlier: null,
      })
    })
    const page = await fetchChatHistory(
      VALID_THREAD_KEY,
      null,
      new AbortController().signal,
      undefined,
      scopedFetch
    )
    assert.equal(page.selected, VALID_THREAD_KEY)
    assert.deepEqual(requestedUrls, [
      `/account/preview-orders/${VALID_43_VIEW}/api/chat-history?thread=${VALID_THREAD_KEY}`,
    ])
    assert.equal(
      requestedUrls.some((u) => u.startsWith('/account/api/chat-history')),
      false
    )

    // Path & navigate helpers accept both canonical 'messages' and legacy 'chat-history'
    const parentWin = {} as MessageEventSource
    const validNonce = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6'
    for (const target of ['messages', 'chat-history'] as const) {
      assert.deepEqual(
        parsePreviewNavigateMessage(
          {
            origin: PRODUCTION_PREVIEW_PARENT_ORIGIN,
            source: parentWin,
            data: {
              type: PREVIEW_HANDSHAKE_MESSAGE_TYPES.NAVIGATE,
              nonce: validNonce,
              viewId: VALID_43_VIEW,
              target,
            },
          },
          {
            allowedOrigins: new Set([PRODUCTION_PREVIEW_PARENT_ORIGIN]),
            expectedParentOrigin: PRODUCTION_PREVIEW_PARENT_ORIGIN,
            expectedSource: parentWin,
            expectedNonce: validNonce,
            expectedViewId: VALID_43_VIEW,
          }
        ),
        { target }
      )
    }
    assert.equal(
      isStorefrontPreviewApiPath(`/account/preview-orders/${VALID_43_VIEW}/api/chat-history/media`),
      true
    )
    assert.equal(
      isStorefrontPreviewApiPath(`/account/preview-orders/${VALID_43_VIEW}/messages`),
      false
    )
    assert.equal(
      isStorefrontPreviewApiPath(`/account/preview-orders/${VALID_43_VIEW}/chat-history`),
      false
    )
  })

  it('validates the all-channel timeline and forwards only scoped GET filters and opaque cursors', async () => {
    const channels = ['live_chat','whatsapp','instagram','imessage','facebook','email','apple_messages']
    for (const channel of ['all', ...channels]) {
      const query = `?channel=${channel}&earlier=${VALID_EARLIER_CURSOR}`
      const suffix = '/chat-history' + query
      assert.equal(rewriteToPreviewApiPath(VALID_43_VIEW, '/account/api' + suffix),
        `/account/preview-orders/${VALID_43_VIEW}/api${suffix}`)
      const result = await handlePreviewResourceRead(
        new Request(`https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api${suffix}`, {
          headers: { cookie: `${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}` },
        }),
        { view: VALID_43_VIEW, resource: ['chat-history'] },
        { env: PROD_ENV, fetchImpl: async (url,init) => {
          assert.equal(init?.method, 'GET')
          assert.equal(String(url), 'http://127.0.0.1:9000/api/internal/storefront-preview' + suffix)
          const messages = (channel==='all' ? channels : [channel]).map(channel => ({
            channel, side:'customer', at:'2026-01-01T00:00:00Z', text:'hello', attachment:'image',
            media:[{type:'image',key:VALID_MEDIA_KEY,originalUrl:'PRIVATE'}], crm_message_id:'PRIVATE',
          }))
          return Response.json({ channel, messages, earlier:null, token:'PRIVATE' })
        } }
      )
      assert.equal(result.status, 200)
      const page = await result.json()
      assert.doesNotMatch(JSON.stringify(page), /PRIVATE/)
      assert.deepEqual(page.messages.map((m: {channel:string})=>m.channel), channel==='all' ? channels : [channel])
    }
  })

  it('enforces CSP self media/img, zero backdrop-blur, zero /_next/image, and safe preview reuse in AccountChatHistory', async () => {
    const rules = await nextConfig.headers!()
    const previewRules = rules.filter(
      (r) => r.source === '/account/preview-orders' || r.source === '/account/preview-orders/:path*'
    )
    assert.equal(previewRules.length, 2)
    for (const rule of previewRules) {
      const csp = rule.headers.find((h) => h.key === 'Content-Security-Policy')?.value ?? ''
      assert.ok(csp.includes("img-src 'self'"), `Missing img-src 'self' in ${csp}`)
      assert.ok(csp.includes("media-src 'self'"), `Missing media-src 'self' in ${csp}`)
      assert.equal(/\bhttps:\s|\bhttps:;|[*]/i.test(csp), false)
    }
    const mediaRule = rules.find(
      (r) => r.source === '/account/preview-orders/:view/api/chat-history/media'
    )
    assert.ok(mediaRule, 'Missing dedicated media sandbox CSP header rule in next.config.ts')
    assert.equal(
      mediaRule!.headers.find((h) => h.key === 'Content-Security-Policy')?.value,
      "default-src 'none'; media-src 'self'; sandbox"
    )
    assert.equal(
      mediaRule!.headers.find((h) => h.key === 'Cross-Origin-Resource-Policy')?.value,
      'same-origin'
    )

    const chatSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountChatHistory.tsx'),
      'utf8'
    )
    assert.equal(/backdrop-blur|backdrop-filter/i.test(chatSrc), false)
    assert.equal(/HttpOnly|\bRedis\b|\bJWT\b|\bBFF\b/i.test(chatSrc), false)
    assert.equal(chatSrc.includes('/_next/image'), false)
    assert.match(chatSrc, /if \(ctx\)\s*\{\s*return renderLiveOrHistory\(ctx\)/)
    assert.match(chatSrc, /if \(!readCtx\.readOnlyPreview && liveChat\?\.enabled\)\s*\{[\s\S]*?<OmniLiveChat[\s\S]*?\}\s*return <ChatContent ctx=\{shellCtx\} \/>/)
    assert.equal(chatSrc.includes('if (isPreview) {\n        return previewBuildMediaUrl ? previewBuildMediaUrl(key) : null\n      }'), true)

    // Haute Atelier read-only preview UI: OmniLiveChat-aligned bubbles, All Channels dropdown,
    // external channel micro-tags (omitting live_chat), 5-minute grouping, and zero write controls.
    const previewMessagesMatch = chatSrc.match(/const previewMessages = isPreview[\s\S]*?\n    : null/)
    assert.ok(previewMessagesMatch, 'Missing previewMessages timeline in AccountChatHistory.tsx')
    const previewRowMatch = chatSrc.match(/const PreviewMessageRow = memo\([\s\S]*?\n\}\)\n\nconst Message/)
    assert.ok(previewRowMatch, 'Missing PreviewMessageRow in AccountChatHistory.tsx')
    const previewBlockMatch = chatSrc.match(/if \(isPreview\) \{[\s\S]*?data-testid="chat-readonly-footer"[\s\S]*?\n  \}/)
    assert.ok(previewBlockMatch, 'Missing isPreview Haute Atelier block in AccountChatHistory.tsx')
    const previewMarkup = `${previewRowMatch![0]}\n${previewMessagesMatch![0]}\n${previewBlockMatch![0]}`

    assert.equal(previewMarkup.includes('365D4U Concierge'), true)
    assert.equal(previewMarkup.includes('Read-only Preview'), true)
    assert.equal(previewMarkup.includes('Read-only customer view'), true)
    assert.equal(previewMarkup.includes('Load earlier messages'), true)
    assert.equal(previewMarkup.includes('>\n            Messages\n          </h1>'), true)
    assert.equal(previewMarkup.includes('Chat History'), false)
    assert.equal(previewMarkup.includes('data-testid="chat-channel-filter-trigger"'), true)
    assert.equal(previewMarkup.includes('data-testid="chat-channel-menu"'), true)
    assert.equal(previewMarkup.includes('role="listbox"'), true)
    assert.equal(previewMarkup.includes('role="option"'), true)
    assert.equal(chatSrc.includes("return channel === 'all' ? 'All Channels' : channels[channel]"), true)
    assert.equal(chatSrc.includes('const PREVIEW_GROUP_WINDOW_MS = 5 * 60 * 1000'), true)
    assert.equal(previewMarkup.includes('formatChannelHeaderTag(message.channel)'), true)
    assert.equal(previewMarkup.includes('data-testid="chat-message-channel"'), true)
    assert.equal(previewMarkup.includes('data-testid="chat-date-divider"'), true)
    assert.equal(previewMarkup.includes('data-testid="chat-support-avatar"'), true)
    assert.equal(previewMarkup.includes('bg-[#0b0b0b] text-white'), true)
    assert.equal(previewMarkup.includes('border-[#eae7e1] bg-[#f5f4f1] text-[#0b0b0b]'), true)
    assert.equal(/backdrop-blur|backdrop-filter/i.test(previewMarkup), false)

    // Strict zero write controls inside preview markup: no input/textarea/form/composer/send/upload/emoji/reply/edit/recall.
    assert.equal(/<input\b|<textarea\b|<form\b|contentEditable/i.test(previewMarkup), false)
    assert.equal(/SendArrowIcon|EmojiIcon|EditPencilIcon|UnsendIcon|ReplyIcon|live-chat-input|live-chat-send-btn|live-chat-attach-btn/i.test(previewMarkup), false)

    const previewViewSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/PreviewOrdersViewClient.tsx'),
      'utf8'
    )
    assert.equal(previewViewSrc.includes('allowed_chat_history === true'), true)
    assert.equal(previewViewSrc.includes('buildPreviewChatMediaUrl'), true)
    assert.equal(previewViewSrc.includes("routeKind: 'messages'"), true)
    assert.equal(previewViewSrc.includes("storefrontPath: '/account/messages'"), true)
    assert.equal(previewViewSrc.includes('`${basePath}/messages`'), true)
    assert.equal(previewViewSrc.includes("parsed.target === 'messages' || parsed.target === 'chat-history'"), true)
    assert.equal(previewViewSrc.includes('Chat History'), false)
    assert.equal(/backdrop-blur|backdrop-filter/i.test(previewViewSrc), false)

    const previewPageSrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/account/preview-orders/[view]/[[...path]]/page.tsx'),
      'utf8'
    )
    assert.equal(
      previewPageSrc.includes("segments[0] === 'messages' || segments[0] === 'chat-history'"),
      true
    )

    const handshakeSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/PreviewOrdersHandshakeClient.tsx'),
      'utf8'
    )
    assert.equal(handshakeSrc.includes("session.allowed_chat_history === true ? 'messages' : 'orders'"), true)

    const accountShellSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountShell.tsx'),
      'utf8'
    )
    assert.equal(
      accountShellSrc.includes("(previewMode || liveChatNavEnabled) && item.key === 'chat-history'"),
      true
    )
    assert.equal(
      accountShellSrc.includes('const liveChatNavEnabled = !previewMode && isLiveChatFeatureEnabled()'),
      true
    )
  })
})

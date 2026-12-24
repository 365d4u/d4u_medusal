import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import nextConfig from '../next.config.ts'
import { isContactChannelsExcludedRoute } from '../src/lib/contact-channels-routes.ts'
import { ALLOWED_MEDIA_HOSTS, toSafeMediaUrl } from '../src/lib/media-url.ts'
import {
  buildPreviewSessionCookie,
  extractSinglePreviewCookieValue,
  handlePreviewExchange,
  handlePreviewResourceRead,
  PREVIEW_COOKIE_NAME_LOCAL,
  PREVIEW_COOKIE_NAME_SECURE,
  readPreviewSessionCookie,
  resolvePreviewResourceUpstreamPath,
  sanitizePreviewPayloadMedia,
} from '../src/lib/preview-orders-bff.ts'
import {
  createPreviewScopedFetch,
  rewriteToPreviewApiPath,
} from '../src/lib/preview-orders-client.ts'
import {
  buildStorefrontPreviewCsp,
  isStorefrontPreviewPath,
  isStorefrontPreviewViewPath,
  parsePreviewNavigateMessage,
  PREVIEW_ALLOWED_MEDIA_HOSTS,
  PREVIEW_HANDSHAKE_MESSAGE_TYPES,
  PREVIEW_STUDIO_MEDIA_HOST,
  PRODUCTION_PREVIEW_PARENT_ORIGIN,
  resolveAllowedPreviewParentOrigins,
  toSafePreviewMediaUrl,
} from '../src/lib/preview-orders-path.ts'
import { shouldSetSmsSeedForRequest } from '../src/lib/sms-rotation.ts'
import {
  resetTrackingDispatcherForTests,
  setTrackingAdaptersForTests,
  track,
} from '../src/lib/tracking/dispatcher.ts'
import {
  createDocumentNavigationState,
  processDocumentNavigation,
} from '../src/lib/tracking/navigation.ts'
import type { DispatchedWebEvent, WebTrackingAdapter } from '../src/lib/tracking/types.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(THIS_DIR, '..')
const VALID_43_TOKEN = 'A'.repeat(43)
const VALID_43_VIEW = 'V'.repeat(43)
const VALID_43_CODE = 'C'.repeat(43)

describe('Item 445: Storefront Preview Isolation, CSP, BFF & Zero Tracking', () => {
  it('isolates /account/preview-orders from contact channels, SMS seed, tracking navigation, and event dispatcher', () => {
    assert.equal(isStorefrontPreviewPath('/account/preview-orders'), true)
    assert.equal(isStorefrontPreviewPath('/account/preview-orders/'), true)
    assert.equal(isStorefrontPreviewPath(`/account/preview-orders/${VALID_43_VIEW}`), true)
    assert.equal(
      isStorefrontPreviewPath(`/account/preview-orders/${VALID_43_VIEW}/custom-orders/co_1`),
      true
    )
    assert.equal(isStorefrontPreviewPath('/account/orders'), false)
    assert.equal(isStorefrontPreviewPath('/account/preview-orders-other'), false)
    assert.equal(isStorefrontPreviewPath('/shop'), false)

    assert.equal(isStorefrontPreviewViewPath('/account/preview-orders'), false)
    assert.equal(isStorefrontPreviewViewPath('/account/preview-orders/exchange'), false)
    assert.equal(isStorefrontPreviewViewPath(`/account/preview-orders/${VALID_43_VIEW}`), true)
    assert.equal(
      isStorefrontPreviewViewPath(`/account/preview-orders/${VALID_43_VIEW}/custom-orders/co_1`),
      true
    )
    assert.equal(isStorefrontPreviewViewPath('/account/orders'), false)

    assert.equal(isContactChannelsExcludedRoute('/account/preview-orders'), true)
    assert.equal(isContactChannelsExcludedRoute(`/account/preview-orders/${VALID_43_VIEW}`), true)
    assert.equal(shouldSetSmsSeedForRequest('/account/preview-orders', 'GET'), false)
    assert.equal(
      shouldSetSmsSeedForRequest(`/account/preview-orders/${VALID_43_VIEW}`, 'GET'),
      false
    )

    const trackedEvents: DispatchedWebEvent[] = []
    const spyAdapter: WebTrackingAdapter = {
      name: 'debug_console',
      isEnabled: () => true,
      track: (ev) => {
        trackedEvents.push(ev)
      },
    }
    setTrackingAdaptersForTests([spyAdapter])

    const writtenCookies: string[] = []
    const navState = createDocumentNavigationState()
    processDocumentNavigation(
      {
        pathname: `/account/preview-orders/${VALID_43_VIEW}`,
        search: '?utm_source=google&fbclid=fb123',
        referrer: 'https://madmin.365d4u.com/app/customers',
        origin: 'https://www.365d4u.com',
        cookies: {
          readCookieHeader: () => '',
          writeCookie: (val) => writtenCookies.push(val),
          isSecureContext: () => true,
        },
      },
      navState
    )
    assert.equal(trackedEvents.length, 0)
    assert.equal(writtenCookies.length, 0)

    const blockedDirectTrack = track({
      event_name: 'page_view',
      properties: { page_path: `/account/preview-orders/${VALID_43_VIEW}` },
    })
    assert.equal(blockedDirectTrack, null)
    assert.equal(trackedEvents.length, 0)

    resetTrackingDispatcherForTests()
  })

  it('locks production frame-ancestors strictly to https://madmin.365d4u.com and scopes img.365d4u.cn ONLY to preview CSP/media', async () => {
    const prodOrigins = resolveAllowedPreviewParentOrigins({
      env: {
        NODE_ENV: 'production',
        STOREFRONT_PREVIEW_ALLOWED_PARENT_ORIGINS: 'http://localhost:3002 https://evil.example',
      },
    })
    assert.deepEqual(prodOrigins, [PRODUCTION_PREVIEW_PARENT_ORIGIN])
    const prodCsp = buildStorefrontPreviewCsp(prodOrigins)
    assert.equal(
      prodCsp,
      "frame-ancestors https://madmin.365d4u.com; form-action 'none'; base-uri 'none'; img-src 'self' data: https://img.3654u.top https://img.365d4u.com https://img.365d4u.cn; media-src 'self' https://img.3654u.top https://img.365d4u.com https://img.365d4u.cn"
    )
    assert.equal(/\bhttps:\s|\bhttps:;|[*]/i.test(prodCsp), false, 'CSP must never allow wildcard https: or *')

    // img.365d4u.cn must NEVER leak into global storefront ALLOWED_MEDIA_HOSTS or non-preview headers
    assert.equal(ALLOWED_MEDIA_HOSTS.has(PREVIEW_STUDIO_MEDIA_HOST), false)
    assert.equal(PREVIEW_ALLOWED_MEDIA_HOSTS.has(PREVIEW_STUDIO_MEDIA_HOST), true)
    assert.equal(toSafeMediaUrl('https://img.365d4u.cn/flow/ring.jpg'), null)
    assert.equal(
      toSafePreviewMediaUrl('https://img.365d4u.cn/flow/ring.jpg'),
      'https://img.365d4u.cn/flow/ring.jpg'
    )
    for (const badPreviewMedia of [
      'https://img.3654u.top/casting.mp4#private',
      'https://img.3654u.top/casting.mp4?',
      'https://img.3654u.top/casting.mp4 ',
      'https://img.3654u.top/' + 'x'.repeat(2048) + '.jpg',
      'https://img.365d4u.cn/flow/ring.jpg?token=secret',
      'http://img.365d4u.cn/flow/ring.jpg',
      'https://img.365d4u.cn:8443/flow/ring.jpg',
      'https://user:pass@img.365d4u.cn/flow/ring.jpg',
      'https://img.365d4u.cn.evil.com/flow/ring.jpg',
      'https://tracker.evil.example/pixel.gif',
    ]) {
      assert.equal(
        toSafePreviewMediaUrl(badPreviewMedia),
        null,
        `Expected ${badPreviewMedia} to be rejected`
      )
    }

    // Verify next.config.ts headers scope CSP + img.365d4u.cn strictly to /account/preview-orders*
    const rules = await nextConfig.headers!()
    const previewSources = new Set(['/account/preview-orders', '/account/preview-orders/:path*'])
    for (const rule of rules) {
      const csp = rule.headers.find((h) => h.key === 'Content-Security-Policy')?.value ?? ''
      if (previewSources.has(rule.source)) {
        assert.ok(csp.includes('https://img.365d4u.cn'), `Expected img.365d4u.cn in ${rule.source}`)
        assert.equal(/\bhttps:\s|\bhttps:;|[*]/i.test(csp), false)
      } else {
        assert.equal(
          csp.includes('img.365d4u.cn'),
          false,
          `img.365d4u.cn must never leak into ${rule.source}`
        )
      }
    }

    // Even with local smoke override, non-loopback origins are strictly rejected
    const prodLoopback = resolveAllowedPreviewParentOrigins({
      env: {
        NODE_ENV: 'production',
        ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
        STOREFRONT_PREVIEW_ALLOWED_PARENT_ORIGINS:
          'http://127.0.0.1:3002 https://evil.example',
      },
      allowLoopbackOverride: true,
    })
    assert.deepEqual(prodLoopback, [
      PRODUCTION_PREVIEW_PARENT_ORIGIN,
      'http://127.0.0.1:3002',
    ])

    // Non-production dev allows configured parent origins
    const devOrigins = resolveAllowedPreviewParentOrigins({
      env: {
        NODE_ENV: 'development',
        STOREFRONT_PREVIEW_ALLOWED_PARENT_ORIGINS: 'http://127.0.0.1:4002',
      },
    })
    assert.deepEqual(devOrigins, [
      PRODUCTION_PREVIEW_PARENT_ORIGIN,
      'http://127.0.0.1:4002',
    ])
  })

  it('enforces strict exchange origin, internal secret fail-closed, preview_token stripping, and scoped HttpOnly cookie', async () => {
    const env = {
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://www.365d4u.com',
      MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
      STOREFRONT_PREVIEW_INTERNAL_SECRET: 'super-secret-internal-key',
    }

    // Cross-origin rejected
    const crossOriginRes = await handlePreviewExchange(
      new Request('https://www.365d4u.com/account/preview-orders/exchange', {
        method: 'POST',
        headers: {
          origin: 'https://evil.example.com',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ code: VALID_43_CODE }),
      }),
      { env }
    )
    assert.equal(crossOriginRes.status, 403)

    // Missing internal secret fails closed with 503
    const noSecretRes = await handlePreviewExchange(
      new Request('https://www.365d4u.com/account/preview-orders/exchange', {
        method: 'POST',
        headers: {
          origin: 'https://www.365d4u.com',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ code: VALID_43_CODE }),
      }),
      { env: { ...env, STOREFRONT_PREVIEW_INTERNAL_SECRET: '' } }
    )
    assert.equal(noSecretRes.status, 503)

    // Valid exchange strips preview_token and sets __Secure-d4u_orders_preview
    let capturedUpstreamUrl = ''
    const captured: { headers: Headers | null } = { headers: null }
    const nowMs = Date.parse('2026-12-22T08:00:00.000Z')
    const expiresAt = '2026-12-22T08:05:00.000Z'

    const okRes = await handlePreviewExchange(
      new Request('https://www.365d4u.com/account/preview-orders/exchange', {
        method: 'POST',
        headers: {
          origin: 'https://www.365d4u.com',
          'content-type': 'application/json',
          cookie: 'd4u_cust_at=cust_a_jwt; d4u_cust_rt=cust_a_rt; d4u_cust_did=cust_a_did',
        },
        body: JSON.stringify({ code: VALID_43_CODE }),
      }),
      {
        env,
        nowMs: () => nowMs,
        fetchImpl: async (url, init) => {
          capturedUpstreamUrl = String(url)
          captured.headers = new Headers(init?.headers)
          return new Response(
            JSON.stringify({
              preview_token: VALID_43_TOKEN,
              view_id: VALID_43_VIEW,
              expires_at: expiresAt,
              customer_summary: {
                id: 'cus_b',
                email: 'customer.b@example.com',
                first_name: 'Maya',
                last_name: 'Chen',
              },
              authorized_order_kinds: ['standard', 'custom'],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        },
      }
    )

    assert.equal(okRes.status, 200)
    assert.equal(
      capturedUpstreamUrl,
      'http://127.0.0.1:9000/api/internal/storefront-preview/exchange'
    )
    assert.equal(
      captured.headers?.get('x-d4u-preview-internal-secret'),
      'super-secret-internal-key'
    )
    assert.equal(captured.headers?.get('cookie'), null)
    assert.equal(captured.headers?.get('authorization'), null)

    const body = (await okRes.json()) as Record<string, unknown>
    assert.equal('preview_token' in body, false, 'preview_token must NEVER be returned to browser')
    assert.equal(body.view_id, VALID_43_VIEW)
    assert.equal(body.expires_at, expiresAt)
    assert.deepEqual(body.authorized_order_kinds, ['standard', 'custom'])
    // Older backend response omitting allowed_studio_orders fails closed to false
    assert.equal(body.allowed_studio_orders, false)

    // Explicit allowed_studio_orders === true is passed through cleanly
    const okStudioRes = await handlePreviewExchange(
      new Request('https://www.365d4u.com/account/preview-orders/exchange', {
        method: 'POST',
        headers: {
          origin: 'https://www.365d4u.com',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ code: VALID_43_CODE }),
      }),
      {
        env,
        nowMs: () => nowMs,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              preview_token: VALID_43_TOKEN,
              view_id: VALID_43_VIEW,
              expires_at: expiresAt,
              customer_summary: {
                id: 'cus_b',
                email: 'customer.b@example.com',
                first_name: 'Maya',
                last_name: 'Chen',
              },
              authorized_order_kinds: ['standard', 'custom'],
              allowed_studio_orders: true,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          ),
      }
    )
    assert.equal(okStudioRes.status, 200)
    const studioBody = (await okStudioRes.json()) as Record<string, unknown>
    assert.equal(studioBody.allowed_studio_orders, true)
    assert.equal('preview_token' in studioBody, false)

    const setCookie = okRes.headers.get('set-cookie') || ''
    assert.ok(setCookie.startsWith(`${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN};`))
    assert.ok(setCookie.includes(`Path=/account/preview-orders/${VALID_43_VIEW}`))
    assert.ok(setCookie.includes('HttpOnly'))
    assert.ok(setCookie.includes('SameSite=Strict'))
    assert.ok(setCookie.includes('Secure'))
    assert.ok(setCookie.includes('Max-Age=300'))
    assert.equal(setCookie.includes('d4u_cust_'), false)
    assert.equal(okRes.headers.get('cache-control'), 'private, no-store')
    assert.equal(okRes.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(okRes.headers.get('x-robots-tag'), 'noindex, nofollow')
  })

  it('enforces strict read-only 4-resource allowlist, blocks mutations/overrides, and completely ignores customer auth cookies', async () => {
    const env = {
      NODE_ENV: 'production',
      MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
      STOREFRONT_PREVIEW_INTERNAL_SECRET: 'super-secret-internal-key',
    }

    // Non-GET methods immediately rejected with 403
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
      const res = await handlePreviewResourceRead(
        new Request(
          `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/order-center/orders`,
          { method }
        ),
        { view: VALID_43_VIEW, resource: ['order-center', 'orders'] },
        { env }
      )
      assert.equal(res.status, 403, `Expected 403 for ${method}`)
    }

    // Non-allowlisted paths rejected with 403
    for (const badResource of [
      ['order-center', 'orders', 'ord_1', 'actions'],
      ['custom-orders', 'co_1', 'payment-intents'],
      ['custom-orders', 'co_1', 'artifacts', 'art_1', 'review'],
      ['auth', 'session'],
      ['profile'],
      ['wishlist'],
      ['payment-requests'],
    ]) {
      const check = resolvePreviewResourceUpstreamPath(
        badResource,
        new URLSearchParams()
      )
      assert.equal(check.ok, false)
      if (!check.ok) assert.equal(check.response.status, 403)
    }

    // Query parameter override attempts rejected with 400
    for (const badQs of ['customer_id=cus_other', 'fields=*', 'limit=999']) {
      const check = resolvePreviewResourceUpstreamPath(
        ['order-center', 'orders'],
        new URLSearchParams(badQs)
      )
      assert.equal(check.ok, false)
      if (!check.ok) assert.equal(check.response.status, 400)
    }

    // Having ONLY Customer A's cookies (no preview cookie) MUST return 401 PREVIEW_EXPIRED
    let upstreamCalled = false
    const custAOnlyRes = await handlePreviewResourceRead(
      new Request(
        `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/order-center/orders`,
        {
          method: 'GET',
          headers: {
            cookie: 'd4u_cust_at=cust_a_jwt; d4u_cust_rt=cust_a_rt; d4u_cust_did=cust_a_did',
            authorization: 'Bearer cust_a_jwt',
            'x-d4u-preview-session': VALID_43_TOKEN,
          },
        }
      ),
      { view: VALID_43_VIEW, resource: ['order-center', 'orders'] },
      {
        env,
        fetchImpl: async () => {
          upstreamCalled = true
          return new Response('{}', { status: 200 })
        },
      }
    )
    assert.equal(custAOnlyRes.status, 401)
    assert.equal(upstreamCalled, false)

    // With valid preview cookie AND Customer A cookies present, upstream receives ONLY fresh preview headers
    const forwarded: { headers: Headers | null } = { headers: null }
    let forwardedUrl = ''
    const okReadRes = await handlePreviewResourceRead(
      new Request(
        `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/order-center/orders?limit=20&offset=0`,
        {
          method: 'GET',
          headers: {
            cookie: `d4u_cust_at=cust_a_jwt; d4u_cust_rt=cust_a_rt; d4u_cust_did=cust_a_did; ${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}`,
            authorization: 'Bearer cust_a_jwt',
          },
        }
      ),
      { view: VALID_43_VIEW, resource: ['order-center', 'orders'] },
      {
        env,
        fetchImpl: async (url, init) => {
          forwardedUrl = String(url)
          forwarded.headers = new Headers(init?.headers)
          return new Response(
            JSON.stringify({ orders: [], count: 0, limit: 20, offset: 0 }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        },
      }
    )
    assert.equal(okReadRes.status, 200)
    assert.equal(
      forwardedUrl,
      'http://127.0.0.1:9000/api/internal/storefront-preview/order-center/orders?limit=20&offset=0'
    )
    assert.equal(
      forwarded.headers?.get('x-d4u-preview-internal-secret'),
      'super-secret-internal-key'
    )
    assert.equal(forwarded.headers?.get('x-d4u-preview-session'), VALID_43_TOKEN)
    assert.equal(forwarded.headers?.get('x-d4u-preview-view'), VALID_43_VIEW)
    assert.equal(forwarded.headers?.get('cookie'), null)
    assert.equal(forwarded.headers?.get('authorization'), null)
    assert.equal(okReadRes.headers.get('set-cookie'), null)

    // Upstream 500 -> 503 PREVIEW_UNAVAILABLE (never 200 empty)
    const errRes = await handlePreviewResourceRead(
      new Request(
        `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/custom-orders`,
        {
          method: 'GET',
          headers: {
            cookie: `${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}`,
          },
        }
      ),
      { view: VALID_43_VIEW, resource: ['custom-orders'] },
      {
        env,
        fetchImpl: async () => new Response('boom', { status: 500 }),
      }
    )
    assert.equal(errRes.status, 503)

    // Local non-HTTPS cookie name test
    const localCookie = buildPreviewSessionCookie(VALID_43_TOKEN, VALID_43_VIEW, {
      maxAgeSeconds: 180,
      secure: false,
    })
    assert.ok(localCookie.startsWith(`${PREVIEW_COOKIE_NAME_LOCAL}=${VALID_43_TOKEN};`))
    assert.equal(localCookie.includes('Secure'), false)
  })

  it('P1-1: sanitizes untrusted external media URLs in preview BFF responses and enforces trusted media allowlist', async () => {
    const trustedImg = 'https://img.365d4u.com/c365/medusa/cad-render.webp'
    const trustedVideo = 'https://img.3654u.top/c365/medusa/bench-qc.mp4'
    const untrustedUrls = [
      'https://tracker.evil.example/open-beacon.gif',
      'https://cdn.thirdparty.example/sketch.mp4',
      'http://img.365d4u.com/insecure-http.jpg',
      'https://img.365d4u.com/tracked.png?uid=order_123',
      'https://user:pass@img.365d4u.com/cred.jpg',
      'https://img.365d4u.com:8443/custom-port.jpg',
    ]

    const sanitized = sanitizePreviewPayloadMedia({
      order: {
        id: 'co_1',
        items: [
          { id: 'item_1', thumbnail: 'https://tracker.evil.example/thumb.png' },
          { id: 'item_2', thumbnail: trustedImg },
        ],
      },
      artifacts: [
        {
          id: 'art_1',
          url: 'https://tracker.evil.example/direct.jpg',
          media_urls: [trustedImg, ...untrustedUrls, trustedVideo],
        },
      ],
    }) as {
      order: { items: Array<{ thumbnail: string | null }> }
      artifacts: Array<{ url: string | null; media_urls: string[] }>
    }

    assert.deepEqual(sanitized.artifacts[0]?.media_urls, [trustedImg, trustedVideo])
    assert.equal(sanitized.artifacts[0]?.url, null)
    assert.equal(sanitized.order.items[0]?.thumbnail, null)
    assert.equal(sanitized.order.items[1]?.thumbnail, trustedImg)

    // Verify handlePreviewResourceRead strips untrusted media_urls from /custom-orders/:id
    const env = {
      NODE_ENV: 'production',
      MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
      STOREFRONT_PREVIEW_INTERNAL_SECRET: 'super-secret-internal-key',
    }
    const detailRes = await handlePreviewResourceRead(
      new Request(
        `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/custom-orders/co_1`,
        {
          method: 'GET',
          headers: {
            cookie: `${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}`,
          },
        }
      ),
      { view: VALID_43_VIEW, resource: ['custom-orders', 'co_1'] },
      {
        env,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              order: { id: 'co_1', order_no: 'CO-1' },
              stages: [],
              remaining_balance_cents: 0,
              artifacts: [
                {
                  id: 'art_ext',
                  stage: 1,
                  kind: 'concept_sketch',
                  title: 'Sketch',
                  media_urls: [
                    'https://tracker.evil.example/pixel.gif',
                    'https://tracker.evil.example/leak.mp4',
                    trustedImg,
                  ],
                  customer_confirmed_at: null,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          ),
      }
    )
    assert.equal(detailRes.status, 200)
    const detailJson = (await detailRes.json()) as {
      artifacts: Array<{ media_urls: string[] }>
    }
    assert.deepEqual(detailJson.artifacts[0]?.media_urls, [trustedImg])

    // Static guard: OrderDetailClient enforces toSafeMediaUrl in preview mode
    const detailClientSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/OrderDetailClient.tsx'),
      'utf8'
    )
    assert.equal(
      detailClientSrc.includes('isPreview ? toSafeMediaUrl(u) : toSafeHttpUrl(u)'),
      true
    )
  })

  it('P1-2: extracts ONLY the exact preview cookie without decoding unrelated customer auth cookies', async () => {
    const customerCookieHeader =
      'd4u_cust_at=custA_access%2Bsecret; d4u_cust_rt=custA_refresh%2Bsecret; d4u_cust_did=custA_device%2Bsecret'

    // 1) When only the 3 customer cookies are present, ZERO values are decoded
    const decodedWhenAbsent: string[] = []
    assert.equal(
      extractSinglePreviewCookieValue(customerCookieHeader, {
        secure: true,
        decode: (raw) => {
          decodedWhenAbsent.push(raw)
          return decodeURIComponent(raw)
        },
      }),
      null
    )
    assert.deepEqual(decodedWhenAbsent, [])

    // 2) When preview cookie is present alongside all 3 customer cookies, ONLY the preview cookie is decoded
    const combinedHeader = `${customerCookieHeader}; ${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}; extra_cookie=ignored%2Bval`
    const decodedInputs: string[] = []
    const extracted = extractSinglePreviewCookieValue(combinedHeader, {
      secure: true,
      decode: (raw) => {
        decodedInputs.push(raw)
        return decodeURIComponent(raw)
      },
    })
    assert.equal(extracted, VALID_43_TOKEN)
    assert.deepEqual(decodedInputs, [VALID_43_TOKEN])

    // 3) Spy on globalThis.decodeURIComponent during readPreviewSessionCookie + handlePreviewResourceRead
    const origDecode = globalThis.decodeURIComponent
    const globalDecoded: string[] = []
    globalThis.decodeURIComponent = ((encoded: string) => {
      globalDecoded.push(encoded)
      return origDecode(encoded)
    }) as typeof decodeURIComponent

    try {
      const token = readPreviewSessionCookie(
        new Request(
          `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/order-center/orders`,
          {
            method: 'GET',
            headers: { cookie: combinedHeader },
          }
        ),
        { secure: true }
      )
      assert.equal(token, VALID_43_TOKEN)
      assert.deepEqual(globalDecoded, [VALID_43_TOKEN])
      assert.equal(
        globalDecoded.some((v) => v.includes('custA_')),
        false,
        'Customer cookies must NEVER be decoded'
      )

      globalDecoded.length = 0
      const res = await handlePreviewResourceRead(
        new Request(
          `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/order-center/orders`,
          {
            method: 'GET',
            headers: { cookie: customerCookieHeader },
          }
        ),
        { view: VALID_43_VIEW, resource: ['order-center', 'orders'] },
        {
          env: {
            NODE_ENV: 'production',
            MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
            STOREFRONT_PREVIEW_INTERNAL_SECRET: 'super-secret-internal-key',
          },
        }
      )
      assert.equal(res.status, 401)
      assert.deepEqual(globalDecoded, [], 'Zero cookies decoded when preview cookie is absent')
    } finally {
      globalThis.decodeURIComponent = origDecode
    }

    // Static guard: preview-orders-bff.ts never imports or calls parseCookieHeader
    const bffSrc = readFileSync(
      path.join(WEB_ROOT, 'src/lib/preview-orders-bff.ts'),
      'utf8'
    )
    assert.equal(bffSrc.includes('parseCookieHeader'), false)
  })

  it('client scoped fetch rewrites only the 4 allowed GET routes and blocks writes/auth without network', async () => {
    assert.equal(
      rewriteToPreviewApiPath(VALID_43_VIEW, '/account/api/order-center/orders?limit=20'),
      `/account/preview-orders/${VALID_43_VIEW}/api/order-center/orders?limit=20`
    )
    assert.equal(
      rewriteToPreviewApiPath(VALID_43_VIEW, '/account/api/order-center/orders/ord_123'),
      `/account/preview-orders/${VALID_43_VIEW}/api/order-center/orders/ord_123`
    )
    assert.equal(
      rewriteToPreviewApiPath(VALID_43_VIEW, '/account/api/custom-orders?offset=0'),
      `/account/preview-orders/${VALID_43_VIEW}/api/custom-orders?offset=0`
    )
    assert.equal(
      rewriteToPreviewApiPath(VALID_43_VIEW, '/account/api/custom-orders/co_123'),
      `/account/preview-orders/${VALID_43_VIEW}/api/custom-orders/co_123`
    )
    assert.equal(
      rewriteToPreviewApiPath(VALID_43_VIEW, '/account/api/studio-orders'),
      `/account/preview-orders/${VALID_43_VIEW}/api/studio-orders`
    )
    assert.equal(
      rewriteToPreviewApiPath(VALID_43_VIEW, '/account/api/studio-orders?limit=10'),
      null
    )
    assert.equal(
      rewriteToPreviewApiPath(
        VALID_43_VIEW,
        '/account/api/studio-orders/detail?order_no=365D-2026%2F01'
      ),
      `/account/preview-orders/${VALID_43_VIEW}/api/studio-orders/detail?order_no=365D-2026%2F01`
    )
    assert.equal(
      rewriteToPreviewApiPath(
        VALID_43_VIEW,
        '/account/api/studio-orders/detail?order_no=365D-1&extra=1'
      ),
      null
    )
    assert.equal(
      rewriteToPreviewApiPath(
        VALID_43_VIEW,
        '/account/api/studio-orders/detail?order_no=lowercase-bad'
      ),
      null
    )

    let networkHit = false
    const scopedFetch = createPreviewScopedFetch(VALID_43_VIEW, async () => {
      networkHit = true
      return new Response('{}', { status: 200 })
    })

    for (const [url, method] of [
      ['/account/api/order-center/orders/ord_1/actions', 'POST'],
      ['/account/api/custom-orders/co_1/payment-intents', 'POST'],
      ['/account/api/auth/session', 'GET'],
      ['/account/api/profile', 'GET'],
      ['/account/api/payment-requests', 'GET'],
      ['/account/api/custom-orders', 'POST'],
    ] as const) {
      const res = await scopedFetch(url, { method })
      assert.equal(res.status, 403, `Expected synthetic 403 for ${method} ${url}`)
    }
    assert.equal(networkHit, false)
  })

  it('keeps root layout.tsx SSG-safe and enforces zero backdrop-blur across all new preview files', () => {
    const layoutSrc = readFileSync(path.join(WEB_ROOT, 'src/app/layout.tsx'), 'utf8')
    assert.equal(/\bcookies\s*\(|\bheaders\s*\(|force-dynamic/.test(layoutSrc), false)

    for (const rel of [
      'src/components/layout/StorefrontProviders.tsx',
      'src/components/layout/SiteHeader.tsx',
      'src/components/layout/SiteFooter.tsx',
      'src/components/layout/NewsletterForm.tsx',
      'src/components/account/AccountShell.tsx',
      'src/components/account/AccountProductsClient.tsx',
      'src/components/account/StudioOrderDetailClient.tsx',
      'src/components/account/StudioOrderMedia.tsx',
      'src/components/account/OrderReadContext.tsx',
      'src/components/account/PreviewOrdersHandshakeClient.tsx',
      'src/components/account/PreviewOrdersViewClient.tsx',
      'src/app/account/preview-orders/page.tsx',
      'src/app/account/preview-orders/[view]/[[...path]]/page.tsx',
    ]) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${rel} must have zero backdrop-blur / backdrop-filter`
      )
    }

    const providersSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/layout/StorefrontProviders.tsx'),
      'utf8'
    )
    assert.equal(providersSrc.includes('isStorefrontPreviewViewPath(pathname)'), true)
    assert.equal(providersSrc.includes('<SiteFooter previewMode />'), true)
    const previewViewSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/PreviewOrdersViewClient.tsx'),
      'utf8'
    )
    assert.equal(previewViewSrc.includes('<AccountShellFrame'), true)
    assert.equal(previewViewSrc.includes('preview-top-bar'), false)
    assert.equal(previewViewSrc.includes('All Orders'), false)
    assert.equal(previewViewSrc.includes('/account/orders'), true)
    assert.equal(previewViewSrc.includes("if (!allowedUnifiedOrders) hidden.add('orders')"), true)
    assert.equal(previewViewSrc.includes("return { kind: 'orders' }"), true)
    assert.equal(previewViewSrc.includes('<UnifiedOrdersContent ctx={previewShellContext}'), true)

    const accountShellSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountShell.tsx'),
      'utf8'
    )
    assert.equal(accountShellSrc.includes("item.key !== 'orders'"), false)

    const previewRoutePageSrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/account/preview-orders/[view]/[[...path]]/page.tsx'),
      'utf8'
    )
    assert.equal(previewRoutePageSrc.includes("return { kind: 'orders' }"), true)
    assert.ok(previewRoutePageSrc.includes('redirect(`/account/preview-orders/${view}/orders`)'))
  })

  it('Item 462: proxies read-only studio-orders list & detail, sanitizes Flow media URLs, and verifies bidirectional navigate postMessage', async () => {
    const env = {
      NODE_ENV: 'production',
      MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
      STOREFRONT_PREVIEW_INTERNAL_SECRET: 'super-secret-internal-key',
    }

    // List endpoint rejects ANY query parameter with 400
    const badListQuery = resolvePreviewResourceUpstreamPath(
      ['studio-orders'],
      new URLSearchParams('email=evil@example.com')
    )
    assert.equal(badListQuery.ok, false)
    if (!badListQuery.ok) assert.equal(badListQuery.response.status, 400)

    // Detail endpoint validates single studioOrderNumber
    const goodDetailQuery = resolvePreviewResourceUpstreamPath(
      ['studio-orders', 'detail'],
      new URLSearchParams('order_no=365D 2026/01-A')
    )
    assert.equal(goodDetailQuery.ok, true)
    if (goodDetailQuery.ok) {
      assert.equal(
        goodDetailQuery.upstreamPath,
        '/api/internal/storefront-preview/studio-orders/detail?order_no=365D+2026%2F01-A'
      )
    }

    for (const badDetailQs of [
      '',
      'order_no=365D-1&order_no=365D-2',
      'order_no=365D-1&customer_id=cus_2',
      'order_no=bad_lower',
      'order_no=../escape',
    ]) {
      const check = resolvePreviewResourceUpstreamPath(
        ['studio-orders', 'detail'],
        new URLSearchParams(badDetailQs)
      )
      assert.equal(check.ok, false, `Expected 400 for ${badDetailQs}`)
      if (!check.ok) assert.equal(check.response.status, 400)
    }

    // Non-GET on studio-orders rejected with 403
    const postStudio = await handlePreviewResourceRead(
      new Request(
        `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/studio-orders`,
        { method: 'POST' }
      ),
      { view: VALID_43_VIEW, resource: ['studio-orders'] },
      { env }
    )
    assert.equal(postStudio.status, 403)

    // GET studio-orders sanitizes preview_url, preserves img.365d4u.cn, strips external/query URLs, ignores customer cookies
    const forwardedHeaders: Headers[] = []
    const listRes = await handlePreviewResourceRead(
      new Request(
        `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/studio-orders`,
        {
          method: 'GET',
          headers: {
            cookie: `d4u_cust_at=custA_secret; ${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}`,
            authorization: 'Bearer custA_secret',
          },
        }
      ),
      { view: VALID_43_VIEW, resource: ['studio-orders'] },
      {
        env,
        fetchImpl: async (url, init) => {
          assert.equal(String(url), 'http://127.0.0.1:9000/api/internal/storefront-preview/studio-orders')
          forwardedHeaders.push(new Headers(init?.headers))
          return new Response(
            JSON.stringify({
              orders: [
                {
                  order_no: '365D-901',
                  title: 'Emerald Ring',
                  status: '3D Design',
                  preview_url: 'https://img.365d4u.cn/flow/ring.jpg',
                  total_cents: 450000,
                  paid_cents: 200000,
                },
                {
                  order_no: '365D-902',
                  title: 'Blocked Tracker Piece',
                  status: 'Sketch',
                  preview_url: 'https://img.365d4u.cn/flow/tracked.jpg?uid=leak',
                  total_cents: 120000,
                  paid_cents: 60000,
                },
                {
                  order_no: '365D-903',
                  title: 'Evil Host Piece',
                  status: 'Sketch',
                  preview_url: 'https://tracker.evil.example/beacon.png',
                  total_cents: 120000,
                  paid_cents: 60000,
                },
              ],
              count: 3,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        },
      }
    )
    assert.equal(listRes.status, 200)
    assert.equal(forwardedHeaders[0]?.get('cookie'), null)
    assert.equal(forwardedHeaders[0]?.get('authorization'), null)
    const listBody = (await listRes.json()) as { orders: Array<{ preview_url: string | null }> }
    assert.equal(listBody.orders[0]?.preview_url, 'https://img.365d4u.cn/flow/ring.jpg')
    assert.equal(listBody.orders[1]?.preview_url, null)
    assert.equal(listBody.orders[2]?.preview_url, null)

    // GET studio-orders/detail sanitizes preview_url + galleries & drops empty galleries
    const detailRes = await handlePreviewResourceRead(
      new Request(
        `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/studio-orders/detail?order_no=365D-901`,
        {
          method: 'GET',
          headers: {
            cookie: `${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}`,
          },
        }
      ),
      { view: VALID_43_VIEW, resource: ['studio-orders', 'detail'] },
      {
        env,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              order: {
                order_no: '365D-901',
                title: 'Emerald Ring',
                status: '3D Design',
                preview_url: 'https://img.365d4u.cn/flow/ring.jpg',
                total_cents: 450000,
                paid_cents: 200000,
                current_stage: 'cad',
                stage_updates: { sketch: '2026-12-08' },
                galleries: [
                  {
                    kind: 'cad',
                    media: [
                      { type: 'image', url: 'https://img.365d4u.cn/flow/cad-1.webp' },
                      { type: 'video', url: 'https://img.365d4u.cn/flow/cad-spin.mp4' },
                      { type: 'image', url: 'https://img.3654u.top/whole.jpg', source_report_id: 'internal' },
                      { type: 'image', url: 'https://img.3654u.top/crop.webp' },
                      { type: 'image', url: 'https://img.365d4u.cn/flow/cad-2.jpg?sig=bad' },
                      { type: 'image', url: 'https://tracker.evil.example/open.gif' },
                    ],
                  },
                  {
                    kind: 'casting',
                    media: [
                      { type: 'video', url: 'https://img.3654u.top/silver.mp4', media_role: 'internal' },
                      { type: 'other', url: 'https://img.3654u.top/unexpected.mp4' },
                    ],
                  },
                  {
                    kind: 'wax',
                    media: [{ type: 'image', url: 'https://tracker.evil.example/wax.png' }],
                  },
                ],
                balance_cents: 250000,
                payments: [],
                shipment: null,
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          ),
      }
    )
    assert.equal(detailRes.status, 200)
    const detailBody = (await detailRes.json()) as {
      order: {
        preview_url: string | null
        galleries: Array<{ kind: string; media: Array<{ url: string }> }>
      }
    }
    assert.equal(detailBody.order.preview_url, 'https://img.365d4u.cn/flow/ring.jpg')
    assert.equal(detailBody.order.galleries.length, 2)
    assert.equal(detailBody.order.galleries[0]?.kind, 'cad')
    assert.deepEqual(
      detailBody.order.galleries[0]?.media.map((m) => m.url),
      ['https://img.365d4u.cn/flow/cad-1.webp', 'https://img.365d4u.cn/flow/cad-spin.mp4',
        'https://img.3654u.top/whole.jpg', 'https://img.3654u.top/crop.webp']
    )
    assert.deepEqual(detailBody.order.galleries[1], {
      kind: 'casting', media: [{ type: 'video', url: 'https://img.3654u.top/silver.mp4' }],
    })
    assert.doesNotMatch(JSON.stringify(detailBody.order.galleries), /source_report_id|media_role/)

    // Preserves 503 STUDIO_ORDERS_UNAVAILABLE and missing_customer_email empty reason
    const unavailableRes = await handlePreviewResourceRead(
      new Request(
        `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/studio-orders`,
        {
          method: 'GET',
          headers: { cookie: `${PREVIEW_COOKIE_NAME_SECURE}=${VALID_43_TOKEN}` },
        }
      ),
      { view: VALID_43_VIEW, resource: ['studio-orders'] },
      {
        env,
        fetchImpl: async () =>
          new Response(JSON.stringify({ code: 'STUDIO_ORDERS_UNAVAILABLE' }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          }),
      }
    )
    assert.equal(unavailableRes.status, 503)
    assert.equal(((await unavailableRes.json()) as { code?: string }).code, 'STUDIO_ORDERS_UNAVAILABLE')

    // Bidirectional navigate postMessage parser enforces origin, source, nonce, viewId & safe target
    const parentWin = {} as MessageEventSource
    const otherWin = {} as MessageEventSource
    const validNonce = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6'
    const allowedOrigins = new Set([PRODUCTION_PREVIEW_PARENT_ORIGIN])

    assert.deepEqual(
      parsePreviewNavigateMessage(
        {
          origin: PRODUCTION_PREVIEW_PARENT_ORIGIN,
          source: parentWin,
          data: {
            type: PREVIEW_HANDSHAKE_MESSAGE_TYPES.NAVIGATE,
            nonce: validNonce,
            viewId: VALID_43_VIEW,
            target: 'orders',
          },
        },
        {
          allowedOrigins,
          expectedParentOrigin: PRODUCTION_PREVIEW_PARENT_ORIGIN,
          expectedSource: parentWin,
          expectedNonce: validNonce,
          expectedViewId: VALID_43_VIEW,
        }
      ),
      { target: 'orders' }
    )
    // Reject bad origin, bad source, bad nonce, bad viewId, and unsafe target
    for (const badEvent of [
      {
        origin: 'https://evil.example',
        source: parentWin,
        data: { type: PREVIEW_HANDSHAKE_MESSAGE_TYPES.NAVIGATE, nonce: validNonce, viewId: VALID_43_VIEW, target: 'products' },
      },
      {
        origin: PRODUCTION_PREVIEW_PARENT_ORIGIN,
        source: otherWin,
        data: { type: PREVIEW_HANDSHAKE_MESSAGE_TYPES.NAVIGATE, nonce: validNonce, viewId: VALID_43_VIEW, target: 'products' },
      },
      {
        origin: PRODUCTION_PREVIEW_PARENT_ORIGIN,
        source: parentWin,
        data: { type: PREVIEW_HANDSHAKE_MESSAGE_TYPES.NAVIGATE, nonce: 'wrong_nonce_1234567890', viewId: VALID_43_VIEW, target: 'products' },
      },
      {
        origin: PRODUCTION_PREVIEW_PARENT_ORIGIN,
        source: parentWin,
        data: { type: PREVIEW_HANDSHAKE_MESSAGE_TYPES.NAVIGATE, nonce: validNonce, viewId: 'X'.repeat(43), target: 'products' },
      },
      {
        origin: PRODUCTION_PREVIEW_PARENT_ORIGIN,
        source: parentWin,
        data: { type: PREVIEW_HANDSHAKE_MESSAGE_TYPES.NAVIGATE, nonce: validNonce, viewId: VALID_43_VIEW, target: '/shop' },
      },
    ]) {
      assert.equal(
        parsePreviewNavigateMessage(badEvent, {
          allowedOrigins,
          expectedParentOrigin: PRODUCTION_PREVIEW_PARENT_ORIGIN,
          expectedSource: parentWin,
          expectedNonce: validNonce,
          expectedViewId: VALID_43_VIEW,
        }),
        null
      )
    }
  })
})

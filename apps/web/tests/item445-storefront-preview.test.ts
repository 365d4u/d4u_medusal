import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { isCrispExcludedRoute, shouldProbeCustomerSessionForCrisp } from '../src/lib/crisp.ts'
import {
  buildPreviewSessionCookie,
  handlePreviewExchange,
  handlePreviewResourceRead,
  PREVIEW_COOKIE_NAME_LOCAL,
  PREVIEW_COOKIE_NAME_SECURE,
  resolvePreviewResourceUpstreamPath,
} from '../src/lib/preview-orders-bff.ts'
import {
  createPreviewScopedFetch,
  rewriteToPreviewApiPath,
} from '../src/lib/preview-orders-client.ts'
import {
  buildStorefrontPreviewCsp,
  isStorefrontPreviewPath,
  PRODUCTION_PREVIEW_PARENT_ORIGIN,
  resolveAllowedPreviewParentOrigins,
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
  it('isolates /account/preview-orders from Crisp, SMS seed, tracking navigation, and event dispatcher', () => {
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

    assert.equal(isCrispExcludedRoute('/account/preview-orders'), true)
    assert.equal(isCrispExcludedRoute(`/account/preview-orders/${VALID_43_VIEW}`), true)
    assert.equal(shouldProbeCustomerSessionForCrisp('/account/preview-orders'), false)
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

  it('locks production frame-ancestors strictly to https://madmin.365d4u.com', () => {
    const prodOrigins = resolveAllowedPreviewParentOrigins({
      env: {
        NODE_ENV: 'production',
        STOREFRONT_PREVIEW_ALLOWED_PARENT_ORIGINS: 'http://localhost:3002 https://evil.example',
      },
    })
    assert.deepEqual(prodOrigins, [PRODUCTION_PREVIEW_PARENT_ORIGIN])
    assert.equal(
      buildStorefrontPreviewCsp(prodOrigins),
      "frame-ancestors https://madmin.365d4u.com; form-action 'none'; base-uri 'none'"
    )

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
  })
})

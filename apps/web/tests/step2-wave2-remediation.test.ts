import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  isPrivateAttributionPath,
  mergeArrivalAttribution,
  parseAttributionV1,
  sanitizeLandingPath,
} from '../src/lib/attribution.ts'
import {
  executeAuthenticatedMedusa,
  handleAccountLogout,
  readBoundedJson,
  UpstreamResponseTooLargeError,
} from '../src/lib/bff-auth.ts'
import {
  buildCookieTimestamps,
  CART_COOKIE_MAX_AGE_SECONDS,
  CART_COOKIE_NAME,
  CHECKOUT_COOKIE_MAX_AGE_SECONDS,
  CHECKOUT_COOKIE_NAME,
  handleCartAddItem,
  handleCartBind,
  handleCartDelete,
  handleCartDeleteItem,
  handleCartGet,
  handleCartUpdateItem,
  handleCheckoutAddress,
  handleCheckoutCompletePost,
  handleCheckoutPaymentPost,
  handleCheckoutPreparePost,
  handleCheckoutReceiptGet,
  handleCheckoutShippingGet,
  handleCheckoutStatusGet,
  projectStorefrontCart,
  readCartSalesChannelFromCookieHeader,
  readSignedCartCookie,
  readSignedCheckoutCookie,
  readSignedReceiptCookie,
  RECEIPT_COOKIE_MAX_AGE_SECONDS,
  RECEIPT_COOKIE_NAME,
  resolveCookieSigningSecret,
  signStorefrontCookieValue,
  type CartCookiePayload,
  type CheckoutCookiePayload,
  type OrderReceiptCookiePayload,
} from '../src/lib/cart-checkout-bff.ts'
import {
  fetchCatalogContext,
  fetchProductDetailByHandle,
  hydrateWishlistProducts,
  resetCatalogContextCacheForTests,
} from '../src/lib/catalog-api.ts'
import { handleCatalogShelfQuery } from '../src/lib/catalog-shelf-bff.ts'
import { toSafeInternalHref } from '../src/lib/media-url.ts'
import {
  handleStoreReviewSubmit,
  handleReviewVideoUpload,
  isAllowedR2UploadUrl,
  sanitizeR2UploadHeaders,
} from '../src/lib/shop-feedback-bff.ts'
import {
  buildDirectVideoPutHeaders,
  uploadReviewMediaFile,
  validateClientR2UploadUrl,
} from '../src/components/reviews/MediaUploadHelper.ts'
import {
  isAllowedOceanRedirectUrl,
  isValidCheckoutReturnRef,
  shouldAutoCompleteCapturedPending,
  shouldAutoPollCheckoutReturnState,
} from '../src/lib/cart-api.ts'
import { storefrontCartRevisionPayload as contractsRevisionPayload } from '../../../packages/contracts/src/storefront.ts'

const TEST_SECRET = 'wave2-test-storefront-cookie-secret-0123456789abcdef'
const TEST_ENV: Record<string, string | undefined> = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://shop.365d4u.com',
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_wave2',
  STOREFRONT_COOKIE_SECRET: TEST_SECRET,
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeChunkedOversizedResponse(totalBytes: number, chunkSize = 1024): Response {
  let sent = 0
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close()
        return
      }
      const next = Math.min(chunkSize, totalBytes - sent)
      sent += next
      controller.enqueue(new Uint8Array(next).fill(0x61)) // 'a'
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeSignedCookie(
  name: string,
  payload: Record<string, unknown>,
  secret = TEST_SECRET
): string {
  return `${name}=${encodeURIComponent(signStorefrontCookieValue(name, payload, secret))}`
}

function getSetCookies(res: Response): string[] {
  const headers = res.headers as Headers & { getSetCookie?: () => string[] }
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie()
  }
  const single = res.headers.get('set-cookie')
  return single ? [single] : []
}

function makeRawCart(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'cart_01WAVE2',
    region_id: 'reg_usd_01',
    sales_channel_id: 'sc_01MAIN',
    customer_id: null,
    email: 'buyer@example.com',
    currency_code: 'usd',
    subtotal: 390,
    item_subtotal: 390,
    original_item_subtotal: 390,
    discount_total: 0,
    shipping_total: 0,
    tax_total: 0,
    total: 390,
    items: [
      {
        id: 'cali_01',
        product_id: 'prod_01',
        product_handle: 'custom-openable-double-band-ring-set',
        product_title: 'Custom Openable Double-Band Ring Set',
        variant_id: 'variant_01',
        variant_title: 'US 8 / 925 Silver',
        variant_sku: 'D4U-RING-8',
        title: 'Custom Openable Double-Band Ring Set',
        thumbnail: 'https://img.3654u.top/c365/ring.jpg',
        quantity: 1,
        unit_price: 390,
      },
    ],
    promotions: [],
    shipping_methods: [
      {
        id: 'casm_01',
        shipping_option_id: 'so_us_free',
        name: 'US Free Standard Shipping',
        amount: 0,
      },
    ],
    shipping_address: {
      first_name: 'Maya',
      last_name: 'Chen',
      address_1: '100 Main St',
      city: 'New York',
      province: 'NY',
      postal_code: '10001',
      country_code: 'us',
      phone: '+12125550101',
    },
    billing_address: {
      first_name: 'Maya',
      last_name: 'Chen',
      address_1: '100 Main St',
      city: 'New York',
      province: 'NY',
      postal_code: '10001',
      country_code: 'us',
      phone: '+12125550101',
    },
    ...overrides,
  }
}

function makeCatalogContextBody(overrides: Record<string, unknown> = {}) {
  return {
    region: {
      id: 'reg_usd_01',
      name: 'United States',
      currency_code: 'usd',
      countries: [
        { iso_2: 'ca', display_name: 'Canada' },
        { iso_2: 'us', display_name: 'United States' },
      ],
    },
    sales_channel_ids: ['sc_01MAIN', 'sc_02SECOND'],
    default_sales_channel_id: 'sc_01MAIN',
    ...overrides,
  }
}

describe('Wave 2 P1-1: Logout/Revocation Cart Clearing, DELETE /account/api/cart & Ownership Enforcement', () => {
  it('clears d4u_web_cart_v1, d4u_web_chk_v1, and d4u_web_rcpt_v1 on handleAccountLogout alongside auth cookies', async () => {
    const req = new Request('https://shop.365d4u.com/account/api/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://shop.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: 'd4u_cust_at=at_tok; d4u_cust_rt=rt_tok; d4u_cust_did=did_1',
      },
      body: JSON.stringify({ all_devices: false }),
    })

    const res = await handleAccountLogout(req, {
      env: TEST_ENV,
      fetchImpl: async () => makeJsonResponse({ ok: true, revoked_count: 1 }, 200),
    })

    assert.equal(res.status, 200)
    const cookies = getSetCookies(res)
    for (const name of [
      'd4u_cust_at',
      'd4u_cust_rt',
      'd4u_cust_did',
      CART_COOKIE_NAME,
      CHECKOUT_COOKIE_NAME,
      RECEIPT_COOKIE_NAME,
    ]) {
      assert.ok(
        cookies.some((c) => c.startsWith(`${name}=;`) && c.includes('Max-Age=0')),
        `Expected logout to clear ${name}, got: ${cookies.join(' | ')}`
      )
    }
  })

  it('clears account + commerce cookies and propagates 401 SESSION_REVOKED honestly (never demoting to guest)', async () => {
    const nowMs = Date.now()
    const cartCookie = makeSignedCookie(CART_COOKIE_NAME, {
      cart_id: 'cart_acct_01',
      sales_channel_id: 'sc_01MAIN',
      updated_at: new Date(nowMs).toISOString(),
      ...buildCookieTimestamps(CART_COOKIE_MAX_AGE_SECONDS, nowMs),
    })

    const authReq = new Request('https://shop.365d4u.com/account/api/addresses', {
      method: 'GET',
      headers: {
        Cookie: `d4u_cust_at=revoked_at; ${cartCookie}`,
      },
    })
    const authResult = await executeAuthenticatedMedusa(authReq, {
      env: TEST_ENV,
      method: 'GET',
      upstreamPath: '/store/customers/me/addresses',
      fetchImpl: async () =>
        makeJsonResponse({ code: 'SESSION_REVOKED', message: 'Revoked' }, 401),
    })
    assert.equal(authResult.status, 401)
    assert.ok(
      authResult.setCookies.some((c) => c.startsWith(`${CART_COOKIE_NAME}=;`) && c.includes('Max-Age=0'))
    )
    assert.ok(
      authResult.setCookies.some((c) => c.startsWith(`${CHECKOUT_COOKIE_NAME}=;`) && c.includes('Max-Age=0'))
    )
    assert.ok(
      authResult.setCookies.some((c) => c.startsWith(`${RECEIPT_COOKIE_NAME}=;`) && c.includes('Max-Age=0'))
    )

    const cartReq = new Request('https://shop.365d4u.com/account/api/cart', {
      method: 'GET',
      headers: {
        Cookie: `d4u_cust_at=revoked_at; ${cartCookie}`,
      },
    })
    const cartRes = await handleCartGet(cartReq, {
      env: TEST_ENV,
      nowMs: () => nowMs,
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers)
        assert.equal(headers.get('authorization'), 'Bearer revoked_at')
        return makeJsonResponse({ code: 'SESSION_REVOKED', message: 'Session revoked' }, 401)
      },
    })
    assert.equal(cartRes.status, 401)
    const body = (await cartRes.json()) as { code: string }
    assert.equal(body.code, 'SESSION_REVOKED')
    const setCookies = getSetCookies(cartRes)
    assert.ok(setCookies.some((c) => c.startsWith(`${CART_COOKIE_NAME}=;`) && c.includes('Max-Age=0')))
    assert.ok(setCookies.some((c) => c.startsWith('d4u_cust_at=;') && c.includes('Max-Age=0')))
  })

  it('DELETE /account/api/cart enforces CSRF and clears d4u_web_cart_v1 + d4u_web_chk_v1', async () => {
    const crossOrigin = new Request('https://shop.365d4u.com/account/api/cart', {
      method: 'DELETE',
      headers: { Origin: 'https://evil.example.com' },
    })
    const rejected = await handleCartDelete(crossOrigin, { env: TEST_ENV })
    assert.equal(rejected.status, 403)

    const sameOrigin = new Request('https://shop.365d4u.com/account/api/cart', {
      method: 'DELETE',
      headers: { Origin: 'https://shop.365d4u.com' },
    })
    const res = await handleCartDelete(sameOrigin, { env: TEST_ENV })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { cleared: true })
    const cookies = getSetCookies(res)
    assert.ok(cookies.some((c) => c.startsWith(`${CART_COOKIE_NAME}=;`) && c.includes('Max-Age=0')))
    assert.ok(cookies.some((c) => c.startsWith(`${CHECKOUT_COOKIE_NAME}=;`) && c.includes('Max-Age=0')))
  })

  it('clears stale account-bound cart on 401 AUTHENTICATION_REQUIRED (no bearer) and 403 CART_OWNERSHIP_CONFLICT on bind & shipping', async () => {
    const nowMs = Date.now()
    const cartCookie = makeSignedCookie(CART_COOKIE_NAME, {
      cart_id: 'cart_other_user',
      sales_channel_id: 'sc_01MAIN',
      updated_at: new Date(nowMs).toISOString(),
      ...buildCookieTimestamps(CART_COOKIE_MAX_AGE_SECONDS, nowMs),
    })

    // 1. GET /account/api/cart with no bearer -> backend 401 AUTHENTICATION_REQUIRED -> clears cookie & returns { cart: null }
    const staleGetRes = await handleCartGet(
      new Request('https://shop.365d4u.com/account/api/cart', {
        method: 'GET',
        headers: { Cookie: cartCookie },
      }),
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async () =>
          makeJsonResponse({ code: 'AUTHENTICATION_REQUIRED', message: 'Sign in required' }, 401),
      }
    )
    assert.equal(staleGetRes.status, 200)
    assert.deepEqual(await staleGetRes.json(), { cart: null })
    assert.ok(
      getSetCookies(staleGetRes).some(
        (c) => c.startsWith(`${CART_COOKIE_NAME}=;`) && c.includes('Max-Age=0')
      )
    )

    // 2. POST /account/api/cart/bind -> 403 CART_OWNERSHIP_CONFLICT clears stale cart & checkout cookies
    const bindRes = await handleCartBind(
      new Request('https://shop.365d4u.com/account/api/cart/bind', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `d4u_cust_at=user_b_token; ${cartCookie}`,
        },
        body: JSON.stringify({}),
      }),
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async () =>
          makeJsonResponse({ code: 'CART_OWNERSHIP_CONFLICT', message: 'Owned by another account' }, 403),
      }
    )
    assert.equal(bindRes.status, 403)
    const bindBody = (await bindRes.json()) as { code: string }
    assert.equal(bindBody.code, 'CART_OWNERSHIP_CONFLICT')
    const bindCookies = getSetCookies(bindRes)
    assert.ok(bindCookies.some((c) => c.startsWith(`${CART_COOKIE_NAME}=;`) && c.includes('Max-Age=0')))
    assert.ok(bindCookies.some((c) => c.startsWith(`${CHECKOUT_COOKIE_NAME}=;`) && c.includes('Max-Age=0')))

    // 3. GET /account/api/checkout/shipping forwards customer bearer
    let forwardedBearer: string | null = null
    const shipRes = await handleCheckoutShippingGet(
      new Request('https://shop.365d4u.com/account/api/checkout/shipping', {
        method: 'GET',
        headers: { Cookie: `d4u_cust_at=user_b_token; ${cartCookie}` },
      }),
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async (_url, init) => {
          forwardedBearer = new Headers(init?.headers).get('authorization')
          return makeJsonResponse({ shipping_options: [] }, 200)
        },
      }
    )
    assert.equal(shipRes.status, 200)
    assert.equal(forwardedBearer, 'Bearer user_b_token')
  })

  it('wires Start a Fresh Bag, SESSION_REVOKED banner, logout clearCartLocal, and /checkout auto-bind in UI components', () => {
    const resumeSrc = readFileSync(
      path.resolve(process.cwd(), 'src/components/checkout/CheckoutResumeClient.tsx'),
      'utf8'
    )
    assert.match(resumeSrc, /await clearCart\(\)/)
    assert.match(resumeSrc, /clearCartLocal\(\)/)

    const checkoutSrc = readFileSync(
      path.resolve(process.cwd(), 'src/components/checkout/CheckoutPageClient.tsx'),
      'utf8'
    )
    assert.match(checkoutSrc, /err\.code === 'SESSION_REVOKED'/)
    assert.match(checkoutSrc, /Session Expired — Please Sign In Again/)
    assert.match(checkoutSrc, /await clearCart\(\)/)
    assert.match(checkoutSrc, /autoBoundCartIdRef/)
    assert.match(checkoutSrc, /await bindCartToAccount\(\)/)
    assert.match(checkoutSrc, /await prepareCheckoutPayment\(/)

    const shellSrc = readFileSync(
      path.resolve(process.cwd(), 'src/components/account/AccountShell.tsx'),
      'utf8'
    )
    assert.match(shellSrc, /clearCartLocal\(\)/)

    const profileSrc = readFileSync(
      path.resolve(process.cwd(), 'src/components/account/AccountProfileClient.tsx'),
      'utf8'
    )
    assert.match(profileSrc, /clearCartLocal\(\)/)
  })
})

describe('Wave 2 P1-2: Private Route Blocking in d4u_attribution_v1', () => {
  it('blocks /pay/[token], /payit, /account, /checkout, /share-collection, /invoices (encoded, mixed-case, dot-segments)', () => {
    const privatePaths = [
      '/pay/secret_token_abc123',
      '/PAY/secret_token_abc123',
      '/payit/tok_999',
      '/account/orders',
      '/checkout/return',
      '/share-collection/uuid-1',
      '/invoices/inv_123',
      '/%70ay/secret_token',
      '/shop/../pay/secret_token',
      '/shop/./../../account/profile',
      '//evil.example.com/shop',
      '/shop\\pay',
    ]

    for (const p of privatePaths) {
      assert.equal(isPrivateAttributionPath(p), true, `Expected ${p} to be blocked as private`)
      assert.equal(sanitizeLandingPath(p), null, `Expected sanitizeLandingPath(${p}) to return null`)
      assert.throws(
        () => parseAttributionV1({ first_touch: { landing_path: p } }),
        /Invalid landing_path/,
        `Expected parseAttributionV1 to reject ${p}`
      )
    }

    for (const malformed of ['/shop?utm_source=ig', '/shop#frag', '/%zz/shop']) {
      assert.throws(
        () => parseAttributionV1({ first_touch: { landing_path: malformed } }),
        /Invalid landing_path/,
        `Expected parseAttributionV1 to reject ${malformed}`
      )
    }

    assert.equal(isPrivateAttributionPath('/shop/rings'), false)
    assert.equal(sanitizeLandingPath('/shop/../product/tennis-chain'), '/product/tennis-chain')
  })

  it('never captures /pay/[token] into attribution and discards stale private touches before subsequent public visits', () => {
    const afterPay = mergeArrivalAttribution(
      null,
      '/pay/secret_payment_card_token_xyz',
      new URLSearchParams('utm_source=instagram&utm_campaign=vip'),
      '2026-12-11T01:00:00.000Z'
    )
    assert.equal(afterPay, null)

    const afterShopWithStalePrivate = mergeArrivalAttribution(
      { first_touch: { landing_path: '/pay/leaked_tok', captured_at: '2026-12-11T00:00:00.000Z' } },
      '/product/custom-ring',
      new URLSearchParams(),
      '2026-12-11T02:00:00.000Z'
    )
    assert.deepEqual(afterShopWithStalePrivate, {
      first_touch: {
        landing_path: '/product/custom-ring',
        captured_at: '2026-12-11T02:00:00.000Z',
      },
    })
  })

  it('rejects private-path attribution in handleCartAddItem and handleCheckoutAddress with 400 INVALID_INPUT', async () => {
    const req = new Request('https://shop.365d4u.com/account/api/cart/items', {
      method: 'POST',
      headers: {
        Origin: 'https://shop.365d4u.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        variant_id: 'variant_01',
        quantity: 1,
        attribution: {
          first_touch: { landing_path: '/pay/secret_tok_999' },
        },
      }),
    })
    const res = await handleCartAddItem(req, { env: TEST_ENV })
    assert.equal(res.status, 400)
    assert.equal(((await res.json()) as { code: string }).code, 'INVALID_INPUT')

    const addrReq = new Request('https://shop.365d4u.com/account/api/checkout/address', {
      method: 'POST',
      headers: {
        Origin: 'https://shop.365d4u.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: 'buyer@example.com',
        shipping_address: { first_name: 'A', last_name: 'B', address_1: '1 St', city: 'NY', province: 'NY', country_code: 'us', phone: '123' },
        attribution: {
          last_touch: { landing_path: '/account/orders' },
        },
      }),
    })
    const addrRes = await handleCheckoutAddress(addrReq, { env: TEST_ENV })
    assert.equal(addrRes.status, 400)
  })
})

describe('Wave 2 P1-3 & P2-2: Two-Step prepare -> payment, safe_to_retry Rotation & Registered Owner Recovery', () => {
  const validRevision = 'a'.repeat(64)

  it('POST /account/api/checkout/prepare mints & persists HttpOnly d4u_web_chk_v1 before upstream calls and reuses matching active binding', async () => {
    const nowMs = Date.now()
    const cartCookie = makeSignedCookie(CART_COOKIE_NAME, {
      cart_id: 'cart_01WAVE2',
      sales_channel_id: 'sc_01MAIN',
      updated_at: new Date(nowMs).toISOString(),
      ...buildCookieTimestamps(CART_COOKIE_MAX_AGE_SECONDS, nowMs),
    })

    let upstreamCalls = 0
    const prep1 = await handleCheckoutPreparePost(
      new Request('https://shop.365d4u.com/account/api/checkout/prepare', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: cartCookie,
        },
        body: JSON.stringify({
          provider_id: 'pp_paypal_paypal',
          cart_revision: validRevision,
        }),
      }),
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async () => {
          upstreamCalls += 1
          throw new Error('prepare must not call upstream')
        },
      }
    )

    assert.equal(prep1.status, 200)
    assert.equal(upstreamCalls, 0)
    assert.deepEqual(await prep1.json(), { prepared: true })

    const setCookies = getSetCookies(prep1)
    const chkHeader = setCookies.find((c) => c.startsWith(`${CHECKOUT_COOKIE_NAME}=`))
    assert.ok(chkHeader && chkHeader.includes('HttpOnly'))
    const chkCookiePair = chkHeader.split(';')[0]

    // Calling prepare again with the same (cart_id, cart_revision, provider_id) preserves it
    const prep2 = await handleCheckoutPreparePost(
      new Request('https://shop.365d4u.com/account/api/checkout/prepare', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `${cartCookie}; ${chkCookiePair}`,
        },
        body: JSON.stringify({
          provider_id: 'pp_paypal_paypal',
          cart_revision: validRevision,
        }),
      }),
      { env: TEST_ENV, nowMs: () => nowMs }
    )
    assert.equal(prep2.status, 200)
    assert.deepEqual(await prep2.json(), { prepared: true, reused: true })
    assert.equal(getSetCookies(prep2).length, 0)

    // Payment step uses the exact prepared idempotency_key + capability_token
    const parsedPrepared = readSignedCheckoutCookie(
      new Request('https://shop.365d4u.com/', { headers: { Cookie: chkCookiePair } }),
      TEST_SECRET,
      nowMs
    ).payload
    assert.ok(parsedPrepared)

    let seenIdem: string | null = null
    let seenCap: string | null = null
    const pay500 = await handleCheckoutPaymentPost(
      new Request('https://shop.365d4u.com/account/api/checkout/payment', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `${cartCookie}; ${chkCookiePair}`,
        },
        body: JSON.stringify({
          provider_id: 'pp_paypal_paypal',
          cart_revision: validRevision,
        }),
      }),
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async (_url, init) => {
          const h = new Headers(init?.headers)
          seenIdem = h.get('idempotency-key')
          seenCap = h.get('x-d4u-checkout-capability')
          return makeJsonResponse({ code: 'UPSTREAM_ERROR', message: 'Boom' }, 502)
        },
      }
    )
    assert.equal(pay500.status, 502)
    assert.equal(seenIdem, parsedPrepared.idempotency_key)
    assert.equal(seenCap, parsedPrepared.capability_token)
    // Must NOT overwrite existing prepared cookie on upstream 5xx!
    assert.equal(
      getSetCookies(pay500).some((c) => c.startsWith(`${CHECKOUT_COOKIE_NAME}=`)),
      false
    )
  })

  it('clears d4u_web_chk_v1 whenever safe_to_retry === true (including expired PayPal) and retains when safe_to_retry === false', async () => {
    const nowMs = Date.now()
    const cartCookie = makeSignedCookie(CART_COOKIE_NAME, {
      cart_id: 'cart_01WAVE2',
      updated_at: new Date(nowMs).toISOString(),
      ...buildCookieTimestamps(CART_COOKIE_MAX_AGE_SECONDS, nowMs),
    })
    const chkCookie = makeSignedCookie(CHECKOUT_COOKIE_NAME, {
      cart_id: 'cart_01WAVE2',
      cart_revision: validRevision,
      provider_id: 'pp_paypal_paypal',
      idempotency_key: 'chk_idem_old_key_123456',
      capability_token: 'cap_token_1234567890123456789012345678901234567890',
      attempt_ref: 'chk_expired_paypal_01',
      updated_at: new Date(nowMs).toISOString(),
      ...buildCookieTimestamps(CHECKOUT_COOKIE_MAX_AGE_SECONDS, nowMs),
    })

    // 1. Expired PayPal (safe_to_retry: true) on payment POST -> clears d4u_web_chk_v1!
    const expiredPayPalRes = await handleCheckoutPaymentPost(
      new Request('https://shop.365d4u.com/account/api/checkout/payment', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `${cartCookie}; ${chkCookie}`,
        },
        body: JSON.stringify({
          provider_id: 'pp_paypal_paypal',
          cart_revision: validRevision,
        }),
      }),
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async () =>
          makeJsonResponse(
            {
              attempt_ref: 'chk_expired_paypal_01',
              state: 'expired',
              safe_to_retry: true,
              provider_id: 'pp_paypal_paypal',
              cart_id: 'cart_01WAVE2',
              cart_revision: validRevision,
              amount: '390.00',
              currency_code: 'usd',
              expires_at: new Date(nowMs - 60_000).toISOString(),
            },
            201
          ),
      }
    )
    assert.equal(expiredPayPalRes.status, 200)
    assert.ok(
      getSetCookies(expiredPayPalRes).some(
        (c) => c.startsWith(`${CHECKOUT_COOKIE_NAME}=;`) && c.includes('Max-Age=0')
      ),
      'Expected safe_to_retry:true expired PayPal to clear d4u_web_chk_v1'
    )

    // 2. Uncertain expired Ocean attempt (safe_to_retry: false) on status GET -> retains d4u_web_chk_v1!
    const uncertainOceanRes = await handleCheckoutStatusGet(
      new Request('https://shop.365d4u.com/account/api/checkout/status?ref=chk_expired_paypal_01', {
        method: 'GET',
        headers: { Cookie: chkCookie },
      }),
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async () =>
          makeJsonResponse({
            attempt_ref: 'chk_expired_paypal_01',
            state: 'expired',
            safe_to_retry: false,
            provider_id: 'pp_oceanpayment_card_oceanpayment-card',
            cart_id: 'cart_01WAVE2',
            cart_revision: validRevision,
            amount: '390.00',
            currency_code: 'usd',
            expires_at: new Date(nowMs - 60_000).toISOString(),
          }),
      }
    )
    assert.equal(uncertainOceanRes.status, 200)
    assert.equal(
      getSetCookies(uncertainOceanRes).some(
        (c) => c.startsWith(`${CHECKOUT_COOKIE_NAME}=;`) && c.includes('Max-Age=0')
      ),
      false,
      'Expected safe_to_retry:false expired Ocean attempt to retain d4u_web_chk_v1'
    )
  })

  it('persists submitted capability_token alongside returned attempt_ref on registered-customer capability rotation recovery', async () => {
    const nowMs = Date.now()
    const cartCookie = makeSignedCookie(CART_COOKIE_NAME, {
      cart_id: 'cart_reg_01',
      updated_at: new Date(nowMs).toISOString(),
      ...buildCookieTimestamps(CART_COOKIE_MAX_AGE_SECONDS, nowMs),
    })

    const prepRes = await handleCheckoutPreparePost(
      new Request('https://shop.365d4u.com/account/api/checkout/prepare', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `d4u_cust_at=registered_owner_jwt; ${cartCookie}`,
        },
        body: JSON.stringify({
          provider_id: 'pp_paypal_paypal',
          cart_revision: validRevision,
        }),
      }),
      { env: TEST_ENV, nowMs: () => nowMs }
    )
    assert.equal(prepRes.status, 200)
    const preparedChkCookie = getSetCookies(prepRes)
      .find((c) => c.startsWith(`${CHECKOUT_COOKIE_NAME}=`))
      ?.split(';')[0]
    assert.ok(preparedChkCookie)

    let submittedCap: string | null = null
    const res = await handleCheckoutPaymentPost(
      new Request('https://shop.365d4u.com/account/api/checkout/payment', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `d4u_cust_at=registered_owner_jwt; ${cartCookie}; ${preparedChkCookie}`,
        },
        body: JSON.stringify({
          provider_id: 'pp_paypal_paypal',
          cart_revision: validRevision,
        }),
      }),
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async (_url, init) => {
          submittedCap = new Headers(init?.headers).get('x-d4u-checkout-capability')
          // Backend rotates capability hash and returns original attempt_ref WITHOUT echoing capability_token
          return makeJsonResponse(
            {
              attempt_ref: 'chk_original_attempt_ref_99',
              state: 'awaiting_provider',
              safe_to_retry: false,
              provider_id: 'pp_paypal_paypal',
              cart_id: 'cart_reg_01',
              cart_revision: validRevision,
              amount: '390.00',
              currency_code: 'usd',
              expires_at: new Date(nowMs + 900_000).toISOString(),
              action: {
                kind: 'paypal_redirect',
                approval_url: 'https://www.sandbox.paypal.com/checkoutnow?token=EC-123',
              },
            },
            201
          )
        },
      }
    )

    assert.equal(res.status, 200)
    assert.ok(submittedCap)
    const body = (await res.json()) as Record<string, unknown>
    assert.equal(body.capability_token, undefined)
    assert.equal(body.attempt_ref, 'chk_original_attempt_ref_99')

    const chkHeader = getSetCookies(res).find((c) => c.startsWith(`${CHECKOUT_COOKIE_NAME}=`))
    assert.ok(chkHeader)
    const parsed = readSignedCheckoutCookie(
      new Request('https://shop.365d4u.com/', { headers: { Cookie: chkHeader.split(';')[0] } }),
      TEST_SECRET,
      nowMs
    ).payload
    assert.ok(parsed)
    assert.equal(parsed.attempt_ref, 'chk_original_attempt_ref_99')
    assert.equal(parsed.capability_token, submittedCap)
  })
})

describe('Wave 2 P1-4: Canonical Catalog Context, PDP Detail, Batch-IDs & Multi-Channel Cart', () => {
  it('resolves GET /store/catalog/context and fails closed on 404 CATALOG_CONTEXT_NOT_FOUND or non-USD region', async () => {
    resetCatalogContextCacheForTests()
    const seenUrls: string[] = []
    const ctx = await fetchCatalogContext({
      env: TEST_ENV,
      fetchImpl: async (url) => {
        seenUrls.push(String(url))
        return makeJsonResponse(makeCatalogContextBody())
      },
    })
    assert.equal(seenUrls.length, 1)
    assert.ok(seenUrls[0].endsWith('/store/catalog/context'))
    assert.equal(ctx?.region.id, 'reg_usd_01')
    assert.deepEqual(ctx?.sales_channel_ids, ['sc_01MAIN', 'sc_02SECOND'])

    const notFound = await fetchCatalogContext({
      env: TEST_ENV,
      fetchImpl: async () =>
        makeJsonResponse({ code: 'CATALOG_CONTEXT_NOT_FOUND' }, 404),
    })
    assert.equal(notFound, null)

    const nonUsd = await fetchCatalogContext({
      env: TEST_ENV,
      fetchImpl: async () =>
        makeJsonResponse(
          makeCatalogContextBody({
            region: { id: 'reg_eur', name: 'EU', currency_code: 'eur', countries: [] },
          })
        ),
    })
    assert.equal(nonUsd, null)
  })

  it('fetches canonical PDP detail with ?cart_sales_channel_id= and represents upstream 5xx as retryable error (never Custom Quote)', async () => {
    const requestedUrls: string[] = []
    const okRes = await fetchProductDetailByHandle('ring-backorder', {
      env: TEST_ENV,
      cartSalesChannelId: 'sc_02SECOND',
      fetchImpl: async (url) => {
        requestedUrls.push(String(url))
        return makeJsonResponse({
          region: makeCatalogContextBody().region,
          product: {
            id: 'prod_02',
            handle: 'ring-backorder',
            title: 'Backorderable Ring',
            subtitle: 'Handcrafted',
            thumbnail: 'https://img.3654u.top/c365/r.jpg',
            hover_image: null,
            region_id: 'reg_usd_01',
            sales_channel_id: 'sc_02SECOND',
            currency_code: 'usd',
            from_price: '390.00',
            compare_at_price: null,
            has_price_range: false,
            is_ready_to_ship: true,
            requires_quote: false,
            in_stock: true,
            sale: null,
            rating_avg: null,
            review_count: 0,
            category_handles: ['rings'],
            created_at: '2026-01-01T00:00:00.000Z',
            description: 'Solid 925 silver.',
            specifications: 'Weight: 12g',
            media: [{ type: 'image', url: 'https://img.3654u.top/c365/r.jpg' }],
            options: [{ id: 'opt_1', title: 'Size', values: ['US 8'] }],
            categories: [{ id: 'cat_1', name: 'Rings', handle: 'rings' }],
            tags: [],
            variants: [
              {
                id: 'var_bo_1',
                title: 'US 8',
                sku: 'RING-8',
                options: [{ option_id: 'opt_1', value: 'US 8' }],
                price: '390.00',
                compare_at_price: null,
                in_stock: true,
                sale: null,
              },
            ],
          },
        })
      },
    })

    assert.equal(okRes.kind, 'match')
    assert.ok(requestedUrls[0].includes('/store/catalog/products/ring-backorder?cart_sales_channel_id=sc_02SECOND'))
    assert.equal(okRes.product.salesChannelId, 'sc_02SECOND')
    assert.equal(okRes.product.isCustomQuote, false)
    assert.equal(okRes.product.variants[0]?.inStock, true)

    const errRes = await fetchProductDetailByHandle('ring-backorder', {
      env: TEST_ENV,
      fetchImpl: async () => makeJsonResponse({ code: 'INTERNAL_ERROR' }, 500),
    })
    assert.equal(errRes.kind, 'error')
    assert.equal(errRes.status, 500)
  })

  it('hydrates wishlist & share-collection via chunked GET /store/catalog/products?ids=... preserving original order', async () => {
    const ids = Array.from({ length: 55 }, (_, i) => `prod_${String(i + 1).padStart(2, '0')}`)
    const calls: string[] = []
    const hydrated = await hydrateWishlistProducts(ids, {
      env: TEST_ENV,
      fetchImpl: async (url) => {
        const u = String(url)
        calls.push(u)
        const parsed = new URL(u)
        const chunk = (parsed.searchParams.get('ids') ?? '').split(',')
        // Return in reversed catalog order, omitting prod_03
        const products = [...chunk]
          .reverse()
          .filter((id) => id !== 'prod_03')
          .map((id) => ({
            id,
            handle: `handle-${id}`,
            title: `Title ${id}`,
            subtitle: null,
            thumbnail: 'https://img.3654u.top/c365/item.jpg',
            hover_image: null,
            region_id: 'reg_usd_01',
            sales_channel_id: 'sc_01MAIN',
            currency_code: 'usd',
            from_price: '299.00',
            compare_at_price: null,
            has_price_range: false,
            is_ready_to_ship: true,
            requires_quote: false,
            in_stock: true,
            sale: null,
            rating_avg: null,
            review_count: 0,
            category_handles: [],
            created_at: '2026-01-01T00:00:00.000Z',
          }))
        return makeJsonResponse({ products, count: products.length, limit: chunk.length, offset: 0 })
      },
    })

    assert.equal(calls.length, 2)
    assert.equal(hydrated.length, 54)
    assert.equal(hydrated[0].id, 'prod_01')
    assert.equal(hydrated[1].id, 'prod_02')
    assert.equal(hydrated[2].id, 'prod_04')
    assert.equal(hydrated[53].id, 'prod_55')
  })

  it('passes sales_channel_id on POST /store/carts, stores it in d4u_web_cart_v1, and returns 409 CART_SALES_CHANNEL_MISMATCH preserving the bag', async () => {
    const nowMs = Date.now()
    let createBody: Record<string, unknown> | null = null

    const addRes = await handleCartAddItem(
      new Request('https://shop.365d4u.com/account/api/cart/items', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          variant_id: 'variant_ch2',
          quantity: 1,
          sales_channel_id: 'sc_02SECOND',
        }),
      }),
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async (url, init) => {
          const u = String(url)
          if (u.endsWith('/store/catalog/context')) {
            return makeJsonResponse(makeCatalogContextBody())
          }
          if (u.endsWith('/store/carts') && init?.method === 'POST') {
            createBody = JSON.parse(String(init.body)) as Record<string, unknown>
            return makeJsonResponse({
              cart: makeRawCart({ id: 'cart_ch2', sales_channel_id: 'sc_02SECOND' }),
            })
          }
          if (u.includes('/line-items') || u.includes('/refresh')) {
            return makeJsonResponse({ cart: makeRawCart({ id: 'cart_ch2', sales_channel_id: 'sc_02SECOND' }) })
          }
          if (u.includes('/store/carts/cart_ch2')) {
            return makeJsonResponse({ cart: makeRawCart({ id: 'cart_ch2', sales_channel_id: 'sc_02SECOND' }) })
          }
          throw new Error(`Unexpected URL: ${u}`)
        },
      }
    )

    assert.equal(addRes.status, 200)
    assert.equal((createBody as Record<string, unknown> | null)?.sales_channel_id, 'sc_02SECOND')
    assert.equal((createBody as Record<string, unknown> | null)?.region_id, 'reg_usd_01')

    const cartHeader = getSetCookies(addRes).find((c) => c.startsWith(`${CART_COOKIE_NAME}=`))
    assert.ok(cartHeader)
    const cartPair = cartHeader.split(';')[0]
    assert.equal(readCartSalesChannelFromCookieHeader(cartPair, TEST_ENV, nowMs), 'sc_02SECOND')

    // Now try adding an item from sc_01MAIN -> 409 CART_SALES_CHANNEL_MISMATCH and bag cookie is NOT cleared!
    const mismatchRes = await handleCartAddItem(
      new Request('https://shop.365d4u.com/account/api/cart/items', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: cartPair,
        },
        body: JSON.stringify({
          variant_id: 'variant_ch1',
          quantity: 1,
          sales_channel_id: 'sc_01MAIN',
        }),
      }),
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async (url) => {
          if (String(url).includes('/store/carts/cart_ch2')) {
            return makeJsonResponse({ cart: makeRawCart({ id: 'cart_ch2', sales_channel_id: 'sc_02SECOND' }) })
          }
          throw new Error(`Unexpected URL: ${url}`)
        },
      }
    )

    assert.equal(mismatchRes.status, 409)
    assert.equal(((await mismatchRes.json()) as { code: string }).code, 'CART_SALES_CHANNEL_MISMATCH')
    assert.equal(
      getSetCookies(mismatchRes).some((c) => c.startsWith(`${CART_COOKIE_NAME}=;`) && c.includes('Max-Age=0')),
      false
    )
  })
})

describe('Wave 2 P1-5: /checkout/return awaiting_provider Polling & Strict ref Guard', () => {
  it('auto-polls initiating, verifying, and awaiting_provider, and auto-completes non-manual captured_order_pending', () => {
    assert.equal(shouldAutoPollCheckoutReturnState('initiating'), true)
    assert.equal(shouldAutoPollCheckoutReturnState('verifying'), true)
    assert.equal(shouldAutoPollCheckoutReturnState('awaiting_provider'), true)
    assert.equal(shouldAutoPollCheckoutReturnState('completed'), false)
    assert.equal(shouldAutoPollCheckoutReturnState('declined'), false)

    assert.equal(
      shouldAutoCompleteCapturedPending({ state: 'captured_order_pending' }),
      true
    )
    assert.equal(
      shouldAutoCompleteCapturedPending({
        state: 'captured_order_pending',
        failure_code: 'SALE_HOLD_RECONCILIATION_REQUIRED',
      }),
      false
    )
    assert.equal(
      shouldAutoCompleteCapturedPending({
        state: 'captured_order_pending',
        failure_code: 'CART_CHANGED',
      }),
      false
    )
    assert.equal(
      shouldAutoCompleteCapturedPending({
        state: 'captured_order_pending',
        failure_code: 'PAYMENT_SESSION_CHANGED',
      }),
      false
    )

    assert.equal(isValidCheckoutReturnRef('chk_1234567890abcdef'), true)
    assert.equal(isValidCheckoutReturnRef(''), false)
    assert.equal(isValidCheckoutReturnRef('bad_ref'), false)
    assert.equal(isValidCheckoutReturnRef(null), false)
  })

  it('rejects wrong-type or invalid ref on POST /account/api/checkout/complete with 400 and mismatched ref with 404', async () => {
    const nowMs = Date.now()
    const chkCookie = makeSignedCookie(CHECKOUT_COOKIE_NAME, {
      cart_id: 'cart_01WAVE2',
      cart_revision: 'a'.repeat(64),
      provider_id: 'pp_paypal_paypal',
      idempotency_key: 'chk_idem_1234567890',
      capability_token: 'cap_token_1234567890123456789012345678901234567890',
      attempt_ref: 'chk_bound_attempt_01',
      updated_at: new Date(nowMs).toISOString(),
      ...buildCookieTimestamps(CHECKOUT_COOKIE_MAX_AGE_SECONDS, nowMs),
    })

    for (const badRef of [12345, null, '', 'invalid_ref']) {
      const res = await handleCheckoutCompletePost(
        new Request('https://shop.365d4u.com/account/api/checkout/complete', {
          method: 'POST',
          headers: {
            Origin: 'https://shop.365d4u.com',
            'Content-Type': 'application/json',
            Cookie: chkCookie,
          },
          body: JSON.stringify({ ref: badRef }),
        }),
        { env: TEST_ENV, nowMs: () => nowMs }
      )
      assert.equal(res.status, 400, `Expected 400 for ref=${JSON.stringify(badRef)}`)
      assert.equal(((await res.json()) as { code: string }).code, 'INVALID_INPUT')
    }

    let upstreamHit = false
    const mismatch = await handleCheckoutCompletePost(
      new Request('https://shop.365d4u.com/account/api/checkout/complete', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: chkCookie,
        },
        body: JSON.stringify({ ref: 'chk_different_attempt_99' }),
      }),
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async () => {
          upstreamHit = true
          return makeJsonResponse({})
        },
      }
    )
    assert.equal(mismatch.status, 404)
    assert.equal(upstreamHit, false)
  })
})

describe('Wave 2 P2-1, P2-5, P2-12: Cookie iat/exp Deadlines, Raw Cart Revision Parity & Prod Secret Fail-Closed', () => {
  it('enforces signed iat & absolute exp on all 3 cookies and clears expired cookies on read', async () => {
    const baseNow = 1_800_000_000_000

    // 1. Expired cart cookie
    const expiredCartCookie = makeSignedCookie(CART_COOKIE_NAME, {
      cart_id: 'cart_exp',
      updated_at: new Date(baseNow).toISOString(),
      iat: Math.floor(baseNow / 1000) - 1000,
      exp: Math.floor(baseNow / 1000) - 1,
    })
    assert.equal(
      readSignedCartCookie(
        new Request('https://shop.365d4u.com/', { headers: { Cookie: expiredCartCookie } }),
        TEST_SECRET,
        baseNow
      ).payload,
      null
    )

    // 2. Future-skewed iat checkout cookie (> +60s)
    const futureChkCookie = makeSignedCookie(CHECKOUT_COOKIE_NAME, {
      cart_id: 'cart_01',
      cart_revision: 'a'.repeat(64),
      provider_id: 'pp_paypal_paypal',
      idempotency_key: 'chk_idem_123456',
      capability_token: 'cap_token_1234567890123456789012345678901234567890',
      updated_at: new Date(baseNow).toISOString(),
      iat: Math.floor(baseNow / 1000) + 120,
      exp: Math.floor(baseNow / 1000) + 1200,
    })
    assert.equal(
      readSignedCheckoutCookie(
        new Request('https://shop.365d4u.com/', { headers: { Cookie: futureChkCookie } }),
        TEST_SECRET,
        baseNow
      ).payload,
      null
    )

    // 3. Missing iat/exp receipt cookie rejected and cleared by handleCheckoutReceiptGet
    const legacyReceiptCookie = makeSignedCookie(RECEIPT_COOKIE_NAME, {
      id: 'order_01',
      display_id: '1001',
      total: '390.00',
      currency_code: 'usd',
      status: 'pending',
      completed_at: new Date(baseNow).toISOString(),
    })
    assert.equal(
      readSignedReceiptCookie(
        new Request('https://shop.365d4u.com/', { headers: { Cookie: legacyReceiptCookie } }),
        TEST_SECRET,
        baseNow
      ).payload,
      null
    )
    const rcptRes = await handleCheckoutReceiptGet(
      new Request('https://shop.365d4u.com/account/api/checkout/receipt', {
        method: 'GET',
        headers: { Cookie: legacyReceiptCookie },
      }),
      { env: TEST_ENV, nowMs: () => baseNow }
    )
    assert.equal(rcptRes.status, 404)
    assert.ok(
      getSetCookies(rcptRes).some(
        (c) => c.startsWith(`${RECEIPT_COOKIE_NAME}=;`) && c.includes('Max-Age=0')
      )
    )

    // 4. Valid timestamps accepted
    const validReceiptCookie = makeSignedCookie(RECEIPT_COOKIE_NAME, {
      id: 'order_01',
      display_id: '1001',
      total: '390.00',
      currency_code: 'usd',
      status: 'pending',
      completed_at: new Date(baseNow).toISOString(),
      ...buildCookieTimestamps(RECEIPT_COOKIE_MAX_AGE_SECONDS, baseNow),
    })
    const validParsed = readSignedReceiptCookie(
      new Request('https://shop.365d4u.com/', { headers: { Cookie: validReceiptCookie } }),
      TEST_SECRET,
      baseNow
    )
    assert.equal(validParsed.payload?.id, 'order_01')
  })

  it('computes cart_revision from raw unmodified cart matching packages/contracts with null, whitespace, and case-distinct promo codes', () => {
    const rawCart = makeRawCart({
      total: '350.5000',
      items: [
        {
          id: 'cali_b',
          variant_id: 'var_b',
          quantity: 2,
          unit_price: '125.250',
          title: 'Item B',
        },
        {
          id: 'cali_a',
          variant_id: 'var_a',
          quantity: 1,
          unit_price: 100,
          title: 'Item A',
        },
      ],
      promotions: [
        { code: null, is_automatic: true },
        { code: '   ', is_automatic: true },
        { code: 'vip10' },
        { code: 'VIP10' },
        { code: 'VIP10' },
      ],
      shipping_methods: [{ shipping_option_id: 'so_express', amount: '0.00' }],
    })

    const projected = projectStorefrontCart(rawCart)
    const expectedPayload = contractsRevisionPayload({
      id: String(rawCart.id),
      region_id: String(rawCart.region_id),
      sales_channel_id: String(rawCart.sales_channel_id),
      customer_id: null,
      email: String(rawCart.email),
      currency_code: String(rawCart.currency_code),
      total: rawCart.total,
      shipping_address: rawCart.shipping_address as Record<string, unknown>,
      billing_address: rawCart.billing_address as Record<string, unknown>,
      items: rawCart.items as Array<{ id: string; variant_id: string; quantity: unknown; unit_price: unknown }>,
      promotions: rawCart.promotions as Array<{ code: string | null }>,
      shipping_methods: rawCart.shipping_methods as Array<{ shipping_option_id: string; amount: unknown }>,
    })
    const expectedHash = createHash('sha256').update(expectedPayload, 'utf8').digest('hex')
    assert.equal(projected.cart_revision, expectedHash)
  })

  it('fails closed in production even on loopback with ALLOW_LOCAL_HTTP_AUTH_COOKIES=1 when STOREFRONT_COOKIE_SECRET is absent or <32 chars', () => {
    const loopbackReq = new Request('http://127.0.0.1:3194/account/api/cart', {
      headers: { Host: '127.0.0.1:3194' },
    })

    assert.equal(
      resolveCookieSigningSecret(loopbackReq, {
        NODE_ENV: 'production',
        ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
        NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_public_never_use_as_secret',
        MEDUSA_PUBLISHABLE_KEY: 'pk_public_never_use_as_secret',
      }),
      null
    )

    assert.equal(
      resolveCookieSigningSecret(loopbackReq, {
        NODE_ENV: 'production',
        ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
        STOREFRONT_COOKIE_SECRET: 'short_secret_under_32_chars',
      }),
      null
    )

    const devSecret = resolveCookieSigningSecret(loopbackReq, {
      NODE_ENV: 'development',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_public_never_use_as_secret',
    })
    assert.ok(devSecret && devSecret.length >= 32)
    assert.notEqual(
      devSecret,
      createHash('sha256')
        .update('d4u-local-cookie-secret-v1:pk_public_never_use_as_secret')
        .digest('hex')
    )
  })
})

describe('Wave 2 P2-7, P2-8, P2-9, P2-11, P2-13, P2-14: R2 Upload, Media URL, Bounded JSON, Ocean & Cart Mutation Persistence', () => {
  it('builds single Content-Type header on direct R2 PUT (stripping x-amz/md5/auth), disables credentials/redirects, and validates R2 host', async () => {
    const headers = buildDirectVideoPutHeaders({
      'content-type': 'video/mp4',
      'x-amz-date': '20261211T000000Z',
      'content-md5': 'abc==',
      'cache-control': 'public, max-age=31536000',
      Authorization: 'Bearer should-be-stripped',
      'X-Evil-Header': 'nope',
    })
    assert.deepEqual([...headers.keys()], ['content-type'])
    assert.equal(headers.get('content-type'), 'video/mp4')
    assert.equal(headers.get('x-amz-date'), null)
    assert.equal(headers.get('content-md5'), null)
    assert.equal(headers.get('cache-control'), null)
    assert.equal(headers.get('authorization'), null)
    assert.equal(headers.get('x-evil-header'), null)

    assert.ok(
      isAllowedR2UploadUrl(
        'https://acct123.r2.cloudflarestorage.com/d4u-media/c365/medusa/pending-video/review-1234.mp4'
      )
    )
    assert.equal(
      isAllowedR2UploadUrl(
        'https://acct123.r2.cloudflarestorage.com/d4u-media/review-video-staging/clip.mp4'
      ), null
    )
    assert.equal(
      isAllowedR2UploadUrl('https://acct123.r2.cloudflarestorage.com/d4u-media/staging/v.mp4'),
      null
    )
    assert.equal(isAllowedR2UploadUrl('https://evil.example.com/upload.mp4'), null)
    assert.equal(isAllowedR2UploadUrl('http://acct123.r2.cloudflarestorage.com/b/k'), null)
    assert.equal(isAllowedR2UploadUrl('https://user:pass@acct123.r2.cloudflarestorage.com/b/k'), null)
    assert.equal(isAllowedR2UploadUrl('https://acct123.r2.cloudflarestorage.com:8443/b/k'), null)
    assert.ok(
      isAllowedR2UploadUrl(
        'https://r2-proxy.365d4u.com/d4u-media/c365/medusa/pending-video/review-1234.mp4',
        { R2_UPLOAD_ORIGIN: 'https://r2-proxy.365d4u.com' }
      )
    )
    assert.equal(validateClientR2UploadUrl('https://evil.example.com/v.mp4'), null)

    assert.deepEqual(
      sanitizeR2UploadHeaders({
        'content-type': 'video/mp4',
        'X-Amz-Checksum-Sha256': 'abc123',
        'Content-MD5': 'abc==',
        'Cache-Control': 'max-age=1',
        Cookie: 'secret=1',
      }),
      {
        'content-type': 'video/mp4',
      }
    )

    // BFF rejects non-R2 prepared URL with 502
    const badPrepare = await handleReviewVideoUpload(
      new Request('https://shop.365d4u.com/account/api/review-video-upload', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: 'd4u_cust_at=cust_at_test',
        },
        body: JSON.stringify({ action: 'prepare', bytes: 1024 }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          makeJsonResponse({
            url: 'https://evil.example.com/steal-video',
            headers: { 'content-type': 'video/mp4' },
            receipt: 'rcpt_1',
          }),
      }
    )
    assert.equal(badPrepare.status, 502)

    // End-to-end MediaUploadHelper PUT inspection
    let capturedPutInit: RequestInit | undefined
    const mp4File = new File([new Uint8Array(64)], 'clip.mp4', { type: 'video/mp4' })
    const uploaded = await uploadReviewMediaFile(mp4File, {
      fetchImpl: async (url, init) => {
        const u = String(url)
        if (u === '/account/api/review-video-upload' && init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { action: string }
          if (body.action === 'prepare') {
            return makeJsonResponse({
              url: 'https://acct123.r2.cloudflarestorage.com/d4u-media/c365/medusa/pending-video/review-clip.mp4',
              headers: { 'content-type': 'video/mp4' },
              receipt: 'rcpt_valid',
            })
          }
          return makeJsonResponse({
            url: 'https://img.3654u.top/reviews/clip.mp4',
            type: 'video',
          })
        }
        if (u.startsWith('https://acct123.r2.cloudflarestorage.com/')) {
          capturedPutInit = init
          return new Response(null, { status: 200 })
        }
        throw new Error(`Unexpected fetch URL: ${u}`)
      },
    })

    assert.equal(uploaded.url, 'https://img.3654u.top/reviews/clip.mp4')
    assert.ok(capturedPutInit)
    assert.equal(capturedPutInit.credentials, 'omit')
    assert.equal(capturedPutInit.redirect, 'error')
    const putHeaders = new Headers(capturedPutInit.headers)
    assert.equal(putHeaders.get('content-type'), 'video/mp4')
  })

  it('blocks post-normalization double-leading-slash escapes in media-url.ts toSafeInternalHref', () => {
    assert.equal(toSafeInternalHref('/a/..//evil.com/phish'), '/shop')
    assert.equal(toSafeInternalHref('/./..//evil.com'), '/shop')
    assert.equal(toSafeInternalHref('//evil.com/phish'), '/shop')
    assert.equal(toSafeInternalHref('https://www.365d4u.com/a/..//evil.com'), '/shop')
    assert.equal(toSafeInternalHref('/product/tennis-chain?ref=1'), '/product/tennis-chain?ref=1')
  })

  it('aborts chunked oversized upstream JSON without Content-Length across BFFs', async () => {
    await assert.rejects(
      () => readBoundedJson(makeChunkedOversizedResponse(4096, 512), 1024),
      UpstreamResponseTooLargeError
    )

    // 1. catalog-shelf-bff
    const shelfRes = await handleCatalogShelfQuery(
      new Request('https://shop.365d4u.com/shop/api/catalog-shelf?kind=tag&key=all'),
      {
        env: TEST_ENV,
        maxResponseBytes: 1024,
        fetchImpl: async () => makeChunkedOversizedResponse(4096, 512),
      }
    )
    assert.equal(shelfRes.status, 502)

    // 2. shop-feedback-bff
    const revRes = await handleStoreReviewSubmit(
      new Request('https://shop.365d4u.com/account/api/reviews', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: 'd4u_cust_at=cust_at_test',
        },
        body: JSON.stringify({
          name: 'Maya',
          rating: 5,
          content: 'Great ring!',
        }),
      }),
      {
        env: TEST_ENV,
        maxResponseBytes: 1024,
        fetchImpl: async () => makeChunkedOversizedResponse(4096, 512),
      }
    )
    assert.equal(revRes.status, 502)

    // 3. catalog-api PDP
    const pdpRes = await fetchProductDetailByHandle('ring-01', {
      env: TEST_ENV,
      maxResponseBytes: 1024,
      fetchImpl: async () => makeChunkedOversizedResponse(4096, 512),
    })
    assert.equal(pdpRes.kind, 'error')
    assert.equal(pdpRes.status, 502)

    // 4. cart-checkout-bff GET /account/api/cart
    const nowMs = Date.now()
    const cartCookie = makeSignedCookie(CART_COOKIE_NAME, {
      cart_id: 'cart_big_01',
      updated_at: new Date(nowMs).toISOString(),
      ...buildCookieTimestamps(CART_COOKIE_MAX_AGE_SECONDS, nowMs),
    })
    const cartRes = await handleCartGet(
      new Request('https://shop.365d4u.com/account/api/cart', {
        method: 'GET',
        headers: { Cookie: cartCookie },
      }),
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        maxResponseBytes: 1024,
        fetchImpl: async () => makeChunkedOversizedResponse(4096, 512),
      }
    )
    assert.equal(cartRes.status, 502)
  })

  it('enforces exact Ocean redirect origin by sandbox flag and guards unmount/decline cleanup', () => {
    assert.equal(isAllowedOceanRedirectUrl('https://secure.oceanpayment.com/3ds', false), true)
    assert.equal(isAllowedOceanRedirectUrl('https://test-secure.oceanpayment.com/3ds', false), false)
    assert.equal(isAllowedOceanRedirectUrl('https://test-secure.oceanpayment.com/3ds', true), true)
    assert.equal(isAllowedOceanRedirectUrl('https://secure.oceanpayment.com/3ds', true), false)
    assert.equal(isAllowedOceanRedirectUrl('https://secure.oceanpayment.com:8443/3ds', false), false)
    assert.equal(isAllowedOceanRedirectUrl('https://user@secure.oceanpayment.com/3ds', false), false)

    const oceanSrc = readFileSync(
      path.resolve(process.cwd(), 'src/components/checkout/OceanEmbeddedPanel.tsx'),
      'utf8'
    )
    assert.match(oceanSrc, /const applePayCallback = \(result: unknown\) => \{\s*if \(isStale\(\)\) return/)
    assert.match(oceanSrc, /delete win\.oceanpaymentCallBack/)
    assert.match(oceanSrc, /delete win\.oceanpaymentApplePayCallBack/)
    assert.match(oceanSrc, /delete win\.opApplepay/)
    assert.match(oceanSrc, /onDeclinedOrError\(details, \{ clearAttempt: true \}\)/)
  })

  it('persists newly created cart cookie and propagates refresh failures with cart_mutated: true', async () => {
    const nowMs = Date.now()
    const addRes = await handleCartAddItem(
      new Request('https://shop.365d4u.com/account/api/cart/items', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ variant_id: 'variant_01', quantity: 1 }),
      }),
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async (url, init) => {
          const u = String(url)
          if (u.endsWith('/store/catalog/context')) return makeJsonResponse(makeCatalogContextBody())
          if (u.endsWith('/store/carts') && init?.method === 'POST') {
            return makeJsonResponse({ cart: makeRawCart({ id: 'cart_committed_01' }) })
          }
          if (u.includes('/line-items')) {
            return makeJsonResponse({ cart: makeRawCart({ id: 'cart_committed_01' }) })
          }
          if (u.includes('/refresh')) {
            return makeJsonResponse({ code: 'UPSTREAM_ERROR', message: 'Refresh failed' }, 503)
          }
          throw new Error(`Unexpected URL: ${u}`)
        },
      }
    )

    assert.equal(addRes.status, 503)
    const body = (await addRes.json()) as { cart_mutated?: boolean }
    assert.equal(body.cart_mutated, true)
    assert.ok(
      getSetCookies(addRes).some(
        (c) => c.startsWith(`${CART_COOKIE_NAME}=`) && !c.includes('Max-Age=0')
      ),
      'Expected committed new cart cookie to be persisted even when /refresh failed'
    )

    // Update & Delete item also propagate /refresh failures honestly instead of swallowing them
    const cartCookie = makeSignedCookie(CART_COOKIE_NAME, {
      cart_id: 'cart_committed_01',
      sales_channel_id: 'sc_01MAIN',
      updated_at: new Date(nowMs).toISOString(),
      ...buildCookieTimestamps(CART_COOKIE_MAX_AGE_SECONDS, nowMs),
    })

    const patchRes = await handleCartUpdateItem(
      new Request('https://shop.365d4u.com/account/api/cart/items/cali_01', {
        method: 'PATCH',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: cartCookie,
        },
        body: JSON.stringify({ quantity: 2 }),
      }),
      { lineId: 'cali_01' },
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async (url) => {
          const u = String(url)
          if (u.includes('/refresh')) return makeJsonResponse({ message: 'Refresh failed' }, 500)
          return makeJsonResponse({ cart: makeRawCart({ id: 'cart_committed_01' }) })
        },
      }
    )
    assert.equal(patchRes.status, 500)
    assert.equal(((await patchRes.json()) as { cart_mutated?: boolean }).cart_mutated, true)

    const delRes = await handleCartDeleteItem(
      new Request('https://shop.365d4u.com/account/api/cart/items/cali_01', {
        method: 'DELETE',
        headers: {
          Origin: 'https://shop.365d4u.com',
          Cookie: cartCookie,
        },
      }),
      { lineId: 'cali_01' },
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async (url) => {
          const u = String(url)
          if (u.includes('/refresh')) return makeJsonResponse({ message: 'Refresh failed' }, 500)
          return makeJsonResponse({ cart: makeRawCart({ id: 'cart_committed_01' }) })
        },
      }
    )
    assert.equal(delRes.status, 500)
    assert.equal(((await delRes.json()) as { cart_mutated?: boolean }).cart_mutated, true)
  })
})

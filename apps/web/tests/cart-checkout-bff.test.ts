import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  assertSafeCartMetadata,
  mergeArrivalAttribution,
  parseAttributionV1,
} from '../src/lib/attribution.ts'
import { sanitizeAccountNextPath } from '../src/lib/account-api.ts'
import {
  buildCookieTimestamps,
  buildSetSignedCookieHeader,
  CART_COOKIE_MAX_AGE_SECONDS,
  CART_COOKIE_NAME,
  CHECKOUT_COOKIE_MAX_AGE_SECONDS,
  CHECKOUT_COOKIE_NAME,
  computeCartRevision,
  deriveCheckoutAttemptCredentials,
  handleCartAddItem,
  handleCartAddPromotion,
  handleCartBind,
  handleCartDelete,
  handleCartDeleteItem,
  handleCartGet,
  handleCartRemovePromotion,
  handleCartUpdateItem,
  handleCheckoutAddress,
  handleCheckoutCallbackRedirect,
  handleCheckoutCancelPost,
  handleCheckoutCompletePost,
  handleCheckoutPaymentMethodsGet,
  handleCheckoutPaymentPost,
  handleCheckoutPreparePost,
  handleCheckoutReceiptGet,
  handleCheckoutReturnConfirmPost,
  handleCheckoutShippingGet,
  handleCheckoutShippingPost,
  handleCheckoutStatusGet,
  parseStorefrontCheckoutAttemptView,
  projectStorefrontCart,
  readSignedCheckoutCookie,
  RECEIPT_COOKIE_NAME,
  resolveCookieSigningSecret,
  signStorefrontCookieValue,
  storefrontCartRevisionPayload,
  verifyStorefrontCookieValue,
  type CartCookiePayload,
  type CheckoutCookiePayload,
  type OrderReceiptCookiePayload,
} from '../src/lib/cart-checkout-bff.ts'
import { storefrontCartRevisionPayload as contractsRevisionPayload } from '../../../packages/contracts/src/storefront.ts'

for (const method of ['Klarna','Afterpay']) it('passes only a locked '+method+' approval to checkout while capture is pending',()=>{
  const key=method==='Klarna'?'klarna_approved':'afterpay_approved'
  const approved={attempt_ref:'attempt_1',state:'verifying',safe_to_retry:false,[key]:true,
    provider_id:'pp_oceanpayment-'+method.toLowerCase()+'_oceanpayment',cart_id:'cart_1',cart_revision:'r1',
    currency_code:'usd',amount:'12.00',expires_at:'2026-12-22T03:00:00Z'}
  assert.equal(parseStorefrontCheckoutAttemptView(approved)[key],true)
  for (const patch of [{provider_id:'pp_paypal_paypal'},{safe_to_retry:true},{state:'awaiting_provider'},{action:{}}])
    assert.throws(()=>parseStorefrontCheckoutAttemptView({...approved,...patch}),new RegExp('Invalid '+method+' approval'))
})

const TEST_SECRET = 'test-storefront-cookie-secret-0123456789abcdef'
const TEST_ENV: Record<string, string | undefined> = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://shop.365d4u.com',
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_step2c',
  STOREFRONT_COOKIE_SECRET: TEST_SECRET,
}

function makeSignedCookie(name: string, payload: unknown, secret = TEST_SECRET): string {
  const rec =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const ttl =
    name === CART_COOKIE_NAME
      ? CART_COOKIE_MAX_AGE_SECONDS
      : CHECKOUT_COOKIE_MAX_AGE_SECONDS
  const enriched =
    rec.iat === undefined && rec.exp === undefined
      ? { ...rec, ...buildCookieTimestamps(ttl) }
      : payload
  return `${name}=${encodeURIComponent(signStorefrontCookieValue(name, enriched, secret))}`
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeRawCart(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'cart_01STEP2C',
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
      first_name: 'Jordan',
      last_name: 'Sterling',
      company: '',
      address_1: '725 Fifth Avenue',
      address_2: '',
      city: 'New York',
      province: 'NY',
      postal_code: '10022',
      country_code: 'us',
      phone: '+12125550194',
    },
    billing_address: {
      first_name: 'Jordan',
      last_name: 'Sterling',
      company: '',
      address_1: '725 Fifth Avenue',
      address_2: '',
      city: 'New York',
      province: 'NY',
      postal_code: '10022',
      country_code: 'us',
      phone: '+12125550194',
    },
    region: {
      id: 'reg_usd_01',
      currency_code: 'usd',
      countries: [
        { iso_2: 'us', display_name: 'United States' },
        { iso_2: 'ca', display_name: 'Canada' },
        { iso_2: 'gb', display_name: 'United Kingdom' },
      ],
    },
    payment_collection: {
      id: 'pay_col_01',
      payment_sessions: [
        {
          id: 'payses_01',
          provider_id: 'pp_oceanpayment_oceanpayment',
          data: {
            secret_signature: 'MUST_NEVER_LEAK',
            fields: { signValue: 'TOP_SECRET' },
          },
        },
      ],
    },
    ...overrides,
  }
}

describe('Step 2C Signed HttpOnly Cookies & Production Fail-Closed Enforcement', () => {
  it('detects tampering, rejects cross-cookie swapping, and enforces Secure in production vs loopback HTTP override', () => {
    const payload: CartCookiePayload = {
      cart_id: 'cart_01TEST',
      updated_at: '2026-12-11T00:00:00.000Z',
      ...buildCookieTimestamps(CART_COOKIE_MAX_AGE_SECONDS),
    }
    const signed = signStorefrontCookieValue(CART_COOKIE_NAME, payload, TEST_SECRET)
    const verified = verifyStorefrontCookieValue<CartCookiePayload>(
      CART_COOKIE_NAME,
      signed,
      TEST_SECRET
    )
    assert.deepEqual(verified, payload)

    // Tampered payload fails
    const [b64, mac] = signed.split('.')
    const tamperedB64 = Buffer.from(
      JSON.stringify({ cart_id: 'cart_HACKED', updated_at: payload.updated_at }),
      'utf8'
    ).toString('base64url')
    assert.equal(
      verifyStorefrontCookieValue(CART_COOKIE_NAME, `${tamperedB64}.${mac}`, TEST_SECRET),
      null
    )
    // Tampered MAC fails
    assert.equal(
      verifyStorefrontCookieValue(CART_COOKIE_NAME, `${b64}.${mac.slice(0, -2)}AA`, TEST_SECRET),
      null
    )
    // Domain separation prevents swapping cart cookie into receipt or checkout cookie
    assert.equal(
      verifyStorefrontCookieValue(RECEIPT_COOKIE_NAME, signed, TEST_SECRET),
      null
    )
    assert.equal(
      verifyStorefrontCookieValue(CHECKOUT_COOKIE_NAME, signed, TEST_SECRET),
      null
    )

    // Fail-closed in ALL production modes (including loopback HTTP) when STOREFRONT_COOKIE_SECRET is unset
    const prodReq = new Request('https://shop.365d4u.com/account/api/cart')
    assert.equal(
      resolveCookieSigningSecret(prodReq, { NODE_ENV: 'production' }),
      null
    )
    const localReq = new Request('http://127.0.0.1:3195/account/api/cart')
    assert.equal(
      resolveCookieSigningSecret(localReq, {
        NODE_ENV: 'production',
        ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
        MEDUSA_PUBLISHABLE_KEY: 'pk_local',
      }),
      null
    )
    // Production with a real >=32-char STOREFRONT_COOKIE_SECRET succeeds
    assert.equal(
      resolveCookieSigningSecret(localReq, {
        NODE_ENV: 'production',
        ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
        STOREFRONT_COOKIE_SECRET: TEST_SECRET,
      }),
      TEST_SECRET
    )
    // Non-production dev mode uses an ephemeral random process secret (never derived from PK)
    const devSecret = resolveCookieSigningSecret(localReq, {
      NODE_ENV: 'development',
      MEDUSA_PUBLISHABLE_KEY: 'pk_local',
    })
    assert.ok(devSecret && devSecret.length >= 64)

    // Cookie header flags
    const prodHeader = buildSetSignedCookieHeader(CART_COOKIE_NAME, payload, {
      maxAge: 3600,
      secure: true,
      secret: TEST_SECRET,
    })
    assert.match(prodHeader, /HttpOnly/)
    assert.match(prodHeader, /SameSite=Lax/)
    assert.match(prodHeader, /Path=\//)
    assert.match(prodHeader, /Secure/)

    const localHeader = buildSetSignedCookieHeader(CART_COOKIE_NAME, payload, {
      maxAge: 3600,
      secure: false,
      secret: TEST_SECRET,
    })
    assert.match(localHeader, /HttpOnly/)
    assert.doesNotMatch(localHeader, /Secure/)
  })
})

describe('Step 2C storefrontCartRevisionPayload Byte-for-Byte Contract Parity', () => {
  it('produces identical SHA-256 digests to packages/contracts/src/storefront.ts across decimal zero and ordering variations', () => {
    const cartA = {
      id: 'cart_rev_1',
      region_id: 'reg_usd',
      sales_channel_id: 'sc_1',
      customer_id: 'cus_1',
      email: 'vip@365d4u.com',
      currency_code: 'usd',
      total: '415.5000',
      shipping_address: {
        first_name: 'Ava',
        last_name: 'Chen',
        address_1: '100 Main St',
        city: 'Boston',
        province: 'MA',
        postal_code: '02108',
        country_code: 'us',
        phone: '+16175550100',
      },
      billing_address: null,
      items: [
        { id: 'item_b', variant_id: 'var_b', quantity: '2', unit_price: '100.0' },
        { id: 'item_a', variant_id: 'var_a', quantity: 1, unit_price: 215.5 },
      ],
      promotions: [{ code: 'VIP20' }, { code: 'GOLD10' }],
      shipping_methods: [
        { shipping_option_id: 'so_2', amount: '0.00' },
        { shipping_option_id: 'so_1', amount: 0 },
      ],
    }

    const cartB = {
      ...cartA,
      customer_id: null,
      customer: { id: 'cus_1' },
      total: 415.5,
      items: [
        { id: 'item_a', variant_id: 'var_a', quantity: 1, unit_price: '215.50' },
        { id: 'item_b', variant_id: 'var_b', quantity: 2, unit_price: 100 },
      ],
      promotions: [{ code: 'GOLD10' }, { code: 'VIP20' }],
      shipping_methods: [
        { shipping_option_id: 'so_1', amount: '0' },
        { shipping_option_id: 'so_2', amount: 0 },
      ],
    }

    const webPayloadA = storefrontCartRevisionPayload(cartA)
    const contractPayloadA = contractsRevisionPayload(cartA)
    assert.equal(webPayloadA, contractPayloadA)

    const webHashA = computeCartRevision(cartA)
    const webHashB = computeCartRevision(cartB)
    const contractHashA = createHash('sha256').update(contractPayloadA).digest('hex')
    assert.equal(webHashA, contractHashA)
    assert.equal(webHashA, webHashB)
  })
})

describe('Step 2C Attribution Preservation & Reserved Cart Metadata Blocking', () => {
  it('preserves first_touch across direct visits, updates last_touch on marketing arrival, and blocks reserved keys', () => {
    const first = mergeArrivalAttribution(
      null,
      '/product/cuban-chain',
      new URLSearchParams('utm_source=instagram&utm_campaign=drop1&fbclid=fb_test_123&evil=ignored'),
      '2026-12-10T10:00:00.000Z'
    )
    assert.ok(first?.first_touch)
    assert.equal(first?.first_touch?.utm_source, 'instagram')
    assert.equal(first?.first_touch?.fbclid, 'fb_test_123')
    assert.equal(first?.first_touch?.landing_path, '/product/cuban-chain')
    assert.equal((first?.first_touch as Record<string, unknown>).evil, undefined)

    // Direct navigation MUST NOT wipe first_touch or last_touch
    const afterDirect = mergeArrivalAttribution(
      first,
      '/checkout',
      new URLSearchParams(''),
      '2026-12-10T10:05:00.000Z'
    )
    assert.deepEqual(afterDirect, first)

    // Subsequent paid ad click updates last_touch while preserving first_touch
    const afterGoogle = mergeArrivalAttribution(
      afterDirect,
      '/shop',
      new URLSearchParams('utm_source=google&gclid=g_999'),
      '2026-12-10T11:00:00.000Z'
    )
    assert.equal(afterGoogle?.first_touch?.utm_source, 'instagram')
    assert.equal(afterGoogle?.last_touch?.utm_source, 'google')
    assert.equal(afterGoogle?.last_touch?.gclid, 'g_999')
    assert.equal(afterGoogle?.last_touch?.landing_path, '/shop')

    // parseAttributionV1 rejects query/fragment in landing_path and unknown keys
    assert.throws(() =>
      parseAttributionV1({
        first_touch: { landing_path: '/shop?utm_source=bad' },
      })
    )
    assert.throws(() =>
      parseAttributionV1({
        first_touch: { landing_path: '//evil.com' },
      })
    )
    assert.throws(() =>
      parseAttributionV1({
        first_touch: { unknown_key: 'x' },
      })
    )

    // Reserved metadata keys are strictly blocked
    for (const key of [
      'd4u_ledger_authority',
      'order_kind',
      'custom_order_id',
      'd4u_custom_order_id',
      'source',
      'legacy_id',
      'invoice_id',
      'no_ocean_limit',
      'is_crm_order',
    ]) {
      assert.throws(() => assertSafeCartMetadata({ [key]: 'injected' }))
    }
    assert.deepEqual(
      assertSafeCartMetadata({ d4u_attribution_v1: afterGoogle }),
      { d4u_attribution_v1: afterGoogle }
    )
  })
})

describe('Step 2C Cart BFF Fast-Path, CSRF, Free Shipping & Redaction', () => {
  it('GET /account/api/cart short-circuits with { cart: null } and ZERO upstream fetch calls when cookie is absent', async () => {
    let fetchCalled = 0
    const res = await handleCartGet(
      new Request('https://shop.365d4u.com/account/api/cart'),
      {
        env: TEST_ENV,
        fetchImpl: async () => {
          fetchCalled += 1
          return makeJsonResponse({})
        },
      }
    )
    assert.equal(res.status, 200)
    assert.equal(fetchCalled, 0)
    assert.deepEqual(await res.json(), { cart: null })
    assert.equal(res.headers.get('cache-control'), 'no-store')
  })

  it('redacts payment_sessions[].data and computes pre-discount $300 intl shipping threshold accurately', () => {
    const cart299 = projectStorefrontCart(
      makeRawCart({
        original_item_subtotal: 299.99,
        item_subtotal: 299.99,
        total: 299.99,
      })
    )
    assert.equal(cart299.pre_discount_subtotal, '299.99')
    assert.equal(cart299.free_intl_shipping_remaining, '0.01')
    assert.equal(
      JSON.stringify(cart299).includes('MUST_NEVER_LEAK'),
      false
    )
    assert.equal(JSON.stringify(cart299).includes('TOP_SECRET'), false)

    // Coupon reduces post-discount total below $300, but pre-discount is $300.00 -> still unlocked!
    const cart300WithPromo = projectStorefrontCart(
      makeRawCart({
        original_item_subtotal: 300,
        item_subtotal: 300,
        discount_total: 45,
        total: 255,
      })
    )
    assert.equal(cart300WithPromo.pre_discount_subtotal, '300.00')
    assert.equal(cart300WithPromo.free_intl_shipping_remaining, '0.00')
  })

  it('enforces strict Origin/CSRF across all mutating cart and checkout endpoints', async () => {
    const evilHeaders = {
      Origin: 'https://evil.attacker.test',
      'Content-Type': 'application/json',
    }
    const calls: Promise<Response>[] = [
      handleCartAddItem(
        new Request('https://shop.365d4u.com/account/api/cart/items', {
          method: 'POST',
          headers: evilHeaders,
          body: JSON.stringify({ variant_id: 'var_1', quantity: 1 }),
        }),
        { env: TEST_ENV }
      ),
      handleCartUpdateItem(
        new Request('https://shop.365d4u.com/account/api/cart/items/cali_1', {
          method: 'PATCH',
          headers: evilHeaders,
          body: JSON.stringify({ quantity: 2 }),
        }),
        { lineId: 'cali_1' },
        { env: TEST_ENV }
      ),
      handleCartDeleteItem(
        new Request('https://shop.365d4u.com/account/api/cart/items/cali_1', {
          method: 'DELETE',
          headers: { Origin: 'https://evil.attacker.test' },
        }),
        { lineId: 'cali_1' },
        { env: TEST_ENV }
      ),
      handleCartAddPromotion(
        new Request('https://shop.365d4u.com/account/api/cart/promotions', {
          method: 'POST',
          headers: evilHeaders,
          body: JSON.stringify({ code: 'SAVE10' }),
        }),
        { env: TEST_ENV }
      ),
      handleCartRemovePromotion(
        new Request('https://shop.365d4u.com/account/api/cart/promotions', {
          method: 'DELETE',
          headers: evilHeaders,
          body: JSON.stringify({ code: 'SAVE10' }),
        }),
        { env: TEST_ENV }
      ),
      handleCartBind(
        new Request('https://shop.365d4u.com/account/api/cart/bind', {
          method: 'POST',
          headers: evilHeaders,
          body: JSON.stringify({}),
        }),
        { env: TEST_ENV }
      ),
      handleCheckoutAddress(
        new Request('https://shop.365d4u.com/account/api/checkout/address', {
          method: 'POST',
          headers: evilHeaders,
          body: JSON.stringify({}),
        }),
        { env: TEST_ENV }
      ),
      handleCheckoutShippingPost(
        new Request('https://shop.365d4u.com/account/api/checkout/shipping', {
          method: 'POST',
          headers: evilHeaders,
          body: JSON.stringify({ option_id: 'so_1' }),
        }),
        { env: TEST_ENV }
      ),
      handleCheckoutPreparePost(
        new Request('https://shop.365d4u.com/account/api/checkout/prepare', {
          method: 'POST',
          headers: evilHeaders,
          body: JSON.stringify({}),
        }),
        { env: TEST_ENV }
      ),
      handleCartDelete(
        new Request('https://shop.365d4u.com/account/api/cart', {
          method: 'DELETE',
          headers: { Origin: 'https://evil.attacker.test' },
        }),
        { env: TEST_ENV }
      ),
      handleCheckoutPaymentPost(
        new Request('https://shop.365d4u.com/account/api/checkout/payment', {
          method: 'POST',
          headers: evilHeaders,
          body: JSON.stringify({}),
        }),
        { env: TEST_ENV }
      ),
      handleCheckoutCompletePost(
        new Request('https://shop.365d4u.com/account/api/checkout/complete', {
          method: 'POST',
          headers: evilHeaders,
          body: JSON.stringify({}),
        }),
        { env: TEST_ENV }
      ),
    ]

    for (const promise of calls) {
      const res = await promise
      assert.equal(res.status, 403)
      const json = (await res.json()) as { code: string }
      assert.equal(json.code, 'FORBIDDEN_ORIGIN')
    }
  })

  it('filters shipping options strictly to finite numeric amounts and intersects payment-policy with region providers', async () => {
    const cartCookie = makeSignedCookie(CART_COOKIE_NAME, {
      cart_id: 'cart_01STEP2C',
      updated_at: '2026-12-11T00:00:00.000Z',
    })

    const shipRes = await handleCheckoutShippingGet(
      new Request('https://shop.365d4u.com/account/api/checkout/shipping', {
        headers: { Cookie: cartCookie },
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          makeJsonResponse({
            shipping_options: [
              { id: 'so_valid_free', name: 'US Free Standard', amount: 0 },
              { id: 'so_valid_paid', name: 'DHL Express', amount: 35 },
              { id: 'so_missing_amount', name: 'Broken Option', amount: null },
              { id: 'so_nan_amount', name: 'NaN Option', amount: 'free' },
            ],
          }),
      }
    )
    assert.equal(shipRes.status, 200)
    const shipJson = (await shipRes.json()) as {
      shipping_options: Array<{ id: string; amount: string }>
    }
    assert.deepEqual(
      shipJson.shipping_options.map((o) => [o.id, o.amount]),
      [
        ['so_valid_free', '0.00'],
        ['so_valid_paid', '35.00'],
      ]
    )

    const pmRes = await handleCheckoutPaymentMethodsGet(
      new Request('https://shop.365d4u.com/account/api/checkout/payment-methods'),
      {
        env: TEST_ENV,
        fetchImpl: async (url) => {
          const u = String(url)
          if (u.includes('/store/catalog/context')) {
            return makeJsonResponse({
              region: {
                id: 'reg_usd_01',
                name: 'United States',
                currency_code: 'usd',
                countries: [{ iso_2: 'us', display_name: 'United States' }],
              },
              sales_channel_ids: ['sc_01MAIN'],
              default_sales_channel_id: 'sc_01MAIN',
            })
          }
          if (u.includes('/store/payment-policy')) {
            return makeJsonResponse({
              revision: 4,
              methods: [
                { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
                { id: 'pp_oceanpayment_oceanpayment', label: 'Card', enabled: true },
                { id: 'pp_oceanpayment-applepay_oceanpayment', label: 'Apple Pay', enabled: true },
              ],
              ocean: { enabled: true, threshold: 1000, currency: 'usd' },
              ocean_sandbox: false,
              applepay_enabled: true,
            })
          }
          return makeJsonResponse({
            payment_providers: [
              { id: 'pp_paypal_paypal', is_enabled: true },
              { id: 'pp_oceanpayment_oceanpayment', is_enabled: true },
              // Apple Pay disabled in region!
              { id: 'pp_oceanpayment-applepay_oceanpayment', is_enabled: false },
            ],
          })
        },
      }
    )
    assert.equal(pmRes.status, 200)
    const pmJson = (await pmRes.json()) as {
      methods: Array<{ id: string; enabled: boolean }>
      ocean: { enabled: boolean }
      applepay_enabled: boolean
    }
    assert.equal(pmJson.ocean.enabled, false)
    assert.equal(pmJson.applepay_enabled, false)
    assert.equal(
      pmJson.methods.find((m) => m.id === 'pp_oceanpayment-applepay_oceanpayment')?.enabled,
      false
    )
    assert.equal(
      pmJson.methods.find((m) => m.id === 'pp_paypal_paypal')?.enabled,
      true
    )
  })

  it('requires authentication on POST /account/api/cart/bind and surfaces 403 CART_OWNERSHIP_CONFLICT cleanly', async () => {
    // Guest rejected with 401
    const guestRes = await handleCartBind(
      new Request('https://shop.365d4u.com/account/api/cart/bind', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      }),
      { env: TEST_ENV }
    )
    assert.equal(guestRes.status, 401)

    // Signed-in conflict surfaces 403 CART_OWNERSHIP_CONFLICT
    const cartCookie = makeSignedCookie(CART_COOKIE_NAME, {
      cart_id: 'cart_01OTHER',
      updated_at: '2026-12-11T00:00:00.000Z',
    })
    const conflictRes = await handleCartBind(
      new Request('https://shop.365d4u.com/account/api/cart/bind', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `${cartCookie}; d4u_cust_at=valid_jwt_token`,
        },
        body: JSON.stringify({}),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          makeJsonResponse({ code: 'CART_OWNERSHIP_CONFLICT' }, 403),
      }
    )
    assert.equal(conflictRes.status, 403)
    const body = (await conflictRes.json()) as { code: string }
    assert.equal(body.code, 'CART_OWNERSHIP_CONFLICT')
  })

  it('surfaces 401 SESSION_REVOKED honestly when customer auth cookies exist and validates ISO2 country against USD region', async () => {
    const cartCookie = makeSignedCookie(CART_COOKIE_NAME, {
      cart_id: 'cart_01STEP2C',
      updated_at: '2026-12-11T00:00:00.000Z',
    })

    // Signed-in customer with revoked bearer gets honest 401 SESSION_REVOKED + cleared auth cookies
    const revokedRes = await handleCartGet(
      new Request('https://shop.365d4u.com/account/api/cart', {
        headers: {
          Cookie: `${cartCookie}; d4u_cust_at=revoked_access_token`,
        },
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          makeJsonResponse({ code: 'SESSION_REVOKED' }, 401),
      }
    )
    assert.equal(revokedRes.status, 401)
    const revokedJson = (await revokedRes.json()) as { code: string }
    assert.equal(revokedJson.code, 'SESSION_REVOKED')
    assert.ok(
      revokedRes.headers
        .getSetCookie()
        .some((c) => c.startsWith('d4u_cust_at=') && c.includes('Max-Age=0'))
    )

    // Address endpoint rejects country_code outside USD region countries
    const badCountryRes = await handleCheckoutAddress(
      new Request('https://shop.365d4u.com/account/api/checkout/address', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: cartCookie,
        },
        body: JSON.stringify({
          email: 'buyer@example.com',
          same_as_shipping: true,
          shipping_address: {
            first_name: 'Jordan',
            last_name: 'Sterling',
            address_1: '725 Fifth Ave',
            city: 'Pyongyang',
            country_code: 'KP',
            phone: '+12125550194',
          },
        }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          makeJsonResponse({
            region: {
              id: 'reg_usd_01',
              name: 'United States',
              currency_code: 'usd',
              countries: [
                { iso_2: 'us', display_name: 'United States' },
                { iso_2: 'ca', display_name: 'Canada' },
              ],
            },
            sales_channel_ids: ['sc_01MAIN'],
            default_sales_channel_id: 'sc_01MAIN',
          }),
      }
    )
    assert.equal(badCountryRes.status, 400)
    const badCountryJson = (await badCountryRes.json()) as { code: string }
    assert.equal(badCountryJson.code, 'INVALID_INPUT')
  })
})

describe('Checkout delivery and billing validation', () => {
  const cart = makeRawCart()
  const shipping = cart.shipping_address as Record<string, string>
  const cookie = makeSignedCookie(CART_COOKIE_NAME, {cart_id: cart.id, updated_at: new Date().toISOString()})
  async function address(body: object, writes: unknown[]) {
    return handleCheckoutAddress(new Request(TEST_ENV.APP_ORIGIN + '/account/api/checkout/address', {
      method: 'POST', headers: { Origin: TEST_ENV.APP_ORIGIN!, 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body),
    }), {env: TEST_ENV, fetchImpl: async (url, init) => {
      const path = new URL(String(url)).pathname
      if (path === '/store/catalog/context') return makeJsonResponse({
        region: cart.region, sales_channel_ids: ['sc_01MAIN'], default_sales_channel_id: 'sc_01MAIN',
      })
      if (path === '/store/shipping-options') return makeJsonResponse({shipping_options: [{id:'ship', name:'Free', amount:0}]})
      assert.equal(path, '/store/carts/' + cart.id)
      writes.push(JSON.parse(String(init?.body)))
      return makeJsonResponse({cart})
    }})
  }

  it('quotes shipping without touching contact, billing or note before payment', async () => {
    const writes: unknown[] = []
    const {country_code, city, province, postal_code} = shipping
    const destination = {country_code, city, province, postal_code}
    const result = await address({shipping_only:true, shipping_address:destination}, writes)
    assert.equal(result.status, 200)
    assert.equal((await result.json()).shipping_options[0].id, 'ship')
    assert.deepEqual(writes, [{shipping_address:destination}])
  })

  it('rejects incomplete US/CA shipping or separate billing and mixed delivery-only payloads before any write', async () => {
    const writes: unknown[] = []
    const full = {email:cart.email, shipping_address:shipping, billing_address:shipping, same_as_shipping:false}
    for (const kind of ['shipping_address','billing_address']) {
      for (const country_code of ['us', 'CA']) {
        for (const key of ['province','postal_code','phone']) {
          const result = await address({...full, [kind]:{...shipping, country_code, [key]:' '}}, writes)
          assert.equal(result.status, 400)
        }
      }
    }
    assert.equal((await address({...full, shipping_only:true}, writes)).status, 400)
    assert.equal((await address({...full, billing_address:null}, writes)).status, 400)
    assert.deepEqual(writes, [])
  })
})

describe('Step 2C Checkout Callback 303, Payment Pre-Binding, 409s & Completion State Machine', () => {
  it('GET and POST /checkout/callback return strict relative 303 ignoring untrusted Host and rejecting bad ref', () => {
    const validGet = handleCheckoutCallbackRedirect(
      new Request(
        'https://shop.365d4u.com/checkout/callback?target=storefront&ref=chk_abc123456789&next=https://evil.com',
        {
          method: 'GET',
          headers: {
            Host: 'evil.host.test',
            'X-Forwarded-Host': 'evil2.host.test',
          },
        }
      )
    )
    assert.equal(validGet.status, 303)
    assert.equal(
      validGet.headers.get('location'),
      '/checkout/return?ref=chk_abc123456789'
    )
    assert.equal(validGet.headers.get('cache-control'), 'no-store, max-age=0')
    assert.equal(validGet.headers.get('referrer-policy'), 'no-referrer')

    const badRefPost = handleCheckoutCallbackRedirect(
      new Request(
        'https://shop.365d4u.com/checkout/callback?ref=../../evil&payment_status=1',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'payment_status=1&order_amount=0.01',
        }
      )
    )
    assert.equal(badRefPost.status, 303)
    assert.equal(badRefPost.headers.get('location'), '/checkout/return')
  })

  it('POST /account/api/checkout/payment rejects client amount/return_url, pre-binds capability_token, never echoes it, and forwards 409 errors', async () => {
    const cartCookie = makeSignedCookie(CART_COOKIE_NAME, {
      cart_id: 'cart_01STEP2C',
      updated_at: '2026-12-11T00:00:00.000Z',
    })
    const validRev = 'a'.repeat(64)

    // Strictly reject client-supplied amount or return_url
    const smuggledRes = await handleCheckoutPaymentPost(
      new Request('https://shop.365d4u.com/account/api/checkout/payment', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: cartCookie,
        },
        body: JSON.stringify({
          provider_id: 'pp_paypal_paypal',
          cart_revision: validRev,
          amount: '0.01',
          return_url: 'https://evil.com',
        }),
      }),
      { env: TEST_ENV }
    )
    assert.equal(smuggledRes.status, 400)

    // Step 1: Prepare acknowledged binding before calling /checkout/payment
    const prepRes = await handleCheckoutPreparePost(
      new Request('https://shop.365d4u.com/account/api/checkout/prepare', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: cartCookie,
        },
        body: JSON.stringify({
          provider_id: 'pp_paypal_paypal',
          cart_revision: validRev,
        }),
      }),
      { env: TEST_ENV }
    )
    assert.equal(prepRes.status, 200)
    const preparedChkCookie = prepRes.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${CHECKOUT_COOKIE_NAME}=`))
      ?.split(';')[0]
    assert.ok(preparedChkCookie)

    // Pre-binds capability_token + idempotency_key and NEVER echoes capability_token to browser JSON
    let capturedHeaders: Record<string, string> = {}
    let capturedBody: Record<string, unknown> = {}
    const okRes = await handleCheckoutPaymentPost(
      new Request('https://shop.365d4u.com/account/api/checkout/payment', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `${cartCookie}; ${preparedChkCookie}`,
        },
        body: JSON.stringify({
          provider_id: 'pp_paypal_paypal',
          cart_revision: validRev,
        }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async (_url, init) => {
          const h = init?.headers as Record<string, string>
          capturedHeaders = { ...h }
          capturedBody = JSON.parse(String(init?.body ?? '{}'))
          return makeJsonResponse(
            {
              attempt_ref: 'chk_liveattempt01',
              capability_token: h['X-D4U-Checkout-Capability'],
              state: 'awaiting_provider',
              safe_to_retry: false,
              provider_id: 'pp_paypal_paypal',
              cart_id: 'cart_01STEP2C',
              cart_revision: validRev,
              amount: '390.00',
              currency_code: 'usd',
              expires_at: '2026-12-11T01:00:00.000Z',
              action: {
                kind: 'paypal_redirect',
                approval_url: 'https://www.paypal.com/checkoutnow?token=EC-123',
              },
            },
            201
          )
        },
      }
    )

    assert.equal(okRes.status, 200)
    assert.ok(capturedHeaders['Idempotency-Key']?.startsWith('chk_'))
    assert.ok((capturedHeaders['X-D4U-Checkout-Capability'] ?? '').length >= 43)
    assert.equal(capturedBody.return_profile, 'next_storefront')

    const okJson = (await okRes.json()) as Record<string, unknown>
    assert.equal(okJson.attempt_ref, 'chk_liveattempt01')
    assert.equal(okJson.capability_token, undefined)

    const setCookies = okRes.headers.getSetCookie()
    const chkSetCookie = setCookies.find((c) => c.startsWith(`${CHECKOUT_COOKIE_NAME}=`))
    assert.ok(chkSetCookie)
    assert.match(chkSetCookie, /HttpOnly/)
    assert.match(chkSetCookie, /Secure/)

    // Forward 409 business codes cleanly (CART_CHANGED, SALE_QUOTA_EXHAUSTED, ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT)
    for (const code of [
      'CART_CHANGED',
      'SALE_QUOTA_EXHAUSTED',
      'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT',
    ]) {
      const conflictRes = await handleCheckoutPaymentPost(
        new Request('https://shop.365d4u.com/account/api/checkout/payment', {
          method: 'POST',
          headers: {
            Origin: 'https://shop.365d4u.com',
            'Content-Type': 'application/json',
            Cookie: `${cartCookie}; ${preparedChkCookie}`,
          },
          body: JSON.stringify({
            provider_id: 'pp_paypal_paypal',
            cart_revision: validRev,
          }),
        }),
        {
          env: TEST_ENV,
          fetchImpl: async () =>
            makeJsonResponse(
              { code, ...(code === 'CART_CHANGED' ? { cart_revision: 'b'.repeat(64) } : {}) },
              409
            ),
        }
      )
      assert.equal(conflictRes.status, 409)
      const json = (await conflictRes.json()) as { code: string; cart_revision?: string }
      assert.equal(json.code, code)
      if (code === 'CART_CHANGED') {
        assert.equal(json.cart_revision, 'b'.repeat(64))
      }
    }
  })

  it('Item 698 retries a verified expired replay once with a stable new key and the prepared capability', async () => {
    const url = 'https://shop.365d4u.com/account/api/checkout/payment'
    const cart = { cart_id: 'cart_698', attempt_epoch: 2, updated_at: new Date().toISOString() }
    const input = { cart_revision: 'b'.repeat(64), provider_id: 'pp_paypal_paypal' as const }
    const credentials = deriveCheckoutAttemptCredentials(TEST_SECRET, cart.cart_id, 2, input.cart_revision, input.provider_id)
    const cookie = makeSignedCookie(CART_COOKIE_NAME, cart) + '; ' + makeSignedCookie(CHECKOUT_COOKIE_NAME,
      { ...cart, ...input, ...credentials, attempt_ref: 'chk_expired698' })
    const prepared = await handleCheckoutPreparePost(new Request(url.replace('/payment','/prepare'), {
      method: 'POST', headers: { Origin: new URL(url).origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }), { env: TEST_ENV, fetchImpl: async (_url,init) => {
      assert.equal(init?.method,'GET')
      return makeJsonResponse({ ...input, cart_id: cart.cart_id, amount: '10.00', currency_code: 'usd',
        expires_at: new Date().toISOString(), attempt_ref: 'chk_expired698', state: 'expired', safe_to_retry: true })
    } })
    const renewed = prepared.headers.getSetCookie().find(line => line.startsWith(CHECKOUT_COOKIE_NAME + '='))!
    const binding = readSignedCheckoutCookie(new Request(url, { headers: { Cookie: renewed.split(';')[0] } }), TEST_SECRET).payload!
    assert.equal(binding.attempt_epoch, 3)
    assert.equal(binding.attempt_ref, undefined)
    assert.notEqual(binding.idempotency_key, credentials.idempotency_key)

    const keys: string[] = []
    const submit = (safe: boolean) => handleCheckoutPaymentPost(new Request(url, {
      method: 'POST', headers: { Origin: new URL(url).origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }), { env: TEST_ENV, fetchImpl: async (_url, init) => {
      const headers = new Headers(init?.headers)
      assert.equal(headers.get('x-d4u-checkout-capability'), credentials.capability_token)
      const key = headers.get('idempotency-key')!
      keys.push(key)
      const replay = key === credentials.idempotency_key
      return makeJsonResponse({ ...input, cart_id: cart.cart_id, amount: '10.00', currency_code: 'usd',
        expires_at: new Date().toISOString(), attempt_ref: replay ? 'chk_expired698' : 'chk_new698',
        state: replay ? 'expired' : 'awaiting_provider', safe_to_retry: replay && safe }, 201)
    } })
    assert.equal((await (await submit(false)).json()).attempt_ref, 'chk_expired698')
    assert.deepEqual(keys, [credentials.idempotency_key])
    for (let i=0; i<2; i++) assert.equal((await (await submit(true)).json()).attempt_ref, 'chk_new698')
    assert.equal(keys.length, 5)
    assert.notEqual(keys[2], credentials.idempotency_key)
    assert.equal(keys[2], keys[4])
  })

  it('recovers a lost payment response only by reading the original prepared cart and capability', async () => {
    const base = 'https://shop.365d4u.com/account/api/checkout/'
    const cart = { cart_id: 'cart_recover', attempt_epoch: 3, updated_at: new Date().toISOString() }
    const cartCookie = makeSignedCookie(CART_COOKIE_NAME, cart)
    const input = { cart_revision: 'b'.repeat(64), provider_id: 'pp_paypal_paypal' }
    const post = (path: string, cookie: string, body: unknown) => new Request(base + path, {
      method: 'POST', headers: { Origin: new URL(base).origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const prep = await handleCheckoutPreparePost(post('prepare', cartCookie, input), { env: TEST_ENV })
    const cookie = prep.headers.getSetCookie().find(line => line.startsWith(CHECKOUT_COOKIE_NAME + '='))!.split(';')[0]
    const both = cartCookie + '; ' + cookie
    const get = (cookies: string, suffix = '') => new Request(base + 'status' + suffix, { headers: { Cookie: cookies } })
    const original = readSignedCheckoutCookie(get(both), TEST_SECRET).payload!
    assert.equal(original.attempt_ref, undefined)
    const view = {
      ...input, cart_id: cart.cart_id, attempt_ref: 'chk_found', state: 'verifying', safe_to_retry: false,
      amount: '39.00', currency_code: 'usd', expires_at: new Date(Date.now() + 60000).toISOString(),
    }
    let reads = 0
    const options = { env: TEST_ENV, fetchImpl: async (url: RequestInfo | URL, init?: RequestInit) => {
      reads++
      assert.equal(init?.method, 'GET')
      assert.match(String(url), /\/store\/checkout\/attempts\?cart_id=cart_recover$/)
      assert.equal(new Headers(init.headers).get('x-d4u-checkout-capability'), original.capability_token)
      return makeJsonResponse(view)
    }}
    for (const cookies of [cookie, cartCookie, cookie + '; ' + makeSignedCookie(CART_COOKIE_NAME, { ...cart, attempt_epoch: 4 }),
      cookie + '; ' + makeSignedCookie(CART_COOKIE_NAME, { ...cart, cart_id: 'cart_other' })]) {
      assert.equal((await handleCheckoutStatusGet(get(cookies), options)).status, 404)
    }
    assert.equal((await handleCheckoutCompletePost(post('complete', both, { ref: view.attempt_ref }), options)).status, 404)
    assert.equal(reads, 0)
    const stale = await handleCheckoutStatusGet(get(both, '?ref=chk_old'), options)
    assert.equal(stale.status, 404)
    assert.equal(stale.headers.getSetCookie().length, 0)
    const response = await handleCheckoutStatusGet(get(both), options)
    assert.equal(response.status, 200)
    assert.equal(reads, 2)
    assert.deepEqual(await response.json(), view)
    const repaired = readSignedCheckoutCookie(get(response.headers.getSetCookie()[0].split(';')[0]), TEST_SECRET).payload!
    assert.deepEqual(repaired, { ...original, attempt_ref: view.attempt_ref })
    for (const patch of [{ cart_id: 'cart_other' }, { safe_to_retry: true }, { attempt_ref: 'bad' }]) {
      const wrong = await handleCheckoutStatusGet(get(both), {
        env: TEST_ENV, fetchImpl: async () => makeJsonResponse({ ...view, ...patch }),
      })
      assert.equal(wrong.status, 502)
      assert.equal(wrong.headers.getSetCookie().length, 0)
    }
  })

  it('binds a restored installment to its actual provider, repairs old cookies and allows a verified cancellation', async () => {
    const cart = { cart_id:'cart_recovery', attempt_epoch:2, updated_at:new Date().toISOString() }
    const cartPair = makeSignedCookie(CART_COOKIE_NAME,cart)
    const ref = 'chk_expired_installment'
    const request = (action:string, cookie:string, body?:unknown) =>
      new Request('https://shop.365d4u.com/account/api/checkout/'+action, {
        method:body ? 'POST':'GET', body:body ? JSON.stringify(body):undefined,
        headers:{Origin:'https://shop.365d4u.com','Content-Type':'application/json',Cookie:cookie},
      })
    for (const plan of ['pp_oceanpayment-klarna_oceanpayment','pp_oceanpayment-afterpay_oceanpayment'] as const) {
      const prepared: CheckoutCookiePayload = {
        ...cart, provider_id:'pp_paypal_paypal', cart_revision:'b'.repeat(64),
        ...deriveCheckoutAttemptCredentials(TEST_SECRET,cart.cart_id,2,'b'.repeat(64),'pp_paypal_paypal'),
        ...buildCookieTimestamps(CHECKOUT_COOKIE_MAX_AGE_SECONDS),
      }
      const pending = {
        attempt_ref:ref, state:'expired', safe_to_retry:false, provider_id:plan,
        cart_id:cart.cart_id,cart_revision:'a'.repeat(64),amount:'50.00',currency_code:'usd',
        expires_at:'2026-12-11T01:00:00.000Z',
      }
      const legacy = {...prepared,attempt_ref:ref,cart_revision:pending.cart_revision}
      const oldCookie = cartPair+'; '+makeSignedCookie(CHECKOUT_COOKIE_NAME,legacy)
      const inputs = { provider_id:prepared.provider_id,cart_revision:prepared.cart_revision }
      const restore = await handleCheckoutPaymentPost(request('payment',
        cartPair+'; '+makeSignedCookie(CHECKOUT_COOKIE_NAME,prepared),inputs),
        {env:TEST_ENV,fetchImpl:async()=>makeJsonResponse(pending,201)})
      const status = await handleCheckoutStatusGet(request('status',oldCookie),
        {env:TEST_ENV,fetchImpl:async()=>makeJsonResponse(pending)})
      for (const result of [restore,status]) {
        assert.equal(result.status,200)
        const pair = result.headers.getSetCookie().find(c=>c.startsWith(CHECKOUT_COOKIE_NAME+'='))?.split(';')[0]
        assert.ok(pair)
        const saved = readSignedCheckoutCookie(request('status',pair),TEST_SECRET).payload
        assert.equal(saved?.provider_id,plan)
        assert.equal(saved?.cart_revision,pending.cart_revision)
        assert.equal(saved?.attempt_ref,ref)
        assert.equal(saved?.capability_token,prepared.capability_token)
        assert.equal(saved?.idempotency_key,deriveCheckoutAttemptCredentials(TEST_SECRET,cart.cart_id,2,pending.cart_revision,plan).idempotency_key)
        assert.equal(saved?.attempt_epoch,2)
      }
      let cancellations = 0
      const cancel = (cookie:string, view:Record<string,unknown>) =>
        handleCheckoutCancelPost(request('cancel',cookie,{ref}),{env:TEST_ENV,fetchImpl:async(url,init)=>{
          assert.equal(new Headers(init?.headers).get('x-d4u-checkout-capability'),prepared.capability_token)
          if (init?.method==='GET') return makeJsonResponse(view)
          assert.ok(String(url).endsWith('/'+ref+'/cancel'))
          cancellations++
          return makeJsonResponse({...pending,state:'cancelled',safe_to_retry:true})
        }})
      for (const patch of [{cart_id:'wrong_cart'},{attempt_ref:'chk_wrong'},{provider_id:'pp_paypal_paypal'}]) {
        const denied = await cancel(oldCookie,{...pending,...patch})
        assert.ok(denied.status>=400)
        assert.equal(denied.headers.getSetCookie().length,0)
      }
      assert.equal(cancellations,0)
      const result = await cancel(oldCookie,pending)
      assert.equal(result.status,200)
      assert.equal(cancellations,1)
      assert.equal((await result.json()).state,'cancelled')
      assert.equal(result.headers.getSetCookie().length,2)
    }
  })

  it('requires an explicit, bound installment reference and a confirmed closure before unlocking checkout', async () => {
    const cart = { cart_id:'cart_01STEP2C', updated_at:new Date().toISOString() }
    const checkout: CheckoutCookiePayload = {
      ...cart, provider_id:'pp_oceanpayment-klarna_oceanpayment', cart_revision:'a'.repeat(64),
      capability_token:'A'.repeat(43), idempotency_key:'chk_idem_example', attempt_epoch:0,
      attempt_ref:'chk_attempt_cancel1', ...buildCookieTimestamps(CHECKOUT_COOKIE_MAX_AGE_SECONDS),
    }
    const cookie = makeSignedCookie(CART_COOKIE_NAME,cart)+'; '+makeSignedCookie(CHECKOUT_COOKIE_NAME,checkout)
    let calls = 0
    const cancel = (ref:string | undefined, result:string) => handleCheckoutCancelPost(
      new Request('https://shop.365d4u.com/account/api/checkout/cancel', {
        method:'POST', body:JSON.stringify({ref}),
        headers:{ Origin:'https://shop.365d4u.com','Content-Type':'application/json', Cookie:cookie },
      }), { env:TEST_ENV,fetchImpl:async(url,opts)=>{
        calls++
        assert.equal(new Headers(opts?.headers).get('x-d4u-checkout-capability'), checkout.capability_token)
        if (opts?.method==='GET') {
          assert.match(String(url),/\/store\/checkout\/attempts\/chk_attempt_cancel1$/)
          return makeJsonResponse({
            attempt_ref:ref, state:'expired', safe_to_retry:false, provider_id:checkout.provider_id,
            cart_id:cart.cart_id,cart_revision:checkout.cart_revision,amount:'100.00',currency_code:'usd',
            expires_at:'2026-12-11T01:00:00.000Z',
          })
        }
        assert.match(String(url),/\/store\/checkout\/attempts\/chk_attempt_cancel1\/cancel$/)
        if (result==='error') return makeJsonResponse({ code:'CANCELLATION_UNCONFIRMED' },409)
        return makeJsonResponse({
          attempt_ref:ref, state:result, safe_to_retry:true, provider_id:checkout.provider_id,
          cart_id:cart.cart_id,cart_revision:checkout.cart_revision,amount:'100.00',currency_code:'usd',
          expires_at:'2026-12-11T01:00:00.000Z',
        })
      } })
    assert.equal((await cancel(undefined,'cancelled')).status,404)
    assert.equal((await cancel('chk_attempt_changed','cancelled')).status,404)
    assert.equal(calls,0)
    for (const scenario of ['error','awaiting_provider']) {
      const res = await cancel(checkout.attempt_ref,scenario)
      assert.equal(res.status,scenario==='error'?409:502)
      assert.equal(res.headers.getSetCookie().length,0)
    }
    const res = await cancel(checkout.attempt_ref,'cancelled')
    assert.equal(res.status,200)
    assert.equal(res.headers.getSetCookie().length,2)
    assert.ok(!(await res.text()).includes(checkout.capability_token))
  })

  it('POST /account/api/checkout/complete sets receipt & clears cart/chk cookies on completed, preserves retry state on captured_order_pending/verifying', async () => {
    const chkPayload: CheckoutCookiePayload = {
      cart_id: 'cart_01STEP2C',
      cart_revision: 'a'.repeat(64),
      provider_id: 'pp_paypal_paypal',
      idempotency_key: 'chk_idem_test123',
      capability_token: 'A'.repeat(43),
      attempt_ref: 'chk_attempt_complete1',
      updated_at: '2026-12-11T00:00:00.000Z',
      ...buildCookieTimestamps(CHECKOUT_COOKIE_MAX_AGE_SECONDS),
    }
    const chkCookie = makeSignedCookie(CHECKOUT_COOKIE_NAME, chkPayload)

    // Mismatched ref rejected with 404
    const mismatchRes = await handleCheckoutCompletePost(
      new Request('https://shop.365d4u.com/account/api/checkout/complete', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: chkCookie,
        },
        body: JSON.stringify({ ref: 'chk_differentref99' }),
      }),
      { env: TEST_ENV }
    )
    assert.equal(mismatchRes.status, 404)

    // captured_order_pending preserves checkout cookie (no clear!)
    const pendingRes = await handleCheckoutCompletePost(
      new Request('https://shop.365d4u.com/account/api/checkout/complete', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: chkCookie,
        },
        body: JSON.stringify({ ref: chkPayload.attempt_ref }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          makeJsonResponse({
            attempt_ref: chkPayload.attempt_ref,
            state: 'captured_order_pending',
            safe_to_retry: false,
            provider_id: chkPayload.provider_id,
            cart_id: chkPayload.cart_id,
            cart_revision: chkPayload.cart_revision,
            amount: '390.00',
            currency_code: 'usd',
            expires_at: '2026-12-11T01:00:00.000Z',
            retry_after_seconds: 3,
          }),
      }
    )
    assert.equal(pendingRes.status, 200)
    assert.equal(pendingRes.headers.getSetCookie().length, 0)

    // verifying via GET /status preserves checkout cookie
    const verifyingRes = await handleCheckoutStatusGet(
      new Request(
        `https://shop.365d4u.com/account/api/checkout/status?ref=${chkPayload.attempt_ref}`,
        { headers: { Cookie: chkCookie } }
      ),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          makeJsonResponse({
            attempt_ref: chkPayload.attempt_ref,
            state: 'verifying',
            safe_to_retry: false,
            provider_id: chkPayload.provider_id,
            cart_id: chkPayload.cart_id,
            cart_revision: chkPayload.cart_revision,
            amount: '390.00',
            currency_code: 'usd',
            expires_at: '2026-12-11T01:00:00.000Z',
            retry_after_seconds: 3,
          }),
      }
    )
    assert.equal(verifyingRes.status, 200)
    assert.equal(verifyingRes.headers.getSetCookie().length, 0)

    // A delayed completion must not evict a newer bag or its draft.
    const otherBag = makeSignedCookie(CART_COOKIE_NAME, {
      cart_id: 'cart_other', updated_at: new Date().toISOString(),
    })
    const headers = {
      Origin: 'https://shop.365d4u.com', 'Content-Type': 'application/json',
      Cookie: chkCookie + '; ' + otherBag,
    }
    const options = {
      env: TEST_ENV,
      fetchImpl: async () => makeJsonResponse({
        attempt_ref: chkPayload.attempt_ref, state: 'completed', safe_to_retry: false,
        provider_id: chkPayload.provider_id, cart_id: chkPayload.cart_id,
        cart_revision: chkPayload.cart_revision, amount: '390.00', currency_code: 'usd',
        expires_at: '2026-12-11T01:00:00.000Z',
        order: { id: 'order_paid', display_id: '1042', total: '390.00', currency_code: 'usd', status: 'pending' },
      }),
    }
    for (const result of [
      await handleCheckoutStatusGet(new Request('https://shop.365d4u.com/account/api/checkout/status', { headers }), options),
      await handleCheckoutCompletePost(new Request('https://shop.365d4u.com/account/api/checkout/complete', {
        method: 'POST', headers, body: JSON.stringify({ ref: chkPayload.attempt_ref }),
      }), options),
    ]) {
      assert.equal(result.status, 200)
      assert.deepEqual(result.headers.getSetCookie().map(c => c.split('=')[0]), [RECEIPT_COOKIE_NAME, CHECKOUT_COOKIE_NAME])
    }

    // completed sets signed d4u_web_rcpt_v1 and clears d4u_web_cart_v1 + d4u_web_chk_v1
    const completedRes = await handleCheckoutCompletePost(
      new Request('https://shop.365d4u.com/account/api/checkout/complete', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: chkCookie,
        },
        body: JSON.stringify({ ref: chkPayload.attempt_ref }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          makeJsonResponse({
            attempt_ref: chkPayload.attempt_ref,
            state: 'completed',
            safe_to_retry: false,
            provider_id: chkPayload.provider_id,
            cart_id: chkPayload.cart_id,
            cart_revision: chkPayload.cart_revision,
            amount: '390.00',
            currency_code: 'usd',
            expires_at: '2026-12-11T01:00:00.000Z',
            order: {
              id: 'order_01DONE',
              display_id: '1042',
              tracking_purchases: [
                {
                  event_id: 'std_pay_pay_1',
                  currency: 'USD',
                  value_cents: 39000,
                  content_ids: ['ring'],
                  captured_at: '2026-12-11T00:10:00.000Z',
                },
                {
                  event_id: 'std_pay_pay_2',
                  currency: 'USD',
                  value_cents: 12000,
                  content_ids: [],
                  captured_at: '2026-12-11T00:10:05.000Z',
                },
                { event_id: 'web_untrusted', currency: 'USD', value_cents: 39000, content_ids: ['ring'] },
              ],
              total: '390.00',
              currency_code: 'usd',
              status: 'pending',
            },
          }),
      }
    )
    assert.equal(completedRes.status, 200)
    const setCookies = completedRes.headers.getSetCookie()
    const rcptHeader = setCookies.find((c) => c.startsWith(`${RECEIPT_COOKIE_NAME}=`))
    const clearCartHeader = setCookies.find(
      (c) => c.startsWith(`${CART_COOKIE_NAME}=`) && c.includes('Max-Age=0')
    )
    const clearChkHeader = setCookies.find(
      (c) => c.startsWith(`${CHECKOUT_COOKIE_NAME}=`) && c.includes('Max-Age=0')
    )
    assert.ok(rcptHeader)
    assert.ok(clearCartHeader)
    assert.ok(clearChkHeader)

    // GET /account/api/checkout/receipt returns 404 without cookie, 200 with signed cookie
    const missingRcpt = await handleCheckoutReceiptGet(
      new Request('https://shop.365d4u.com/account/api/checkout/receipt?order_id=order_01DONE'),
      { env: TEST_ENV }
    )
    assert.equal(missingRcpt.status, 404)

    const validRcptCookie = rcptHeader.split(';', 1)[0]
    const validRcptRes = await handleCheckoutReceiptGet(
      new Request('https://shop.365d4u.com/account/api/checkout/receipt', {
        headers: { Cookie: validRcptCookie },
      }),
      { env: TEST_ENV }
    )
    assert.equal(validRcptRes.status, 200)
    const rcptJson = (await validRcptRes.json()) as { order: OrderReceiptCookiePayload }
    assert.equal(rcptJson.order.display_id, '1042')
    assert.equal(rcptJson.order.attempt_ref, chkPayload.attempt_ref)
    assert.equal(rcptJson.order.total, '390.00')
    assert.deepEqual(rcptJson.order.tracking_purchases, [
      {
        event_id: 'std_pay_pay_1',
        currency: 'USD',
        value_cents: 39000,
        content_ids: ['ring'],
        captured_at: '2026-12-11T00:10:00.000Z',
      },
      {
        event_id: 'std_pay_pay_2',
        currency: 'USD',
        value_cents: 12000,
        content_ids: [],
        captured_at: '2026-12-11T00:10:05.000Z',
      },
    ])
  })

  it('allows /account/checkout-resume in sanitizeAccountNextPath and enforces zero session probes or dangerouslySetInnerHTML in Step 2C UI', () => {
    assert.equal(
      sanitizeAccountNextPath('/account/checkout-resume'),
      '/account/checkout-resume'
    )
    assert.equal(
      sanitizeAccountNextPath('//evil.com/account/checkout-resume'),
      '/account'
    )

    const webRoot = path.resolve(import.meta.dirname, '..')
    const filesToCheck = [
      'src/components/cart/CartProvider.tsx',
      'src/components/cart/CartDrawer.tsx',
      'src/components/cart/CartPageClient.tsx',
      'src/components/checkout/CheckoutPageClient.tsx',
      'src/components/checkout/CheckoutReturnClient.tsx',
      'src/components/checkout/CheckoutSuccessClient.tsx',
      'src/components/checkout/OceanEmbeddedPanel.tsx',
      'src/components/pdp/ProductDetailClient.tsx',
    ]
    for (const rel of filesToCheck) {
      const src = readFileSync(path.join(webRoot, rel), 'utf8')
      assert.equal(
        src.includes('dangerouslySetInnerHTML'),
        false,
        `${rel} must not use dangerouslySetInnerHTML`
      )
      if (rel !== 'src/components/checkout/CheckoutPageClient.tsx') {
        assert.equal(
          src.includes('/account/api/auth/session'),
          false,
          `${rel} must never probe /account/api/auth/session`
        )
      }
    }

    // Checkout return & success pages load ZERO third-party scripts
    for (const rel of [
      'src/components/checkout/CheckoutReturnClient.tsx',
      'src/components/checkout/CheckoutSuccessClient.tsx',
    ]) {
      const src = readFileSync(path.join(webRoot, rel), 'utf8')
      assert.equal(src.includes('oceanpayment'), false)
      assert.equal(src.includes('<script'), false)
    }
  })
})


it('forwards only well-formed checkout callback parameters in a private 303', () => {
  const rt = 'rt_' + 'x'.repeat(43)
  const params = 'ref=chk_one&rt=' + rt + '&token=PP001&PayerID=PAYER&cancelled=1'
  for (const method of ['GET','POST']) {
    const res = handleCheckoutCallbackRedirect(new Request('https://store.test/checkout/callback?' + params +
      '&email=private&next=https://evil.test&amount=1', { method }))
    assert.equal(res.status,303)
    assert.equal(res.headers.get('location'),'/checkout/return?' + params)
    assert.match(res.headers.get('cache-control')!,/no-store/)
    assert.equal(res.headers.get('referrer-policy'),'no-referrer')
  }
  const invalid = handleCheckoutCallbackRedirect(new Request('https://store.test/?rt=rt_short&token=a&token=b&PayerID=a%20b&cancelled=true'))
  assert.equal(invalid.headers.get('location'),'/checkout/return')
})

it('proxies return confirmation without browser identity and projects only a public order summary', async () => {
  const body = { rt:'rt_' + 'b'.repeat(43),provider_token:'ORDER499' }
  const request = (payload:unknown, origin = TEST_ENV.APP_ORIGIN!) => new Request(TEST_ENV.APP_ORIGIN + '/account/api/checkout/return-confirm',{
    method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:'cart=secret',Authorization:'Bearer secret'},body:JSON.stringify(payload),
  })
  let calls = 0
  const summary = {state:'completed',safe_to_retry:false,amount:'15.00',currency_code:'usd',
    order:{display_id:'499',status:'pending',total:'15.00',currency_code:'usd'}}
  const options = {env:TEST_ENV,fetchImpl:async (url:RequestInfo | URL,init?:RequestInit)=>{
    calls++
    assert.match(String(url),/\/store\/checkout\/attempts\/return-confirm$/)
    const headers = new Headers(init?.headers)
    assert.equal(init?.credentials,'omit')
    assert.equal(headers.get('x-publishable-api-key'),TEST_ENV.MEDUSA_PUBLISHABLE_KEY)
    for (const name of ['authorization','cookie','x-d4u-checkout-capability']) assert.equal(headers.has(name),false)
    assert.deepEqual(JSON.parse(String(init?.body)),body)
    return makeJsonResponse({...summary,cart_id:'hidden',capability_token:'secret',action:{},order:{...summary.order,id:'private',email:'private'}})
  }}
  const res = await handleCheckoutReturnConfirmPost(request(body),options)
  assert.equal(res.status,200)
  assert.equal(res.headers.get('cache-control'),'private, no-store')
  assert.equal(res.headers.has('set-cookie'),false)
  assert.deepEqual(await res.json(),summary)
  for (const req of [request({rt:'rt_1'}),request({...body,cart_id:'cart'}),request(body,'https://evil.test')])
    assert.ok((await handleCheckoutReturnConfirmPost(req,options)).status >= 400)
  assert.equal(calls,1)
})

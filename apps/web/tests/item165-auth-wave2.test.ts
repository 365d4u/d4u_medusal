import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import nextConfig from '../next.config.ts'
import {
  clearPendingWishlistIntent,
  describeAccountError,
  peekPendingWishlistIntent,
  readLoginReturnParam,
  replayPendingWishlistSave,
  requestAccountOtp,
  sanitizeAccountNextPath,
  savePendingWishlistIntent,
  shouldClearCartOnAccountLoginRedirect,
  updateAccountWishlist,
} from '../src/lib/account-api.ts'
import {
  ACCESS_COOKIE_NAME,
  createRequestAuthContext,
  DEVICE_ID_COOKIE_NAME,
  executeAuthenticatedMedusa,
  handleBffGoogleChallenge,
  handleBffGoogleLogin,
  REFRESH_COOKIE_NAME,
  resetBffRefreshStateForTests,
  sanitizeAuthSuccessPayload,
} from '../src/lib/bff-auth.ts'
import {
  attachLocalCartAfterLogin,
  type StorefrontCartView,
} from '../src/lib/cart-api.ts'
import {
  CART_COOKIE_NAME,
  CHECKOUT_COOKIE_NAME,
  handleCartBind,
  handleCartGet,
  handleCheckoutAddress,
  handleCheckoutShippingPost,
  resetCartCatalogContextCacheForTests,
  readSignedCartCookie,
  signStorefrontCookieValue,
  type CartCookiePayload,
} from '../src/lib/cart-checkout-bff.ts'
import {
  initializeGoogleGisWithChallenge,
  submitGoogleCredentialWithChallenge,
} from '../src/lib/google-auth-flow.ts'
import {
  captureCardPaymentIntent,
  confirmStatelessPaymentReturn,
  createCardPaymentIntent,
  fetchPaymentCard,
  notifySessionChanged,
  SESSION_CHANGE_EVENT,
  SESSION_SYNC_STORAGE_KEY,
  StoreApiError,
  subscribeSessionChanges,
} from '../src/lib/store-api.ts'
import { handleWishlistPost } from '../src/lib/wishlist-bff.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')
const TEST_SECRET = 'item165-wave2-storefront-cookie-secret-0123456789abcdef'
const TEST_ENV = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://www.365d4u.com',
  MEDUSA_BACKEND_URL: 'http://medusa.internal:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_item165',
  STOREFRONT_COOKIE_SECRET: TEST_SECRET,
}

function getSetCookies(res: Response): string[] {
  const headers = res.headers as Headers & { getSetCookie?: () => string[] }
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie()
  }
  const single = res.headers.get('set-cookie')
  return single ? [single] : []
}

function jsonResp(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...(extraHeaders ?? {}),
    },
  })
}

function makeSignedCartCookie(cartId: string, nowMs: number): string {
  const iat = Math.floor(nowMs / 1000)
  const payload: CartCookiePayload = {
    cart_id: cartId,
    sales_channel_id: 'sc_default',
    attempt_epoch: 0,
    updated_at: new Date(nowMs).toISOString(),
    iat,
    exp: iat + 7 * 24 * 60 * 60,
  }
  return `${CART_COOKIE_NAME}=${encodeURIComponent(
    signStorefrontCookieValue(CART_COOKIE_NAME, payload, TEST_SECRET)
  )}`
}

function createMemoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null
    },
    setItem(key: string, value: string) {
      map.set(key, value)
    },
    removeItem(key: string) {
      map.delete(key)
    },
  }
}

function sampleRawCart(cartId = 'cart_item165') {
  return {
    id: cartId,
    currency_code: 'usd',
    email: 'client@example.com',
    customer_id: 'cus_165',
    sales_channel_id: 'sc_default',
    item_subtotal: 120,
    shipping_total: 0,
    discount_total: 0,
    tax_total: 0,
    total: 120,
    items: [
      {
        id: 'li_1',
        variant_id: 'var_1',
        product_id: 'prod_1',
        title: 'Custom Cuban Chain',
        quantity: 1,
        unit_price: 120,
        subtotal: 120,
        total: 120,
      },
    ],
    shipping_methods: [],
    promotions: [],
  }
}

describe('Item 172 · member shopping bag', () => {
  const nowMs = Date.parse('2026-12-12T12:00:00Z')
  const local = makeSignedCartCookie('cart_local', nowMs)
  const url = 'https://www.365d4u.com/account/api/cart/bind'
  function request(cookie: string) {
    return new Request(url, {
      method: 'POST', body: '{}',
      headers: { Cookie: cookie, Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
    })
  }
  for (const merge of [true, false]) {
    it(merge ? 'switches the signed cookie and returns the merge summary' : 'restores on a new device without a local cookie', async () => {
      resetBffRefreshStateForTests()
      const calls: string[] = []
      const cart = { ...sampleRawCart('cart_member'), metadata: { private: 'never forward' } }
      const summary = {
        added_items: [], incremented_items: [], dropped_items: [],
        clamped_items: [{ item_id: 'li_1', variant_id: 'var_1', requested_quantity: 3, quantity: 1, reason: 'stock' }],
      }
      const req = request(`${REFRESH_COOKIE_NAME}=rt_member; ${DEVICE_ID_COOKIE_NAME}=dev_1234567890abcdef123456${merge ? '; ' + local : ''}`)
      const res = await handleCartBind(req, {
        env: TEST_ENV, nowMs: () => nowMs,
        fetchImpl: async (input, init) => {
          const path = new URL(String(input)).pathname
          calls.push(init?.method + ' ' + path)
          if (path === '/store/account/auth/refresh') return jsonResp({
            access_token: 'at_member', refresh_token: 'rt_member_fresh', expires_in: 900,
            refresh_expires_at: '2027-01-11T12:00:00.000Z',
            customer: { id: 'cus_165', email: 'client@example.com' },
          })
          assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer at_member')
          assert.equal(init?.body, merge ? '{}' : undefined)
          return jsonResp({ cart_id: cart.id, cart, ...(merge && {
            merged: true, merged_from_cart_id: 'cart_local', merge_summary: summary,
          }) })
        },
      })
      assert.equal(res.status, 200)
      assert.deepEqual(calls, ['POST /store/account/auth/refresh', merge
        ? 'POST /store/carts/cart_local/customer' : 'GET /store/customers/me/active-cart'])
      const body = await res.json()
      assert.equal(body.cart_id, 'cart_member')
      assert.equal(body.cart.id, 'cart_member')
      assert.equal(body.cart.metadata, undefined)
      assert.equal(body.bound, true)
      assert.equal(body.merged, merge)
      assert.deepEqual(body.merge_summary, merge ? summary : undefined)
      const cookies = getSetCookies(res)
      assert.equal(cookies.filter(c => c.startsWith(REFRESH_COOKIE_NAME + '=')).length, 1)
      assert.ok(cookies.some(c => c.startsWith(CHECKOUT_COOKIE_NAME + '=') && c.includes('Max-Age=0')))
      const signed = cookies.find(c => c.startsWith(CART_COOKIE_NAME + '='))!
      assert.match(signed, /HttpOnly/)
      const saved = readSignedCartCookie(request(signed.split(';')[0]), TEST_SECRET, nowMs).payload
      assert.equal(saved?.cart_id, 'cart_member')
      assert.equal(saved?.sales_channel_id, 'sc_default')
      assert.equal(saved?.attempt_epoch, 0)
    })
  }

  it('keeps a missing member bag empty and rejects invalid or conflicting bindings', async () => {
    const opts = { env: TEST_ENV, nowMs: () => nowMs }
    const auth = ACCESS_COOKIE_NAME + '=token'
    const empty = await handleCartBind(request(auth), {
      ...opts, fetchImpl: async () => jsonResp({ cart_id: null, cart: null }),
    })
    assert.deepEqual(await empty.json(), { cart_id: null, cart: null, merged: false, bound: false })
    assert.equal(getSetCookies(empty).length, 0)
    const invalid = await handleCartBind(request(auth), {
      ...opts, fetchImpl: async () => jsonResp({ cart_id: 'cart_wrong', cart: sampleRawCart() }),
    })
    assert.equal(invalid.status, 502)
    assert.equal(getSetCookies(invalid).length, 0)
    const conflict = await handleCartBind(request(auth + '; ' + local), {
      ...opts, fetchImpl: async () => jsonResp({ code: 'CART_OWNERSHIP_CONFLICT' }, 409),
    })
    assert.equal(conflict.status, 409)
    assert.equal((await conflict.json()).code, 'CART_OWNERSHIP_CONFLICT')
    assert.deepEqual(getSetCookies(conflict), [], '409 leaves the local choice to the customer')
  })

  it('never asks for a session or active cart on public bag hydration or unauthenticated bind', async () => {
    const calls: string[] = []
    const opts = { env: TEST_ENV, fetchImpl: async (input: RequestInfo | URL) => {
      calls.push(String(input))
      return jsonResp({}, 500)
    } }
    assert.equal((await handleCartGet(new Request('https://www.365d4u.com/account/api/cart'), opts)).status, 200)
    assert.equal((await handleCartBind(request(''), opts)).status, 401)
    assert.deepEqual(calls, [])
    const provider = readFileSync(path.join(WEB_ROOT, 'src/components/cart/CartProvider.tsx'), 'utf8')
    assert.doesNotMatch(provider, /fetchAccountSession|\/account\/api\/auth\/session|bindCartToAccount/)
    assert.match(provider, /pathname\?\.startsWith\('\/pay\/'\)/)
  })

  it('does not erase a newly issued cookie when an earlier cart read finishes after the merge', async () => {
    const stale = new Request('https://www.365d4u.com/account/api/cart', {
      headers: { Cookie: ACCESS_COOKIE_NAME + '=token; ' + local },
    })
    const response = await handleCartGet(stale, {
      env: TEST_ENV, nowMs: () => nowMs,
      fetchImpl: async () => jsonResp({ code: 'CART_RETIRED' }, 404),
    })
    assert.equal(response.status, 404)
    assert.equal((await response.json()).code, 'CART_RETIRED')
    assert.equal(getSetCookies(response).length, 0)
  })
})

describe('Item 165 Wave 2 · P1-3: Request-scoped Auth Context reuses refreshed credentials across multi-step BFF calls', () => {
  it('calls backend auth/refresh strictly ONCE during multi-step handleCartBind even when elapsed time exceeds 15s grace window', async () => {
    resetBffRefreshStateForTests()
    let nowMs = Date.parse('2026-12-12T12:00:00.000Z')
    let refreshCount = 0
    const authHeadersSeen: string[] = []
    const deviceId = 'dev_1234567890abcdef123456'

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const headers = new Headers(init?.headers)

      if (url.endsWith('/store/account/auth/refresh')) {
        refreshCount += 1
        if (refreshCount > 1) {
          // Simulate backend replay protection rejecting a second refresh with old RT after >15s grace window
          return jsonResp(
            { code: 'SESSION_REVOKED', message: 'Refresh replay detected' },
            401
          )
        }
        return jsonResp({
          access_token: 'at_fresh_step1',
          refresh_token: 'rt_fresh_step1',
          expires_in: 900,
          refresh_expires_at: '2027-01-11T12:00:00.000Z',
          customer: { id: 'cus_165', email: 'client@example.com' },
        })
      }

      if (url.includes('/store/carts/cart_item165/customer')) {
        authHeadersSeen.push(headers.get('authorization') || '')
        // Simulate a slow upstream step (>15s backend grace window!)
        nowMs += 20_000
        return jsonResp({ cart: sampleRawCart('cart_item165') })
      }

      if (url.includes('/store/carts/cart_item165?fields=')) {
        authHeadersSeen.push(headers.get('authorization') || '')
        return jsonResp({ cart: sampleRawCart('cart_item165') })
      }

      return jsonResp({ code: 'NOT_FOUND', message: `Unexpected ${url}` }, 404)
    }

    const cartCookie = makeSignedCartCookie('cart_item165', nowMs)
    const req = new Request('https://www.365d4u.com/account/api/cart/bind', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${REFRESH_COOKIE_NAME}=rt_old_only; ${DEVICE_ID_COOKIE_NAME}=${deviceId}; ${cartCookie}`,
      },
      body: JSON.stringify({}),
    })

    const res = await handleCartBind(req, {
      env: TEST_ENV,
      nowMs: () => nowMs,
      fetchImpl: mockFetch,
    })

    assert.equal(res.status, 200)
    const body = (await res.json()) as { bound: boolean; cart: { id: string } }
    assert.equal(body.bound, true)
    assert.equal(body.cart.id, 'cart_item165')
    assert.equal(refreshCount, 1, 'Expected auth/refresh to be called strictly once')
    assert.deepEqual(authHeadersSeen, [
      'Bearer at_fresh_step1',
      'Bearer at_fresh_step1',
    ])

    // Set-Cookie must emit each auth cookie exactly once and NEVER wipe cookies
    const setCookies = getSetCookies(res)
    const atCookies = setCookies.filter((c) => c.startsWith(`${ACCESS_COOKIE_NAME}=`))
    const rtCookies = setCookies.filter((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`))
    const didCookies = setCookies.filter((c) => c.startsWith(`${DEVICE_ID_COOKIE_NAME}=`))
    assert.equal(atCookies.length, 1)
    assert.equal(rtCookies.length, 1)
    assert.equal(didCookies.length, 1)
    assert.ok(atCookies[0].includes('at_fresh_step1'))
    assert.ok(rtCookies[0].includes('rt_fresh_step1'))
    assert.equal(
      setCookies.some((c) => c.includes('Max-Age=0')),
      false,
      'Must not clear cookies on successful multi-step refresh'
    )
  })

  it('calls backend auth/refresh strictly ONCE across multi-step handleCheckoutAddress and handleCheckoutShippingPost', async () => {
    resetBffRefreshStateForTests()
    resetCartCatalogContextCacheForTests()
    let nowMs = Date.parse('2026-12-12T12:10:00.000Z')
    let refreshCount = 0
    const deviceId = 'dev_abcdef1234567890abcdef'

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const headers = new Headers(init?.headers)

      if (url.endsWith('/store/account/auth/refresh')) {
        refreshCount += 1
        assert.equal(refreshCount, 1, 'Refresh must only happen once per BFF request')
        return jsonResp({
          access_token: 'at_chk_1',
          refresh_token: 'rt_chk_1',
          expires_in: 900,
          refresh_expires_at: '2027-01-11T12:00:00.000Z',
          customer: { id: 'cus_165', email: 'client@example.com' },
        })
      }

      if (url.includes('/store/catalog/context')) {
        return jsonResp({
          region: {
            id: 'reg_us',
            currency_code: 'usd',
            countries: [{ iso_2: 'us', display_name: 'United States' }],
          },
          default_sales_channel_id: 'sc_default',
          sales_channel_ids: ['sc_default'],
        })
      }

      if (url.includes('/store/carts/cart_addr?fields=')) {
        assert.equal(headers.get('authorization'), 'Bearer at_chk_1')
        nowMs += 18_000
        return jsonResp({ cart: sampleRawCart('cart_addr') })
      }

      if (url.includes('/store/shipping-options?cart_id=cart_addr')) {
        assert.equal(headers.get('authorization'), 'Bearer at_chk_1')
        return jsonResp({
          shipping_options: [
            { id: 'so_express', name: 'Insured Express', amount: 0 },
          ],
        })
      }

      if (url.includes('/store/carts/cart_addr/shipping-methods?fields=')) {
        assert.equal(headers.get('authorization'), 'Bearer at_chk_1')
        nowMs += 18_000
        return jsonResp({ cart: sampleRawCart('cart_addr') })
      }

      return jsonResp({ code: 'NOT_FOUND', message: `Unexpected ${url}` }, 404)
    }

    const cartCookie = makeSignedCartCookie('cart_addr', nowMs)
    const addrReq = new Request('https://www.365d4u.com/account/api/checkout/address', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${REFRESH_COOKIE_NAME}=rt_old_addr; ${DEVICE_ID_COOKIE_NAME}=${deviceId}; ${cartCookie}`,
      },
      body: JSON.stringify({
        email: 'client@example.com',
        same_as_shipping: true,
        shipping_address: {
          first_name: 'Jane',
          last_name: 'Doe',
          address_1: '100 Fifth Ave',
          city: 'New York',
          province: 'NY',
          postal_code: '10001',
          country_code: 'us',
          phone: '2125551234',
        },
      }),
    })

    const addrRes = await handleCheckoutAddress(addrReq, {
      env: TEST_ENV,
      nowMs: () => nowMs,
      fetchImpl: mockFetch,
    })
    assert.equal(addrRes.status, 200)
    assert.equal(refreshCount, 1)

    // Reset counter for a separate shipping-method request with only RT+DID
    refreshCount = 0
    const shipReq = new Request('https://www.365d4u.com/account/api/checkout/shipping', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${REFRESH_COOKIE_NAME}=rt_old_ship; ${DEVICE_ID_COOKIE_NAME}=${deviceId}; ${cartCookie}`,
      },
      body: JSON.stringify({ option_id: 'so_express' }),
    })

    const shipRes = await handleCheckoutShippingPost(shipReq, {
      env: TEST_ENV,
      nowMs: () => nowMs,
      fetchImpl: mockFetch,
    })
    assert.equal(shipRes.status, 200)
    assert.equal(refreshCount, 1)
  })

  it('reuses refreshed token across shared RequestAuthContext in executeAuthenticatedMedusa and never replays business 401', async () => {
    resetBffRefreshStateForTests()
    let refreshCalls = 0
    const req = new Request('https://www.365d4u.com/account/api/profile', {
      method: 'GET',
      headers: {
        Cookie: `${REFRESH_COOKIE_NAME}=rt_shared; ${DEVICE_ID_COOKIE_NAME}=dev_shared_1234567890`,
      },
    })
    const authContext = createRequestAuthContext(req)
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const auth = new Headers(init?.headers).get('authorization')
      if (url.endsWith('/store/account/auth/refresh')) {
        refreshCalls += 1
        return jsonResp({
          access_token: 'at_shared_new',
          refresh_token: 'rt_shared_new',
          expires_in: 900,
          refresh_expires_at: '2027-01-11T12:00:00.000Z',
          customer: { id: 'cus_1' },
        })
      }
      if (url.endsWith('/store/account/profile')) {
        assert.equal(auth, 'Bearer at_shared_new')
        return jsonResp({ id: 'cus_1', email: 'a@b.com' })
      }
      if (url.endsWith('/store/account/password')) {
        assert.equal(auth, 'Bearer at_shared_new')
        return jsonResp({ code: 'INVALID_CREDENTIALS', message: 'Wrong password' }, 401)
      }
      return jsonResp({}, 404)
    }

    const r1 = await executeAuthenticatedMedusa(req, {
      method: 'GET',
      upstreamPath: '/store/account/profile',
      env: TEST_ENV,
      fetchImpl: mockFetch,
      authContext,
    })
    const r2 = await executeAuthenticatedMedusa(req, {
      method: 'POST',
      upstreamPath: '/store/account/password',
      body: { current_password: 'bad', new_password: 'NewPassword123' },
      env: TEST_ENV,
      fetchImpl: mockFetch,
      authContext,
    })

    assert.equal(r1.status, 200)
    assert.equal(r2.status, 401)
    assert.equal(r2.body.code, 'INVALID_CREDENTIALS')
    assert.equal(refreshCalls, 1)
    assert.equal(authContext.sessionCleared, false)
  })
})

describe('Item 165 Wave 2 · P1-4: Idempotent wishlist save/remove, resilient intent replay, and 401 login redirect', () => {
  it('forwards explicit save/remove/toggle actions in handleWishlistPost and rejects invalid combinations', async () => {
    const authCookie = `${ACCESS_COOKIE_NAME}=at_wl_1; ${REFRESH_COOKIE_NAME}=rt_wl_1`
    const capturedBodies: Array<Record<string, unknown>> = []

    const mockFetch: typeof fetch = async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      capturedBodies.push(parsed)
      return jsonResp({
        ids: parsed.action === 'remove' ? [] : ['prod_ring_1'],
        saved: parsed.action !== 'remove',
      })
    }

    for (const action of ['save', 'remove', 'toggle'] as const) {
      const res = await handleWishlistPost(
        new Request('https://www.365d4u.com/account/api/wishlist', {
          method: 'POST',
          headers: {
            Origin: 'https://www.365d4u.com',
            'Content-Type': 'application/json',
            Cookie: authCookie,
          },
          body: JSON.stringify({ product_id: 'prod_ring_1', action }),
        }),
        { env: TEST_ENV, fetchImpl: mockFetch }
      )
      assert.equal(res.status, 200)
    }

    assert.deepEqual(capturedBodies, [
      { product_id: 'prod_ring_1', action: 'save' },
      { product_id: 'prod_ring_1', action: 'remove' },
      { product_id: 'prod_ring_1', action: 'toggle' },
    ])

    // Invalid action with product_id rejected with 400
    const badRes = await handleWishlistPost(
      new Request('https://www.365d4u.com/account/api/wishlist', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: authCookie,
        },
        body: JSON.stringify({ product_id: 'prod_ring_1', action: 'share' }),
      }),
      { env: TEST_ENV, fetchImpl: mockFetch }
    )
    assert.equal(badRes.status, 400)
  })

  it('replays pending wishlist intent with idempotent action:"save" (never removes already-saved item) and retains intent on failure', async () => {
    const storage = createMemoryStorage()
    savePendingWishlistIntent(
      { productId: 'prod_already_saved', returnTo: '/product/ring?wishlist=pending' },
      storage
    )

    // Attempt 1: transient network failure -> intent MUST remain in storage for retry!
    const failed = await replayPendingWishlistSave('prod_already_saved', {
      storage,
      fetchImpl: async () => {
        throw new Error('Network offline')
      },
    })
    assert.equal(failed.replayed, true)
    assert.equal(failed.ok, false)
    assert.deepEqual(peekPendingWishlistIntent('prod_already_saved', storage), {
      productId: 'prod_already_saved',
      returnTo: '/product/ring?wishlist=pending',
    })

    // Attempt 2: server confirms already-saved item stays saved with action:"save" -> intent cleared!
    let sentPayload: Record<string, unknown> | null = null
    const succeeded = await replayPendingWishlistSave('prod_already_saved', {
      storage,
      fetchImpl: async (_input, init) => {
        sentPayload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        return jsonResp({ ids: ['prod_already_saved'], saved: true })
      },
    })
    assert.deepEqual(sentPayload, {
      product_id: 'prod_already_saved',
      action: 'save',
    })
    assert.equal(succeeded.replayed, true)
    if (succeeded.replayed && succeeded.ok) {
      assert.equal(succeeded.saved, true)
      assert.deepEqual(succeeded.ids, ['prod_already_saved'])
    }
    assert.equal(peekPendingWishlistIntent('prod_already_saved', storage), null)

    // Explicit remove action works via updateAccountWishlist
    let removePayload: Record<string, unknown> | null = null
    const removed = await updateAccountWishlist('prod_already_saved', 'remove', async (_url, init) => {
      removePayload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return jsonResp({ ids: [], saved: false })
    })
    assert.deepEqual(removePayload, { product_id: 'prod_already_saved', action: 'remove' })
    assert.equal(removed.saved, false)
    clearPendingWishlistIntent('prod_already_saved', storage)
  })

  it('wires 401 redirect to /account/login?next=/account/wishlist in AccountWishlistClient and idempotent replay in ProductDetailClient', () => {
    const wishlistSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountWishlistClient.tsx'),
      'utf8'
    )
    assert.match(wishlistSrc, /\/account\/login\?next=%2Faccount%2Fwishlist/)
    assert.match(wishlistSrc, /err instanceof StoreApiError && err\.status === 401/)
    assert.match(wishlistSrc, /updateAccountWishlist\(productId,\s*['"]remove['"]\)/)

    const pdpSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/pdp/ProductDetailClient.tsx'),
      'utf8'
    )
    assert.match(pdpSrc, /replayPendingWishlistSave\(product\.id\)/)
  })
})

describe('Item 165 Wave 2 · P1-5: Preserve guest cart on login redirect and attach local cart after login', () => {
  it('preserves anonymous guest cart on normal redirect to login, clearing only on explicit sign-out or revocation', () => {
    assert.equal(shouldClearCartOnAccountLoginRedirect(undefined), false)
    assert.equal(shouldClearCartOnAccountLoginRedirect('expired'), true)
    assert.equal(shouldClearCartOnAccountLoginRedirect('signed_out'), true)
    assert.equal(shouldClearCartOnAccountLoginRedirect('local_only'), true)
    assert.equal(shouldClearCartOnAccountLoginRedirect('already_signed_out'), true)
  })

  it('restores or attaches once after login, defers checkout-resume, and handles conflict safely', async () => {
    const fakeCart = { id: 'cart_guest_1', item_count: 1 } as unknown as StorefrontCartView

    // 1. No local bag -> restore directly from the signed-in member endpoint
    let bindCalls = 0
    let restored: StorefrontCartView | null = null
    const noBag = await attachLocalCartAfterLogin({
      nextPath: '/account',
      bindCart: async () => {
        bindCalls += 1
        return { cart: fakeCart, bound: true }
      },
      setCartDirect: (cart) => { restored = cart },
      refreshCart: async () => assert.fail('unnecessary second read'),
      clearCartLocal: () => {},
    })
    assert.deepEqual(noBag, { attempted: true, bound: true })
    assert.equal(bindCalls, 1)
    assert.equal(restored, fakeCart)
    bindCalls = 0

    // 2. Going to /account/checkout-resume -> defers to dedicated resume flow
    const deferred = await attachLocalCartAfterLogin({
      nextPath: '/account/checkout-resume',
      bindCart: async () => {
        bindCalls += 1
        return { cart: fakeCart, bound: true }
      },
      setCartDirect: () => {},
      refreshCart: async () => null,
      clearCartLocal: () => {},
    })
    assert.deepEqual(deferred, { attempted: false, bound: false })
    assert.equal(bindCalls, 0)

    // 3. Guest has local bag and returns to /account -> binds once and applies cart directly
    let appliedCart: StorefrontCartView | null = null
    const bound = await attachLocalCartAfterLogin({
      nextPath: '/account',
      bindCart: async () => {
        bindCalls += 1
        return { cart: fakeCart, bound: true }
      },
      setCartDirect: (c) => {
        appliedCart = c
      },
      refreshCart: async () => null,
      clearCartLocal: () => {},
    })
    assert.deepEqual(bound, { attempted: true, bound: true })
    assert.equal(bindCalls, 1)
    assert.equal(appliedCart, fakeCart)

    // 4. CART_OWNERSHIP_CONFLICT clears local cart cleanly
    let cleared = false
    const conflict = await attachLocalCartAfterLogin({
      nextPath: '/account/orders',
      bindCart: async () => {
        throw new StoreApiError(409, 'CART_OWNERSHIP_CONFLICT', 'Owned by another account')
      },
      setCartDirect: () => {},
      refreshCart: async () => null,
      clearCartLocal: () => {
        cleared = true
      },
    })
    assert.deepEqual(conflict, { attempted: true, bound: false, conflict: true })
    assert.equal(cleared, true)
  })

  it('wires AccountShell, CartProvider, and AccountLoginClient cleanly for P1-5', () => {
    const shellSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountShell.tsx'),
      'utf8'
    )
    assert.match(shellSrc, /shouldClearCartOnAccountLoginRedirect\(/)
    assert.match(shellSrc, /subscribeSessionChanges/)

    const cartProviderSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/cart/CartProvider.tsx'),
      'utf8'
    )
    assert.match(cartProviderSrc, /subscribeSessionChanges/)
    assert.match(cartProviderSrc, /hydratedRef\.current\s*=\s*false/)

    const loginClientSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountLoginClient.tsx'),
      'utf8'
    )
    assert.match(loginClientSrc, /attachLocalCartAfterLogin\(/)
  })
})

describe('Item 165 Wave 2 · P1-8: Google GIS single-use nonce challenge, 409 verification, and 401 recovery', () => {
  it('routes POST /account/api/auth/google/challenge with CSRF + no-store and forwards challenge_token in /account/api/auth/google', async () => {
    const challengeRouteSrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/account/api/auth/google/challenge/route.ts'),
      'utf8'
    )
    assert.match(challengeRouteSrc, /export const dynamic\s*=\s*['"]force-dynamic['"]/)
    assert.match(challengeRouteSrc, /handleBffGoogleChallenge\(request\)/)

    // Cross-origin challenge request rejected
    const badOriginRes = await handleBffGoogleChallenge(
      new Request('https://www.365d4u.com/account/api/auth/google/challenge', {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      }),
      { env: TEST_ENV }
    )
    assert.equal(badOriginRes.status, 403)

    // Valid challenge request returns { nonce, challenge_token, expires_in_seconds } with no-store
    const rawNonce = 'raw_csprng_nonce_value_43_chars_0123456789a'
    const challengeToken = 'opaque_challenge_token_43_chars_0123456789b'
    const okChallengeRes = await handleBffGoogleChallenge(
      new Request('https://www.365d4u.com/account/api/auth/google/challenge', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async (url) => {
          assert.ok(String(url).endsWith('/store/account/auth/google/challenge'))
          return jsonResp({
            nonce: rawNonce,
            challenge_token: challengeToken,
            expires_in_seconds: 300,
          })
        },
      }
    )
    assert.equal(okChallengeRes.status, 200)
    assert.equal(okChallengeRes.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await okChallengeRes.json(), {
      nonce: rawNonce,
      challenge_token: challengeToken,
      expires_in_seconds: 300,
    })

    // POST /account/api/auth/google forwards { id_token, challenge_token, code } and passes through 409 / 401
    let forwardedBody: Record<string, unknown> | null = null
    const verify409Res = await handleBffGoogleLogin(
      new Request('https://www.365d4u.com/account/api/auth/google', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          id_token: 'gid_tok_1',
          challenge_token: challengeToken,
        }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async (_url, init) => {
          forwardedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          return jsonResp(
            { code: 'GOOGLE_EMAIL_VERIFICATION_REQUIRED', message: 'Verify email' },
            409
          )
        },
      }
    )
    assert.equal(verify409Res.status, 409)
    assert.equal((await verify409Res.json() as { code: string }).code, 'GOOGLE_EMAIL_VERIFICATION_REQUIRED')
    assert.equal(forwardedBody?.['id_token'], 'gid_tok_1')
    assert.equal(forwardedBody?.['challenge_token'], challengeToken)

    const invalid401Res = await handleBffGoogleLogin(
      new Request('https://www.365d4u.com/account/api/auth/google', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          id_token: 'gid_tok_1',
          challenge_token: challengeToken,
          code: '123456',
        }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          jsonResp({ code: 'INVALID_GOOGLE_CHALLENGE', message: 'Challenge expired' }, 401),
      }
    )
    assert.equal(invalid401Res.status, 401)
    assert.equal((await invalid401Res.json() as { code: string }).code, 'INVALID_GOOGLE_CHALLENGE')
  })

  it('passes raw nonce verbatim to GIS initialize, preserves identical id_token + challenge_token across 409 code submit, and recovers cleanly on 401', async () => {
    const rawNonce = 'raw_nonce_never_sha256_hashed_in_browser_123'
    const challengeToken = 'challenge_token_1234567890abcdef1234567890a'
    const capturedGisConfigs: Array<{
      client_id: string
      nonce: string
      callback: (resp: { credential?: string }) => void
    }> = []
    let callbackArgs: { credential: string; challengeToken: string } | null = null

    await initializeGoogleGisWithChallenge({
      clientId: '12345.apps.googleusercontent.com',
      initialize: (cfg) => {
        capturedGisConfigs.push(cfg)
      },
      onCredential: (credential, tok) => {
        callbackArgs = { credential, challengeToken: tok }
      },
      fetchImpl: async (url) => {
        assert.equal(String(url), '/account/api/auth/google/challenge')
        return jsonResp({
          nonce: rawNonce,
          challenge_token: challengeToken,
          expires_in_seconds: 300,
        })
      },
    })

    assert.equal(capturedGisConfigs.length, 1)
    assert.equal(
      capturedGisConfigs[0].nonce,
      rawNonce,
      'Must pass raw nonce verbatim without SHA-256'
    )
    capturedGisConfigs[0].callback({ credential: 'google_id_token_xyz' })
    assert.deepEqual(callbackArgs, {
      credential: 'google_id_token_xyz',
      challengeToken,
    })

    // Step 1: 409 GOOGLE_EMAIL_VERIFICATION_REQUIRED retains identical id_token + challenge_token
    const firstOutcome = await submitGoogleCredentialWithChallenge({
      idToken: 'google_id_token_xyz',
      challengeToken,
      fetchImpl: async (url, init) => {
        assert.equal(String(url), '/account/api/auth/google')
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        assert.equal(body.id_token, 'google_id_token_xyz')
        assert.equal(body.challenge_token, challengeToken)
        assert.equal(body.code, undefined)
        return jsonResp(
          { code: 'GOOGLE_EMAIL_VERIFICATION_REQUIRED', message: 'Verify mailbox' },
          409
        )
      },
    })
    assert.equal(firstOutcome.kind, 'verification_required')
    if (firstOutcome.kind !== 'verification_required') throw new Error('Expected verification_required')
    assert.equal(firstOutcome.pending.idToken, 'google_id_token_xyz')
    assert.equal(firstOutcome.pending.challengeToken, challengeToken)

    // Step 2: Resubmit IDENTICAL id_token + challenge_token with 6-digit `code` to /account/api/auth/google (NEVER otp/verify)
    const calledPaths: string[] = []
    const secondOutcome = await submitGoogleCredentialWithChallenge({
      idToken: firstOutcome.pending.idToken,
      challengeToken: firstOutcome.pending.challengeToken,
      code: '001234',
      fetchImpl: async (url, init) => {
        calledPaths.push(String(url))
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        assert.equal(body.id_token, 'google_id_token_xyz')
        assert.equal(body.challenge_token, challengeToken)
        assert.equal(body.code, '001234')
        return jsonResp({
          authenticated: true,
          customer: { id: 'cus_g1', email: 'user@company.com', has_password: false },
        })
      },
    })
    assert.deepEqual(calledPaths, ['/account/api/auth/google'])
    assert.equal(secondOutcome.kind, 'authenticated')

    // Step 3: 401 INVALID_GOOGLE_CHALLENGE triggers clean jargon-free recovery
    const expiredOutcome = await submitGoogleCredentialWithChallenge({
      idToken: 'google_id_token_xyz',
      challengeToken,
      code: '001234',
      fetchImpl: async () =>
        jsonResp({ code: 'INVALID_GOOGLE_CHALLENGE', message: 'Challenge expired' }, 401),
    })
    assert.equal(expiredOutcome.kind, 'challenge_invalid')
    if (expiredOutcome.kind === 'challenge_invalid') {
      assert.equal(
        /\b(nonce|token|jwt|bff|httponly|401|429)\b/i.test(expiredOutcome.message),
        false,
        `Customer message must not expose jargon: ${expiredOutcome.message}`
      )
      assert.match(expiredOutcome.message, /Continue with Google/i)
    }
  })
})

describe('Item 165 Wave 2 · P1-7 & Legacy Cleanup: Honest 429 rate-limit UX and zero migrated_legacy_password remnants', () => {
  it('parses retry_after_seconds from 429 JSON body and Retry-After header without exposing technical terms', async () => {
    let caughtBodyOnly: unknown = null
    try {
      await requestAccountOtp({ email: 'client@example.com', purpose: 'login' }, async () =>
        jsonResp({ code: 'RATE_LIMITED', retry_after_seconds: 37 }, 429)
      )
    } catch (err) {
      caughtBodyOnly = err
    }
    assert.ok(caughtBodyOnly instanceof StoreApiError)
    assert.equal(caughtBodyOnly.status, 429)
    assert.equal(caughtBodyOnly.retryAfterSeconds, 37)
    const msg = describeAccountError(caughtBodyOnly)
    assert.equal(msg, 'Too many requests. Please wait 37 seconds before trying again.')
    assert.equal(/\b(429|rate_limited|bff|jwt|nonce|token|httponly)\b/i.test(msg), false)

    // Header fallback when body omits retry_after_seconds
    let caughtHeaderOnly: unknown = null
    try {
      await requestAccountOtp({ email: 'client@example.com', purpose: 'password_reset' }, async () =>
        jsonResp({ code: 'RATE_LIMITED' }, 429, { 'Retry-After': '19' })
      )
    } catch (err) {
      caughtHeaderOnly = err
    }
    assert.ok(caughtHeaderOnly instanceof StoreApiError)
    assert.equal(caughtHeaderOnly.retryAfterSeconds, 19)
    assert.equal(
      describeAccountError(caughtHeaderOnly),
      'Too many requests. Please wait 19 seconds before trying again.'
    )
  })

  it('never switches to misleading "code sent" state on 429 in EmailFirstAuthCard and removes migrated_legacy_password', () => {
    const cardSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/EmailFirstAuthCard.tsx'),
      'utf8'
    )
    assert.equal(
      cardSrc.includes('Enter your 6-digit code below while waiting to resend'),
      false,
      'Must not show misleading code-sent banner on 429'
    )
    assert.match(cardSrc, /initialMode\?:\s*['"]email['"]\s*\|\s*['"]reset['"]/)
    assert.equal(cardSrc.includes('backdrop-blur'), false)

    // sanitizeAuthSuccessPayload drops deprecated migrated_legacy_password
    const sanitized = sanitizeAuthSuccessPayload({
      customer: { id: 'cus_old', has_password: false },
      migrated_legacy_password: true,
    })
    assert.deepEqual(sanitized, {
      authenticated: true,
      customer: { id: 'cus_old', has_password: false },
    })
    assert.equal('migrated_legacy_password' in sanitized, false)
  })
})

describe('Item 165 Wave 2 · P2: 308 redirects, strict return paths, cross-tab sync, copy, payment isolation & docs', () => {
  it('configures all required permanent (308) auth/account route aliases in next.config.ts', async () => {
    const redirects = await nextConfig.redirects!()
    const bySource = new Map(redirects.map((r) => [r.source, r]))
    const expected: ReadonlyArray<[string, string]> = [
      ['/login', '/account/login'],
      ['/register', '/account/login'],
      ['/account/register', '/account/login'],
      ['/my-account', '/account'],
      ['/forgot-password', '/account/login?mode=reset'],
      ['/account/forgot-password', '/account/login?mode=reset'],
      ['/reset-password', '/account/login?mode=reset'],
      ['/account/reset-password', '/account/login?mode=reset'],
      ['/account/security', '/account/profile'],
      ['/wishlist', '/account/wishlist'],
    ]
    for (const [source, destination] of expected) {
      const rule = bySource.get(source)
      assert.ok(rule, `Missing redirect rule for ${source}`)
      assert.equal(rule.destination, destination)
      assert.equal(rule.permanent, true)
    }
  })

  it('rejects non-existent /account/security and /account/register in sanitizeAccountNextPath and reads next/redirect/returnTo aliases', () => {
    const rejectedNonExistent = [
      '/account/security',
      '/account/register',
      '/account/forgot-password',
      '/account/reset-password',
      '/account/does-not-exist',
      '/account/orders?evil=1',
      '/account/profile#hash',
    ]
    for (const bad of rejectedNonExistent) {
      assert.equal(
        sanitizeAccountNextPath(bad),
        '/account',
        `Expected ${bad} to be rejected back to /account`
      )
    }

    const allowed = [
      ['/account', '/account'],
      ['/account/profile', '/account/profile'],
      ['/account/addresses', '/account/addresses'],
      ['/account/orders', '/account/orders'],
      ['/account/custom-orders', '/account/custom-orders'],
      ['/account/custom-orders/co_999', '/account/custom-orders/co_999'],
      ['/account/products', '/account/products'],
      ['/account/custom-orders/studio/TE00003', '/account/custom-orders/studio/TE00003'],
      ['/account/chat-history', '/account/chat-history'],
      ['/account/wishlist', '/account/wishlist'],
      ['/account/checkout-resume', '/account/checkout-resume'],
      ['/checkout', '/account/checkout-resume'],
      ['/cart', '/cart'],
      ['/shop', '/shop'],
      ['/pay/return', '/pay/return'],
      ['/pay/return?resume=1', '/pay/return?resume=1'],
      ['/product/diamond-ring', '/product/diamond-ring'],
      ['/product/diamond-ring?wishlist=pending', '/product/diamond-ring?wishlist=pending'],
    ] as const
    for (const [input, expected] of allowed) {
      assert.equal(sanitizeAccountNextPath(input), expected)
    }

    assert.equal(
      readLoginReturnParam(new URLSearchParams('redirect=/account/orders')),
      '/account/orders'
    )
    assert.equal(
      readLoginReturnParam(new URLSearchParams('returnTo=/account/wishlist')),
      '/account/wishlist'
    )
    assert.equal(
      readLoginReturnParam(
        new URLSearchParams('next=/account/profile&redirect=/account/orders&returnTo=/cart')
      ),
      '/account/profile'
    )
  })

  it('sets credentials:"omit" on anonymous payment card and stateless return API calls', async () => {
    const observedCredentials: Array<RequestCredentials | undefined> = []
    const mockFetch: typeof fetch = async (_url, init) => {
      observedCredentials.push(init?.credentials)
      return jsonResp({
        token: 'tok_1',
        status: 'open',
        effective_status: 'open',
        items: [],
        currency_code: 'usd',
      })
    }

    await fetchPaymentCard('tok_1', mockFetch)
    await createCardPaymentIntent(
      'tok_1',
      {
        payment_provider: 'paypal_ppcp',
        idempotency_key: 'idem_1',
      },
      mockFetch
    )
    await captureCardPaymentIntent('tok_1', 'pi_1', mockFetch)
    await confirmStatelessPaymentReturn({ return_ref: 'rt_1' }, mockFetch)

    assert.deepEqual(observedCredentials, ['omit', 'omit', 'omit', 'omit'])
  })

  it('broadcasts credential-free cross-tab session change signals and delivers storage fallback', () => {
    const listeners = new Map<string, Set<(event: unknown) => void>>()
    const storageValues = new Map<string, string>()
    const postedMessages: unknown[] = []

    const originalWindow = (globalThis as Record<string, unknown>).window
    const originalBroadcastChannel = (globalThis as Record<string, unknown>).BroadcastChannel

    class MockBroadcastChannel {
      name: string
      onmessage: ((event: MessageEvent) => void) | null = null
      constructor(name: string) {
        this.name = name
      }
      postMessage(msg: unknown) {
        postedMessages.push(msg)
      }
      close() {}
    }

    ;(globalThis as Record<string, unknown>).BroadcastChannel = MockBroadcastChannel
    ;(globalThis as Record<string, unknown>).window = {
      addEventListener(type: string, fn: (event: unknown) => void) {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      },
      removeEventListener(type: string, fn: (event: unknown) => void) {
        listeners.get(type)?.delete(fn)
      },
      dispatchEvent(event: { type: string }) {
        for (const fn of listeners.get(event.type) ?? []) {
          fn(event)
        }
        return true
      },
      localStorage: {
        setItem(key: string, val: string) {
          storageValues.set(key, val)
        },
        getItem(key: string) {
          return storageValues.get(key) ?? null
        },
      },
    }

    try {
      let notifications = 0
      const unsubscribe = subscribeSessionChanges(() => {
        notifications += 1
      })

      notifySessionChanged('login')
      assert.equal(notifications, 1)
      assert.equal(postedMessages.length, 1)
      const storedSignal = storageValues.get(SESSION_SYNC_STORAGE_KEY)
      assert.ok(storedSignal)
      assert.deepEqual(JSON.parse(storedSignal), postedMessages[0])
      assert.deepEqual(Object.keys(JSON.parse(storedSignal)).sort(), ['eventId', 'senderId'])
      assert.equal(/access_token|refresh_token|bearer|jwt/i.test(storedSignal), false)

      // Simulate storage event from another tab
      for (const fn of listeners.get('storage') ?? []) {
        fn({ key: SESSION_SYNC_STORAGE_KEY, newValue: JSON.stringify({ senderId: 'other', eventId: 'logout' }) })
      }
      assert.equal(notifications, 2)

      unsubscribe()
      assert.equal(listeners.get(SESSION_CHANGE_EVENT)?.size ?? 0, 0)
    } finally {
      ;(globalThis as Record<string, unknown>).window = originalWindow
      ;(globalThis as Record<string, unknown>).BroadcastChannel = originalBroadcastChannel
    }
  })

  it('uses "Active Sessions" copy without HttpOnly jargon in AccountProfileClient and aligns README/.env.example', () => {
    const profileSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountProfileClient.tsx'),
      'utf8'
    )
    assert.match(profileSrc, /Active Sessions/)
    assert.equal(/Active\s+\{[\s\S]{0,60}Device/i.test(profileSrc), false)
    assert.equal(/HttpOnly/i.test(profileSrc), false)
    assert.equal(profileSrc.includes('backdrop-blur'), false)

    const readme = readFileSync(path.join(WEB_ROOT, 'README.md'), 'utf8')
    assert.match(readme, /\/account\/api\/auth\/google\/challenge/)
    assert.match(readme, /STOREFRONT_COOKIE_SECRET/)
    assert.match(readme, /GOOGLE_OAUTH_CLIENT_ID/)
    assert.equal(readme.includes('Zero-Cookie Auth'), false)

    const envExample = readFileSync(path.join(WEB_ROOT, '.env.example'), 'utf8')
    assert.match(envExample, /^GOOGLE_OAUTH_CLIENT_ID=/m)
    assert.match(envExample, /^STOREFRONT_COOKIE_SECRET=/m)
  })
})

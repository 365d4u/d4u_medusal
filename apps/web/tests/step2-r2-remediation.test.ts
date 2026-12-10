import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  ACCESS_COOKIE_NAME,
  DEVICE_ID_COOKIE_NAME,
  handleAccountSession,
  REFRESH_COOKIE_NAME,
} from '../src/lib/bff-auth.ts'
import {
  buildCookieTimestamps,
  CART_COOKIE_MAX_AGE_SECONDS,
  CART_COOKIE_NAME,
  CHECKOUT_COOKIE_MAX_AGE_SECONDS,
  CHECKOUT_COOKIE_NAME,
  handleCartDelete,
  handleCartGet,
  handleCheckoutAddress,
  handleCheckoutPaymentMethodsGet,
  handleCheckoutPaymentPost,
  handleCheckoutPreparePost,
  handleCheckoutStatusGet,
  projectStorefrontCart,
  readSignedCartCookie,
  readSignedCheckoutCookie,
  RECEIPT_COOKIE_NAME,
  signStorefrontCookieValue,
  storefrontCartRevisionPayload,
  type CartCookiePayload,
  type CheckoutCookiePayload,
} from '../src/lib/cart-checkout-bff.ts'
import {
  addCartItem,
  bindCartToAccount,
  createDirectCartSetter,
  isValidCheckoutReturnRef,
  reconcileCommittedCartMutation,
} from '../src/lib/cart-api.ts'
import {
  fetchProductDetailByHandle,
  resetCatalogContextCacheForTests,
} from '../src/lib/catalog-api.ts'
import {
  installOceanMessageGuard,
  OCEAN_PROD_ORIGIN,
  OCEAN_SANDBOX_ORIGIN,
  type MessageTargetLike,
} from '../src/lib/ocean-message-guard.ts'
import { isAllowedR2UploadUrl } from '../src/lib/shop-feedback-bff.ts'
import { StoreApiError } from '../src/lib/store-api.ts'
import { projectProductCard } from '../src/lib/storefront-api.ts'
import { validateClientR2UploadUrl } from '../src/components/reviews/MediaUploadHelper.ts'
import { storefrontCartRevisionPayload as contractsRevisionPayload } from '../../../packages/contracts/src/storefront.ts'

const TEST_SECRET = 'r2-remediation-storefront-cookie-secret-0123456789abcdef'
const TEST_ENV: Record<string, string | undefined> = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://shop.365d4u.com',
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_r2',
  STOREFRONT_COOKIE_SECRET: TEST_SECRET,
}
const NOW_MS = Date.UTC(2026, 11, 11, 6, 0, 0)
const ALL_SIX_COOKIES = [
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  DEVICE_ID_COOKIE_NAME,
  CART_COOKIE_NAME,
  CHECKOUT_COOKIE_NAME,
  RECEIPT_COOKIE_NAME,
] as const

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeSignedCookie(name: string, payload: Record<string, unknown>): string {
  return `${name}=${encodeURIComponent(signStorefrontCookieValue(name, payload, TEST_SECRET))}`
}

function getSetCookies(res: Response): string[] {
  const h = res.headers as Headers & { getSetCookie?: () => string[] }
  if (typeof h.getSetCookie === 'function') return h.getSetCookie()
  const single = res.headers.get('set-cookie')
  return single ? [single] : []
}

function extractCookiePair(setCookies: string[], name: string): string | null {
  const match = setCookies.find((c) => c.startsWith(`${name}=`))
  return match ? match.split(';')[0] ?? null : null
}

function assertClearedAllSixCookies(setCookies: string[]) {
  for (const name of ALL_SIX_COOKIES) {
    const header = setCookies.find((c) => c.startsWith(`${name}=`))
    assert.ok(header, `expected Set-Cookie clearing ${name}`)
    assert.match(header, /Max-Age=0/i, `expected Max-Age=0 for ${name}`)
  }
}

function makeCartCookieHeader(cartId = 'cart_r2_01', attemptEpoch = 0): string {
  const payload: CartCookiePayload = {
    cart_id: cartId,
    attempt_epoch: attemptEpoch,
    updated_at: new Date(NOW_MS).toISOString(),
    ...buildCookieTimestamps(CART_COOKIE_MAX_AGE_SECONDS, NOW_MS),
  }
  return makeSignedCookie(CART_COOKIE_NAME, payload as unknown as Record<string, unknown>)
}

function checkoutRequest(route: string, cookie: string, revision: string, provider = 'pp_paypal_paypal') {
  return new Request(`https://shop.365d4u.com/account/api/checkout/${route}`, {
    method: 'POST',
    headers: { Origin: 'https://shop.365d4u.com', 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ cart_revision: revision, provider_id: provider }),
  })
}

function preparedCookie(response: Response) {
  const pair = extractCookiePair(getSetCookies(response), CHECKOUT_COOKIE_NAME)
  assert.ok(pair)
  const req = new Request('https://shop.365d4u.com', { headers: { Cookie: pair } })
  const payload = readSignedCheckoutCookie(req, TEST_SECRET, NOW_MS).payload
  assert.ok(payload)
  return { pair, payload }
}

describe('Step 2 Round-2 Remediation Regression Suite', () => {
  it('P1-A: converges concurrent prepare, rejects active attempt overwrite, blocks unprepared payment, and bumps epoch on safe_to_retry', async () => {
    const cartCookie = makeCartCookieHeader('cart_r2_p1a', 0)
    const rev = 'a'.repeat(64)
    const makePrepareReq = () =>
      new Request('https://shop.365d4u.com/account/api/checkout/prepare', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: cartCookie,
        },
        body: JSON.stringify({ cart_revision: rev, provider_id: 'pp_paypal_paypal' }),
      })

    // 1) Overlapping simultaneous first prepare converges to identical (capability_token, idempotency_key)
    const [prepA, prepB] = await Promise.all([
      handleCheckoutPreparePost(makePrepareReq(), { env: TEST_ENV, nowMs: () => NOW_MS }),
      handleCheckoutPreparePost(makePrepareReq(), { env: TEST_ENV, nowMs: () => NOW_MS }),
    ])
    assert.equal(prepA.status, 200)
    assert.equal(prepB.status, 200)
    const chkPairA = extractCookiePair(getSetCookies(prepA), CHECKOUT_COOKIE_NAME)
    const chkPairB = extractCookiePair(getSetCookies(prepB), CHECKOUT_COOKIE_NAME)
    assert.ok(chkPairA && chkPairB)
    const parsedA = readSignedCheckoutCookie(
      new Request('https://shop.365d4u.com/', { headers: { Cookie: chkPairA } }),
      TEST_SECRET,
      NOW_MS
    ).payload
    const parsedB = readSignedCheckoutCookie(
      new Request('https://shop.365d4u.com/', { headers: { Cookie: chkPairB } }),
      TEST_SECRET,
      NOW_MS
    ).payload
    assert.ok(parsedA && parsedB)
    assert.equal(parsedA.capability_token, parsedB.capability_token)
    assert.equal(parsedA.idempotency_key, parsedB.idempotency_key)

    // 2) prepare over active attempt_ref with changed cart_revision/provider_id returns 409 preserving cookie
    const activeChkPayload: CheckoutCookiePayload = {
      cart_id: 'cart_r2_p1a',
      cart_revision: rev,
      provider_id: 'pp_paypal_paypal',
      idempotency_key: parsedA.idempotency_key,
      capability_token: parsedA.capability_token,
      attempt_ref: 'chk_active_0001',
      updated_at: new Date(NOW_MS).toISOString(),
      ...buildCookieTimestamps(CHECKOUT_COOKIE_MAX_AGE_SECONDS, NOW_MS),
    }
    const activeChkCookie = makeSignedCookie(
      CHECKOUT_COOKIE_NAME,
      activeChkPayload as unknown as Record<string, unknown>
    )
    const conflictRes = await handleCheckoutPreparePost(
      new Request('https://shop.365d4u.com/account/api/checkout/prepare', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `${cartCookie}; ${activeChkCookie}`,
        },
        body: JSON.stringify({
          cart_revision: 'b'.repeat(64),
          provider_id: 'pp_oceanpayment_oceanpayment',
        }),
      }),
      {
        env: TEST_ENV,
        nowMs: () => NOW_MS,
        fetchImpl: async () =>
          jsonResp({
            attempt_ref: 'chk_active_0001',
            cart_id: 'cart_r2_p1a',
            cart_revision: rev,
            provider_id: 'pp_paypal_paypal',
            state: 'awaiting_provider',
            amount: '99.00',
            currency_code: 'USD',
            safe_to_retry: false,
            expires_at: new Date(NOW_MS + 600_000).toISOString(),
          }),
      }
    )
    assert.equal(conflictRes.status, 409)
    assert.equal((await conflictRes.json()).code, 'CHECKOUT_ALREADY_IN_PROGRESS')
    assert.equal(getSetCookies(conflictRes).length, 0)

    // 3) payment without d4u_web_chk_v1 returns 409 CHECKOUT_NOT_PREPARED with 0 upstream calls
    let upstreamCalls = 0
    const unpreparedRes = await handleCheckoutPaymentPost(
      new Request('https://shop.365d4u.com/account/api/checkout/payment', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: cartCookie,
        },
        body: JSON.stringify({ cart_revision: rev, provider_id: 'pp_paypal_paypal' }),
      }),
      {
        env: TEST_ENV,
        nowMs: () => NOW_MS,
        fetchImpl: async () => {
          upstreamCalls += 1
          return jsonResp({}, 500)
        },
      }
    )
    assert.equal(unpreparedRes.status, 409)
    assert.equal((await unpreparedRes.json()).code, 'CHECKOUT_NOT_PREPARED')
    assert.equal(upstreamCalls, 0)

    // 4) safe_to_retry: true clears d4u_web_chk_v1 and increments attempt_epoch on d4u_web_cart_v1
    const retryableRes = await handleCheckoutPaymentPost(
      new Request('https://shop.365d4u.com/account/api/checkout/payment', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `${cartCookie}; ${chkPairA}`,
        },
        body: JSON.stringify({ cart_revision: rev, provider_id: 'pp_paypal_paypal' }),
      }),
      {
        env: TEST_ENV,
        nowMs: () => NOW_MS,
        fetchImpl: async () =>
          jsonResp({
            attempt_ref: 'chk_declined_0001',
            cart_id: 'cart_r2_p1a',
            cart_revision: rev,
            provider_id: 'pp_paypal_paypal',
            state: 'declined',
            amount: '99.00',
            currency_code: 'USD',
            safe_to_retry: true,
            expires_at: new Date(NOW_MS + 600_000).toISOString(),
          }),
      }
    )
    assert.equal(retryableRes.status, 200)
    const retrySetCookies = getSetCookies(retryableRes)
    const clearedChk = retrySetCookies.find((c) => c.startsWith(`${CHECKOUT_COOKIE_NAME}=`))
    assert.ok(clearedChk && /Max-Age=0/i.test(clearedChk))
    const rotatedCartPair = extractCookiePair(retrySetCookies, CART_COOKIE_NAME)
    assert.ok(rotatedCartPair)
    const rotatedCart = readSignedCartCookie(
      new Request('https://shop.365d4u.com/', { headers: { Cookie: rotatedCartPair } }),
      TEST_SECRET,
      NOW_MS
    ).payload
    assert.equal(rotatedCart?.attempt_epoch, 1)
  })

  it('preserves a bound reference until a 200 view of that attempt explicitly allows retry', async () => {
    const revision = 'a'.repeat(64)
    const cartId = 'cart_bound'
    const cart = makeCartCookieHeader(cartId)
    const runtime = { env: TEST_ENV, nowMs: () => NOW_MS }
    const first = preparedCookie(await handleCheckoutPreparePost(checkoutRequest('prepare', cart, revision), runtime))
    const ref = 'chk_1'
    const cookie = makeSignedCookie(CHECKOUT_COOKIE_NAME, { ...first.payload, attempt_ref: ref })
    const view = { cart_id: cartId, provider_id: first.payload.provider_id, cart_revision: revision,
      amount: '10.00', currency_code: 'usd', expires_at: new Date(NOW_MS).toISOString(),
      state: 'cancelled', safe_to_retry: true, attempt_ref: ref }
    const retryable = jsonResp(view)
    for (const lookup of [
      new Response(null, { status: 404 }), new Response('invalid', { status: 404 }),
      jsonResp({ code: 'ATTEMPT_NOT_FOUND' }, 404), jsonResp(view, 503), jsonResp(view, 201),
      jsonResp({ safe_to_retry: true }), jsonResp({ ...view, safe_to_retry: false }),
      jsonResp({ ...view, attempt_ref: 'chk_other' }), retryable,
    ]) {
      const calls: string[] = []
      const result = await handleCheckoutPreparePost(
        checkoutRequest('prepare', cart + '; ' + cookie, 'b'.repeat(64), 'pp_oceanpayment_oceanpayment'),
        { ...runtime, fetchImpl: async (url, init) => {
          calls.push(`${init?.method} ${new URL(url.toString()).pathname}`)
          return lookup
        } }
      )
      assert.deepEqual(calls, ['GET /store/checkout/attempts/' + ref])
      if (lookup === retryable) {
        assert.equal(result.status, 200)
        const next = preparedCookie(result)
        assert.equal(next.payload.attempt_epoch, 1)
        assert.notEqual(next.payload.capability_token, first.payload.capability_token)
      } else {
        assert.equal(result.status, 409)
        assert.equal((await result.json()).code, 'CHECKOUT_ALREADY_IN_PROGRESS')
        assert.deepEqual(getSetCookies(result), [])
      }
    }
  })

  it('replays the original lost payment with the same credentials and binds its authoritative result', async () => {
    const cartId = 'cart_recover'
    const cart = makeCartCookieHeader(cartId)
    const r1 = '1'.repeat(64)
    const r2 = '2'.repeat(64)
    const runtime = { env: TEST_ENV, nowMs: () => NOW_MS }
    const first = preparedCookie(await handleCheckoutPreparePost(checkoutRequest('prepare', cart, r1), runtime))
    const original = { cart_revision: r1, provider_id: first.payload.provider_id, idempotency_key: first.payload.idempotency_key }
    let committed = false
    const calls: { revision: string; key: string | null; token: string | null; provider: string }[] = []
    const upstreamView = { attempt_ref: 'chk_1', cart_id: cartId, cart_revision: r1,
      provider_id: original.provider_id, state: 'verifying', safe_to_retry: false, amount: '15.00',
      currency_code: 'usd', expires_at: new Date(NOW_MS + 600_000).toISOString() }
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      const headers = new Headers(init?.headers)
      const key = headers.get('idempotency-key')
      calls.push({ revision: body.cart_revision, key, token: headers.get('x-d4u-checkout-capability'), provider: body.provider_id })
      if (!committed) {
        committed = true
        throw new Error('connection lost after commit')
      }
      if (key !== original.idempotency_key) return jsonResp({ code: 'CHECKOUT_ALREADY_IN_PROGRESS' }, 409)
      return jsonResp(upstreamView, 201)
    }
    const lost = await handleCheckoutPaymentPost(checkoutRequest('payment', cart + '; ' + first.pair, r1), { ...runtime, fetchImpl })
    assert.equal(lost.status, 503)
    assert.deepEqual(getSetCookies(lost), [])
    const second = preparedCookie(await handleCheckoutPreparePost(checkoutRequest('prepare', cart + '; ' + first.pair, r2), runtime))
    assert.deepEqual(second.payload.prior_bindings, [original])
    assert.equal(second.payload.attempt_epoch, first.payload.attempt_epoch)
    assert.notEqual(second.payload.idempotency_key, original.idempotency_key)
    const pay = () => checkoutRequest('payment', cart + '; ' + second.pair, r2)
    const result = await handleCheckoutPaymentPost(pay(), { ...runtime, fetchImpl })
    assert.equal(result.status, 200)
    assert.deepEqual(await result.json(), upstreamView)
    assert.deepEqual(calls.map(c => [c.revision, c.key]), [
      [r1, original.idempotency_key], [r2, second.payload.idempotency_key], [r1, original.idempotency_key],
    ])
    assert.ok(calls.every(c => c.token === first.payload.capability_token && c.provider === original.provider_id))
    const bound = preparedCookie(result)
    assert.deepEqual([bound.payload.attempt_ref, bound.payload.idempotency_key, bound.payload.cart_revision,
      bound.payload.provider_id, bound.payload.capability_token], ['chk_1', original.idempotency_key, r1,
      original.provider_id, first.payload.capability_token])
    assert.ok(isValidCheckoutReturnRef(bound.payload.attempt_ref))
    const status = await handleCheckoutStatusGet(new Request('https://shop.365d4u.com/account/api/checkout/status?ref=chk_1',
      { headers: { Cookie: bound.pair } }), { ...runtime, fetchImpl: async (url, init) => {
        assert.equal(new URL(String(url)).pathname, '/store/checkout/attempts/chk_1')
        assert.equal(new Headers(init?.headers).get('x-d4u-checkout-capability'), first.payload.capability_token)
        return jsonResp(upstreamView)
      } })
    assert.equal(status.status, 200)

    upstreamView.safe_to_retry = true
    upstreamView.state = 'declined'
    const retry = await handleCheckoutPaymentPost(pay(), { ...runtime, fetchImpl })
    assert.equal(retry.status, 200)
    assert.equal((await retry.json()).safe_to_retry, true)
    assert.ok(getSetCookies(retry).some(c => c.startsWith(CHECKOUT_COOKIE_NAME + '=;') && c.includes('Max-Age=0')))
    const rotated = extractCookiePair(getSetCookies(retry), CART_COOKIE_NAME)
    assert.equal(readSignedCartCookie(new Request('https://shop.365d4u.com', {
      headers: { Cookie: rotated! } }), TEST_SECRET, NOW_MS).payload?.attempt_epoch, 1)

    const unresolved = await handleCheckoutPaymentPost(pay(), { ...runtime, fetchImpl: async (_url, init) =>
      jsonResp({ code: JSON.parse(String(init?.body)).cart_revision === r1 ? 'CART_CHANGED' : 'CHECKOUT_ALREADY_IN_PROGRESS' }, 409) })
    assert.equal(unresolved.status, 409)
    assert.equal((await unresolved.json()).code, 'CHECKOUT_ALREADY_IN_PROGRESS')
    assert.deepEqual(getSetCookies(unresolved), [])
  })

  it('retains the five most recent distinct prior bindings in this cart epoch', async () => {
    const cart = makeCartCookieHeader('cart_history', 2)
    const runtime = { env: TEST_ENV, nowMs: () => NOW_MS }
    let cookie = ''
    const prepare = async (digit: string, cartPair = cart) => preparedCookie(await handleCheckoutPreparePost(
      checkoutRequest('prepare', [cartPair, cookie].filter(Boolean).join('; '), digit.repeat(64)), runtime))
    for (const revision of '123243567') cookie = (await prepare(revision)).pair
    const next = await prepare('8')
    assert.deepEqual(next.payload.prior_bindings?.map(b => b.cart_revision[0]), ['7', '6', '5', '3', '4'])
    cookie = next.pair
    const newEpoch = await prepare('9', makeCartCookieHeader('cart_history', 3))
    assert.equal(newEpoch.payload.prior_bindings, undefined)
    assert.notEqual(newEpoch.payload.capability_token, next.payload.capability_token)
  })

  it('tries a more recent prior provider before recovering the original legacy key', async () => {
    const runtime = { env: TEST_ENV, nowMs: () => NOW_MS }
    const cartId = 'cart_legacy'
    const cart = makeCartCookieHeader(cartId)
    const r1 = 'a'.repeat(64)
    const r2 = 'b'.repeat(64)
    const first = preparedCookie(await handleCheckoutPreparePost(checkoutRequest('prepare', cart, r1), runtime))
    const { attempt_epoch: _oldFormat, ...old } = first.payload
    old.idempotency_key = 'chk_idem_legacy_unique_key'
    const legacy = makeSignedCookie(CHECKOUT_COOKIE_NAME, old)
    const ocean = 'pp_oceanpayment_oceanpayment'
    const other = preparedCookie(await handleCheckoutPreparePost(checkoutRequest('prepare', cart + '; ' + legacy, r1, ocean), runtime))
    const back = preparedCookie(await handleCheckoutPreparePost(checkoutRequest('prepare', cart + '; ' + other.pair, r1), runtime))
    assert.equal(back.payload.idempotency_key, old.idempotency_key)
    const next = preparedCookie(await handleCheckoutPreparePost(checkoutRequest('prepare', cart + '; ' + other.pair, r2), runtime))
    const requests: (string | null)[] = []
    const response = await handleCheckoutPaymentPost(checkoutRequest('payment', cart + '; ' + next.pair, r2), {
      ...runtime, fetchImpl: async (_url, init) => {
        const key = new Headers(init?.headers).get('idempotency-key')
        requests.push(key)
        if (key !== old.idempotency_key) return jsonResp({ code: 'CHECKOUT_ALREADY_IN_PROGRESS' }, 409)
        return jsonResp({ cart_id: cartId, cart_revision: r1, provider_id: old.provider_id, attempt_ref: 'chk_1',
          state: 'verifying', safe_to_retry: false, amount: '10.00', currency_code: 'usd',
          expires_at: new Date(NOW_MS).toISOString() })
      },
    })
    assert.deepEqual(requests, [next.payload.idempotency_key, other.payload.idempotency_key, old.idempotency_key])
    assert.equal(response.status, 200)
    assert.equal(preparedCookie(response).payload.provider_id, old.provider_id)
  })

  it('P1-C: aborts checkout address on shipping-options 401 SESSION_REVOKED and reports revoked on account session clearing all 6 cookies', async () => {
    resetCatalogContextCacheForTests()
    const cartCookie = makeCartCookieHeader('cart_r2_p1c', 0)
    const authCookies = `${ACCESS_COOKIE_NAME}=at_revoked; ${DEVICE_ID_COOKIE_NAME}=dev_0123456789abcdef`
    let refreshCalls = 0
    let sawAddressUpdate = false
    let sawShippingSubrequest = false
    const addrRes = await handleCheckoutAddress(
      new Request('https://shop.365d4u.com/account/api/checkout/address', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `${cartCookie}; ${authCookies}; ${REFRESH_COOKIE_NAME}=rt_revoked`,
        },
        body: JSON.stringify({
          email: 'shopper@example.com',
          shipping_address: {
            first_name: 'Ada',
            last_name: 'Lovelace',
            address_1: '100 Main St',
            city: 'Austin',
            province: 'TX',
            postal_code: '78701',
            country_code: 'us',
            phone: '+15125550100',
          },
          same_as_shipping: true,
        }),
      }),
      {
        env: TEST_ENV,
        nowMs: () => NOW_MS,
        fetchImpl: async (input) => {
          const url = String(input)
          if (url.includes('/store/catalog/context')) {
            return jsonResp({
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
          if (url.includes('/store/account/refresh')) {
            refreshCalls++
            return jsonResp({ code: 'STORE_UNAVAILABLE' }, 503)
          }
          if (url.includes('/store/shipping-options')) {
            sawShippingSubrequest = true
            return jsonResp({ code: 'SESSION_REVOKED', message: 'Revoked' }, 401)
          }
          sawAddressUpdate = new URL(url).pathname === '/store/carts/cart_r2_p1c'
          return jsonResp({ cart: { id: 'cart_r2_p1c', email: 'shopper@example.com',
            shipping_address: { address_1: '100 Main St' } } }, 200)
        },
      }
    )
    assert.equal(sawAddressUpdate, true)
    assert.equal(sawShippingSubrequest, true)
    assert.equal(refreshCalls, 0)
    assert.equal(addrRes.status, 401)
    const addrBody = await addrRes.json()
    assert.equal(addrBody.code, 'SESSION_REVOKED')
    assert.equal(addrBody.revoked, true)
    assert.doesNotMatch(JSON.stringify(addrBody), /shopper@example|100 Main St|shipping_address/)
    assert.equal('cart' in addrBody, false)
    assert.equal('shipping_options' in addrBody, false)
    assertClearedAllSixCookies(getSetCookies(addrRes))

    // handleAccountSession on explicit revocation returns revoked: true, code: 'SESSION_REVOKED' and clears 6 cookies
    const sessionRes = await handleAccountSession(
      new Request('https://shop.365d4u.com/account/api/session', {
        method: 'GET',
        headers: { Cookie: authCookies },
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          jsonResp({ code: 'SESSION_REVOKED', message: 'Revoked' }, 401),
      }
    )
    assert.equal(sessionRes.status, 200)
    const sessionBody = await sessionRes.json()
    assert.deepEqual(sessionBody, {
      authenticated: false,
      customer: null,
      revoked: true,
      code: 'SESSION_REVOKED',
    })
    assertClearedAllSixCookies(getSetCookies(sessionRes))
  })

  it('discards a delayed account bind after the bag is cleared or its provider unmounts', async () => {
    const writes: unknown[] = []
    let epoch = 0
    let mounted = true
    const setCartDirect = createDirectCartSetter(() => epoch, () => mounted, cart => writes.push(cart))
    const oldEpoch = epoch
    let resolve!: (response: Response) => void
    const delayed = bindCartToAccount(() => new Promise<Response>(done => { resolve = done }))
      .then(({ cart }) => setCartDirect(cart, oldEpoch))
    epoch++
    setCartDirect(null)
    resolve(jsonResp({ bound: true, cart: { id: 'old-customer-cart' } }))
    await delayed
    assert.deepEqual(writes, [null])
    mounted = false
    setCartDirect(null, epoch)
    setCartDirect(null)
    assert.deepEqual(writes, [null])
  })

  it('P2-F: card projection with requires_quote: false and from_price: null does NOT become requiresQuote: true', () => {
    const card = projectProductCard({
      id: 'prod_r2_p2f',
      handle: 'temporarily-unpriced-ring',
      title: 'Temporarily Unpriced Ring',
      thumbnail: 'https://img.365d4u.com/ring.jpg',
      from_price: null,
      requires_quote: false,
      in_stock: false,
      currency_code: 'USD',
    })
    assert.ok(card)
    assert.equal(card.requiresQuote, false)
    assert.equal(card.price, null)
  })

  it('P2-G: incomplete GET /store/catalog/products/:handle 200 payload returns { kind: "error" }', async () => {
    const res = await fetchProductDetailByHandle('broken-product', {
      env: TEST_ENV,
      fetchImpl: async () =>
        jsonResp({
          product: {
            id: 'prod_broken',
            handle: 'broken-product',
            title: 'Broken Product',
            requires_quote: false,
            from_price: '129.00',
            currency_code: 'USD',
            variants: [], // priced non-quote product with missing variants
          },
        }),
    })
    assert.equal(res.kind, 'error')
    if (res.kind === 'error') {
      assert.equal(res.status, 502)
    }
  })

  it('requires a nullable canonical from_price and preserves free and paid variants', async () => {
    const product = { id: 'prod_price', handle: 'ring', title: 'Ring', requires_quote: false, region_id: 'reg_us',
      sales_channel_id: 'sc_main', currency_code: 'usd', in_stock: false, variants: [] }
    const read = (detail: object) => fetchProductDetailByHandle('ring', { env: TEST_ENV, fetchImpl: async () =>
      jsonResp({ region: { id: 'reg_us', currency_code: 'usd' }, product: detail }) })
    assert.equal((await read({ ...product, from_price: null })).kind, 'match')
    const missing = await read(product)
    assert.ok(missing.kind === 'error' && missing.status === 502)
    const variant = { id: 'free', title: 'Free', price: '0.00', in_stock: true }
    const paid = { ...variant, id: 'paid', title: 'Paid', price: '15.00' }
    for (const zero of ['0', '0.00', 0]) {
      const result = await read({ ...product, in_stock: true, from_price: zero, variants: [paid, { ...variant, price: zero }] })
      assert.equal(result.kind, 'match')
      assert.deepEqual(result.product.variants.map(v => [v.id, v.price]), [['free', '0.00'], ['paid', '15.00']])
    }
    for (const invalid of ['-1.00', 'NaN', '$1', '1,2']) {
      assert.equal((await read({ ...product, from_price: invalid, variants: [paid] })).kind, 'error')
      assert.equal((await read({ ...product, from_price: '15.00', variants: [{ ...variant, price: invalid }] })).kind, 'error')
    }
  })

  it('P2-H: CheckoutPageClient binds cart even when cart.customer_id is populated and retries after transient errors', () => {
    const src = readFileSync(
      path.resolve(process.cwd(), 'src/components/checkout/CheckoutPageClient.tsx'),
      'utf8'
    )
    const bindIdx = src.indexOf('await bindCartToAccount()')
    assert.ok(bindIdx > 0)
    const effectWindow = src.slice(src.lastIndexOf('useEffect(() =>', bindIdx), src.indexOf('// Populate address form', bindIdx))
    assert.doesNotMatch(effectWindow, /cart\.customer_id/)
    assert.match(effectWindow, /autoBindInFlightCartIdRef/)
    assert.match(effectWindow, /autoBoundCartIdRef\.current = targetCartId/)
    assert.match(effectWindow, /Transient 5xx \/ network error/)
  })

  it('P2-I: cross-package cart_revision matches packages/contracts with null shipping_option_id and nullable IDs', () => {
    const rawCart = {
      id: null,
      region_id: null,
      sales_channel_id: null,
      customer_id: null,
      email: undefined,
      currency_code: 'usd',
      total: 120.5,
      shipping_address: { first_name: 'Ada', country_code: 'us' },
      billing_address: null,
      items: [{ id: null, variant_id: null, quantity: 2, unit_price: '60.25' }],
      promotions: [{ code: 'VIP10' }],
      shipping_methods: [{ shipping_option_id: null, amount: 0 }],
    }
    const localPayload = storefrontCartRevisionPayload(rawCart)
    const contractPayload = contractsRevisionPayload(
      rawCart as unknown as Parameters<typeof contractsRevisionPayload>[0]
    )
    assert.equal(localPayload, contractPayload)

    const projected = projectStorefrontCart({ ...rawCart, id: 'cart_null_ship' })
    const expectedHash = createHash('sha256')
      .update(
        contractsRevisionPayload({
          ...rawCart,
          id: 'cart_null_ship',
        } as unknown as Parameters<typeof contractsRevisionPayload>[0])
      )
      .digest('hex')
    assert.equal(projected.cart_revision, expectedHash)
  })

  it('pins production uploads to one origin and bucket path in both the BFF and browser', () => {
    const origin = 'https://acct123.r2.cloudflarestorage.com'
    const prefix = '/d4u-media/c365/medusa/pending-video/'
    const valid = origin + prefix + 'review-abc.mp4?X-Amz-Signature=abc'
    const foreign = [
      valid.replace('acct123.', 'foreign.'), valid.replace('d4u-media', 'other-bucket'),
      valid.replace('c365/medusa/pending-video', 'review-video-staging'),
      valid.replace('/pending-video/', '/staging/'), valid.replace('review-abc', 'sub/review-abc'),
      valid.replace('/d4u-media', '/other-bucket/d4u-media'),
    ]
    const env: Record<string, string | undefined> = process.env
    const keys = ['NODE_ENV', 'NEXT_PUBLIC_R2_UPLOAD_ORIGIN', 'NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX']
    const saved = keys.map(key => env[key])
    try {
      env.NODE_ENV = 'production'
      for (const [pinOrigin, pinPrefix] of [[origin, prefix], [origin, ''], ['', prefix], ['', '']]) {
        env.NEXT_PUBLIC_R2_UPLOAD_ORIGIN = pinOrigin
        env.NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX = pinPrefix
        const server = { NODE_ENV: 'production', R2_UPLOAD_ORIGIN: pinOrigin, R2_UPLOAD_PATH_PREFIX: pinPrefix }
        const expected = pinOrigin && pinPrefix ? valid : null
        assert.equal(isAllowedR2UploadUrl(valid, server), expected)
        assert.equal(validateClientR2UploadUrl(valid), expected)
        for (const url of foreign) {
          assert.equal(isAllowedR2UploadUrl(url, server), null)
          assert.equal(validateClientR2UploadUrl(url), null)
        }
      }
      assert.equal(validateClientR2UploadUrl(valid, origin, prefix), null)
      for (const badPrefix of ['/c365/medusa/', '/d4u-media/staging/', '/d4u-media/../pending-video/']) {
        assert.equal(isAllowedR2UploadUrl(origin + badPrefix + 'clip.mp4',
          { NODE_ENV: 'production', R2_UPLOAD_ORIGIN: origin, R2_UPLOAD_PATH_PREFIX: badPrefix }), null)
      }
      env.NODE_ENV = 'test'
      assert.equal(validateClientR2UploadUrl(valid), valid)
      assert.equal(isAllowedR2UploadUrl(valid, { NODE_ENV: 'development' }), valid)
      for (const path of ['/review-video-staging/clip.mp4', '/d4u-media/staging/clip.mp4']) {
        assert.equal(validateClientR2UploadUrl(origin + path), null)
        assert.equal(isAllowedR2UploadUrl(origin + path, { NODE_ENV: 'development' }), null)
      }
    } finally {
      keys.forEach((key, i) => {
        if (saved[i] === undefined) delete env[key]
        else env[key] = saved[i]
      })
    }
  })

  it('P2-K: ocean-message-guard blocks unmounted, foreign-iframe, and wrong-env postMessage while allowing active iframe', () => {
    let captureListener: ((e: MessageEvent) => void) | null = null
    const fakeWindow: MessageTargetLike = {
      addEventListener: (_type, listener, opts) => {
        assert.equal(opts, true)
        captureListener = listener
      },
      removeEventListener: () => {
        captureListener = null
      },
    }
    const guard = installOceanMessageGuard(fakeWindow)
    assert.ok(captureListener)

    const dispatch = (origin: string, source: unknown): boolean => {
      let stopped = false
      const evt = {
        origin,
        source,
        stopImmediatePropagation: () => {
          stopped = true
        },
      } as unknown as MessageEvent
      captureListener!(evt)
      return stopped
    }

    const activeWin = { id: 'iframe-active' } as unknown as MessageEventSource
    const foreignWin = { id: 'iframe-foreign' } as unknown as MessageEventSource

    guard.activate({
      mountToken: 'm1',
      attemptRef: 'att_1',
      sandbox: true,
      method: 'Credit Card',
      getActiveIframeWindow: () => activeWin,
    })
    assert.equal(dispatch(OCEAN_SANDBOX_ORIGIN, activeWin), false)
    assert.equal(dispatch(OCEAN_SANDBOX_ORIGIN, foreignWin), true)
    assert.equal(dispatch(OCEAN_PROD_ORIGIN, activeWin), true)

    guard.deactivate('m1')
    assert.equal(dispatch(OCEAN_SANDBOX_ORIGIN, activeWin), true)
    guard.destroy()
  })

  it('P2-L: cart-api.ts error decoder preserves cart_mutated: true and reconciles committed mutations', async () => {
    let caught: unknown = null
    try {
      await addCartItem({ variant_id: 'var_1', quantity: 1 }, async () =>
        jsonResp(
          {
            code: 'UPSTREAM_ERROR',
            message: 'Cart saved but refresh failed',
            cart_mutated: true,
          },
          502
        )
      )
    } catch (err) {
      caught = err
    }
    assert.ok(caught instanceof StoreApiError)
    assert.equal(caught.cartMutated, true)

    const reconciled = await reconcileCommittedCartMutation('add', async () => null)
    assert.equal(reconciled.reconciled, false)
    assert.match(reconciled.notice, /added to your bag/i)
  })

  it('P2-M: missing STOREFRONT_COOKIE_SECRET in production returns 503 COOKIE_SECRET_UNAVAILABLE uniformly on cookie-less endpoints', async () => {
    const prodNoSecretEnv: Record<string, string | undefined> = {
      ...TEST_ENV,
      STOREFRONT_COOKIE_SECRET: undefined,
    }
    const responses = await Promise.all([
      handleCartGet(new Request('https://shop.365d4u.com/account/api/cart', { method: 'GET' }), {
        env: prodNoSecretEnv,
      }),
      handleCartDelete(
        new Request('https://shop.365d4u.com/account/api/cart', {
          method: 'DELETE',
          headers: { Origin: 'https://shop.365d4u.com' },
        }),
        { env: prodNoSecretEnv }
      ),
      handleCheckoutPaymentMethodsGet(
        new Request('https://shop.365d4u.com/account/api/checkout/payment-methods', {
          method: 'GET',
        }),
        { env: prodNoSecretEnv }
      ),
    ])

    for (const res of responses) {
      assert.equal(res.status, 503)
      const body = await res.json()
      assert.equal(body.code, 'COOKIE_SECRET_UNAVAILABLE')
    }
  })
})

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

  it('P1-C: aborts checkout address on shipping-options 401 SESSION_REVOKED and reports revoked on account session clearing all 6 cookies', async () => {
    resetCatalogContextCacheForTests()
    const cartCookie = makeCartCookieHeader('cart_r2_p1c', 0)
    const authCookies = `${ACCESS_COOKIE_NAME}=at_revoked; ${DEVICE_ID_COOKIE_NAME}=dev_0123456789abcdef`
    let sawShippingSubrequest = false
    const addrRes = await handleCheckoutAddress(
      new Request('https://shop.365d4u.com/account/api/checkout/address', {
        method: 'POST',
        headers: {
          Origin: 'https://shop.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `${cartCookie}; ${authCookies}`,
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
          if (url.includes('/store/shipping-options')) {
            sawShippingSubrequest = true
            return jsonResp({ code: 'SESSION_REVOKED', message: 'Revoked' }, 401)
          }
          return jsonResp({ cart: { id: 'cart_r2_p1c', email: 'shopper@example.com' } }, 200)
        },
      }
    )
    assert.equal(sawShippingSubrequest, true)
    assert.equal(addrRes.status, 401)
    const addrBody = await addrRes.json()
    assert.equal(addrBody.code, 'SESSION_REVOKED')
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

  it('P2-H: CheckoutPageClient binds cart even when cart.customer_id is populated and retries after transient errors', () => {
    const src = readFileSync(
      path.resolve(process.cwd(), 'src/components/checkout/CheckoutPageClient.tsx'),
      'utf8'
    )
    const bindIdx = src.indexOf('await bindCartToAccount()')
    assert.ok(bindIdx > 0)
    const effectWindow = src.slice(Math.max(0, bindIdx - 420), bindIdx + 750)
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

  it('P2-J: R2 direct upload allowlist rejects foreign buckets/prefixes and origin mismatches while accepting valid staging prefix', () => {
    const envWithOrigin = {
      R2_UPLOAD_ORIGIN: 'https://acct123.r2.cloudflarestorage.com',
      R2_BUCKET: 'd4u-media',
    }
    const validUrl =
      'https://acct123.r2.cloudflarestorage.com/d4u-media/c365/medusa/pending-video/review-abc123.mp4?X-Amz-Signature=deadbeef'
    const foreignOriginUrl =
      'https://attacker.r2.cloudflarestorage.com/d4u-media/c365/medusa/pending-video/review-abc123.mp4'
    const foreignBucketUrl =
      'https://acct123.r2.cloudflarestorage.com/foreign-bucket/c365/medusa/pending-video/review-abc123.mp4'
    const foreignPrefixUrl =
      'https://acct123.r2.cloudflarestorage.com/d4u-media/private-exports/review-abc123.mp4'

    assert.equal(isAllowedR2UploadUrl(validUrl, envWithOrigin), validUrl)
    assert.equal(isAllowedR2UploadUrl(foreignOriginUrl, envWithOrigin), null)
    assert.equal(isAllowedR2UploadUrl(foreignBucketUrl, envWithOrigin), null)
    assert.equal(isAllowedR2UploadUrl(foreignPrefixUrl, envWithOrigin), null)

    assert.equal(
      validateClientR2UploadUrl(validUrl, 'https://acct123.r2.cloudflarestorage.com'),
      validUrl
    )
    assert.equal(
      validateClientR2UploadUrl(foreignOriginUrl, 'https://acct123.r2.cloudflarestorage.com'),
      null
    )
    assert.equal(
      validateClientR2UploadUrl(foreignPrefixUrl, 'https://acct123.r2.cloudflarestorage.com'),
      null
    )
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

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSafeReturnPath,
  capturePaymentIntent,
  clearCustomerSession,
  clearPaymentAttempt,
  clearPaymentContext,
  createCardPaymentIntent,
  createOrderPaymentIntent,
  describeConflictReason,
  describeStoreError,
  getCustomerEmail,
  getCustomerToken,
  getOrCreatePaymentAttempt,
  isAllowedOceanEndpoint,
  resolveOceanCheckoutUrl,
  resolvePaymentContext,
  sanitizeBillingAddress,
  saveCustomerSession,
  savePaymentContext,
  StoreApiError,
  validateBillingAddress,
  type StorageLike,
} from '../src/lib/store-api.ts'
import nextConfig from '../next.config.ts'

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>()
  return {
    getItem(key) {
      return map.has(key) ? map.get(key)! : null
    },
    setItem(key, value) {
      map.set(key, value)
    },
    removeItem(key) {
      map.delete(key)
    },
  }
}

describe('return_path security & Oceanpayment endpoint allowlist', () => {
  it('builds a same-origin return path that never contains the private card token', () => {
    const secretToken = 'secret_card_token_abc123456789'
    const path = buildSafeReturnPath('card', 'ref_99887766', {
      cardToken: secretToken,
    })
    assert.equal(path, '/payment/return?target=card&ref=ref_99887766')
    assert.equal(path.includes(secretToken), false)
  })

  it('throws if a card token would ever appear in the generated return_path', () => {
    assert.throws(() =>
      buildSafeReturnPath('card', 'secret_tok', { cardToken: 'secret_tok' })
    )
  })

  it('strictly allowlists Oceanpayment hosted checkout endpoints', () => {
    assert.equal(isAllowedOceanEndpoint(resolveOceanCheckoutUrl(false)), true)
    assert.equal(isAllowedOceanEndpoint(resolveOceanCheckoutUrl(true)), true)
    assert.equal(
      isAllowedOceanEndpoint('http://secure.oceanpayment.com/gateway/service/pay'),
      false
    )
    assert.equal(
      isAllowedOceanEndpoint(
        'https://secure.oceanpayment.com.evil.test/gateway/service/pay'
      ),
      false
    )
  })
})

describe('sessionStorage payment context, customer JWT, and idempotency key lifecycle', () => {
  it('stores, resolves by intent_id/ref, and clears payment context cleanly', () => {
    const storage = createMemoryStorage()
    const ctx = {
      intent_id: 'pi_001',
      intent_no: 'd4u_ci_001',
      ref: 'ref_alpha',
      target: 'card' as const,
      card_token: 'tok_private_123456',
      card_no: 'CC_1001',
      amount_cents: 40000,
      currency_code: 'usd',
      payment_provider: 'paypal_ppcp' as const,
      created_at: '2026-12-09T12:00:00.000Z',
    }

    savePaymentContext(ctx, storage)
    assert.deepEqual(
      resolvePaymentContext({ intentId: 'pi_001' }, storage),
      ctx
    )
    assert.deepEqual(resolvePaymentContext({ ref: 'ref_alpha' }, storage), ctx)
    assert.equal(resolvePaymentContext({ intentId: 'pi_other' }, storage), null)

    clearPaymentContext(ctx, storage)
    assert.equal(resolvePaymentContext({ intentId: 'pi_001' }, storage), null)
    assert.equal(resolvePaymentContext({ ref: 'ref_alpha' }, storage), null)
  })

  it('handles corrupted sessionStorage entries gracefully without throwing', () => {
    const storage = createMemoryStorage()
    storage.setItem('d4u_pi_ctx:pi_bad', '{not-json')
    storage.setItem('d4u_pi_latest', 'null')
    assert.equal(resolvePaymentContext({ intentId: 'pi_bad' }, storage), null)
  })

  it('reuses stable idempotency keys for identical retries and rotates on changes', () => {
    const storage = createMemoryStorage()
    const first = getOrCreatePaymentAttempt('card:CC_1', 'fp_v1', storage)
    const retry = getOrCreatePaymentAttempt('card:CC_1', 'fp_v1', storage)
    assert.equal(retry.idempotencyKey, first.idempotencyKey)
    assert.equal(retry.returnRef, first.returnRef)

    const changed = getOrCreatePaymentAttempt('card:CC_1', 'fp_v2', storage)
    assert.notEqual(changed.idempotencyKey, first.idempotencyKey)
    assert.notEqual(changed.returnRef, first.returnRef)

    clearPaymentAttempt('card:CC_1', storage)
    const fresh = getOrCreatePaymentAttempt('card:CC_1', 'fp_v2', storage)
    assert.notEqual(fresh.idempotencyKey, changed.idempotencyKey)
  })

  it('stores and clears Bearer customer JWT without cookies', () => {
    const storage = createMemoryStorage()
    saveCustomerSession('jwt_abc.def.ghi', 'Client@Example.com', storage)
    assert.equal(getCustomerToken(storage), 'jwt_abc.def.ghi')
    assert.equal(getCustomerEmail(storage), 'client@example.com')

    clearCustomerSession(storage)
    assert.equal(getCustomerToken(storage), null)
    assert.equal(getCustomerEmail(storage), null)
  })
})

describe('Store API request contracts, billing sanitization, and error mapping', () => {
  it('sanitizes billing address to strictly match backend accepted keys', () => {
    const dirty = {
      first_name: ' Evelyn ',
      last_name: ' Sterling ',
      address_1: ' 725 Fifth Ave ',
      phone: ' +12125550194 ',
      country_code: 'us',
      email: 'should-be-stripped@example.com',
      ip: '1.2.3.4',
    } as Record<string, string>

    const sanitized = sanitizeBillingAddress(dirty)
    assert.equal('email' in sanitized, false)
    assert.equal('ip' in sanitized, false)
    assert.equal(sanitized.country_code, 'US')
    assert.equal(validateBillingAddress(sanitized), null)
    assert.ok(validateBillingAddress({ first_name: 'A' }) !== null)
  })

  it('refuses card intent creation if return_path contains the card token and sends clean headers/body', async () => {
    const secretToken = 'card_tok_secret_987654'
    await assert.rejects(
      () =>
        createCardPaymentIntent(secretToken, {
          payment_provider: 'paypal_ppcp',
          payment_mode: 'partial',
          currency_code: 'usd',
          selected_order_ids: ['co_1'],
          idempotency_key: 'idem_1',
          return_path: `/payment/return?token=${secretToken}`,
        }),
      (err: unknown) =>
        err instanceof StoreApiError && err.code === 'INVALID_INTENT'
    )

    let capturedUrl = ''
    let capturedHeaders: Record<string, string> = {}
    let capturedBody: Record<string, unknown> = {}

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input)
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >
      return new Response(
        JSON.stringify({
          id: 'pi_123',
          intent_no: 'd4u_ci_123',
          status: 'pending_gateway',
          amount_cents: 40000,
          currency_code: 'usd',
          payment_provider: 'paypal_ppcp',
          expires_at: '2026-12-09T23:00:00.000Z',
          session: { approval_url: 'https://www.paypal.com/checkoutnow?token=1' },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const intent = await createCardPaymentIntent(
      secretToken,
      {
        payment_provider: 'paypal_ppcp',
        payment_mode: 'partial',
        currency_code: 'usd',
        selected_order_ids: ['co_1'],
        amount_overrides_cents: {},
        idempotency_key: 'idem_1',
        return_path: '/payment/return?target=card&ref=ref_123',
      },
      mockFetch
    )

    assert.equal(intent.id, 'pi_123')
    assert.ok(
      capturedUrl.endsWith(
        `/store/custom-orders/payment-cards/${secretToken}/payment-intents`
      )
    )
    assert.equal(capturedHeaders['X-Custom-Payment-Card-Token'], secretToken)
    assert.equal('amount_cents' in capturedBody, false)
    assert.equal('expected_version' in capturedBody, false)
    assert.equal('amount_overrides_cents' in capturedBody, false)
  })

  it('sends empty JSON body {} and proper auth header on /capture', async () => {
    let headersSent: Record<string, string> = {}
    let rawBodySent = ''

    const mockFetch: typeof fetch = async (_input, init) => {
      headersSent = (init?.headers ?? {}) as Record<string, string>
      rawBodySent = String(init?.body ?? '')
      return new Response(
        JSON.stringify({
          tranche_id: 'tr_1',
          order: { id: 'co_1', order_no: 'CO-1' },
          remaining_balance_cents: 0,
          is_fully_paid: true,
          highest_threshold_met_stage_no: 4,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    await capturePaymentIntent(
      'pi_card_1',
      { kind: 'card', cardToken: 'tok_card_abc' },
      mockFetch
    )
    assert.equal(rawBodySent, '{}')
    assert.equal(headersSent['X-Custom-Payment-Card-Token'], 'tok_card_abc')
    assert.equal(headersSent.Authorization, undefined)

    await capturePaymentIntent(
      'pi_order_1',
      { kind: 'customer', bearerToken: 'jwt_customer_xyz' },
      mockFetch
    )
    assert.equal(rawBodySent, '{}')
    assert.equal(headersSent.Authorization, 'Bearer jwt_customer_xyz')
    assert.equal(headersSent['X-Custom-Payment-Card-Token'], undefined)
  })

  it('maps 409 conflicts and domain error codes to client-friendly English copy', () => {
    assert.match(
      describeConflictReason('ORDER_ALREADY_PAID_IN_FULL'),
      /paid in full/i
    )
    assert.match(
      describeConflictReason('REMAINING_BALANCE_CHANGED'),
      /balance/i
    )
    assert.match(describeConflictReason('CARD_EXPIRED'), /expired/i)

    const oceanErr = new StoreApiError(422, 'OCEAN_LIMIT_EXCEEDED', 'Limit')
    assert.match(describeStoreError(oceanErr), /PayPal/i)

    const pendingErr = new StoreApiError(409, 'PAYMENT_PENDING', 'Pending')
    assert.match(describeStoreError(pendingErr), /retry verification/i)

    const unallocatedErr = new StoreApiError(
      409,
      'UNALLOCATED_NEEDS_REFUND',
      'Needs refund'
    )
    assert.match(describeStoreError(unallocatedErr), /concierge/i)
  })

  it('sends Bearer auth, amount_cents, and expected_version for single-order intents', async () => {
    let capturedHeaders: Record<string, string> = {}
    let capturedBody: Record<string, unknown> = {}

    const mockFetch: typeof fetch = async (_input, init) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >
      return new Response(
        JSON.stringify({
          id: 'pi_ord_1',
          intent_no: 'd4u_ci_ord_1',
          status: 'pending_gateway',
          amount_cents: 50000,
          currency_code: 'usd',
          payment_provider: 'ocean_card',
          expires_at: '2026-12-09T23:00:00.000Z',
          session: { fields: { order_number: 'd4u_ci_ord_1' }, sandbox: true },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const intent = await createOrderPaymentIntent(
      'jwt_bearer_token',
      'co_999',
      {
        payment_provider: 'ocean_card',
        payment_mode: 'partial',
        currency_code: 'usd',
        amount_cents: 50000,
        expected_version: 3,
        idempotency_key: 'idem_ord_1',
        return_path: '/payment/return?target=order&ref=ref_ord_1&order_id=co_999',
        billing_address: {
          first_name: 'Evelyn',
          last_name: 'Sterling',
          address_1: '725 Fifth Ave',
          phone: '+12125550194',
          country_code: 'us',
        },
      },
      mockFetch
    )

    assert.equal(intent.id, 'pi_ord_1')
    assert.equal(capturedHeaders.Authorization, 'Bearer jwt_bearer_token')
    assert.equal(capturedBody.amount_cents, 50000)
    assert.equal(capturedBody.expected_version, 3)
    assert.equal('selected_order_ids' in capturedBody, false)
    assert.deepEqual(capturedBody.billing_address, {
      first_name: 'Evelyn',
      last_name: 'Sterling',
      address_1: '725 Fifth Ave',
      phone: '+12125550194',
      country_code: 'US',
    })
  })
})

describe('next.config.ts security headers', () => {
  it('enforces Referrer-Policy: no-referrer and Cache-Control: no-store on card and return routes', async () => {
    assert.equal(typeof nextConfig.headers, 'function')
    const rules = await nextConfig.headers!()
    const sources = rules.map((r) => r.source)
    assert.ok(sources.includes('/custom-payment-cards/:path*'))
    assert.ok(sources.includes('/payment/:path*'))
    for (const rule of rules) {
      const byKey = new Map(rule.headers.map((h) => [h.key, h.value]))
      assert.equal(byKey.get('Referrer-Policy'), 'no-referrer')
      assert.match(byKey.get('Cache-Control') ?? '', /no-store/)
    }
  })
})

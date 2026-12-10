import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  assertSessionStorageAvailable,
  buildCallbackRedirectLocation,
  buildSafeReturnPath,
  capturePaymentIntent,
  clearCustomerSession,
  clearCustomerSessionIfMatches,
  clearPaymentAttempt,
  clearPaymentContext,
  createCardPaymentIntent,
  createOrderPaymentIntent,
  describeConflictReason,
  describeStoreError,
  fetchCustomerOrderDetail,
  fetchCustomerOrders,
  fetchPaymentCard,
  formatPaymentCardItemKind,
  getCustomerEmail,
  getCustomerToken,
  getOrCreatePaymentAttempt,
  hashBillingAddress,
  isAllowedOceanEndpoint,
  isAllowedPaypalEndpoint,
  loginCustomer,
  resolveOceanCheckoutUrl,
  resolvePaymentCardItemTitle,
  resolvePaymentContext,
  resolveTimelineStageState,
  reviewStoreOrderArtifact,
  sanitizeBillingAddress,
  saveCustomerSession,
  savePaymentContext,
  shouldApplyOrderSnapshot,
  StoreApiError,
  submitOceanCheckoutForm,
  toSafeHttpUrl,
  validateBillingAddress,
  validateBillingAddressFields,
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

function createThrowingStorage(): StorageLike {
  return {
    getItem() {
      throw new Error('SecurityError: storage blocked')
    },
    setItem() {
      throw new Error('QuotaExceededError')
    },
    removeItem() {
      throw new Error('SecurityError')
    },
  }
}

describe('customer login provider routing (customer-emailpass + 401 wordpress fallback)', () => {
  it('authenticates via /auth/customer/customer-emailpass on the primary path', async () => {
    const calledUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      calledUrls.push(String(input))
      return new Response(JSON.stringify({ token: 'jwt_primary_123' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const result = await loginCustomer(
      'Client@Example.com',
      'Secret123!',
      mockFetch
    )
    assert.equal(result.token, 'jwt_primary_123')
    assert.equal(calledUrls.length, 1)
    assert.ok(calledUrls[0].endsWith('/auth/customer/customer-emailpass'))
  })

  it('falls back to /auth/customer/wordpress ONLY on HTTP 401', async () => {
    const calledUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      calledUrls.push(url)
      if (url.endsWith('/auth/customer/customer-emailpass')) {
        return new Response(
          JSON.stringify({ message: 'Invalid email or password' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response(JSON.stringify({ token: 'jwt_wp_legacy_456' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const result = await loginCustomer(
      'legacy@example.com',
      'LegacyPass!',
      mockFetch
    )
    assert.equal(result.token, 'jwt_wp_legacy_456')
    assert.equal(calledUrls.length, 2)
    assert.ok(calledUrls[0].endsWith('/auth/customer/customer-emailpass'))
    assert.ok(calledUrls[1].endsWith('/auth/customer/wordpress'))
  })

  it('does NOT fall back to wordpress on non-401 errors such as 400 or 500', async () => {
    const calledUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      calledUrls.push(String(input))
      return new Response(
        JSON.stringify({ message: 'Bad request', code: 'BAD_REQUEST' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      )
    }

    await assert.rejects(
      () => loginCustomer('client@example.com', 'pw', mockFetch),
      (err: unknown) => err instanceof StoreApiError && err.status === 400
    )
    assert.equal(calledUrls.length, 1)
    assert.ok(calledUrls[0].endsWith('/auth/customer/customer-emailpass'))
  })

  it('does NOT fall back to wordpress when HTTP 200 response omits token (throws 502)', async () => {
    const calledUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      calledUrls.push(String(input))
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    await assert.rejects(
      () => loginCustomer('client@example.com', 'pw', mockFetch),
      (err: unknown) =>
        err instanceof StoreApiError &&
        err.status === 502 &&
        err.code === 'INVALID_AUTH_RESPONSE'
    )
    assert.equal(calledUrls.length, 1)
    assert.ok(calledUrls[0].endsWith('/auth/customer/customer-emailpass'))
  })
})

describe('return_path security, callback sanitizer, and gateway endpoint allowlists', () => {
  it('builds a same-origin /custom-payment/callback path that never contains the private card token', () => {
    const secretToken = 'secret_card_token_abc123456789'
    const path = buildSafeReturnPath('card', 'ref_99887766', {
      cardToken: secretToken,
    })
    assert.equal(path, '/custom-payment/callback?target=card&ref=ref_99887766')
    assert.equal(path.includes(secretToken), false)

    const orderPath = buildSafeReturnPath('order', 'ref_order_1', {
      orderId: 'co_42',
    })
    assert.equal(
      orderPath,
      '/custom-payment/callback?target=order&ref=ref_order_1&order_id=co_42'
    )
  })

  it('throws if a card token would ever appear in the generated return_path', () => {
    assert.throws(() =>
      buildSafeReturnPath('card', 'secret_tok', { cardToken: 'secret_tok' })
    )
  })

  it('strips untrusted query flags in /custom-payment/callback redirect builder', () => {
    const params = new URLSearchParams(
      'target=card&ref=ref_abc123&payment_status=1&success=true&token=EC-123&PayerID=999'
    )
    assert.equal(
      buildCallbackRedirectLocation(params),
      '/custom-payment/return?target=card&ref=ref_abc123'
    )

    const orderParams = new URLSearchParams(
      'target=order&ref=ref_xyz&order_id=co_9&payment_status=1'
    )
    assert.equal(
      buildCallbackRedirectLocation(orderParams),
      '/custom-payment/return?target=order&ref=ref_xyz&order_id=co_9'
    )
  })

  it('rejects submitOceanCheckoutForm when mode is not hosted or actionUrl is missing/unverified', () => {
    assert.throws(
      () =>
        submitOceanCheckoutForm(
          { order_number: 'd4u_ci_1' },
          { actionUrl: resolveOceanCheckoutUrl(true) }
        ),
      /hosted mode is required/i
    )
    assert.throws(
      () =>
        submitOceanCheckoutForm(
          { order_number: 'd4u_ci_1' },
          { mode: 'embedded', actionUrl: resolveOceanCheckoutUrl(false) }
        ),
      /hosted mode is required/i
    )
    assert.throws(
      () =>
        submitOceanCheckoutForm(
          { order_number: 'd4u_ci_1' },
          { mode: 'hosted' }
        ),
      /unverified or missing Oceanpayment checkout endpoint/i
    )
    assert.throws(
      () =>
        submitOceanCheckoutForm(
          { order_number: 'd4u_ci_1' },
          { mode: 'hosted', actionUrl: '   ' }
        ),
      /unverified or missing Oceanpayment checkout endpoint/i
    )
    assert.throws(
      () =>
        submitOceanCheckoutForm(
          { order_number: 'd4u_ci_1' },
          {
            mode: 'hosted',
            actionUrl: 'https://evil.example.com/gateway/service/pay',
          }
        ),
      /unverified or missing Oceanpayment checkout endpoint/i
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
        'https://secure.oceanpayment.com/gateway/service/other'
      ),
      false
    )
    assert.equal(
      isAllowedOceanEndpoint(
        'https://secure.oceanpayment.com.evil.test/gateway/service/pay'
      ),
      false
    )
  })

  it('strictly allowlists PayPal HTTPS checkout endpoints and rejects http or spoofs', () => {
    const allowed = [
      'https://www.paypal.com/checkoutnow?token=EC-123',
      'https://paypal.com/checkoutnow?token=EC-123',
      'https://www.sandbox.paypal.com/checkoutnow?token=EC-456',
      'https://sandbox.paypal.com/checkoutnow?token=EC-456',
    ]
    for (const url of allowed) {
      assert.equal(isAllowedPaypalEndpoint(url), true, `Expected ${url} to pass`)
    }

    const rejected = [
      'http://www.paypal.com/checkoutnow?token=EC-123',
      'https://evil.example.com/checkoutnow?token=EC-123',
      'https://www.paypal.com.evil.com/checkoutnow',
      'https://www.paypal.com:8443/checkoutnow',
      'javascript:alert(1)',
      '',
    ]
    for (const url of rejected) {
      assert.equal(
        isAllowedPaypalEndpoint(url),
        false,
        `Expected ${url} to be rejected`
      )
    }
  })
})

describe('sessionStorage strict payment context, storage preflight, and idempotency lifecycle', () => {
  it('resolves exact matches only, returns null on empty lookup, and rejects ref/intent conflicts', () => {
    const storage = createMemoryStorage()
    const ctxA = {
      intent_id: 'pi_A',
      intent_no: 'd4u_ci_A',
      ref: 'ref_A',
      target: 'card' as const,
      card_token: 'tok_A_123456',
      card_no: 'CC_A',
      amount_cents: 40000,
      currency_code: 'usd',
      payment_provider: 'paypal_ppcp' as const,
      created_at: '2026-12-09T12:00:00.000Z',
    }
    const ctxB = {
      ...ctxA,
      intent_id: 'pi_B',
      intent_no: 'd4u_ci_B',
      ref: 'ref_B',
      card_token: 'tok_B_987654',
    }

    savePaymentContext(ctxA, storage)
    savePaymentContext(ctxB, storage)

    // Empty lookup MUST return null (never claim the latest payment in the tab)
    assert.equal(resolvePaymentContext({}, storage), null)
    assert.equal(
      resolvePaymentContext({ intentId: null, ref: null }, storage),
      null
    )

    // Exact matches work independently
    assert.deepEqual(resolvePaymentContext({ ref: 'ref_A' }, storage), ctxA)
    assert.deepEqual(resolvePaymentContext({ intentId: 'pi_B' }, storage), ctxB)
    assert.deepEqual(
      resolvePaymentContext({ intentId: 'pi_A', ref: 'ref_A' }, storage),
      ctxA
    )

    // Conflicting intentId + ref MUST return null
    assert.equal(
      resolvePaymentContext({ intentId: 'pi_A', ref: 'ref_B' }, storage),
      null
    )
    assert.equal(
      resolvePaymentContext({ intentId: 'pi_A', ref: 'ref_unknown' }, storage),
      null
    )
    assert.equal(
      resolvePaymentContext({ intentId: 'pi_unknown', ref: 'ref_A' }, storage),
      null
    )

    clearPaymentContext(ctxA, storage)
    assert.equal(resolvePaymentContext({ intentId: 'pi_A' }, storage), null)
    assert.equal(resolvePaymentContext({ ref: 'ref_A' }, storage), null)
    // Clearing A must not touch B
    assert.deepEqual(resolvePaymentContext({ ref: 'ref_B' }, storage), ctxB)
  })

  it('fails cleanly when sessionStorage is unavailable or throws quota errors', () => {
    assert.throws(
      () => assertSessionStorageAvailable(null),
      (err: unknown) =>
        err instanceof StoreApiError && err.code === 'STORAGE_UNAVAILABLE'
    )
    assert.throws(
      () => assertSessionStorageAvailable(createThrowingStorage()),
      (err: unknown) =>
        err instanceof StoreApiError && err.code === 'STORAGE_UNAVAILABLE'
    )
    assert.throws(
      () =>
        savePaymentContext(
          {
            intent_id: 'pi_1',
            ref: 'ref_1',
            target: 'order',
            amount_cents: 1000,
            currency_code: 'usd',
            payment_provider: 'paypal_ppcp',
            created_at: new Date().toISOString(),
          },
          createThrowingStorage()
        ),
      (err: unknown) =>
        err instanceof StoreApiError && err.code === 'STORAGE_UNAVAILABLE'
    )
  })

  it('handles corrupted sessionStorage entries gracefully without throwing', () => {
    const storage = createMemoryStorage()
    storage.setItem('d4u_pi_ctx:pi_bad', '{not-json')
    assert.equal(resolvePaymentContext({ intentId: 'pi_bad' }, storage), null)
  })

  it('reuses stable idempotency keys, rotates on changes, and clears only matching attempts', () => {
    const storage = createMemoryStorage()
    const first = getOrCreatePaymentAttempt('card:CC_1', 'fp_v1', storage)
    const retry = getOrCreatePaymentAttempt('card:CC_1', 'fp_v1', storage)
    assert.equal(retry.idempotencyKey, first.idempotencyKey)
    assert.equal(retry.returnRef, first.returnRef)

    const changed = getOrCreatePaymentAttempt('card:CC_1', 'fp_v2', storage)
    assert.notEqual(changed.idempotencyKey, first.idempotencyKey)
    assert.notEqual(changed.returnRef, first.returnRef)

    // Clearing old attempt A must NOT delete newer attempt B
    clearPaymentAttempt('card:CC_1', { returnRef: first.returnRef }, storage)
    const stillChanged = getOrCreatePaymentAttempt('card:CC_1', 'fp_v2', storage)
    assert.equal(stillChanged.idempotencyKey, changed.idempotencyKey)

    // Clearing matching attempt B removes it
    clearPaymentAttempt('card:CC_1', { returnRef: changed.returnRef }, storage)
    const fresh = getOrCreatePaymentAttempt('card:CC_1', 'fp_v2', storage)
    assert.notEqual(fresh.idempotencyKey, changed.idempotencyKey)
  })

  it('preserves existing PayPal idempotency_key and return_ref across upgrades with/without empty billing_hash', () => {
    const storage = createMemoryStorage()

    // 1. Pre-upgrade legacy PayPal single-order record (no billing_hash field)
    const legacyOrderFingerprint = JSON.stringify({
      order_id: 'co_upgrade_1',
      version: 2,
      amount_cents: 50000,
      provider: 'paypal_ppcp',
      paymentMode: 'partial',
    })
    storage.setItem(
      'd4u_idem:order:co_upgrade_1',
      JSON.stringify({
        fingerprint: legacyOrderFingerprint,
        key: 'd4u_web_legacy_order_key',
        return_ref: 'ref_legacy_order',
      })
    )

    // New call without billing_hash reuses exact same key & return_ref
    const reusedOrder = getOrCreatePaymentAttempt(
      'order:co_upgrade_1',
      legacyOrderFingerprint,
      storage
    )
    assert.equal(reusedOrder.idempotencyKey, 'd4u_web_legacy_order_key')
    assert.equal(reusedOrder.returnRef, 'ref_legacy_order')

    // Even if a caller passes empty billing_hash for PayPal, normalization still reuses it
    const reusedOrderWithEmptyHash = getOrCreatePaymentAttempt(
      'order:co_upgrade_1',
      JSON.stringify({
        order_id: 'co_upgrade_1',
        version: 2,
        amount_cents: 50000,
        provider: 'paypal_ppcp',
        paymentMode: 'partial',
        billing_hash: '',
      }),
      storage
    )
    assert.equal(
      reusedOrderWithEmptyHash.idempotencyKey,
      'd4u_web_legacy_order_key'
    )
    assert.equal(reusedOrderWithEmptyHash.returnRef, 'ref_legacy_order')

    // 2. Intermediate stored PayPal card record WITH empty billing_hash
    storage.setItem(
      'd4u_idem:card:CC_UPGRADE',
      JSON.stringify({
        fingerprint: JSON.stringify({
          card_no: 'CC_UPGRADE',
          provider: 'paypal_ppcp',
          selected: ['co_1', 'co_2'],
          overrides: {},
          billing_hash: '',
        }),
        key: 'd4u_web_mid_card_key',
        return_ref: 'ref_mid_card',
      })
    )

    // New call omitting billing_hash reuses exact same key & return_ref
    const reusedCard = getOrCreatePaymentAttempt(
      'card:CC_UPGRADE',
      JSON.stringify({
        card_no: 'CC_UPGRADE',
        provider: 'paypal_ppcp',
        selected: ['co_1', 'co_2'],
        overrides: {},
      }),
      storage
    )
    assert.equal(reusedCard.idempotencyKey, 'd4u_web_mid_card_key')
    assert.equal(reusedCard.returnRef, 'ref_mid_card')

    // 3. Oceanpayment attempts MUST still rotate when billing_hash changes
    const oceanFirst = getOrCreatePaymentAttempt(
      'order:co_ocean_1',
      JSON.stringify({
        order_id: 'co_ocean_1',
        version: 1,
        amount_cents: 50000,
        provider: 'ocean_card',
        paymentMode: 'partial',
        billing_hash: 'aaaa1111bbbb2222',
      }),
      storage
    )
    const oceanChanged = getOrCreatePaymentAttempt(
      'order:co_ocean_1',
      JSON.stringify({
        order_id: 'co_ocean_1',
        version: 1,
        amount_cents: 50000,
        provider: 'ocean_card',
        paymentMode: 'partial',
        billing_hash: 'cccc3333dddd4444',
      }),
      storage
    )
    assert.notEqual(oceanChanged.idempotencyKey, oceanFirst.idempotencyKey)
    assert.notEqual(oceanChanged.returnRef, oceanFirst.returnRef)
  })

  it('stores and selectively clears Bearer customer JWT without cookies', () => {
    const storage = createMemoryStorage()
    saveCustomerSession('jwt_A', 'Client@Example.com', storage)
    assert.equal(getCustomerToken(storage), 'jwt_A')
    assert.equal(getCustomerEmail(storage), 'client@example.com')

    // Does not clear if a newer token replaced it
    assert.equal(clearCustomerSessionIfMatches('jwt_OLD', storage), false)
    assert.equal(getCustomerToken(storage), 'jwt_A')

    assert.equal(clearCustomerSessionIfMatches('jwt_A', storage), true)
    assert.equal(getCustomerToken(storage), null)
    assert.equal(getCustomerEmail(storage), null)

    clearCustomerSession(storage)
    assert.equal(getCustomerToken(storage), null)
  })
})

describe('Oceanpayment Hosted billing validation, billing hash, and inFlightCaptures deduplication', () => {
  it('enforces US/CA state requirement and Hosted field length limits without leaking PII in hash', () => {
    const baseUs = {
      first_name: ' Evelyn ',
      last_name: ' Sterling ',
      address_1: ' 725 Fifth Ave ',
      phone: ' +12125550194 ',
      country_code: 'us',
      province: 'NY',
      email: 'should-be-stripped@example.com',
      ip: '1.2.3.4',
    } as Record<string, string>

    const sanitized = sanitizeBillingAddress(baseUs)
    assert.equal('email' in sanitized, false)
    assert.equal('ip' in sanitized, false)
    assert.equal(sanitized.country_code, 'US')
    assert.equal(validateBillingAddress(sanitized), null)

    // Missing province for US or CA must fail
    const missingUsState = validateBillingAddressFields({
      ...sanitized,
      province: '',
    })
    assert.ok(missingUsState.province)
    const missingCaProvince = validateBillingAddressFields({
      ...sanitized,
      country_code: 'CA',
      province: '',
    })
    assert.ok(missingCaProvince.province)

    // GB without province is allowed
    assert.equal(
      validateBillingAddress({ ...sanitized, country_code: 'GB', province: '' }),
      null
    )

    // >50 chars first_name must fail
    const overlongName = validateBillingAddressFields({
      ...sanitized,
      first_name: 'A'.repeat(51),
    })
    assert.ok(overlongName.first_name)

    // Combined address_1 + address_2 > 500 chars must fail
    const overlongAddress = validateBillingAddressFields({
      ...sanitized,
      address_1: 'X'.repeat(300),
      address_2: 'Y'.repeat(205),
    })
    assert.ok(overlongAddress.address_1)

    // Deterministic non-PII billing hash changes whenever any billing field changes
    const hash1 = hashBillingAddress(sanitized)
    const hash2 = hashBillingAddress({ ...sanitized, first_name: '  Evelyn  ' })
    const hash3 = hashBillingAddress({ ...sanitized, address_1: '726 Fifth Ave' })
    assert.equal(hash1, hash2)
    assert.notEqual(hash1, hash3)
    assert.equal(hash1.includes('Evelyn'), false)
    assert.equal(hash1.includes('725 Fifth Ave'), false)
  })

  it('deduplicates concurrent /capture calls for the same intentId (StrictMode safe)', async () => {
    let fetchCalls = 0
    let resolveFetch!: (res: Response) => void
    const deferredFetch: typeof fetch = () => {
      fetchCalls += 1
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve
      })
    }

    const p1 = capturePaymentIntent(
      'pi_strict_mode_1',
      { kind: 'card', cardToken: 'tok_strict_1' },
      deferredFetch
    )
    const p2 = capturePaymentIntent(
      'pi_strict_mode_1',
      { kind: 'card', cardToken: 'tok_strict_1' },
      deferredFetch
    )

    assert.equal(fetchCalls, 1, 'Concurrent captures must fire only 1 HTTP POST')

    resolveFetch(
      new Response(
        JSON.stringify({
          tranche_id: 'tr_strict_1',
          order: { id: 'co_1', order_no: 'CO-1' },
          remaining_balance_cents: 0,
          is_fully_paid: true,
          highest_threshold_met_stage_no: 4,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )

    const [r1, r2] = await Promise.all([p1, p2])
    assert.deepEqual(r1, r2)

    // After completion, map entry is cleaned up so a subsequent call issues a new POST
    let secondCallCount = 0
    const nextFetch: typeof fetch = async () => {
      secondCallCount += 1
      return new Response(
        JSON.stringify({
          tranche_id: 'tr_strict_1',
          order: { id: 'co_1', order_no: 'CO-1' },
          remaining_balance_cents: 0,
          is_fully_paid: true,
          highest_threshold_met_stage_no: 4,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }
    await capturePaymentIntent(
      'pi_strict_mode_1',
      { kind: 'card', cardToken: 'tok_strict_1' },
      nextFetch
    )
    assert.equal(secondCallCount, 1)
  })
})

describe('Store API request contracts and honest error mapping', () => {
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
          return_path: `/custom-payment/callback?token=${secretToken}`,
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
        return_path: '/custom-payment/callback?target=card&ref=ref_123',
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

  it('distinguishes CAPTURE_REFUNDED vs UNALLOCATED_NEEDS_REFUND, maps PAYMENT_CONFLICT, and avoids false non-charge guarantees during capture', () => {
    assert.match(
      describeConflictReason('ORDER_ALREADY_PAID_IN_FULL'),
      /paid in full/i
    )
    assert.match(
      describeConflictReason('REMAINING_BALANCE_CHANGED'),
      /balance/i
    )
    assert.match(describeConflictReason('CARD_EXPIRED'), /expired/i)

    const refundedMsg = describeStoreError(
      new StoreApiError(409, 'CAPTURE_REFUNDED', 'Refunded'),
      { phase: 'capture' }
    )
    assert.match(refundedMsg, /already been refunded/i)

    const unallocatedMsg = describeStoreError(
      new StoreApiError(409, 'UNALLOCATED_NEEDS_REFUND', 'Unallocated'),
      { phase: 'capture' }
    )
    assert.match(unallocatedMsg, /concierge and finance team/i)
    assert.notEqual(refundedMsg, unallocatedMsg)

    const gatewayCaptureMsg = describeStoreError(
      new StoreApiError(503, 'GATEWAY_UNAVAILABLE', 'Down'),
      { phase: 'capture' }
    )
    assert.equal(/not been charged/i.test(gatewayCaptureMsg), false)
    assert.match(gatewayCaptureMsg, /do not submit a second payment/i)

    const configCaptureMsg = describeStoreError(
      new StoreApiError(503, 'PAYMENT_CONFIG_UNAVAILABLE', 'Config'),
      { phase: 'capture' }
    )
    assert.equal(/not been charged/i.test(configCaptureMsg), false)

    const paymentConflictMsg = describeStoreError(
      new StoreApiError(409, 'PAYMENT_CONFLICT', 'Order version changed')
    )
    assert.match(paymentConflictMsg, /refresh to load the latest balance/i)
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
          session: {
            mode: 'hosted',
            action_url: 'https://test-secure.oceanpayment.com/gateway/service/pay',
            fields: { order_number: 'd4u_ci_ord_1' },
            sandbox: true,
          },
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
        return_path:
          '/custom-payment/callback?target=order&ref=ref_ord_1&order_id=co_999',
        billing_address: {
          first_name: 'Evelyn',
          last_name: 'Sterling',
          address_1: '725 Fifth Ave',
          phone: '+12125550194',
          country_code: 'us',
          province: 'NY',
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
      province: 'NY',
    })
  })

  it('preserves item label and item_kind from publicCard responses and provides safe title/badge helpers', async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const headers = (init?.headers ?? {}) as Record<string, string>
      assert.ok(url.endsWith('/store/custom-orders/payment-cards/tok_card_label_1'))
      assert.equal(headers['X-Custom-Payment-Card-Token'], 'tok_card_label_1')
      return new Response(
        JSON.stringify({
          card_no: 'CPC_2026_001',
          status: 'open',
          effective_status: 'open',
          currency_code: 'usd',
          total_amount_cents: 185000,
          suggested_total_cents: 185000,
          expires_at: '2026-12-31T23:59:59.000Z',
          ocean_over_limit: false,
          ocean_exempt: false,
          items: [
            {
              custom_order_id: 'co_1',
              custom_order_no: 'CO_2026_0101',
              label: '2.0ct Oval Halo Engagement Ring',
              item_kind: 'new_draft_deposit',
              amount_cents: 85000,
              suggested_amount_cents: 85000,
              allow_amount_edit: false,
              allow_customer_deselect: false,
            },
            {
              custom_order_id: 'co_2',
              custom_order_no: 'CO_2026_0102',
              label: '18K Rose Gold Pavé Eternity Band',
              item_kind: 'active_order_installment',
              amount_cents: 60000,
              suggested_amount_cents: 60000,
              allow_amount_edit: true,
              allow_customer_deselect: true,
            },
            {
              custom_order_id: 'co_3',
              custom_order_no: 'CO_2026_0103',
              item_kind: 'active_order_balance',
              amount_cents: 40000,
              suggested_amount_cents: 40000,
              allow_amount_edit: false,
              allow_customer_deselect: true,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const card = await fetchPaymentCard('tok_card_label_1', mockFetch)
    assert.equal(card.items.length, 3)

    assert.equal(card.items[0].label, '2.0ct Oval Halo Engagement Ring')
    assert.equal(card.items[0].item_kind, 'new_draft_deposit')
    assert.equal(
      resolvePaymentCardItemTitle(card.items[0]),
      '2.0ct Oval Halo Engagement Ring'
    )
    assert.equal(
      formatPaymentCardItemKind(card.items[0].item_kind),
      'Draft Deposit'
    )

    assert.equal(card.items[1].label, '18K Rose Gold Pavé Eternity Band')
    assert.equal(card.items[1].item_kind, 'active_order_installment')
    assert.equal(
      resolvePaymentCardItemTitle(card.items[1]),
      '18K Rose Gold Pavé Eternity Band'
    )
    assert.equal(
      formatPaymentCardItemKind(card.items[1].item_kind),
      'Order Installment'
    )

    // Missing or blank label falls back safely to custom_order_no
    assert.equal(card.items[2].label, undefined)
    assert.equal(card.items[2].item_kind, 'active_order_balance')
    assert.equal(resolvePaymentCardItemTitle(card.items[2]), 'CO_2026_0103')
    assert.equal(
      resolvePaymentCardItemTitle({ label: '   ', custom_order_no: 'CO_2026_0103' }),
      'CO_2026_0103'
    )
    assert.equal(
      formatPaymentCardItemKind(card.items[2].item_kind),
      'Final Balance'
    )
    assert.equal(formatPaymentCardItemKind(undefined), 'Custom Commission')
  })

  it('reviewStoreOrderArtifact sends only decision/review_note with Bearer auth, omits blank notes, and handles 409/401', async () => {
    const calls: Array<{
      url: string
      method?: string
      headers: Record<string, string>
      body: Record<string, unknown>
    }> = []

    const mockFetch: typeof fetch = async (input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >
      calls.push({ url: String(input), method: init?.method, headers, body })

      return new Response(
        JSON.stringify({
          order: {
            id: 'co_review_1',
            order_no: 'CO_2026_0201',
            bundle_group_no: null,
            title: '2.5ct Emerald Cut Ring',
            status: 'active',
            current_stage: 2,
            stage_started: true,
            sku: 'D4U-CUSTOM-RING',
            currency_code: 'usd',
            product_total_cents: 250000,
            shipping_fee_cents: 0,
            paid_total_cents: 150000,
            refunded_total_cents: 0,
            version: 4,
            shipping_carrier: null,
            tracking_number: null,
            tracking_url: null,
            shipped_at: null,
            completed_at: null,
          },
          stages: [
            {
              stage_no: 1,
              label: 'Concept Sketch',
              unlock_threshold_cents: 50000,
              is_already_unlocked: true,
              is_threshold_met: true,
              shortfall_cents: 0,
            },
            {
              stage_no: 2,
              label: '3D CAD',
              unlock_threshold_cents: 125000,
              is_already_unlocked: true,
              is_threshold_met: true,
              shortfall_cents: 0,
            },
          ],
          remaining_balance_cents: 100000,
          artifact: {
            id: 'art_1',
            stage: 1,
            kind: 'concept_sketch',
            title: 'Concept Sketch v1',
            media_urls: ['https://cdn.example.com/sketch.png'],
            customer_confirmed_at: '2026-12-10T10:00:00.000Z',
            review_status: 'approved',
            review_channel: 'customer_self',
            reviewed_at: '2026-12-10T10:00:00.000Z',
            review_note: 'Love the gallery profile',
          },
          artifacts: [
            {
              id: 'art_1',
              stage: 1,
              kind: 'concept_sketch',
              title: 'Concept Sketch v1',
              media_urls: ['https://cdn.example.com/sketch.png'],
              customer_confirmed_at: '2026-12-10T10:00:00.000Z',
              review_status: 'approved',
              review_channel: 'customer_self',
              reviewed_at: '2026-12-10T10:00:00.000Z',
              review_note: 'Love the gallery profile',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    // Attempt to smuggle server-managed fields via cast; client MUST strip them.
    const smuggledPayload = {
      decision: 'approved',
      review_note: '  Love the gallery profile  ',
      review_channel: 'staff_proxy',
      reviewed_by: 'staff_fake',
      role: 'admin',
    } as unknown as Parameters<typeof reviewStoreOrderArtifact>[2]

    const approved = await reviewStoreOrderArtifact(
      'co_review_1',
      'art_1',
      smuggledPayload,
      'jwt_customer_abc',
      mockFetch
    )
    assert.equal(approved.artifact.review_status, 'approved')
    assert.equal(approved.artifact.review_channel, 'customer_self')
    assert.equal(approved.order.current_stage, 2)
    assert.equal(calls.length, 1)
    assert.ok(
      calls[0].url.endsWith('/store/custom-orders/co_review_1/artifacts/art_1/review')
    )
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].headers.Authorization, 'Bearer jwt_customer_abc')
    assert.deepEqual(calls[0].body, {
      decision: 'approved',
      review_note: 'Love the gallery profile',
    })

    // Blank review_note MUST be omitted (never sent as "")
    await reviewStoreOrderArtifact(
      'co_review_1',
      'art_1',
      { decision: 'approved', review_note: '   ' },
      'jwt_customer_abc',
      mockFetch
    )
    assert.deepEqual(calls[1].body, { decision: 'approved' })

    // 409 ARTIFACT_ALREADY_REVIEWED error mapping
    const conflictFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          code: 'ARTIFACT_ALREADY_REVIEWED',
          message: 'This artifact already has a decision',
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } }
      )
    await assert.rejects(
      () =>
        reviewStoreOrderArtifact(
          'co_review_1',
          'art_1',
          { decision: 'revision_requested', review_note: 'Need thinner band' },
          'jwt_customer_abc',
          conflictFetch
        ),
      (err: unknown) => {
        assert.ok(err instanceof StoreApiError)
        assert.equal(err.status, 409)
        assert.equal(err.code, 'ARTIFACT_ALREADY_REVIEWED')
        assert.match(describeStoreError(err), /already been recorded/i)
        return true
      }
    )

    // 401 Unauthorized handling
    const unauthorizedFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ message: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    await assert.rejects(
      () =>
        reviewStoreOrderArtifact(
          'co_review_1',
          'art_1',
          { decision: 'approved' },
          'jwt_expired',
          unauthorizedFetch
        ),
      (err: unknown) =>
        err instanceof StoreApiError &&
        err.status === 401 &&
        err.code === 'UNAUTHORIZED'
    )
  })

  it('toSafeHttpUrl exported from store-api enforces http(s) protocol and rejects embedded credentials', () => {
    assert.equal(
      toSafeHttpUrl('https://www.fedex.com/fedextrack/?trknbr=1234567890'),
      'https://www.fedex.com/fedextrack/?trknbr=1234567890'
    )
    assert.equal(
      toSafeHttpUrl('http://tracking.example.com/pkg/42'),
      'http://tracking.example.com/pkg/42'
    )
    assert.equal(toSafeHttpUrl('https://user:secret@tracking.example.com/pkg/42'), null)
    assert.equal(toSafeHttpUrl('https://user@tracking.example.com/pkg/42'), null)
    assert.equal(toSafeHttpUrl('javascript:alert(1)'), null)
    assert.equal(toSafeHttpUrl('data:text/html,<script>alert(1)</script>'), null)
    assert.equal(toSafeHttpUrl('//evil.example.com/track'), null)
    assert.equal(toSafeHttpUrl(''), null)
  })

  it('parses shipped and completed orders with tracking fields and artifact review fields', async () => {
    const mockListFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          orders: [
            {
              id: 'co_ship_1',
              order_no: 'CO_2026_0301',
              bundle_group_no: null,
              title: 'Platinum Solitaire',
              status: 'shipped',
              current_stage: 4,
              stage_started: true,
              sku: 'D4U-PLAT-1',
              currency_code: 'usd',
              product_total_cents: 320000,
              shipping_fee_cents: 5000,
              paid_total_cents: 325000,
              refunded_total_cents: 0,
              version: 6,
              shipping_carrier: 'DHL Express',
              tracking_number: 'DHL99887766',
              tracking_url: 'https://www.dhl.com/track?id=DHL99887766',
              shipped_at: '2026-12-10T08:00:00.000Z',
              completed_at: null,
            },
          ],
          count: 1,
          limit: 20,
          offset: 0,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )

    const listRes = await fetchCustomerOrders('jwt_client_1', { limit: 20, offset: 0 }, mockListFetch)
    assert.equal(listRes.orders[0].status, 'shipped')
    assert.equal(listRes.orders[0].shipping_carrier, 'DHL Express')
    assert.equal(listRes.orders[0].tracking_number, 'DHL99887766')
    assert.equal(listRes.orders[0].shipped_at, '2026-12-10T08:00:00.000Z')
    assert.equal(listRes.orders[0].completed_at, null)

    const mockDetailFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          order: {
            ...listRes.orders[0],
            status: 'completed',
            completed_at: '2026-12-12T15:30:00.000Z',
          },
          stages: [
            {
              stage_no: 4,
              label: 'Final Shipment',
              unlock_threshold_cents: 325000,
              is_already_unlocked: true,
              is_threshold_met: true,
              shortfall_cents: 0,
            },
          ],
          remaining_balance_cents: 0,
          artifacts: [
            {
              id: 'art_qc_1',
              stage: 3,
              kind: 'production_qc_photo',
              title: 'Final QC Photo',
              media_urls: ['https://cdn.example.com/qc.jpg'],
              customer_confirmed_at: '2026-12-09T14:00:00.000Z',
              review_status: 'approved',
              review_channel: 'staff_proxy',
              reviewed_at: '2026-12-09T14:00:00.000Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )

    const detailRes = await fetchCustomerOrderDetail('jwt_client_1', 'co_ship_1', mockDetailFetch)
    assert.equal(detailRes.order.status, 'completed')
    assert.equal(detailRes.order.completed_at, '2026-12-12T15:30:00.000Z')
    assert.equal(detailRes.artifacts[0].review_status, 'approved')
    assert.equal(detailRes.artifacts[0].review_channel, 'staff_proxy')
    assert.equal(detailRes.artifacts[0].review_note, undefined)
  })

  it('maps ORDER_SHIPPED conflict reason, parses can_ship fields, guards monotonic snapshots, and renders cancelled timeline stages accurately', async () => {
    assert.equal(
      describeConflictReason('ORDER_SHIPPED'),
      'This custom order has already shipped and is no longer payable. Please deselect it to continue.'
    )

    // Monotonic order snapshot check rejects stale GET responses for the same order
    assert.equal(shouldApplyOrderSnapshot(null, { id: 'co_1', version: 2 }), true)
    assert.equal(
      shouldApplyOrderSnapshot({ id: 'co_1', version: 4 }, { id: 'co_1', version: 3 }),
      false
    )
    assert.equal(
      shouldApplyOrderSnapshot({ id: 'co_1', version: 4 }, { id: 'co_1', version: 4 }),
      true
    )
    assert.equal(
      shouldApplyOrderSnapshot({ id: 'co_1', version: 4 }, { id: 'co_1', version: 5 }),
      true
    )
    assert.equal(
      shouldApplyOrderSnapshot({ id: 'co_1', version: 4 }, { id: 'co_2', version: 1 }),
      true
    )

    // Timeline stage state marks In Progress ONLY when orderStatus === 'active'
    const stage1 = { stage_no: 1 as const, is_already_unlocked: true, is_threshold_met: true }
    const stage2 = { stage_no: 2 as const, is_already_unlocked: true, is_threshold_met: true }
    const stage3 = { stage_no: 3 as const, is_already_unlocked: false, is_threshold_met: false }
    const stage4 = { stage_no: 4 as const, is_already_unlocked: true, is_threshold_met: true }

    const activeStage2 = resolveTimelineStageState(stage2, {
      currentStage: 2,
      stageStarted: true,
      orderStatus: 'active',
    })
    assert.equal(activeStage2.isCurrentActive, true)
    assert.equal(activeStage2.label, 'In Progress')

    const cancelledStage1 = resolveTimelineStageState(stage1, {
      currentStage: 2,
      stageStarted: true,
      orderStatus: 'cancelled',
    })
    assert.equal(cancelledStage1.isCurrentActive, false)
    assert.equal(cancelledStage1.isCancelledOrder, true)
    assert.equal(cancelledStage1.label, 'Unlocked')

    const cancelledStage2 = resolveTimelineStageState(stage2, {
      currentStage: 2,
      stageStarted: true,
      orderStatus: 'cancelled',
    })
    assert.equal(cancelledStage2.isCurrentActive, false)
    assert.equal(cancelledStage2.isCancelledOrder, true)
    assert.equal(cancelledStage2.label, 'Cancelled')
    assert.equal(cancelledStage2.variant, 'danger')

    const cancelledStage3 = resolveTimelineStageState(stage3, {
      currentStage: 2,
      stageStarted: true,
      orderStatus: 'cancelled',
    })
    assert.equal(cancelledStage3.isCurrentActive, false)
    assert.equal(cancelledStage3.label, 'Cancelled')

    const shippedStage4 = resolveTimelineStageState(stage4, {
      currentStage: 4,
      stageStarted: true,
      orderStatus: 'shipped',
    })
    assert.equal(shippedStage4.isCurrentActive, false)
    assert.equal(shippedStage4.label, 'Shipped')

    const completedStage4 = resolveTimelineStageState(stage4, {
      currentStage: 4,
      stageStarted: true,
      orderStatus: 'completed',
    })
    assert.equal(completedStage4.isCurrentActive, false)
    assert.equal(completedStage4.label, 'Delivered')

    // fetchCustomerOrderDetail preserves top-level can_ship and ship_blocked_reason
    const mockDetailFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          can_ship: false,
          ship_blocked_reason: 'FINAL_PAYMENT_REQUIRED_BEFORE_SHIP',
          order: {
            id: 'co_gate_1',
            order_no: 'CO_2026_0401',
            bundle_group_no: null,
            title: '2.0ct Cushion Ring',
            status: 'active',
            current_stage: 4,
            stage_started: true,
            sku: 'D4U-CUSTOM-RING',
            currency_code: 'usd',
            product_total_cents: 200000,
            shipping_fee_cents: 3500,
            paid_total_cents: 203500,
            refunded_total_cents: 10000,
            version: 7,
          },
          stages: [],
          remaining_balance_cents: 10000,
          artifacts: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    const detail = await fetchCustomerOrderDetail('jwt_client_1', 'co_gate_1', mockDetailFetch)
    assert.equal(detail.can_ship, false)
    assert.equal(detail.ship_blocked_reason, 'FINAL_PAYMENT_REQUIRED_BEFORE_SHIP')
  })
})

describe('next.config.ts security headers', () => {
  it('enforces Referrer-Policy: no-referrer and Cache-Control: no-store on card, custom-payment, and account routes', async () => {
    assert.equal(typeof nextConfig.headers, 'function')
    const rules = await nextConfig.headers!()
    const sources = rules.map((r) => r.source)
    assert.ok(sources.includes('/custom-payment-cards/:path*'))
    assert.ok(sources.includes('/custom-payment/:path*'))
    assert.ok(sources.includes('/account/:path*'))
    assert.equal(sources.includes('/payment/:path*'), false)
    for (const rule of rules) {
      const byKey = new Map(rule.headers.map((h) => [h.key, h.value]))
      assert.equal(byKey.get('Referrer-Policy'), 'no-referrer')
      assert.match(byKey.get('Cache-Control') ?? '', /no-store/)
    }
  })
})

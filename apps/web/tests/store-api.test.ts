import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  assertSessionStorageAvailable,
  buildCallbackRedirectLocation,
  buildSafeReturnPath,
  buildStatelessReturnConfirmPayload,
  CANCELLED_NO_REF_RETURN_MESSAGE,
  CANCELLED_ORDER_RETURN_MESSAGE,
  captureCardPaymentIntent,
  checkCardPayment,
  capturePaymentIntent,
  clearCardPaymentAttempt,
  clearLegacyCustomerSessionStorage,
  clearPaymentAttempt,
  clearPaymentContext,
  confirmStatelessPaymentReturn,
  createCardPaymentIntent,
  describeConflictReason,
  describeStoreError,
  fetchPaymentCard,
  formatPaymentCardItemKind,
  formatPaymentMethodLabel,
  getOrCreateCardPaymentAttempt,
  getOrCreatePaymentAttempt,
  hashBillingAddress,
  isAllowedOceanEndpoint,
  isAllowedOceanRedirectUrl,
  isAllowedPaypalEndpoint,
  isInternalCustomOrderNo,
  isOceanInstallmentProvider,
  isOceanProvider,
  isPaymentCardOceanAllowed,
  parseRetryAfterSeconds,
  resolveFallbackCardProvider,
  resolveOceanCheckoutUrl,
  resolvePaymentCardChannels,
  resolvePaymentCardItemTitle,
  resolvePaymentContext,
  resolveTimelineStageState,
  runStatelessReturnCheck,
  sanitizeBillingAddress,
  savePaymentContext,
  shouldApplyOrderSnapshot,
  shouldClearCardAttemptOnConflict,
  StoreApiError,
  submitOceanCheckoutForm,
  toSafeHttpUrl,
  validateBillingAddress,
  validateBillingAddressFields,
  type MemoryPaymentAttempt,
  type PaymentCardPolicy,
  type StorageLike,
} from '../src/lib/store-api.ts'
import {
  captureBffOrderPaymentIntent,
  createBffOrderPaymentIntent,
  fetchBffCustomOrderDetail,
  fetchBffCustomOrders,
  loginWithAccountPassword,
  reviewBffOrderArtifact,
} from '../src/lib/account-api.ts'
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

describe('unified Phase 4B BFF account login (zero WordPress branch, zero browser JWT)', () => {
  it('posts email + password strictly to /account/api/auth/password/login with same-origin credentials and never calls legacy auth providers', async () => {
    const calledUrls: string[] = []
    let capturedInit: RequestInit | undefined
    const mockFetch: typeof fetch = async (input, init) => {
      calledUrls.push(String(input))
      capturedInit = init
      return new Response(
        JSON.stringify({
          authenticated: true,
          customer: {
            id: 'cus_1',
            email: 'client@example.com',
            first_name: 'Evelyn',
            last_name: 'Sterling',
            phone: null,
            has_password: true,
            linked_providers: [],
            active_session_count: 1,
            custom_orders_summary: {
              active_count: 1,
              pending_review_count: 0,
              unpaid_balance_cents: 50000,
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const result = await loginWithAccountPassword(
      { email: ' Client@Example.com ', password: 'Secret123!' },
      mockFetch
    )
    assert.equal(result.authenticated, true)
    assert.equal(result.customer.email, 'client@example.com')
    assert.equal(calledUrls.length, 1)
    assert.equal(calledUrls[0], '/account/api/auth/password/login')
    assert.equal(capturedInit?.credentials, 'same-origin')
    assert.equal(
      calledUrls.some((u) => u.includes('wordpress') || u.includes('customer-emailpass')),
      false
    )
  })

  it('surfaces 401 INVALID_CREDENTIALS cleanly without falling back to any legacy provider', async () => {
    const calledUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      calledUrls.push(String(input))
      return new Response(
        JSON.stringify({ code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      )
    }

    await assert.rejects(
      () =>
        loginWithAccountPassword(
          { email: 'client@example.com', password: 'wrong' },
          mockFetch
        ),
      (err: unknown) =>
        err instanceof StoreApiError &&
        err.status === 401 &&
        err.code === 'INVALID_CREDENTIALS'
    )
    assert.equal(calledUrls.length, 1)
    assert.equal(calledUrls[0], '/account/api/auth/password/login')
  })
})

describe('return_path security, callback sanitizer, and gateway endpoint allowlists', () => {
  it('builds a same-origin /pay/callback path that never contains the private card token', () => {
    const secretToken = 'secret_card_token_abc123456789'
    const path = buildSafeReturnPath('card', undefined, {
      cardToken: secretToken,
    })
    assert.equal(path, '/pay/callback?target=card')
    assert.equal(path.includes(secretToken), false)

    const orderPath = buildSafeReturnPath('order', undefined, {
      orderId: 'co_42',
    })
    assert.equal(orderPath, '/pay/callback?target=order&order_id=co_42')
  })

  it('throws if a card token would ever appear in the generated return_path', () => {
    assert.throws(() =>
      buildSafeReturnPath('card', 'secret_tok', { cardToken: 'secret_tok' })
    )
  })

  it('allowlists safe params in /pay/callback redirect builder and strips arbitrary query flags', () => {
    const params = new URLSearchParams(
      'ref=rt_sample&target=card&evil=1&payment_status=1&success=true&order_number=evil'
    )
    assert.equal(
      buildCallbackRedirectLocation(params),
      '/pay/return?ref=rt_sample&target=card'
    )

    const paypalParams = new URLSearchParams(
      'ref=rt_paypal_1&target=card&token=EC-123&PayerID=PAYER999&evil=dropme'
    )
    assert.equal(
      buildCallbackRedirectLocation(paypalParams),
      '/pay/return?ref=rt_paypal_1&target=card&token=EC-123&PayerID=PAYER999'
    )

    const cancelledParams = new URLSearchParams(
      'ref=rt_cancel_1&target=card&cancelled=true&extra=no'
    )
    assert.equal(
      buildCallbackRedirectLocation(cancelledParams),
      '/pay/return?ref=rt_cancel_1&target=card&cancelled=1'
    )

    const orderParams = new URLSearchParams(
      'ref=rt_xyz&target=order&order_id=co_9&payment_status=1'
    )
    assert.equal(
      buildCallbackRedirectLocation(orderParams),
      '/pay/return?ref=rt_xyz&target=order&order_id=co_9'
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

  it('clearLegacyCustomerSessionStorage removes leftover JWT keys while preserving pending payment contexts', () => {
    const storage = createMemoryStorage()
    storage.setItem('d4u_custom_customer_jwt', 'stale_jwt_123')
    storage.setItem('d4u_custom_customer_email', 'legacy@example.com')
    savePaymentContext(
      {
        intent_id: 'pi_keep_1',
        ref: 'ref_keep_1',
        target: 'order',
        order_id: 'co_keep_1',
        amount_cents: 50000,
        currency_code: 'usd',
        payment_provider: 'paypal_ppcp',
        created_at: '2026-12-10T12:00:00.000Z',
      },
      storage
    )

    clearLegacyCustomerSessionStorage(storage)
    assert.equal(storage.getItem('d4u_custom_customer_jwt'), null)
    assert.equal(storage.getItem('d4u_custom_customer_email'), null)
    assert.equal(resolvePaymentContext({ ref: 'ref_keep_1' }, storage)?.intent_id, 'pi_keep_1')
  })
})

describe('Oceanpayment Hosted billing validation, billing hash, and inFlightCaptures deduplication', () => {
  it('enforces US/CA state requirement, payer billing email validation/hash, and Hosted field length limits without leaking PII', () => {
    const baseUs = {
      first_name: ' Evelyn ',
      last_name: ' Sterling ',
      email: ' Payer@Example.com ',
      address_1: ' 725 Fifth Ave ',
      phone: ' +12125550194 ',
      country_code: 'us',
      province: 'NY',
      ip: '1.2.3.4',
    } as Record<string, string>

    const sanitizedCard = sanitizeBillingAddress(baseUs, { includeEmail: true })
    assert.equal(sanitizedCard.email, 'payer@example.com')
    assert.equal('ip' in sanitizedCard, false)
    assert.equal(sanitizedCard.country_code, 'US')
    assert.equal(
      validateBillingAddress(sanitizedCard, { requireEmail: true }),
      null
    )

    // Single-order sanitization omits billing email
    const sanitizedOrder = sanitizeBillingAddress(baseUs, { includeEmail: false })
    assert.equal('email' in sanitizedOrder, false)
    assert.equal(validateBillingAddress(sanitizedOrder), null)

    // Missing or invalid payer email fails when requireEmail: true
    assert.ok(
      validateBillingAddressFields(
        { ...sanitizedCard, email: '' },
        { requireEmail: true }
      ).email
    )
    assert.ok(
      validateBillingAddressFields(
        { ...sanitizedCard, email: 'not-an-email' },
        { requireEmail: true }
      ).email
    )
    assert.ok(
      validateBillingAddressFields(
        { ...sanitizedCard, email: `${'a'.repeat(42)}@example.com` },
        { requireEmail: true }
      ).email
    )

    // Missing province for US or CA must fail
    const missingUsState = validateBillingAddressFields({
      ...sanitizedCard,
      province: '',
    })
    assert.ok(missingUsState.province)
    const missingCaProvince = validateBillingAddressFields({
      ...sanitizedCard,
      country_code: 'CA',
      province: '',
    })
    assert.ok(missingCaProvince.province)

    // GB without province is allowed
    assert.equal(
      validateBillingAddress({ ...sanitizedCard, country_code: 'GB', province: '' }),
      null
    )

    // >50 chars first_name must fail
    const overlongName = validateBillingAddressFields({
      ...sanitizedCard,
      first_name: 'A'.repeat(51),
    })
    assert.ok(overlongName.first_name)

    // Combined address_1 + address_2 > 500 chars must fail
    const overlongAddress = validateBillingAddressFields({
      ...sanitizedCard,
      address_1: 'X'.repeat(300),
      address_2: 'Y'.repeat(205),
    })
    assert.ok(overlongAddress.address_1)

    // Deterministic non-PII billing hash changes whenever any billing field (including email) changes
    const hash1 = hashBillingAddress(sanitizedCard)
    const hash2 = hashBillingAddress({
      ...sanitizedCard,
      first_name: '  Evelyn  ',
      email: '  PAYER@EXAMPLE.COM  ',
    })
    const hash3 = hashBillingAddress({
      ...sanitizedCard,
      address_1: '726 Fifth Ave',
    })
    const hash4 = hashBillingAddress({
      ...sanitizedCard,
      email: 'partner@example.com',
    })
    assert.equal(hash1, hash2)
    assert.notEqual(hash1, hash3)
    assert.notEqual(hash1, hash4)
    assert.equal(hash1.includes('Evelyn'), false)
    assert.equal(hash1.includes('payer@example.com'), false)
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
          return_path: `/pay/callback?token=${secretToken}`,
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
          return_ref: 'rt_1234567890123456789012345678901234567890123',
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
        idempotency_key: 'idem_1',
        return_path: '/pay/callback?target=card',
      },
      mockFetch
    )

    assert.equal(intent.id, 'pi_123')
    assert.equal(
      intent.return_ref,
      'rt_1234567890123456789012345678901234567890123'
    )
    assert.ok(
      capturedUrl.endsWith(
        `/store/payment-cards/${secretToken}/payment-intents`
      )
    )
    assert.equal('Authorization' in capturedHeaders, false)
    assert.equal('X-Custom-Payment-Card-Token' in capturedHeaders, false)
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

  it('routes single-order intents through BFF /account/api/custom-orders/:id/payment-intents with same-origin cookie and zero browser Bearer header', async () => {
    let capturedUrl = ''
    let capturedHeaders: Record<string, string> = {}
    let capturedBody: Record<string, unknown> = {}
    let capturedCredentials: RequestCredentials | undefined

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input)
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>
      capturedCredentials = init?.credentials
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

    const intent = await createBffOrderPaymentIntent(
      'co_999',
      {
        payment_provider: 'ocean_card',
        payment_mode: 'partial',
        currency_code: 'usd',
        amount_cents: 50000,
        expected_version: 3,
        idempotency_key: 'idem_ord_1',
        return_path: '/pay/callback?target=order&order_id=co_999',
        billing_address: {
          first_name: 'Evelyn',
          last_name: 'Sterling',
          email: 'ignored-for-single-order@example.com',
          address_1: '725 Fifth Ave',
          phone: '+12125550194',
          country_code: 'us',
          province: 'NY',
        },
      },
      mockFetch
    )

    assert.equal(intent.id, 'pi_ord_1')
    assert.equal(capturedUrl, '/account/api/custom-orders/co_999/payment-intents')
    assert.equal(capturedCredentials, 'same-origin')
    assert.equal('Authorization' in capturedHeaders, false)
    assert.equal(capturedHeaders['Idempotency-Key'], 'idem_ord_1')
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

  it('preserves masked_customer_email, target_type, label, item_kind, and paid receipt from GET /store/payment-cards/:token without Bearer auth', async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const headers = (init?.headers ?? {}) as Record<string, string>
      assert.ok(url.endsWith('/store/payment-cards/tok_card_label_1'))
      assert.equal('Authorization' in headers, false)
      assert.equal('X-Custom-Payment-Card-Token' in headers, false)
      return new Response(
        JSON.stringify({
          card_no: 'CPC_2026_001',
          status: 'paid',
          effective_status: 'paid',
          masked_customer_email: 'a***@gmail.com',
          currency_code: 'usd',
          total_amount_cents: 185000,
          suggested_total_cents: 185000,
          expires_at: '2026-12-31T23:59:59.000Z',
          ocean_over_limit: false,
          ocean_exempt: false,
          receipt: {
            amount_cents: 185000,
            currency_code: 'usd',
            payment_method: 'paypal_ppcp',
            masked_customer_email: 'a***@gmail.com',
            paid_at: '2026-12-10T10:30:00.000Z',
            items: [
              {
                order_no: 'CO_2026_0101',
                title: '2.0ct Oval Halo Engagement Ring',
                amount_cents: 85000,
              },
            ],
          },
          items: [
            {
              target_type: 'custom_draft',
              custom_order_id: 'co_1',
              custom_order_no: 'CO_2026_0101',
              label: '2.0ct Oval Halo Engagement Ring',
              item_kind: 'new_draft_deposit',
              amount_cents: 85000,
              suggested_amount_cents: 85000,
              allow_customer_deselect: false,
            },
            {
              target_type: 'custom_order',
              custom_order_id: 'co_2',
              custom_order_no: 'CO_2026_0102',
              label: '18K Rose Gold Pavé Eternity Band',
              item_kind: 'active_order_installment',
              amount_cents: 60000,
              suggested_amount_cents: 60000,
              allow_customer_deselect: true,
            },
            {
              target_type: 'custom_order',
              custom_order_id: 'co_3',
              custom_order_no: 'CO_2026_0103',
              item_kind: 'active_order_balance',
              amount_cents: 40000,
              suggested_amount_cents: 40000,
              allow_customer_deselect: true,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const card = await fetchPaymentCard('tok_card_label_1', mockFetch)
    assert.equal(card.masked_customer_email, 'a***@gmail.com')
    assert.equal(card.receipt?.amount_cents, 185000)
    assert.equal(card.receipt?.masked_customer_email, 'a***@gmail.com')
    assert.equal(card.receipt?.items[0].title, '2.0ct Oval Halo Engagement Ring')
    assert.equal(formatPaymentMethodLabel(card.receipt?.payment_method), 'PayPal')
    assert.equal(card.items.length, 3)
    assert.equal(card.items[0].target_type, 'custom_draft')
    assert.equal(card.items[1].target_type, 'custom_order')

    assert.equal(card.items[0].label, '2.0ct Oval Halo Engagement Ring')
    assert.equal(card.items[0].item_kind, 'new_draft_deposit')
    assert.equal(
      resolvePaymentCardItemTitle(card.items[0]),
      '2.0ct Oval Halo Engagement Ring'
    )
    assert.equal(
      formatPaymentCardItemKind(card.items[0].item_kind),
      'Design Deposit'
    )
    assert.equal(formatPaymentCardItemKind('draft_deposit'), 'Design Deposit')
    assert.equal(isInternalCustomOrderNo('CO_550e8400-e29b-41d4-a716-446655440000'), true)
    assert.equal(isInternalCustomOrderNo('CO_0195a1b2c3d47e8f9a0b1c2d3e4f5a6b'), true)
    assert.equal(isInternalCustomOrderNo('550e8400-e29b-41d4-a716-446655440000'), true)
    assert.equal(isInternalCustomOrderNo(''), true)
    assert.equal(isInternalCustomOrderNo('D4U-2026-297'), false)
    assert.equal(isInternalCustomOrderNo('CO-2026-8841'), false)
    assert.equal(isInternalCustomOrderNo('CO_2026_0101'), false)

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

  it('reviewBffOrderArtifact sends only decision/review_note via BFF without Bearer auth, omits blank notes, and handles 409/401', async () => {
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
    } as unknown as Parameters<typeof reviewBffOrderArtifact>[2]

    const approved = await reviewBffOrderArtifact(
      'co_review_1',
      'art_1',
      smuggledPayload,
      mockFetch
    )
    assert.equal(approved.artifact.review_status, 'approved')
    assert.equal(approved.artifact.review_channel, 'customer_self')
    assert.equal(approved.order.current_stage, 2)
    assert.equal(calls.length, 1)
    assert.equal(
      calls[0].url,
      '/account/api/custom-orders/co_review_1/artifacts/art_1/review'
    )
    assert.equal(calls[0].method, 'POST')
    assert.equal('Authorization' in calls[0].headers, false)
    assert.deepEqual(calls[0].body, {
      decision: 'approved',
      review_note: 'Love the gallery profile',
    })

    // Blank review_note MUST be omitted (never sent as "")
    await reviewBffOrderArtifact(
      'co_review_1',
      'art_1',
      { decision: 'approved', review_note: '   ' },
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
        reviewBffOrderArtifact(
          'co_review_1',
          'art_1',
          { decision: 'revision_requested', review_note: 'Need thinner band' },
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
      new Response(JSON.stringify({ code: 'AUTH_REQUIRED', message: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    await assert.rejects(
      () =>
        reviewBffOrderArtifact(
          'co_review_1',
          'art_1',
          { decision: 'approved' },
          unauthorizedFetch
        ),
      (err: unknown) =>
        err instanceof StoreApiError &&
        err.status === 401 &&
        err.code === 'AUTH_REQUIRED'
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

    const listRes = await fetchBffCustomOrders({ limit: 20, offset: 0 }, mockListFetch)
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

    const detailRes = await fetchBffCustomOrderDetail('co_ship_1', mockDetailFetch)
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
    const detail = await fetchBffCustomOrderDetail('co_gate_1', mockDetailFetch)
    assert.equal(detail.can_ship, false)
    assert.equal(detail.ship_blocked_reason, 'FINAL_PAYMENT_REQUIRED_BEFORE_SHIP')

    // Single-order capture routes through BFF with StrictMode deduplication and zero Bearer header
    let bffCapCalls = 0
    let bffCapUrl = ''
    let bffCapHeaders: Record<string, string> = {}
    let resolveBffCap!: (res: Response) => void
    const deferredBffCap: typeof fetch = (input, init) => {
      bffCapCalls += 1
      bffCapUrl = String(input)
      bffCapHeaders = (init?.headers ?? {}) as Record<string, string>
      return new Promise<Response>((resolve) => {
        resolveBffCap = resolve
      })
    }
    const cp1 = captureBffOrderPaymentIntent('co_gate_1', 'pi_bff_1', deferredBffCap)
    const cp2 = captureBffOrderPaymentIntent('co_gate_1', 'pi_bff_1', deferredBffCap)
    assert.equal(bffCapCalls, 1)
    resolveBffCap(
      new Response(
        JSON.stringify({
          tranche_id: 'tr_bff_1',
          order: { id: 'co_gate_1', order_no: 'CO_2026_0401' },
          remaining_balance_cents: 0,
          is_fully_paid: true,
          highest_threshold_met_stage_no: 4,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )
    const [cr1, cr2] = await Promise.all([cp1, cp2])
    assert.deepEqual(cr1, cr2)
    assert.equal(
      bffCapUrl,
      '/account/api/custom-orders/co_gate_1/payment-intents/pi_bff_1/capture'
    )
    assert.equal('Authorization' in bffCapHeaders, false)
  })
})

describe('Phase 4A stateless return confirmation & top-level card capture', () => {
  it('confirmStatelessPaymentReturn posts only allowlisted fields without Bearer/cardToken and deduplicates concurrent StrictMode calls', async () => {
    let calls = 0
    let capturedUrl = ''
    let capturedHeaders: Record<string, string> = {}
    let capturedBody: Record<string, unknown> = {}
    let resolveFetch!: (res: Response) => void

    const deferredFetch: typeof fetch = (input, init) => {
      calls += 1
      capturedUrl = String(input)
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve
      })
    }

    const smuggled = {
      return_ref: 'rt_1234567890123456789012345678901234567890123',
      provider_token: 'EC-PAYPAL-1',
      payer_id: 'PAYER_ABC',
      evil_field: 'should_not_be_sent',
    } as unknown as Parameters<typeof confirmStatelessPaymentReturn>[0]

    const p1 = confirmStatelessPaymentReturn(smuggled, deferredFetch)
    const p2 = confirmStatelessPaymentReturn(smuggled, deferredFetch)
    assert.equal(calls, 1)

    resolveFetch(
      new Response(
        JSON.stringify({
          status: 'settled',
          receipt: {
            amount_cents: 120000,
            currency_code: 'usd',
            payment_method: 'paypal_ppcp',
            masked_customer_email: 'a***@gmail.com',
            paid_at: '2026-12-10T12:00:00.000Z',
            items: [
              {
                order_no: 'CO_2026_0501',
                title: '18K Oval Diamond Ring',
                amount_cents: 120000,
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )

    const [r1, r2] = await Promise.all([p1, p2])
    assert.deepEqual(r1, r2)
    assert.equal(r1.status, 'settled')
    if (r1.status === 'settled') {
      assert.equal(r1.receipt.masked_customer_email, 'a***@gmail.com')
      assert.equal(r1.receipt.items[0].order_no, 'CO_2026_0501')
    }
    assert.ok(capturedUrl.endsWith('/store/payment-cards/returns/confirm'))
    assert.equal('Authorization' in capturedHeaders, false)
    assert.deepEqual(capturedBody, {
      return_ref: 'rt_1234567890123456789012345678901234567890123',
      provider_token: 'EC-PAYPAL-1',
      payer_id: 'PAYER_ABC',
    })
  })

  it('confirmStatelessPaymentReturn parses 429 Retry-After, 401 AUTH_REQUIRED, 422 INVALID_PAYMENT_REFERENCE, and 404 NOT_FOUND', async () => {
    assert.equal(parseRetryAfterSeconds('45'), 45)
    assert.equal(
      parseRetryAfterSeconds(
        'Thu, 10 Dec 2026 12:01:00 GMT',
        Date.parse('2026-12-10T12:00:15.000Z')
      ),
      45
    )

    const rateLimitFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ code: 'RATE_LIMITED', message: 'Slow down' }), {
        status: 429,
        headers: {
          'Content-Type': 'application/json',
          'Retry-After': '30',
        },
      })
    await assert.rejects(
      () =>
        confirmStatelessPaymentReturn(
          { return_ref: 'rt_rate_limit_test' },
          rateLimitFetch
        ),
      (err: unknown) => {
        assert.ok(err instanceof StoreApiError)
        assert.equal(err.status, 429)
        assert.equal(err.retryAfterSeconds, 30)
        assert.match(describeStoreError(err, { phase: 'capture' }), /30 seconds/)
        return true
      }
    )

    const authReqFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          code: 'AUTH_REQUIRED',
          message: 'Sign in to confirm this order',
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      )
    await assert.rejects(
      () =>
        confirmStatelessPaymentReturn(
          { return_ref: 'rt_order_only_test' },
          authReqFetch
        ),
      (err: unknown) => {
        assert.ok(err instanceof StoreApiError)
        assert.equal(err.status, 401)
        assert.equal(err.code, 'AUTH_REQUIRED')
        assert.match(describeStoreError(err, { phase: 'capture' }), /sign in/i)
        return true
      }
    )

    const mismatchFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          code: 'INVALID_PAYMENT_REFERENCE',
          message: 'Provider reference does not match',
        }),
        { status: 422, headers: { 'Content-Type': 'application/json' } }
      )
    await assert.rejects(
      () =>
        confirmStatelessPaymentReturn(
          { return_ref: 'rt_bad_paypal_tok', provider_token: 'WRONG' },
          mismatchFetch
        ),
      (err: unknown) => {
        assert.ok(err instanceof StoreApiError)
        assert.equal(err.status, 422)
        assert.equal(err.code, 'INVALID_PAYMENT_REFERENCE')
        assert.match(describeStoreError(err, { phase: 'capture' }), /does not match/i)
        return true
      }
    )
  })

  it('captureCardPaymentIntent posts {} to /store/payment-cards/:token/payment-intents/:intentId/capture without Bearer auth', async () => {
    let capturedUrl = ''
    let capturedBody = ''
    let capturedHeaders: Record<string, string> = {}

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input)
      capturedBody = String(init?.body ?? '')
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>
      return new Response(
        JSON.stringify({
          status: 'settled',
          receipt: {
            amount_cents: 50000,
            currency_code: 'usd',
            payment_method: 'paypal_ppcp',
            masked_customer_email: 'b***@example.com',
            paid_at: '2026-12-10T12:15:00.000Z',
            items: [
              { order_no: 'CO_2026_0601', title: 'Gold Band', amount_cents: 50000 },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const res = await captureCardPaymentIntent('tok_cap_1', 'pi_cap_1', mockFetch)
    assert.equal(res.status, 'settled')
    assert.equal(res.receipt.amount_cents, 50000)
    assert.ok(
      capturedUrl.endsWith('/store/payment-cards/tok_cap_1/payment-intents/pi_cap_1/capture')
    )
    assert.equal(capturedBody, '{}')
    assert.equal('Authorization' in capturedHeaders, false)
  })

  it('formatPaymentMethodLabel maps backend credit_card, apple_pay, paypal, and paypal_pay_in_4 cleanly for receipts', async () => {
    assert.equal(formatPaymentMethodLabel('credit_card'), 'Credit Card')
    assert.equal(formatPaymentMethodLabel('CREDIT_CARD'), 'Credit Card')
    assert.equal(formatPaymentMethodLabel('apple_pay'), 'Apple Pay')
    assert.equal(formatPaymentMethodLabel('APPLE_PAY'), 'Apple Pay')
    assert.equal(formatPaymentMethodLabel('paypal'), 'PayPal')
    assert.equal(formatPaymentMethodLabel('paypal_ppcp'), 'PayPal')
    assert.equal(formatPaymentMethodLabel('paypal_pay_in_4'), 'PayPal Pay in 4')
    assert.equal(formatPaymentMethodLabel('ocean_card'), 'Credit / Debit Card')
    assert.equal(formatPaymentMethodLabel('ocean_applepay'), 'Apple Pay')
    assert.equal(formatPaymentMethodLabel('klarna'), 'Klarna')
    assert.equal(formatPaymentMethodLabel('afterpay'), 'Afterpay')
    assert.equal(formatPaymentMethodLabel('KLARNA'), 'Klarna')
    assert.equal(formatPaymentMethodLabel('AFTERPAY'), 'Afterpay')

    // Receipt formatting renders clean human labels instead of raw snake_case strings
    const receiptFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          status: 'settled',
          receipt: {
            amount_cents: 95000,
            currency_code: 'usd',
            payment_method: 'credit_card',
            masked_customer_email: 'c***@example.com',
            paid_at: '2026-12-10T14:00:00.000Z',
            items: [{ order_no: 'CO_2026_0701', title: '18K Sapphire Ring', amount_cents: 95000 }],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    const settledCredit = await confirmStatelessPaymentReturn(
      { return_ref: 'rt_credit_card_receipt_test' },
      receiptFetch
    )
    assert.equal(settledCredit.status, 'settled')
    if (settledCredit.status === 'settled') {
      const renderedLine = `${formatPaymentMethodLabel(settledCredit.receipt.payment_method)} · Paid`
      assert.equal(renderedLine, 'Credit Card · Paid')
      assert.equal(renderedLine.includes('credit_card'), false)
    }

    const applePayReceiptFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          status: 'settled',
          receipt: {
            amount_cents: 75000,
            currency_code: 'usd',
            payment_method: 'apple_pay',
            masked_customer_email: 'd***@example.com',
            paid_at: '2026-12-10T14:15:00.000Z',
            items: [{ order_no: 'CO_2026_0702', title: 'Diamond Studs', amount_cents: 75000 }],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    const settledApple = await confirmStatelessPaymentReturn(
      { return_ref: 'rt_apple_pay_receipt_test' },
      applePayReceiptFetch
    )
    assert.equal(settledApple.status, 'settled')
    if (settledApple.status === 'settled') {
      const renderedLine = `${formatPaymentMethodLabel(settledApple.receipt.payment_method)} · Paid`
      assert.equal(renderedLine, 'Apple Pay · Paid')
      assert.equal(renderedLine.includes('apple_pay'), false)
    }
  })

  it('checks the previous payment on cancellation and preserves pending and error outcomes for retry', async () => {
    const sampleReceipt = {
      amount_cents: 120000,
      currency_code: 'usd',
      payment_method: 'credit_card',
      masked_customer_email: 'e***@example.com',
      paid_at: '2026-12-10T15:00:00.000Z',
      items: [{ order_no: 'CO_2026_0801', title: 'Emerald Pendant', amount_cents: 120000 }],
    }

    // 1. pending -> retrying resets to false -> Check Status Again -> settled
    const retryingHistory1: boolean[] = []
    let attempt1 = 0
    const pendingThenSettledConfirm: typeof confirmStatelessPaymentReturn = async () => {
      attempt1 += 1
      if (attempt1 === 1) return { status: 'pending' }
      return { status: 'settled', receipt: sampleReceipt }
    }

    const firstPending = await runStatelessReturnCheck(
      { returnRef: 'rt_pending_retry', providerToken: 'EC-1', payerId: 'P1' },
      {
        confirmFn: pendingThenSettledConfirm,
        onRetryingChange: (val) => retryingHistory1.push(val),
      }
    )
    assert.equal(firstPending.kind, 'pending')
    assert.deepEqual(retryingHistory1, [true, false])

    const secondSettled = await runStatelessReturnCheck(
      { returnRef: 'rt_pending_retry', providerToken: 'EC-1', payerId: 'P1' },
      {
        confirmFn: pendingThenSettledConfirm,
        onRetryingChange: (val) => retryingHistory1.push(val),
      }
    )
    assert.equal(secondSettled.kind, 'settled')
    assert.deepEqual(retryingHistory1, [true, false, true, false])

    // 2. 429 Retry-After -> retrying resets to false with canRetry: true -> retry succeeds
    const retryingHistory2: boolean[] = []
    let attempt2 = 0
    const rateLimitThenSettledConfirm: typeof confirmStatelessPaymentReturn = async () => {
      attempt2 += 1
      if (attempt2 === 1) {
        throw new StoreApiError(429, 'RATE_LIMITED', 'Too many requests', undefined, 15)
      }
      return { status: 'settled', receipt: sampleReceipt }
    }

    const rateLimited = await runStatelessReturnCheck(
      { returnRef: 'rt_429_retry' },
      {
        confirmFn: rateLimitThenSettledConfirm,
        onRetryingChange: (val) => retryingHistory2.push(val),
      }
    )
    assert.equal(rateLimited.kind, 'error')
    if (rateLimited.kind === 'error') {
      assert.equal(rateLimited.canRetry, true)
      assert.match(rateLimited.message, /15 seconds/)
    }
    assert.deepEqual(retryingHistory2, [true, false])

    const recovered = await runStatelessReturnCheck(
      { returnRef: 'rt_429_retry' },
      {
        confirmFn: rateLimitThenSettledConfirm,
        onRetryingChange: (val) => retryingHistory2.push(val),
      }
    )
    assert.equal(recovered.kind, 'settled')
    assert.deepEqual(retryingHistory2, [true, false, true, false])

    // A cancellation return omits the fields that authorize a new capture.
    assert.deepEqual(
      buildStatelessReturnConfirmPayload({
        returnRef: 'rt_cancel_checkout',
        providerToken: 'EC-CANCEL-TOKEN',
        payerId: 'PAYER_1',
        cancelled: true,
      }),
      { return_ref: 'rt_cancel_checkout', cancelled: true }
    )
    assert.deepEqual(
      buildStatelessReturnConfirmPayload({
        returnRef: 'rt_normal_capture',
        providerToken: 'EC-NORMAL-TOKEN',
        payerId: 'PAYER_2',
      }),
      {
        return_ref: 'rt_normal_capture',
        provider_token: 'EC-NORMAL-TOKEN',
        payer_id: 'PAYER_2',
      }
    )

    const seenCancelledPayloads: Array<Record<string, unknown>> = []
    const cancelledPendingHistory: boolean[] = []
    const cancelledPending = await runStatelessReturnCheck(
      {
        returnRef: 'rt_cancel_1',
        providerToken: 'EC-SHOULD-BE-OMITTED',
        payerId: 'PAYER-SHOULD-BE-OMITTED',
        isExplicitlyCancelled: true,
      },
      {
        confirmFn: async (payload) => {
          seenCancelledPayloads.push(payload as unknown as Record<string, unknown>)
          return { status: 'pending' }
        },
        onRetryingChange: (val) => cancelledPendingHistory.push(val),
      }
    )
    assert.deepEqual(seenCancelledPayloads, [{ return_ref: 'rt_cancel_1', cancelled: true }])
    assert.equal(cancelledPending.kind, 'pending')
    assert.equal(cancelledPending.cleanupLocal, false)
    assert.deepEqual(cancelledPendingHistory, [true, false])

    const cancelled = await runStatelessReturnCheck(
      { returnRef: 'rt_cancel_1', isExplicitlyCancelled: true },
      { confirmFn: async () => ({ status: 'cancelled',safe_to_retry:true }) }
    )
    assert.equal(cancelled.kind, 'cancelled')
    assert.equal(cancelled.cleanupLocal, true)

    // Neutral cancelled messages for order & no-ref also never make unverified non-charge guarantees
    assert.equal(/no charge was finalized|not been charged/i.test(CANCELLED_ORDER_RETURN_MESSAGE), false)
    assert.equal(/no charge was finalized|not been charged/i.test(CANCELLED_NO_REF_RETURN_MESSAGE), false)

    // If PayPal/external settlement actually completed despite cancelled=1, receipt is shown!
    const cancelledButSettled = await runStatelessReturnCheck(
      {
        returnRef: 'rt_cancel_actually_settled',
        providerToken: 'EC-OMITTED',
        isExplicitlyCancelled: true,
      },
      {
        confirmFn: async (payload) => {
          assert.deepEqual(payload, { return_ref: 'rt_cancel_actually_settled', cancelled: true })
          return { status: 'settled', receipt: sampleReceipt }
        },
      }
    )
    assert.equal(cancelledButSettled.kind, 'settled')

    // A failed gateway check keeps the previous checkout pending verification.
    const cancelledUnavailable = await runStatelessReturnCheck(
      {
        returnRef: 'rt_cancel_503',
        providerToken: 'EC-OMITTED',
        isExplicitlyCancelled: true,
      },
      {
        confirmFn: async () => {
          throw new StoreApiError(503, 'GATEWAY_UNAVAILABLE', 'Temporarily unavailable')
        },
      }
    )
    assert.equal(cancelledUnavailable.kind, 'error')
  })

  it('CardCheckoutClient in-memory idempotency fallback clears ONLY on explicit 409 conflicts and preserves keys on 5xx/network errors', () => {
    const blockedStorage = createThrowingStorage()
    const inMemory = new Map<string, MemoryPaymentAttempt>()
    const scope = 'card:CPC_WEBVIEW_1'
    const fingerprint = JSON.stringify({
      card_no: 'CPC_WEBVIEW_1',
      provider: 'paypal_ppcp',
      selected: ['co_1'],
      overrides: {},
    })

    // First attempt falls back to in-memory map and reuses key across retries
    const first = getOrCreateCardPaymentAttempt(scope, fingerprint, inMemory, blockedStorage)
    const retry = getOrCreateCardPaymentAttempt(scope, fingerprint, inMemory, blockedStorage)
    assert.equal(retry.idempotencyKey, first.idempotencyKey)
    assert.equal(retry.returnRef, first.returnRef)

    // Network/5xx/429/indeterminate 409 errors MUST NOT clear the idempotency key
    assert.equal(shouldClearCardAttemptOnConflict(new TypeError('Failed to fetch')), false)
    assert.equal(shouldClearCardAttemptOnConflict(new StoreApiError(502, 'SESSION_FAILED', 'Bad gateway')), false)
    assert.equal(shouldClearCardAttemptOnConflict(new StoreApiError(503, 'GATEWAY_UNAVAILABLE', 'Down')), false)
    assert.equal(shouldClearCardAttemptOnConflict(new StoreApiError(429, 'RATE_LIMITED', 'Slow down')), false)
    assert.equal(shouldClearCardAttemptOnConflict(new StoreApiError(409, 'PAYMENT_PENDING', 'Pending')), false)
    assert.equal(shouldClearCardAttemptOnConflict(new StoreApiError(409, 'SESSION_NOT_READY', 'Not ready')), false)

    // Explicit 409 card/intent conflicts MUST clear the matching in-memory attempt
    assert.equal(
      shouldClearCardAttemptOnConflict(new StoreApiError(409, 'PAYMENT_CONFLICT', 'Payment intent has expired')),
      true
    )
    assert.equal(
      shouldClearCardAttemptOnConflict(
        new StoreApiError(409, 'COMBINED_PAYMENT_CONFLICT', 'Card conflict', [
          { custom_order_id: 'co_1', reason: 'REMAINING_BALANCE_CHANGED' },
        ])
      ),
      true
    )
    assert.equal(
      shouldClearCardAttemptOnConflict(new StoreApiError(409, 'CARD_EXPIRED', 'Card expired')),
      true
    )

    // Mismatched returnRef does NOT delete current in-memory entry
    clearCardPaymentAttempt(scope, inMemory, { returnRef: 'ref_unrelated' }, blockedStorage)
    assert.equal(inMemory.has(scope), true)

    // Matching returnRef clears in-memory entry so retry issues a fresh idempotency key
    clearCardPaymentAttempt(scope, inMemory, { returnRef: first.returnRef }, blockedStorage)
    assert.equal(inMemory.has(scope), false)

    const freshAfterConflict = getOrCreateCardPaymentAttempt(
      scope,
      fingerprint,
      inMemory,
      blockedStorage
    )
    assert.notEqual(freshAfterConflict.idempotencyKey, first.idempotencyKey)
    assert.notEqual(freshAfterConflict.returnRef, first.returnRef)
  })

  it('Item 347 Wave 2: evaluates 5-channel payment_policy, hosted Apple Pay, Ocean limit, installment redirects, and required billing fields', async () => {
    // Ocean provider & installment classification
    assert.equal(isOceanProvider('ocean_card'), true)
    assert.equal(isOceanProvider('ocean_applepay'), true)
    assert.equal(isOceanProvider('klarna'), true)
    assert.equal(isOceanProvider('afterpay'), true)
    assert.equal(isOceanProvider('paypal_ppcp'), false)
    assert.equal(isOceanProvider('paypal_pay_in_4'), false)
    assert.equal(isOceanInstallmentProvider('klarna'), true)
    assert.equal(isOceanInstallmentProvider('afterpay'), true)
    assert.equal(isOceanInstallmentProvider('ocean_card'), false)
    assert.equal(isOceanInstallmentProvider('ocean_applepay'), false)

    // Strict ocean_redirect URL validation
    assert.equal(
      isAllowedOceanRedirectUrl(
        'https://secure.oceanpayment.com/gateway/klarna?token=abc'
      ),
      true
    )
    assert.equal(
      isAllowedOceanRedirectUrl(
        'https://test-secure.oceanpayment.com/gateway/klarna?token=abc'
      ),
      false
    )
    assert.equal(
      isAllowedOceanRedirectUrl('http://secure.oceanpayment.com/gateway/klarna'),
      false
    )
    assert.equal(
      isAllowedOceanRedirectUrl(
        'https://user:pass@secure.oceanpayment.com/gateway/klarna'
      ),
      false
    )
    assert.equal(
      isAllowedOceanRedirectUrl(
        'https://user@secure.oceanpayment.com/gateway/klarna'
      ),
      false
    )
    assert.equal(
      isAllowedOceanRedirectUrl(
        'https://secure.oceanpayment.com:8443/gateway/klarna'
      ),
      false
    )
    assert.equal(
      isAllowedOceanRedirectUrl(
        'https://secure.oceanpayment.com.evil.example/gateway/klarna'
      ),
      false
    )
    assert.equal(isAllowedOceanRedirectUrl('javascript:alert(1)'), false)
    assert.equal(isAllowedOceanRedirectUrl(undefined), false)

    const fullPolicy: PaymentCardPolicy = {
      methods: {
        paypal_ppcp: { enabled: true },
        ocean_card: { enabled: true },
        ocean_applepay: { enabled: true },
        klarna: { enabled: true },
        afterpay: { enabled: true },
      },
      applepay_hosted: true,
      ocean_sandbox: false,
      ocean: { enabled: true, threshold: 1000, currency: 'usd' },
      installment_currencies: ['USD'],
      installment_countries: ['US'],
    }

    // Ocean threshold boundary: strictly < threshold * 100 when enabled & not exempt
    assert.equal(
      isPaymentCardOceanAllowed({
        amountCents: 99999,
        currencyCode: 'usd',
        oceanExempt: false,
        policy: fullPolicy,
      }),
      true
    )
    assert.equal(
      isPaymentCardOceanAllowed({
        amountCents: 100000,
        currencyCode: 'usd',
        oceanExempt: false,
        policy: fullPolicy,
      }),
      false
    )
    assert.equal(
      isPaymentCardOceanAllowed({
        amountCents: 150000,
        currencyCode: 'usd',
        oceanExempt: true,
        policy: fullPolicy,
      }),
      true
    )
    assert.equal(
      isPaymentCardOceanAllowed({
        amountCents: 50000,
        currencyCode: 'eur',
        oceanExempt: false,
        policy: fullPolicy,
      }),
      false
    )

    // All 5 channels visible in canonical order on desktop Chrome (applePaySupported=false) when applepay_hosted=true
    const allFive = resolvePaymentCardChannels({
      policy: fullPolicy,
      currencyCode: 'usd',
      billingCountry: 'US',
      oceanBlocked: false,
      applePaySupported: false,
    })
    assert.deepEqual(
      allFive.map((c) => c.id),
      ['paypal_ppcp', 'ocean_card', 'ocean_applepay', 'klarna', 'afterpay']
    )
    assert.equal(
      allFive.every((c) => c.blocked === false),
      true
    )

    // applepay_hosted=false hides Apple Pay on unsupported browsers, shows on Safari
    assert.equal(
      resolvePaymentCardChannels({
        policy: { ...fullPolicy, applepay_hosted: false },
        currencyCode: 'usd',
        billingCountry: 'US',
        oceanBlocked: false,
        applePaySupported: false,
      }).some((c) => c.id === 'ocean_applepay'),
      false
    )
    assert.equal(
      resolvePaymentCardChannels({
        policy: { ...fullPolicy, applepay_hosted: false },
        currencyCode: 'usd',
        billingCountry: 'US',
        oceanBlocked: false,
        applePaySupported: true,
      }).some((c) => c.id === 'ocean_applepay'),
      true
    )

    // Non-US country, non-USD currency, sandbox, or oceanBlocked hide Klarna & Afterpay
    for (const restricted of [
      { billingCountry: 'CA', currencyCode: 'usd', oceanBlocked: false, policy: fullPolicy },
      { billingCountry: 'US', currencyCode: 'eur', oceanBlocked: false, policy: fullPolicy },
      {
        billingCountry: 'US',
        currencyCode: 'usd',
        oceanBlocked: false,
        policy: { ...fullPolicy, ocean_sandbox: true },
      },
      { billingCountry: 'US', currencyCode: 'usd', oceanBlocked: true, policy: fullPolicy },
    ]) {
      const ids = resolvePaymentCardChannels(restricted).map((c) => c.id)
      assert.equal(ids.includes('klarna'), false)
      assert.equal(ids.includes('afterpay'), false)
    }

    // Fallback prefers paypal_ppcp, else first unblocked channel
    assert.equal(
      resolveFallbackCardProvider(
        resolvePaymentCardChannels({
          policy: {
            ...fullPolicy,
            methods: { ...fullPolicy.methods, paypal_ppcp: { enabled: false } },
          },
          currencyCode: 'usd',
          billingCountry: 'US',
        })
      ),
      'ocean_card'
    )

    // Graceful fallback when payment_policy is omitted
    assert.deepEqual(
      resolvePaymentCardChannels({
        policy: undefined,
        currencyCode: 'usd',
        billingCountry: 'US',
        applePaySupported: false,
      }).map((c) => c.id),
      ['paypal_ppcp', 'ocean_card', 'ocean_applepay']
    )

    // requireCityAndPostal enforces city and postal_code for card checkout
    const missingCityPostal = validateBillingAddressFields(
      {
        first_name: 'Evelyn',
        last_name: 'Sterling',
        email: 'payer@example.com',
        phone: '+12125550194',
        country_code: 'US',
        address_1: '725 Fifth Avenue',
        province: 'NY',
      },
      { requireEmail: true, requireCityAndPostal: true }
    )
    assert.ok(missingCityPostal.city)
    assert.ok(missingCityPostal.postal_code)

    // createCardPaymentIntent attaches sanitized billing_address for klarna & afterpay
    const sentBodies: Record<string, unknown>[] = []
    await createCardPaymentIntent(
      'tok_klarna_test_1',
      {
        payment_provider: 'klarna',
        payment_mode: 'installment',
        currency_code: 'usd',
        selected_order_ids: ['co_1'],
        idempotency_key: 'idem_klarna_1',
        return_path: '/pay/callback?target=card',
        billing_address: {
          first_name: 'Evelyn',
          last_name: 'Sterling',
          email: 'Payer@Example.com',
          phone: '+12125550194',
          country_code: 'us',
          address_1: '725 Fifth Avenue',
          city: 'New York',
          province: 'NY',
          postal_code: '10022',
        },
      },
      async (_input, init) => {
        sentBodies.push(
          JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        )
        return new Response(
          JSON.stringify({
            id: 'pi_klarna_1',
            intent_no: 'd4u_ci_klarna_1',
            status: 'pending_gateway',
            amount_cents: 45000,
            currency_code: 'usd',
            payment_provider: 'klarna',
            expires_at: '2099-12-31T00:00:00.000Z',
            return_ref: 'rt_item347klarna00000000000000000000000000001',
            session: {
              kind: 'ocean_redirect',
              mode: 'installment',
              method: 'Klarna',
              sandbox: false,
              approval_url: 'https://secure.oceanpayment.com/gateway/klarna?t=1',
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      }
    )
    assert.equal(sentBodies.length, 1)
    assert.equal(sentBodies[0].payment_provider, 'klarna')
    assert.equal(sentBodies[0].payment_mode, 'installment')
    assert.deepEqual(sentBodies[0].billing_address, {
      first_name: 'Evelyn',
      last_name: 'Sterling',
      email: 'payer@example.com',
      phone: '+12125550194',
      country_code: 'US',
      address_1: '725 Fifth Avenue',
      city: 'New York',
      province: 'NY',
      postal_code: '10022',
    })
  })
})

describe('next.config.ts security headers', () => {
  it('enforces Referrer-Policy: no-referrer on sensitive routes and scoped GIS headers on /account/login with zero legacy paths', async () => {
    assert.equal(typeof nextConfig.headers, 'function')
    const rules = await nextConfig.headers!()
    const sources = rules.map((r) => r.source)
    assert.ok(sources.includes('/pay'))
    assert.ok(sources.includes('/pay/:path*'))
    assert.ok(sources.includes('/account'))
    assert.ok(sources.includes('/account/:path*'))
    assert.ok(sources.includes('/account/login'))
    assert.ok(
      sources.indexOf('/account/login') > sources.indexOf('/account/:path*'),
      '/account/login rule must appear after /account/:path* so its scoped GIS headers override cleanly'
    )
    assert.equal(sources.includes('/payment/:path*'), false)
    assert.equal(
      sources.some((s) => s.includes('custom-payment')),
      false
    )
    for (const rule of rules) {
      const byKey = new Map(rule.headers.map((h) => [h.key, h.value]))
      if (rule.source === '/account/login') {
        assert.equal(byKey.get('Referrer-Policy'), 'no-referrer-when-downgrade')
        assert.equal(
          byKey.get('Cross-Origin-Opener-Policy'),
          'same-origin-allow-popups'
        )
      } else {
        assert.equal(byKey.get('Referrer-Policy'), 'no-referrer')
      }
      assert.match(byKey.get('Cache-Control') ?? '', /no-store/)
      assert.equal(byKey.get('X-Content-Type-Options'), 'nosniff')
    }
  })
})

describe('Item 471 card status',()=>{
  it('does not turn a lookup into capture or pass PayPal credentials, including during cancellation',async()=>{
    const requests:unknown[]=[]
    const transport:typeof fetch=async (url,init)=>{
      assert.match(String(url),/payment-cards\/card-471\/payment-intents\/probe_471\/status$/)
      assert.equal(init?.method,'POST')
      assert.equal(new Headers(init?.headers).has('authorization'),false)
      requests.push(JSON.parse(String(init?.body)))
      return Response.json({status:'pending',safe_to_retry:false})
    }
    const extra={provider_token:'do-not-send',payer_id:'private',return_ref:'secret',sdk_event:undefined}
    await checkCardPayment('card-471','probe_471',extra,transport)
    await checkCardPayment('card-471','probe_471',{...extra,cancelled:true},transport)
    assert.deepEqual(requests,[{},{cancelled:true}])
  })
})

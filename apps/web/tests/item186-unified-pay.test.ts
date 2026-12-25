import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  isUnifiedInvoiceToken,
  parseUnifiedInvoiceDisplayId,
} from '../../../packages/contracts/src/invoice-token.ts'
import { extractPaymentCardToken } from '../src/lib/format.ts'
import {
  buildUnifiedInvoicePostReturnResponse,
  isSafeInvoicePaymentPath,
  isValidLegacyInvoiceKey,
} from '../src/lib/invoice-return-redirect.ts'
import {
  extractClientIpAddress,
  handleLegacyInvoiceRedirect,
  proxyInvoiceComplete,
  proxyInvoiceGet,
  proxyInvoiceMethod,
  proxyInvoicePayment,
  resolveLegacyInvoicePath,
} from '../src/lib/invoice-bff.ts'
import {
  describeInvoiceError,
  isInvoiceOpenPaymentError,
  isInvoiceTerminalError,
  formatInvoiceLineTotal,
  formatInvoiceMajorMoney,
  isInvoiceVersionConflictError,
  maskEmailForReceipt,
  normalizeInvoiceAddressForSubmit,
  pickDefaultInvoiceProvider,
  resolveInvoicePaymentMethods,
  validateInvoiceAddressFields,
  validateInvoiceEmail,
  type PublicInvoiceView,
} from '../src/lib/invoice-api.ts'
import {
  describeStoreError,
  createCardPaymentIntent,
  getOrCreatePaymentAttempt,
  StoreApiError,
  type StorageLike,
} from '../src/lib/store-api.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')

// Canonical test vector from Wave 1 handoff (display_id=200005, 64x 'a' secret)
const TEST_INVOICE_TOKEN = 'inv_4abp.dlltXvAz9fcGwy6rU7fxZTE-'
const TEST_INVOICE_PATH = `/pay/${TEST_INVOICE_TOKEN}`
const TEST_CARD_TOKEN = 'inv_AbCdEfGhIjKlMnOpQrStUvWxYz012345' // starts with inv_ but has no dot!
const TEST_ENV = {
  MEDUSA_BACKEND_URL: 'http://medusa.internal:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_unified_186',
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>()
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v)
    },
    removeItem: (k) => {
      map.delete(k)
    },
  }
}

describe('Item 186 Wave 2: Unified invoice token routing & lookup parsing', () => {
  it('distinguishes unified invoice tokens from payment card tokens (including inv_-prefixed cards)', () => {
    assert.equal(isUnifiedInvoiceToken(TEST_INVOICE_TOKEN), true)
    assert.equal(parseUnifiedInvoiceDisplayId(TEST_INVOICE_TOKEN), 200005)
    assert.equal(isUnifiedInvoiceToken(TEST_CARD_TOKEN), false)
    assert.equal(parseUnifiedInvoiceDisplayId(TEST_CARD_TOKEN), null)
    assert.equal(isUnifiedInvoiceToken('inv_04abp.dlltXvAz9fcGwy6rU7fxZTE-'), false)
    assert.equal(isUnifiedInvoiceToken('inv_4abp.short'), false)
  })

  it('accepts pasted invoice and card URLs/tokens while rejecting reserved or malformed paths', () => {
    assert.equal(
      extractPaymentCardToken(
        `https://www.365d4u.com${TEST_INVOICE_PATH}?payment_return=1`
      ),
      TEST_INVOICE_TOKEN
    )
    assert.equal(extractPaymentCardToken(TEST_INVOICE_PATH), TEST_INVOICE_TOKEN)
    assert.equal(extractPaymentCardToken(TEST_INVOICE_TOKEN), TEST_INVOICE_TOKEN)
    assert.equal(extractPaymentCardToken(`/pay/${TEST_CARD_TOKEN}`), TEST_CARD_TOKEN)
    assert.equal(extractPaymentCardToken('/pay/api'), null)
    assert.equal(extractPaymentCardToken('/pay/callback'), null)
    assert.equal(extractPaymentCardToken('/pay/return'), null)
    assert.equal(extractPaymentCardToken('not.a.valid.token'), null)
  })

  it('validates safe same-origin invoice payment paths and legacy key formats', () => {
    assert.equal(isSafeInvoicePaymentPath(TEST_INVOICE_PATH), true)
    assert.equal(isSafeInvoicePaymentPath('https://evil.example/pay/x'), false)
    assert.equal(isSafeInvoicePaymentPath(`//evil.example${TEST_INVOICE_PATH}`), false)
    assert.equal(isSafeInvoicePaymentPath(`${TEST_INVOICE_PATH}?x=1`), false)
    assert.equal(isSafeInvoicePaymentPath(`/pay/${TEST_CARD_TOKEN}`), false)

    assert.equal(isValidLegacyInvoiceKey('mo_a1b2c3d'), true)
    assert.equal(isValidLegacyInvoiceKey('wc_order_Ab1234567890Z'), true)
    assert.equal(isValidLegacyInvoiceKey('wc_order_Ab1234567890ZZ'), false)
    assert.equal(isValidLegacyInvoiceKey(`wc_order_${'a'.repeat(32)}`), true)
    assert.equal(isValidLegacyInvoiceKey('a'.repeat(64)), true)
    assert.equal(isValidLegacyInvoiceKey(TEST_INVOICE_TOKEN), true)
    assert.equal(isValidLegacyInvoiceKey('mo_SHORT'), false)
    assert.equal(isValidLegacyInvoiceKey('bad_key'), false)
  })
})

describe('Item 186 Wave 2: Verified rewrites, legacy redirects and gateway returns', () => {
  it('resolves /payit in place and redirects /checkout/order-pay without forwarding private credentials', async () => {
    const capturedCalls: Array<{ url: string; headers: Record<string, string> }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      capturedCalls.push({
        url: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
      })
      return new Response(
        JSON.stringify({
          invoice: {
            id: 'order_1',
            display_id: 200005,
            payment_path: TEST_INVOICE_PATH,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const shareKey = 'wc_order_A1bcDeF23gh45'
    const payitPath = await resolveLegacyInvoicePath(
      { number: '200005', key: shareKey },
      { fetchImpl: mockFetch, env: TEST_ENV }
    )
    assert.equal(payitPath, TEST_INVOICE_PATH)

    // 2. /checkout/order-pay/:number/?pay_for_order=true&key=wc_order_...&payment_return=1
    const wcKey = `wc_order_${'b'.repeat(32)}`
    const orderPayReq = new Request(
      `https://www.365d4u.com/checkout/order-pay/200005/?pay_for_order=true&key=${wcKey}&payment_return=1&extra=drop`,
      { headers: { Cookie: 'd4u_cust_at=secret_jwt; d4u_web_cart_v1=cart_cookie', Authorization: 'Bearer should_never_forward' } }
    )
    const orderPayRes = await handleLegacyInvoiceRedirect(
      orderPayReq,
      { number: '200005', key: wcKey },
      { fetchImpl: mockFetch, env: TEST_ENV }
    )
    assert.equal(orderPayRes.status, 302)
    assert.equal(
      orderPayRes.headers.get('Location'),
      `${TEST_INVOICE_PATH}?payment_return=1`
    )
    assert.equal(orderPayRes.headers.get('Cache-Control'), 'private, no-store')
    assert.equal(orderPayRes.headers.get('Referrer-Policy'), 'no-referrer')
    assert.equal(orderPayRes.headers.get('X-Robots-Tag'), 'noindex, nofollow')

    // Verify upstream Medusa requests carried publishable key + x-invoice-key and ZERO customer cookies/auth
    assert.equal(capturedCalls.length, 2)
    assert.equal(
      capturedCalls[0].url,
      'http://medusa.internal:9000/store/invoices/200005'
    )
    assert.equal(
      capturedCalls[0].headers['x-publishable-api-key'],
      'pk_test_unified_186'
    )
    assert.equal(capturedCalls[0].headers['x-invoice-key'], shareKey)
    for (const call of capturedCalls) {
      assert.equal(new Headers(call.headers).has('cookie'), false)
      assert.equal(new Headers(call.headers).has('authorization'), false)
    }
    assert.equal(capturedCalls[1].headers['x-invoice-key'], wcKey)
    const mismatch = await resolveLegacyInvoicePath(
      { number: '200006', key: shareKey },
      { fetchImpl: mockFetch, env: TEST_ENV }
    )
    assert.ok(mismatch instanceof Response)
    assert.equal(mismatch.status, 404)
  })

  it('rejects open-redirect payment_path or invalid legacy keys with clean 404 + privacy headers', async () => {
    let upstreamCalled = false
    const evilFetch: typeof fetch = async () => {
      upstreamCalled = true
      return new Response(
        JSON.stringify({
          invoice: { payment_path: 'https://evil.example/phish' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const badKeyRes = await handleLegacyInvoiceRedirect(
      new Request('https://www.365d4u.com/payit/200005/invalid'),
      { number: '200005', key: 'invalid' },
      { fetchImpl: evilFetch, env: TEST_ENV }
    )
    assert.equal(badKeyRes.status, 404)
    assert.equal(upstreamCalled, false)
    assert.equal(badKeyRes.headers.get('Cache-Control'), 'private, no-store')
    assert.equal(badKeyRes.headers.get('Referrer-Policy'), 'no-referrer')

    const openRedirectRes = await handleLegacyInvoiceRedirect(
      new Request('https://www.365d4u.com/payit/200005/mo_1a2b3c4'),
      { number: '200005', key: 'mo_1a2b3c4' },
      { fetchImpl: evilFetch, env: TEST_ENV }
    )
    assert.equal(openRedirectRes.status, 404)
    assert.equal(upstreamCalled, true)
  })

  it('converts gateway POST returns to 303 See Other with payment_return=1 across /pay/inv_..., /payit, and /checkout/order-pay', async () => {
    // 1. Middleware helper for /pay/inv_...
    const unifiedRes = buildUnifiedInvoicePostReturnResponse(TEST_INVOICE_PATH)
    assert.ok(unifiedRes)
    assert.equal(unifiedRes.status, 303)
    assert.equal(
      unifiedRes.headers.get('Location'),
      `${TEST_INVOICE_PATH}?payment_return=1`
    )
    assert.equal(unifiedRes.headers.get('Cache-Control'), 'private, no-store')
    assert.equal(unifiedRes.headers.get('Referrer-Policy'), 'no-referrer')

    // Non-invoice or Server Action POSTs are untouched
    assert.equal(
      buildUnifiedInvoicePostReturnResponse(`/pay/${TEST_CARD_TOKEN}`),
      null
    )
    assert.equal(buildUnifiedInvoicePostReturnResponse('/pay/callback'), null)
    assert.equal(
      buildUnifiedInvoicePostReturnResponse(`/pay/api/invoices/${TEST_INVOICE_TOKEN}/payment`),
      null
    )
    assert.equal(
      buildUnifiedInvoicePostReturnResponse(TEST_INVOICE_PATH, {
        hasNextActionHeader: true,
      }),
      null
    )

    for (const key of ['mo_1a2b3c4', `wc_order_${'c'.repeat(32)}`]) {
      const req = new Request('https://www.365d4u.com/?junk=1', { method: 'POST' })
      const result = await handleLegacyInvoiceRedirect(req, { number: '200005', key }, {
        env: TEST_ENV,
        fetchImpl: async (_url, init) => {
          assert.equal(new Headers(init?.headers).get('x-invoice-key'), key)
          return Response.json({ invoice: { payment_path: TEST_INVOICE_PATH } })
        },
      })
      assert.equal(result.status, 303)
      assert.equal(result.headers.get('Location'), `${TEST_INVOICE_PATH}?payment_return=1`)
      assert.equal(result.headers.get('Cache-Control'), 'private, no-store')
      assert.equal(result.headers.get('Referrer-Policy'), 'no-referrer')
      assert.equal((await handleLegacyInvoiceRedirect(req, { number: 'abc', key })).status, 404)
      assert.equal((await handleLegacyInvoiceRedirect(req, { number: '200005', key: '' })).status, 404)
    }
  })
})

describe('Item 186 Wave 2: Anonymous Invoice BFF IP injection & cookie isolation', () => {
  it('extracts validated client IP from proxy headers and falls back cleanly to 127.0.0.1', () => {
    assert.equal(
      extractClientIpAddress(
        new Request('https://www.365d4u.com/pay/api/invoices/x/payment', {
          headers: { 'cf-connecting-ip': '203.0.113.10' },
        }), { TRUST_CF_CONNECTING_IP: 'true' }
      ),
      '203.0.113.10'
    )
    assert.equal(
      extractClientIpAddress(
        new Request('https://www.365d4u.com/pay/api/invoices/x/payment', {
          headers: { 'x-real-ip': '::ffff:198.51.100.7' },
        })
      ),
      '198.51.100.7'
    )
    assert.equal(
      extractClientIpAddress(
        new Request('https://www.365d4u.com/pay/api/invoices/x/payment', {
          headers: { 'x-forwarded-for': '192.0.2.55:54321, 10.0.0.1' },
        })
      ),
      '192.0.2.55'
    )
    assert.equal(
      extractClientIpAddress(
        new Request('https://www.365d4u.com/pay/api/invoices/x/payment', {
          headers: { 'x-forwarded-for': 'not-an-ip' },
        })
      ),
      '127.0.0.1'
    )
  })

  it('forwards GET, /method, /payment (with server IP overwrite), and /complete ({}) strictly anonymously', async () => {
    const calls: Array<{
      url: string
      method: string
      headers: Record<string, string>
      body: Record<string, unknown> | null
    }> = []

    const mockFetch: typeof fetch = async (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
      })
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const poisonedHeaders = {
      'Content-Type': 'application/json',
      Cookie: 'd4u_cust_at=customer_jwt; d4u_cust_rt=refresh_jwt',
      Authorization: 'Bearer customer_jwt',
      'x-real-ip': '203.0.113.42',
    }

    // Reject invalid token before touching Medusa
    const badRes = await proxyInvoiceGet(
      new Request('https://www.365d4u.com/pay/api/invoices/bad'),
      TEST_CARD_TOKEN,
      { fetchImpl: mockFetch, env: TEST_ENV }
    )
    assert.equal(badRes.status, 404)
    assert.equal(calls.length, 0)
    assert.equal(badRes.headers.get('Cache-Control'), 'private, no-store')

    // GET
    const getRes = await proxyInvoiceGet(
      new Request(`https://www.365d4u.com/pay/api/invoices/${TEST_INVOICE_TOKEN}`, {
        headers: { Cookie: poisonedHeaders.Cookie, Authorization: poisonedHeaders.Authorization },
      }),
      TEST_INVOICE_TOKEN,
      { fetchImpl: mockFetch, env: TEST_ENV }
    )
    assert.equal(getRes.status, 200)
    assert.equal(getRes.headers.get('Cache-Control'), 'private, no-store')
    assert.equal(getRes.headers.get('Referrer-Policy'), 'no-referrer')

    // POST /method
    const methodRes = await proxyInvoiceMethod(
      new Request(`https://www.365d4u.com/pay/api/invoices/${TEST_INVOICE_TOKEN}/method`, {
        method: 'POST',
        headers: poisonedHeaders,
        body: JSON.stringify({
          provider_id: 'pp_oceanpayment_oceanpayment',
          payment_version: 0,
          customer_id: 'cus_attacker',
        }),
      }),
      TEST_INVOICE_TOKEN,
      { fetchImpl: mockFetch, env: TEST_ENV }
    )
    assert.equal(methodRes.status, 200)

    // POST /payment — client spoofed ip_address & amount MUST be overwritten/stripped
    const payRes = await proxyInvoicePayment(
      new Request(`https://www.365d4u.com/pay/api/invoices/${TEST_INVOICE_TOKEN}/payment`, {
        method: 'POST',
        headers: poisonedHeaders,
        body: JSON.stringify({
          provider_id: 'pp_oceanpayment_oceanpayment',
          payment_version: 1,
          email: '  Buyer@Example.com ',
          terms_accepted: true,
          shipping_address: {
            first_name: 'Evelyn',
            last_name: 'Sterling',
            address_1: '725 Fifth Ave',
            city: 'New York',
            province: 'NY',
            postal_code: '10022',
            country_code: 'US',
            phone: '+12125550194',
          },
          same_address: true,
          ip_address: '1.1.1.1',
          amount: 1,
          customer_id: 'cus_attacker',
        }),
      }),
      TEST_INVOICE_TOKEN,
      { fetchImpl: mockFetch, env: TEST_ENV }
    )
    assert.equal(payRes.status, 200)

    // POST /complete — always sends `{}`
    const completeRes = await proxyInvoiceComplete(
      new Request(`https://www.365d4u.com/pay/api/invoices/${TEST_INVOICE_TOKEN}/complete`, {
        method: 'POST',
        headers: poisonedHeaders,
        body: JSON.stringify({ force_paid: true }),
      }),
      TEST_INVOICE_TOKEN,
      { fetchImpl: mockFetch, env: TEST_ENV }
    )
    assert.equal(completeRes.status, 200)

    assert.equal(calls.length, 4)
    for (const call of calls) {
      assert.equal(call.headers['x-publishable-api-key'], 'pk_test_unified_186')
      assert.equal('Cookie' in call.headers, false)
      assert.equal('cookie' in call.headers, false)
      assert.equal('Authorization' in call.headers, false)
    }
    assert.deepEqual(calls[1].body, {
      provider_id: 'pp_oceanpayment_oceanpayment',
      payment_version: 0,
    })
    assert.equal(calls[2].body?.ip_address, '203.0.113.42')
    assert.equal(calls[2].body?.email, 'buyer@example.com')
    assert.equal(calls[2].body?.terms_accepted, true)
    assert.equal(
      (calls[2].body?.shipping_address as Record<string, string>).country_code,
      'us'
    )
    assert.equal('amount' in (calls[2].body ?? {}), false)
    assert.equal('customer_id' in (calls[2].body ?? {}), false)
    assert.deepEqual(calls[3].body, {})
  })
})

describe('Item 186 Wave 2: Invoice major-unit formatting, address validation & method policy', () => {
  it('formats invoice major-unit USD amounts without dividing by 100 and masks receipt emails', () => {
    assert.equal(formatInvoiceMajorMoney(850, 'usd'), '$850.00')
    assert.equal(formatInvoiceMajorMoney(1250.5, 'usd'), '$1,250.50')
    assert.equal(formatInvoiceLineTotal(19.99, 3, 'usd'), '$59.97')
    assert.equal(maskEmailForReceipt('evelyn@example.com'), 'ev***@example.com')
    assert.equal(maskEmailForReceipt('a@b.com'), 'a***@b.com')
    assert.equal(maskEmailForReceipt(''), null)
  })

  it('normalizes country_code to lowercase, validates required fields, and respects payment method policy', () => {
    const normalized = normalizeInvoiceAddressForSubmit({
      first_name: ' Evelyn ',
      last_name: ' Sterling ',
      address_1: ' 725 Fifth Ave ',
      address_2: '',
      city: ' New York ',
      province: ' NY ',
      postal_code: ' 10022 ',
      country_code: ' US ',
      phone: ' +12125550194 ',
    })
    assert.equal(normalized.country_code, 'us')
    assert.deepEqual(validateInvoiceAddressFields(normalized), {})
    for (const [country_code, province, postal_code] of [
      ['us', 'NY', '10022'],
      ['CA', 'ON', 'M5V 3L9'],
    ] as const) {
      for (const key of ['first_name','last_name','address_1','city','province','postal_code','phone']) {
        assert.deepEqual(Object.keys(validateInvoiceAddressFields({ ...normalized, country_code, province, postal_code, [key]: '  ' })), [key])
      }
    }
    assert.ok(validateInvoiceAddressFields({ ...normalized, country_code: 'CA', province: 'ON', postal_code: '10022' }).postal_code)
    assert.ok(validateInvoiceAddressFields({ ...normalized, phone: '123' }).phone)
    assert.deepEqual(validateInvoiceAddressFields({ ...normalized, country_code: 'HK', province: '', postal_code: '' }), {})
    assert.ok(validateInvoiceAddressFields({ ...normalized, country_code: '' }).country_code)
    assert.ok(validateInvoiceEmail('  '))
    assert.ok(validateInvoiceEmail('a@-b.example'))
    assert.equal(validateInvoiceEmail('evelyn@example.com'), null)
    assert.ok(validateInvoiceEmail('invalid-email'))
    assert.ok(validateInvoiceEmail('a@b@c.test'))
    assert.equal(validateInvoiceEmail('a'.repeat(247) + '@b.test'), null)
    assert.ok(validateInvoiceEmail('a'.repeat(248) + '@b.test'))

    const sampleInvoice: PublicInvoiceView = {
      id: 'ord_1',
      display_id: 200005,
      created_at: '2026-12-13T12:00:00.000Z',
      amount: 1500,
      currency_code: 'usd',
      status: 'unpaid',
      email: 'evelyn@example.com',
      items: [{ title: 'Custom Cuban Chain', quantity: 1, unit_price: 1500 }],
      payment_choice: {
        provider_id: 'pp_oceanpayment_oceanpayment',
        version: 0,
      },
      ocean_allowed: false,
      payment_methods: [
        { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
        { id: 'pp_oceanpayment_oceanpayment', label: 'Credit Card', enabled: true },
        {
          id: 'pp_oceanpayment-applepay_oceanpayment',
          label: 'Apple Pay',
          enabled: true,
        },
      ],
      payment_config: { ocean_sandbox: true, applepay_enabled: true },
      payment_path: TEST_INVOICE_PATH,
    }

    const methodsNoApple = resolveInvoicePaymentMethods(sampleInvoice, false)
    assert.equal(
      methodsNoApple.some((m) => m.id === 'pp_oceanpayment-applepay_oceanpayment'),
      false
    )
    assert.equal(
      methodsNoApple.find((m) => m.id === 'pp_oceanpayment_oceanpayment')?.available,
      true
    )
    assert.equal(
      pickDefaultInvoiceProvider(sampleInvoice, methodsNoApple),
      'pp_oceanpayment_oceanpayment'
    )

    const methodsWithApple = resolveInvoicePaymentMethods(
      { ...sampleInvoice, ocean_allowed: true },
      true
    )
    assert.equal(
      methodsWithApple.find((m) => m.id === 'pp_oceanpayment-applepay_oceanpayment')
        ?.available,
      true
    )

    assert.equal(
      isInvoiceVersionConflictError(
        new StoreApiError(
          400,
          'INVALID_DATA',
          'The payment method changed in another page. Refresh this page before paying.'
        )
      ),
      true
    )
  })
})

describe('Item 186 Wave 2: Payment Card fixed-amount cleanup & visual/isolation redlines', () => {
  it('never sends amount_overrides_cents and preserves idempotency compatibility with legacy empty overrides fingerprints', async () => {
    let capturedBody: Record<string, unknown> = {}
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response(
        JSON.stringify({
          id: 'pi_1',
          intent_no: 'd4u_ci_1',
          status: 'pending_gateway',
          amount_cents: 50000,
          currency_code: 'usd',
          payment_provider: 'paypal_ppcp',
          expires_at: '2026-12-20T00:00:00.000Z',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    }

    await createCardPaymentIntent(
      'card_token_123456',
      {
        payment_provider: 'paypal_ppcp',
        payment_mode: 'partial',
        currency_code: 'usd',
        selected_order_ids: ['co_1'],
        idempotency_key: 'idem_fixed_1',
        return_path: '/pay/callback?target=card',
      },
      mockFetch
    )
    assert.equal('amount_overrides_cents' in capturedBody, false)
    assert.equal('amount_cents' in capturedBody, false)

    // Backward-compatible fingerprint normalization for legacy `overrides: {}`
    const storage = createMemoryStorage()
    const legacyAttempt = getOrCreatePaymentAttempt(
      'card:CPC_1',
      JSON.stringify({
        card_no: 'CPC_1',
        provider: 'paypal_ppcp',
        selected: ['co_1'],
        overrides: {},
      }),
      storage
    )
    const nextAttempt = getOrCreatePaymentAttempt(
      'card:CPC_1',
      JSON.stringify({
        card_no: 'CPC_1',
        provider: 'paypal_ppcp',
        selected: ['co_1'],
      }),
      storage
    )
    assert.equal(nextAttempt.idempotencyKey, legacyAttempt.idempotencyKey)
    assert.equal(nextAttempt.returnRef, legacyAttempt.returnRef)
  })

  it('enforces zero amount editing, zero Suggested copy, zero backdrop-blur, and zero auth session probes in /pay checkout components', () => {
    const cardSource = readFileSync(
      path.join(WEB_ROOT, 'src/components/CardCheckoutClient.tsx'),
      'utf8'
    )
    const invoiceSource = readFileSync(
      path.join(WEB_ROOT, 'src/components/InvoiceCheckoutClient.tsx'),
      'utf8'
    )
    const payPageSource = readFileSync(
      path.join(WEB_ROOT, 'src/app/pay/[token]/page.tsx'),
      'utf8'
    )

    // CardCheckoutClient invariants
    assert.equal(cardSource.includes('allow_amount_edit'), false)
    assert.equal(cardSource.includes('amount_overrides_cents'), false)
    assert.equal(cardSource.includes('Suggested:'), false)
    assert.equal(cardSource.includes('Suggested Card Total'), false)
    assert.equal(cardSource.includes('backdrop-blur'), false)
    assert.equal(cardSource.includes('/account/api/auth/session'), false)
    assert.equal(cardSource.includes('allow_customer_deselect'), true)

    // InvoiceCheckoutClient invariants
    assert.equal(invoiceSource.includes('Suggested'), false)
    assert.equal(invoiceSource.includes('backdrop-blur'), false)
    assert.equal(invoiceSource.includes('/account/api/auth/session'), false)
    assert.equal(invoiceSource.includes('console.'), false)

    // /pay/[token]/page.tsx routes using @d4u/contracts isUnifiedInvoiceToken
    assert.equal(payPageSource.includes('@d4u/contracts'), true)
    assert.equal(payPageSource.includes('isUnifiedInvoiceToken'), true)
  })
})

describe('Item 186 Wave 2b: proxy trust and customer messages', () => {
  it('prefers overwritten Nginx addresses unless Cloudflare is explicitly trusted', () => {
    const env = { NODE_ENV: 'production' }
    const real = '203.0.113.21'
    const cf = '198.51.100.2'
    const req = (headers: Record<string, string>) => new Request('https://shop.example.test', { headers })
    const headers = { 'cf-connecting-ip': cf, 'x-real-ip': real, 'x-forwarded-for': '192.0.2.90' }
    assert.equal(extractClientIpAddress(req(headers), env), real)
    assert.equal(extractClientIpAddress(req(headers), { ...env, TRUST_CF_CONNECTING_IP: 'TRUE' }), real)
    assert.equal(extractClientIpAddress(req(headers), { ...env, TRUST_CF_CONNECTING_IP: 'true' }), cf)
    assert.equal(extractClientIpAddress(req({ ...headers, 'x-real-ip': 'invalid' }), env), '192.0.2.90')
    assert.equal(extractClientIpAddress(req({ 'x-real-ip': '[2001:db8::1]:443' }), env), '2001:db8::1')
    assert.equal(extractClientIpAddress(req({ 'cf-connecting-ip': cf }), env), null)
    assert.equal(extractClientIpAddress(req({}), { NODE_ENV: 'development' }), '127.0.0.1')
    assert.equal(extractClientIpAddress(req({}), { NODE_ENV: 'test' }), '127.0.0.1')
    for (const invalid of ['127.0.0.1', '::1', '::ffff:7f00:1', '[::1]junk', real + ':oops', '0.0.0.0']) {
      assert.equal(extractClientIpAddress(req({ 'x-forwarded-for': invalid }), env), null)
    }
  })

  for (const provider_id of ['pp_paypal_paypal', 'pp_oceanpayment_oceanpayment']) it('forwards ' + provider_id + ' without an untrusted IP', async () => {
    let calls = 0
    const result = await proxyInvoicePayment(new Request('https://shop.example.test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.10' },
      body: JSON.stringify({ provider_id, ip_address: '192.0.2.3' }),
    }), TEST_INVOICE_TOKEN, {
      env: { ...TEST_ENV, NODE_ENV: 'production' },
      fetchImpl: async (_, init) => {
        calls++
        assert.equal(JSON.parse(String(init?.body)).ip_address, undefined)
        return Response.json({})
      },
    })
    assert.equal(result.status, 200)
    assert.equal(result.headers.get('cache-control'), 'private, no-store')
    assert.equal(result.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(calls, 1)
  })

  it('distinguishes open, changed and terminal invoices without rendering arbitrary messages', () => {
    const open = new StoreApiError(400, 'INVALID_DATA',
      'A payment is already open. Refresh this page to continue with its saved billing details.')
    assert.ok(isInvoiceOpenPaymentError(open))
    assert.equal(isInvoiceVersionConflictError(open), false)
    for (const message of ['This invoice has already been paid.', 'This invoice is canceled.', 'Invoice was cancelled.',
      'Klarna approved this payment. Please do not pay again.']) {
      assert.ok(isInvoiceTerminalError(new StoreApiError(400, 'INVALID_DATA', message)))
    }
    for (const code of ['INVALID_DATA', 'INVALID_INTENT', 'INVALID_ARTIFACT_REQUEST', 'STORAGE_UNAVAILABLE', 'UNKNOWN']) {
      const error = new StoreApiError(400, code, 'Internal x-publishable-api-key failure')
      for (const describeError of [describeInvoiceError, describeStoreError]) {
        assert.doesNotMatch(describeError(error), /internal|publishable|api-key/i)
        assert.doesNotMatch(describeError(new Error(error.message)), /internal|publishable|api-key/i)
      }
    }
  })

  it('does not link to bare /pay in JSX or navigation data anywhere in src', () => {
    const src = path.join(WEB_ROOT, 'src')
    const barePayHref = /\bhref['"]?\s*[:=]\s*\{?\s*['"`]\/pay\/?['"`?#]/
    for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
      if (!/\.[cm]?[jt]sx?$/.test(file)) continue
      assert.doesNotMatch(readFileSync(path.join(src, file), 'utf8'), barePayHref, file)
    }
  })
})

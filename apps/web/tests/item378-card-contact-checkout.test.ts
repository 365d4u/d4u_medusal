import { inspectDraft } from './checkout-draft-assertions.ts'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { join, resolve } from 'node:path'
import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import { chromium, type Browser, type Page } from 'playwright'
import {
  assertCardPaymentContact,
  type CardPaymentAddress,
  type CardPaymentChannel,
} from '../../../packages/contracts/src/card-payment-contact.ts'
import {
  buildCardPaymentAttemptFingerprint,
  createCardPaymentIntent,
  EMPTY_CARD_PAYMENT_ADDRESS,
  formatSelfServeDisplayOrderNo,
  getOrCreateCardPaymentAttempt,
  hashCardPaymentContact,
  isSelfServeDepositReceipt,
  shouldClearCardAttemptOnConflict,
  StoreApiError,
  validateCardPaymentContact,
  type CardPaymentAddressFormState,
  type MemoryPaymentAttempt,
  type PaymentCardPolicy,
  type PaymentCardReceipt,
  type PublicCustomOrderCardItem,
  type PublicPaymentCard,
  type PublicShippingFeeBillCardItem,
  type StorageLike,
} from '../src/lib/store-api.ts'

const WEB_ROOT = resolve(import.meta.dirname, '..')
const HOST = '127.0.0.1'
const SHOP_HOST = 'shop.example.test'

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>()
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
  }
}

const VALID_US_SHIPPING: CardPaymentAddressFormState = {
  first_name: 'Casey',
  last_name: 'Example',
  address_1: '3 Main St',
  address_2: 'Apt 4B',
  city: 'Seattle',
  province: 'WA',
  postal_code: '98101',
  country_code: 'US',
  phone: '2065550123',
}

const VALID_US_BILLING: CardPaymentAddressFormState = {
  first_name: 'Morgan',
  last_name: 'Payer',
  address_1: '725 Fifth Avenue',
  address_2: 'Suite 1400',
  city: 'New York',
  province: 'NY',
  postal_code: '10022-1234',
  country_code: 'US',
  phone: '+12125550194',
}

const VALID_CA_SHIPPING: CardPaymentAddressFormState = {
  first_name: 'Taylor',
  last_name: 'Recipient',
  address_1: '100 Queen St W',
  address_2: '',
  city: 'Toronto',
  province: 'ON',
  postal_code: 'M5V 3L9',
  country_code: 'CA',
  phone: '+14165550101',
}

const FIVE_CHANNEL_POLICY: PaymentCardPolicy = {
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

describe('Item 378 Wave 2A Unit: Card contact v1 validation, wire contract, fingerprinting & redlines', () => {
  it('enforces Item 379 US/CA ZIP & state requirements across all 5 channels (incl. PayPal) while keeping Wave 1 Ocean bounds & HK PayPal optional postal', () => {
    const allChannels: CardPaymentChannel[] = [
      'paypal_ppcp',
      'ocean_card',
      'ocean_applepay',
      'klarna',
      'afterpay',
    ]

    for (const channel of allChannels) {
      const ok = validateCardPaymentContact(
        {
          email: '  Payer@Example.TEST  ',
          same_address: true,
          shipping_address: VALID_US_SHIPPING,
          billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
        },
        channel
      )
      assert.equal(ok.firstError, null, channel)
      assert.ok(ok.normalized, channel)
      assert.equal(ok.normalized.email, 'payer@example.test')
      assert.equal(ok.normalized.shipping_address.country_code, 'us')
      assert.deepEqual(
        ok.normalized,
        assertCardPaymentContact(
          {
            contact_version: 1,
            email: ok.normalized.email,
            same_address: true,
            shipping_address: ok.normalized.shipping_address,
          },
          channel
        )
      )

      // Missing US ZIP is strictly rejected on ALL 5 channels including PayPal (Item 379 parity)
      const missingZip = validateCardPaymentContact(
        {
          email: 'payer@example.test',
          same_address: true,
          shipping_address: { ...VALID_US_SHIPPING, postal_code: '   ' },
          billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
        },
        channel
      )
      assert.ok(missingZip.shippingErrors.postal_code, channel)
      assert.equal(missingZip.normalized, null, channel)

      // Malformed US ZIP rejected on ALL 5 channels
      const badZip = validateCardPaymentContact(
        {
          email: 'payer@example.test',
          same_address: true,
          shipping_address: { ...VALID_US_SHIPPING, postal_code: '1234' },
          billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
        },
        channel
      )
      assert.ok(badZip.shippingErrors.postal_code, channel)
      assert.equal(badZip.normalized, null, channel)

      // 9-digit ZIP+4 accepted
      const zipPlus4 = validateCardPaymentContact(
        {
          email: 'payer@example.test',
          same_address: true,
          shipping_address: { ...VALID_US_SHIPPING, postal_code: '98101-1234' },
          billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
        },
        channel
      )
      assert.equal(zipPlus4.firstError, null, channel)
      assert.ok(zipPlus4.normalized, channel)
    }

    // CA postal code required & validated on PayPal and Ocean Card
    const missingCaPostal = validateCardPaymentContact(
      {
        email: 'payer@example.test',
        same_address: true,
        shipping_address: { ...VALID_CA_SHIPPING, postal_code: '' },
        billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
      },
      'paypal_ppcp'
    )
    assert.ok(missingCaPostal.shippingErrors.postal_code)
    assert.equal(missingCaPostal.normalized, null)

    const badCaPostal = validateCardPaymentContact(
      {
        email: 'payer@example.test',
        same_address: true,
        shipping_address: { ...VALID_CA_SHIPPING, postal_code: '98101' },
        billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
      },
      'paypal_ppcp'
    )
    assert.ok(badCaPostal.shippingErrors.postal_code)

    const validCa = validateCardPaymentContact(
      {
        email: 'payer@example.test',
        same_address: true,
        shipping_address: VALID_CA_SHIPPING,
        billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
      },
      'paypal_ppcp'
    )
    assert.equal(validCa.firstError, null)
    assert.ok(validCa.normalized)

    // Non-US/CA no-postal-code market (HK): optional on PayPal, strictly required on Ocean 4
    const hkAddress: CardPaymentAddressFormState = {
      first_name: 'Mei',
      last_name: 'Chan',
      address_1: '8 Finance Street',
      address_2: '',
      city: 'Central',
      province: '',
      postal_code: '',
      country_code: 'HK',
      phone: '+85225550100',
    }
    const hkPaypal = validateCardPaymentContact(
      {
        email: 'mei@example.test',
        same_address: true,
        shipping_address: hkAddress,
        billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
      },
      'paypal_ppcp'
    )
    assert.equal(hkPaypal.firstError, null)
    assert.ok(hkPaypal.normalized)

    const hkOcean = validateCardPaymentContact(
      {
        email: 'mei@example.test',
        same_address: true,
        shipping_address: hkAddress,
        billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
      },
      'ocean_card'
    )
    assert.ok(hkOcean.shippingErrors.postal_code)
    assert.equal(hkOcean.normalized, null)

    // Ocean stricter bounds: email > 50 or apostrophe in local part rejected on Ocean, allowed on PayPal
    const longEmail = 'a'.repeat(45) + '@example.test' // 58 chars
    assert.equal(
      validateCardPaymentContact(
        {
          email: longEmail,
          same_address: true,
          shipping_address: VALID_US_SHIPPING,
          billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
        },
        'paypal_ppcp'
      ).firstError,
      null
    )
    assert.ok(
      validateCardPaymentContact(
        {
          email: longEmail,
          same_address: true,
          shipping_address: VALID_US_SHIPPING,
          billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
        },
        'ocean_card'
      ).emailError
    )
    assert.equal(
      validateCardPaymentContact(
        {
          email: "o'connor@example.test",
          same_address: true,
          shipping_address: VALID_US_SHIPPING,
          billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
        },
        'paypal_ppcp'
      ).firstError,
      null
    )
    assert.ok(
      validateCardPaymentContact(
        {
          email: "o'connor@example.test",
          same_address: true,
          shipping_address: VALID_US_SHIPPING,
          billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
        },
        'ocean_card'
      ).emailError
    )

    // Ocean name/phone/postal/province/street/address_2 bounds
    assert.ok(
      validateCardPaymentContact(
        {
          email: 'payer@example.test',
          same_address: true,
          shipping_address: { ...VALID_US_SHIPPING, first_name: 'A'.repeat(51) },
          billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
        },
        'ocean_card'
      ).shippingErrors.first_name
    )
    assert.ok(
      validateCardPaymentContact(
        {
          email: 'payer@example.test',
          same_address: true,
          shipping_address: { ...VALID_US_SHIPPING, address_2: 'B'.repeat(251) },
          billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
        },
        'ocean_card'
      ).shippingErrors.address_2
    )
    assert.ok(
      validateCardPaymentContact(
        {
          email: 'payer@example.test',
          same_address: true,
          shipping_address: {
            ...VALID_US_SHIPPING,
            address_1: 'X'.repeat(300),
            address_2: 'Y'.repeat(201),
          },
          billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
        },
        'ocean_card'
      ).shippingErrors.address_1
    )

    // Separate billing: CA shipping + US billing is valid for Klarna & Afterpay; CA billing is rejected!
    const caShipUsBillKlarna = validateCardPaymentContact(
      {
        email: 'payer@example.test',
        same_address: false,
        shipping_address: VALID_CA_SHIPPING,
        billing_address: VALID_US_BILLING,
      },
      'klarna'
    )
    assert.equal(caShipUsBillKlarna.firstError, null)
    assert.ok(caShipUsBillKlarna.normalized)
    assert.equal(caShipUsBillKlarna.normalized.shipping_address.country_code, 'ca')
    assert.equal(caShipUsBillKlarna.normalized.billing_address.country_code, 'us')

    const caBillAfterpay = validateCardPaymentContact(
      {
        email: 'payer@example.test',
        same_address: false,
        shipping_address: VALID_US_SHIPPING,
        billing_address: VALID_CA_SHIPPING,
      },
      'afterpay'
    )
    assert.ok(caBillAfterpay.billingErrors.country_code)
    assert.equal(caBillAfterpay.normalized, null)
  })

  it('sends exact Wave 1 v1 wire payload: omits billing_address when same_address=true, includes separate 9-key billing_address when false, never leaks nested email/IP/amount', async () => {
    const captured: Record<string, unknown>[] = []
    const mockFetch: typeof fetch = async (_input, init) => {
      captured.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      return new Response(
        JSON.stringify({
          id: 'pi_v1_1',
          intent_no: 'd4u_ci_v1_1',
          status: 'pending_gateway',
          amount_cents: 10000,
          currency_code: 'usd',
          payment_provider: 'paypal_ppcp',
          expires_at: '2099-12-31T00:00:00.000Z',
          return_ref: 'rt_item378unit000000000000000000000000000001',
          session: { approval_url: 'https://www.sandbox.paypal.com/checkoutnow?token=t1' },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    }

    // 1. same_address = true -> omits billing_address completely
    await createCardPaymentIntent(
      'tok_unit_v1_same',
      {
        contact_version: 1,
        email: '  PAYER@Example.TEST  ',
        same_address: true,
        shipping_address: VALID_US_SHIPPING,
        payment_provider: 'paypal_ppcp',
        payment_mode: 'partial',
        currency_code: 'usd',
        selected_order_ids: ['co_1'],
        idempotency_key: 'idem_v1_same',
        return_path: '/pay/callback?target=card',
      },
      mockFetch
    )
    assert.equal(captured.length, 1)
    assert.equal(captured[0].contact_version, 1)
    assert.equal(captured[0].email, 'payer@example.test')
    assert.equal(captured[0].same_address, true)
    assert.equal('billing_address' in captured[0], false)
    assert.equal('ip' in captured[0], false)
    assert.equal('ip_address' in captured[0], false)
    assert.equal('amount_cents' in captured[0], false)
    assert.equal('expected_version' in captured[0], false)
    assert.equal('customer_id' in captured[0], false)
    assert.deepEqual(captured[0].shipping_address, {
      first_name: 'Casey',
      last_name: 'Example',
      address_1: '3 Main St',
      address_2: 'Apt 4B',
      city: 'Seattle',
      province: 'WA',
      postal_code: '98101',
      country_code: 'us',
      phone: '2065550123',
    })

    // 2. same_address = false -> sends distinct shipping_address + 9-key billing_address without nested email
    await createCardPaymentIntent(
      'tok_unit_v1_diff',
      {
        contact_version: 1,
        email: 'Payer@Example.Test',
        same_address: false,
        shipping_address: VALID_CA_SHIPPING,
        billing_address: {
          ...(VALID_US_BILLING as CardPaymentAddress),
          // Ensure extra keys cannot leak even if passed via cast
          ...({ email: 'should_strip@example.test' } as Record<string, unknown>),
        } as CardPaymentAddress,
        payment_provider: 'klarna',
        payment_mode: 'installment',
        currency_code: 'usd',
        selected_order_ids: ['co_1'],
        idempotency_key: 'idem_v1_diff',
        return_path: '/pay/callback?target=card',
      },
      mockFetch
    )
    assert.equal(captured.length, 2)
    assert.equal(captured[1].same_address, false)
    assert.equal((captured[1].shipping_address as Record<string, string>).country_code, 'ca')
    assert.equal((captured[1].billing_address as Record<string, string>).country_code, 'us')
    assert.equal('email' in (captured[1].billing_address as Record<string, unknown>), false)
    assert.equal(Object.keys(captured[1].billing_address as Record<string, unknown>).length, 9)

    // 3. Invalid v1 payload rejects client-side with ZERO fetch calls
    await assert.rejects(
      () =>
        createCardPaymentIntent(
          'tok_unit_v1_bad',
          {
            contact_version: 1,
            email: 'not-an-email',
            same_address: true,
            shipping_address: VALID_US_SHIPPING,
            payment_provider: 'paypal_ppcp',
            idempotency_key: 'idem_v1_bad',
          },
          mockFetch
        ),
      (err: unknown) => err instanceof StoreApiError && err.code === 'INVALID_INTENT'
    )
    assert.equal(captured.length, 2)
  })

  it('produces contact-aware non-PII retry fingerprints that rotate on edits and clear cleanly on 409 conflicts', () => {
    const baseContact = validateCardPaymentContact(
      {
        email: '  Payer@Example.TEST ',
        same_address: true,
        shipping_address: VALID_US_SHIPPING,
        billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
      },
      'paypal_ppcp'
    ).normalized!

    const sameNormalized = validateCardPaymentContact(
      {
        email: 'payer@example.test',
        same_address: true,
        shipping_address: { ...VALID_US_SHIPPING, first_name: ' Casey ' },
        billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
      },
      'paypal_ppcp'
    ).normalized!

    const editedEmail = validateCardPaymentContact(
      {
        email: 'other-payer@example.test',
        same_address: true,
        shipping_address: VALID_US_SHIPPING,
        billing_address: { ...EMPTY_CARD_PAYMENT_ADDRESS },
      },
      'paypal_ppcp'
    ).normalized!

    const separateBilling = validateCardPaymentContact(
      {
        email: 'payer@example.test',
        same_address: false,
        shipping_address: VALID_US_SHIPPING,
        billing_address: VALID_US_BILLING,
      },
      'paypal_ppcp'
    ).normalized!

    const hashA = hashCardPaymentContact(baseContact)
    const hashB = hashCardPaymentContact(sameNormalized)
    const hashEmail = hashCardPaymentContact(editedEmail)
    const hashSep = hashCardPaymentContact(separateBilling)

    assert.equal(hashA, hashB)
    assert.notEqual(hashA, hashEmail)
    assert.notEqual(hashA, hashSep)

    const secretToken = 'tok_secret_card_378_0001'
    const fp1 = buildCardPaymentAttemptFingerprint({
      cardNo: 'CC-378-01',
      cardToken: secretToken,
      provider: 'paypal_ppcp',
      selectedOrderIds: ['co_2', 'co_1'],
      contact: baseContact,
    })
    const fp2 = buildCardPaymentAttemptFingerprint({
      cardNo: 'CC-378-01',
      cardToken: secretToken,
      provider: 'paypal_ppcp',
      selectedOrderIds: ['co_1', 'co_2'],
      contact: sameNormalized,
    })
    const fpEdited = buildCardPaymentAttemptFingerprint({
      cardNo: 'CC-378-01',
      cardToken: secretToken,
      provider: 'paypal_ppcp',
      selectedOrderIds: ['co_1', 'co_2'],
      contact: separateBilling,
    })
    assert.equal(fp1, fp2)
    assert.notEqual(fp1, fpEdited)

    // ZERO raw PII or raw card token in serialized fingerprint
    for (const secret of [
      'payer@example.test',
      'Casey',
      'Example',
      '3 Main St',
      'Seattle',
      '98101',
      '2065550123',
      secretToken,
    ]) {
      assert.equal(fp1.includes(secret), false, `Fingerprint must not contain ${secret}`)
    }

    // SessionStorage reuse on identical retry, rotation on contact edit, and in-memory fallback
    const storage = createMemoryStorage()
    const inMemory = new Map<string, MemoryPaymentAttempt>()
    const a1 = getOrCreateCardPaymentAttempt('card:CC-378-01', fp1, inMemory, storage)
    const a2 = getOrCreateCardPaymentAttempt('card:CC-378-01', fp2, inMemory, storage)
    const a3 = getOrCreateCardPaymentAttempt('card:CC-378-01', fpEdited, inMemory, storage)
    assert.equal(a1.idempotencyKey, a2.idempotencyKey)
    assert.notEqual(a1.idempotencyKey, a3.idempotencyKey)

    // 409 contact/idempotency conflict clears attempt; 5xx/UNALLOCATED preserves
    assert.equal(
      shouldClearCardAttemptOnConflict(
        new StoreApiError(409, 'SESSION_CONTACT_CONFLICT', 'Saved payment contact differs')
      ),
      true
    )
    assert.equal(
      shouldClearCardAttemptOnConflict(
        new StoreApiError(409, 'UNALLOCATED_NEEDS_REFUND', 'Needs refund')
      ),
      false
    )
  })

  it('enforces solid monochrome surfaces, @d4u/contracts reuse, and privacy/tracking invariants across modified checkout files', () => {
    for (const relPath of [
      'src/components/checkout/PaymentContactAddressForm.tsx',
      'src/components/checkout/CheckoutLayout.tsx',
      'src/components/checkout/SelfServeOrderConfirmedCard.tsx',
      'src/components/invoice/InvoiceOrder.tsx',
      'src/components/PaymentMethodSelector.tsx',
      'src/components/CardCheckoutClient.tsx',
    ]) {
      const src = readFileSync(join(WEB_ROOT, relPath), 'utf8')
      assert.doesNotMatch(src, /backdrop-blur|backdrop-filter/i, `${relPath} must use solid surfaces`)
      assert.equal(src.includes('/account/api/auth/session'), false, relPath)
      if (relPath !== 'src/components/CardCheckoutClient.tsx') {
        assert.equal(src.includes('fetchAccountSession'), false, relPath)
      }
      assert.equal(src.includes('localStorage'), false, `${relPath} must not persist raw contact PII in localStorage`)
    }
    const cardSrc = readFileSync(join(WEB_ROOT, 'src/components/CardCheckoutClient.tsx'), 'utf8')
    assert.equal(cardSrc.includes("'@d4u/contracts'"), true)
    assert.match(cardSrc, /(?:trackAddPaymentInfo|safeTrackPaymentSubmit)\?\.\(\{\s*kind:\s*'custom'/)
  })

  it('scopes self-serve deposit receipt layout strictly to flagged single-item custom deposits and normalizes display order numbers', () => {
    const baseSelfServe: PaymentCardReceipt = {
      is_self_serve_deposit: true,
      amount_cents: 3000,
      currency_code: 'usd',
      payment_method: 'paypal_ppcp',
      masked_customer_email: 'm***@example.com',
      paid_at: '2026-12-22T06:15:00.000Z',
      items: [
        {
          item_type: 'custom_order',
          order_no: '#204825',
          title: 'Custom Oval Solitaire Ring',
          amount_cents: 3000,
        },
      ],
    }

    assert.equal(isSelfServeDepositReceipt(baseSelfServe), true)
    assert.equal(isSelfServeDepositReceipt(baseSelfServe, 1), false)
    assert.equal(
      isSelfServeDepositReceipt({ ...baseSelfServe, is_self_serve_deposit: undefined }),
      false
    )
    assert.equal(
      isSelfServeDepositReceipt({ ...baseSelfServe, is_self_serve_deposit: false }),
      false
    )
    assert.equal(
      isSelfServeDepositReceipt({
        ...baseSelfServe,
        items: [...baseSelfServe.items, baseSelfServe.items[0]],
      }),
      false
    )
    assert.equal(
      isSelfServeDepositReceipt({
        ...baseSelfServe,
        items: [
          {
            item_type: 'shipping_fee_bill',
            shipping_fee_bill_id: 'sfb_1',
            bill_no: 'SFB-2026-001',
            source_order_type: 'custom_order',
            source_order_id: 'co_1',
            source_order_no: '204825',
            original_shipping_method: 'Standard',
            requested_shipping_method: 'DHL Express',
            order_no: 'SFB-2026-001',
            title: 'Shipping Upgrade',
            amount_cents: 3000,
          },
        ],
      }),
      false
    )

    assert.equal(formatSelfServeDisplayOrderNo('#204825'), '#204825')
    assert.equal(formatSelfServeDisplayOrderNo('204825'), '#204825')
    assert.equal(formatSelfServeDisplayOrderNo('INV-204825'), '#204825')
    assert.equal(formatSelfServeDisplayOrderNo('##204825'), '#204825')
    assert.equal(formatSelfServeDisplayOrderNo('—'), '—')
    assert.equal(formatSelfServeDisplayOrderNo(''), '—')
    assert.equal(formatSelfServeDisplayOrderNo(null), '—')
  })
})

async function listen(server: Server) {
  server.listen(0, HOST)
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return address.port
}

interface E2EState {
  cards: Map<string, PublicPaymentCard>
  intentCalls: Array<{ token: string; body: Record<string, unknown> }>
  intentReplies: Map<string, Array<{ status: number; body: Record<string, unknown> }>>
  returnReplies: Map<string, { status: number; body: Record<string, unknown> }>
  trackingPosts: Array<Record<string, unknown>>
}

describe('Item 378 Wave 2A Playwright Chromium E2E: Layout alignment, strict Pay gate, separate billing, idempotency & privacy', () => {
  const state: E2EState = {
    cards: new Map(),
    intentCalls: [],
    intentReplies: new Map(),
    returnReplies: new Map(),
    trackingPosts: [],
  }

  const medusa = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Accept, x-publishable-api-key'
    )
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end()
      return
    }

    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    const pathname = new URL(req.url ?? '/', `http://${HOST}`).pathname

    if (pathname === '/store/tracking/events' && req.method === 'POST') {
      state.trackingPosts.push(body)
      res.writeHead(202).end(JSON.stringify({ event_id: body.event_id ?? 'evt_1', queued: true }))
      return
    }

    const cardGetMatch = pathname.match(/^\/store\/payment-cards\/([^/]+)$/)
    if (cardGetMatch && req.method === 'GET') {
      assert.equal(req.headers.authorization, undefined, 'Payment card GET must never send customer Authorization')
      assert.equal(req.headers.cookie, undefined, 'Payment card GET must never send customer Cookie')
      const card = state.cards.get(decodeURIComponent(cardGetMatch[1]))
      if (!card) {
        res.writeHead(404).end(JSON.stringify({ code: 'NOT_FOUND', message: 'Not found' }))
        return
      }
      res.writeHead(200).end(JSON.stringify(card))
      return
    }

    const intentMatch = pathname.match(/^\/store\/payment-cards\/([^/]+)\/payment-intents$/)
    if (intentMatch && req.method === 'POST') {
      assert.equal(req.headers.authorization, undefined, 'Payment card intent POST must never send customer Authorization')
      assert.equal(req.headers.cookie, undefined, 'Payment card intent POST must never send customer Cookie')
      const tok = decodeURIComponent(intentMatch[1])
      state.intentCalls.push({ token: tok, body })
      const queue = state.intentReplies.get(tok)
      const reply = queue && queue.length > 1 ? queue.shift()! : queue?.[0]
      if (!reply) {
        res.writeHead(500).end(JSON.stringify({ code: 'NO_MOCK', message: 'No mock reply' }))
        return
      }
      res.writeHead(reply.status).end(JSON.stringify(reply.body))
      return
    }

    if (pathname === '/store/payment-cards/returns/confirm' && req.method === 'POST') {
      const ref = String(body.return_ref ?? '')
      const reply = state.returnReplies.get(ref)
      if (!reply) {
        res.writeHead(404).end(JSON.stringify({ code: 'NOT_FOUND', message: 'Not found' }))
        return
      }
      res.writeHead(reply.status).end(JSON.stringify(reply.body))
      return
    }

    res.writeHead(404).end('{}')
  })

  let nextProc: ChildProcess | undefined
  let workspace: string | undefined
  let browser: Browser | undefined
  let page: Page
  let origin = ''
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  const authProbes: string[] = []

  const DEPOSIT_ITEM: PublicCustomOrderCardItem = {
    item_type: 'custom_order',
    target_type: 'custom_draft',
    item_kind: 'new_draft_deposit',
    custom_order_id: 'co_378_deposit_01',
    custom_order_no: 'CO_550e8400-e29b-41d4-a716-446655440378',
    label: 'Bespoke Cushion Halo Ring',
    thumbnail: 'https://img.365d4u.com/ring-378.svg',
    amount_cents: 10000,
    suggested_amount_cents: 10000,
    allow_customer_deselect: false,
    allow_amount_edit: false,
  }

  const OPTIONAL_SHIPPING_ITEM: PublicShippingFeeBillCardItem = {
    item_type: 'shipping_fee_bill',
    target_type: 'shipping_fee_bill',
    item_kind: 'shipping_fee_bill',
    shipping_fee_bill_id: 'shp_378_opt_01',
    bill_no: 'SHP-20261221-378000000001',
    source_order_type: 'custom_order',
    source_order_id: 'co_378_opt_ring',
    source_order_no: 'CO-2026-3781',
    original_shipping_method: 'Standard Insured Courier',
    requested_shipping_method: 'FedEx Priority Overnight Insured',
    label: 'Logistics Upgrade · FedEx Priority Overnight Insured',
    amount_cents: 6500,
    suggested_amount_cents: 6500,
    allow_customer_deselect: true,
    allow_amount_edit: false,
  }

  before(async () => {
    const backendUrl = `http://${HOST}:${await listen(medusa)}`
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
      APP_ORIGIN: `https://${SHOP_HOST}`,
      NEXT_PUBLIC_SITE_URL: `https://${SHOP_HOST}`,
      MEDUSA_BACKEND_URL: backendUrl,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: backendUrl,
      MEDUSA_PUBLISHABLE_KEY: 'pk_item378_test',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_item378_test',
    }
    const cli = join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM378_USE_BUILD !== '1') {
      workspace = await mkdtemp(join(WEB_ROOT, '.item378-'))
      cwd = join(workspace, 'apps/web')
      await mkdir(cwd, { recursive: true })
      await symlink(resolve(WEB_ROOT, '../../packages'), join(workspace, 'packages'), 'dir')
      for (const file of [
        'src',
        'public',
        'package.json',
        'next.config.ts',
        'postcss.config.mjs',
        'tsconfig.json',
      ]) {
        await cp(join(WEB_ROOT, file), join(cwd, file), { recursive: true })
      }
      const build = spawn(process.execPath, [cli, 'build'], {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      for (const s of [build.stdout, build.stderr]) {
        s?.on('data', (chunk) => {
          out += chunk
        })
      }
      assert.equal((await once(build, 'close'))[0], 0, out.slice(-4000))
    }

    const probe = createServer()
    const port = await listen(probe)
    origin = `http://${HOST}:${port}`
    await new Promise<void>((resolveClose) => probe.close(() => resolveClose()))

    env.APP_ORIGIN = origin
    env.STOREFRONT_COOKIE_SECRET = 'item464-local-test-cookie-secret-only'
    nextProc = spawn(process.execPath, [cli, 'start', '-H', HOST, '-p', String(port)], {
      cwd,
      env,
    })
    await new Promise<void>((resolveReady, rejectReady) => {
      let out = ''
      const timer = setTimeout(() => rejectReady(new Error(out)), 20_000)
      nextProc!.once('exit', () => {
        clearTimeout(timer)
        rejectReady(new Error(out))
      })
      nextProc!.once('error', rejectReady)
      nextProc!.stderr?.on('data', (d) => {
        out += d
      })
      nextProc!.stdout?.on('data', (d) => {
        out += d
        if (out.includes('Ready in')) {
          clearTimeout(timer)
          resolveReady()
        }
      })
    })

    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close()
    if (nextProc?.pid && nextProc.exitCode == null && nextProc.signalCode == null) {
      const exited = once(nextProc, 'exit')
      nextProc.kill('SIGTERM')
      const force = setTimeout(() => nextProc?.kill('SIGKILL'), 5000)
      await exited
      clearTimeout(force)
    }
    medusa.closeAllConnections()
    medusa.close()
    if (workspace) await rm(workspace, { recursive: true, force: true })
  })

  beforeEach(async () => {
    state.cards.clear()
    state.intentCalls.length = 0
    state.intentReplies.clear()
    state.returnReplies.clear()
    state.trackingPosts.length = 0
    consoleErrors.length = 0
    pageErrors.length = 0
    authProbes.length = 0

    const context = await browser!.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 900 },
    })
    page = await context.newPage()
    page.setDefaultTimeout(7000)
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('request', (req) => {
      const pathname = new URL(req.url()).pathname
      if (pathname === '/account/api/auth/session') {
        authProbes.push(req.url())
      }
    })
    await page.route('https://img.365d4u.com/ring-378.svg', (route) =>
      route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="22"/></svg>',
      })
    )
    await page.route('https://img.3654u.top/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
          'base64'
        ),
      })
    )
  })

  afterEach(async () => {
    await page?.context().close()
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`)
    // CardCheckoutClient performs at most one read-only browser session check per open card load
    // to prefill signed-in email; card backend requests remain 100% token-authenticated (checked above).
    assert.ok(authProbes.length <= 3, `Unexpected repeated /account/api/auth/session probes: ${authProbes.length}`)
  })

  async function fillDelivery(
    overrides: Partial<{
      email: string
      country: string
      firstName: string
      lastName: string
      address1: string
      address2: string
      city: string
      province: string
      postalCode: string
      phone: string
    }> = {}
  ) {
    const opts = {
      email: 'payer.378@example.test',
      country: 'US',
      firstName: 'Casey',
      lastName: 'Example',
      address1: '3 Main St',
      address2: 'Apt 4B',
      city: 'Seattle',
      province: 'WA',
      postalCode: '98101',
      phone: '2065550123',
      ...overrides,
    }
    await page.fill('#card-email', opts.email)
    await page.selectOption('#card-shipping-country', opts.country)
    await page.fill('#card-shipping-first-name', opts.firstName)
    await page.fill('#card-shipping-last-name', opts.lastName)
    await page.fill('#card-shipping-address-1', opts.address1)
    await page.fill('#card-shipping-address-2', opts.address2)
    await page.fill('#card-shipping-city', opts.city)
    if (opts.country === 'US' || opts.country === 'CA') {
      await page.selectOption('#card-shipping-province', opts.province)
    } else if (opts.province) {
      await page.fill('#card-shipping-province', opts.province)
    }
    await page.fill('#card-shipping-postal-code', opts.postalCode)
    await page.fill('#card-shipping-phone', opts.phone)
  }

  async function fillSeparateBilling(
    overrides: Partial<{
      country: string
      firstName: string
      lastName: string
      address1: string
      city: string
      province: string
      postalCode: string
      phone: string
    }> = {}
  ) {
    const opts = {
      country: 'US',
      firstName: 'Morgan',
      lastName: 'Payer',
      address1: '725 Fifth Avenue',
      city: 'New York',
      province: 'NY',
      postalCode: '10022',
      phone: '+12125550194',
      ...overrides,
    }
    await page.selectOption('#card-billing-country', opts.country)
    await page.fill('#card-billing-first-name', opts.firstName)
    await page.fill('#card-billing-last-name', opts.lastName)
    await page.fill('#card-billing-address-1', opts.address1)
    await page.fill('#card-billing-city', opts.city)
    if (opts.country === 'US' || opts.country === 'CA') {
      await page.selectOption('#card-billing-province', opts.province)
    } else if (opts.province) {
      await page.fill('#card-billing-province', opts.province)
    }
    await page.fill('#card-billing-postal-code', opts.postalCode)
    await page.fill('#card-billing-phone', opts.phone)
  }

  it('aligns desktop & 390px mobile layout order 1:1 with /payit, displays proxy-payer copy, required * markers, 3 policy links, dynamic mixed subcopy & zero backdrop-blur', async () => {
    const token = 'tok_item378_layout_01'
    const optionalCustom: PublicCustomOrderCardItem = {
      ...DEPOSIT_ITEM,
      custom_order_id: 'co_378_layout_custom',
      allow_customer_deselect: true,
    }
    state.cards.set(token, {
      card_no: 'CC-378-LAYOUT-01',
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'o***@example.test',
      currency_code: 'usd',
      total_amount_cents: 16500,
      suggested_total_cents: 16500,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      ocean_over_limit: false,
      ocean_exempt: false,
      payment_policy: FIVE_CHANNEL_POLICY,
      items: [optionalCustom, OPTIONAL_SHIPPING_ITEM],
      receipt: null,
    })

    await page.goto(`/pay/${token}`)
    await page.getByTestId('card-open-checkout').waitFor()

    // Desktop geometry: Form on left, sticky Order Summary on right; left column strictly Contact -> Delivery -> Same billing -> Payment -> Terms -> Pay
    const desktopMetrics = await page.evaluate(() => {
      const summary = document.querySelector('[data-testid="card-order-summary"]')!
      const form = document.querySelector('[data-testid="card-checkout-form"]')!
      const email = document.getElementById('card-email')!
      const country = document.getElementById('card-shipping-country')!
      const same = document.getElementById('card-same-billing-address')!
      const payment = document.getElementById('card-payment-methods')!
      const terms = document.getElementById('card-terms')!
      const pay = document.querySelector('[data-testid="card-pay-button"]')!
      const hasBackdropBlur = Array.from(
        document.querySelectorAll('[data-testid="card-open-checkout"] *')
      ).some((el) => {
        const style = getComputedStyle(el)
        return (
          (style.backdropFilter && style.backdropFilter !== 'none') ||
          ((style as CSSStyleDeclaration & { webkitBackdropFilter?: string })
            .webkitBackdropFilter &&
            (style as CSSStyleDeclaration & { webkitBackdropFilter?: string })
              .webkitBackdropFilter !== 'none')
        )
      })
      return {
        summaryX: summary.getBoundingClientRect().x,
        formX: form.getBoundingClientRect().x,
        summaryPosition: getComputedStyle(summary).position,
        ys: [email, country, same, payment, terms, pay].map((el) =>
          Math.round(el.getBoundingClientRect().y)
        ),
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        hasBackdropBlur,
      }
    })
    assert.ok(desktopMetrics.summaryX > desktopMetrics.formX, 'Order summary must render in right column on desktop')
    assert.equal(desktopMetrics.summaryPosition, 'sticky')
    for (let i = 1; i < desktopMetrics.ys.length; i++) {
      assert.ok(
        desktopMetrics.ys[i] > desktopMetrics.ys[i - 1],
        `Left column section order violated: ${JSON.stringify(desktopMetrics.ys)}`
      )
    }
    assert.equal(desktopMetrics.overflowX, false)
    assert.equal(desktopMetrics.hasBackdropBlur, false)

    // Minimal luxury form copy (zero verbose helper blurbs), Terms checked by default with 3 policy links, required * markers
    const formText = await page.getByTestId('card-checkout-form').innerText()
    assert.doesNotMatch(
      formText,
      /Enter the payer's email\. Proxy payment will not change order ownership\./
    )
    assert.match(formText, /Email address \*/)
    assert.match(formText, /Country\/Region \*/)
    assert.match(formText, /First name \*/)
    assert.match(formText, /Last name \*/)
    assert.match(formText, /Address \*/)
    assert.match(formText, /City \*/)
    assert.match(formText, /State \*/)
    assert.match(formText, /ZIP Code \*/)
    assert.match(formText, /Phone \*/)
    assert.equal(await page.locator('#card-terms').isChecked(), true)
    assert.equal(await page.locator('a[href="/terms-conditions"]').count() >= 1, true)
    assert.equal(await page.locator('a[href="/privacy-policy"]').count() >= 1, true)
    assert.equal(await page.locator('a[href="/refund_returns"]').count() >= 1, true)

    // Dynamic sub-copy reflects selected composition: unchecking custom piece removes 100% jewelry credit claim
    assert.match(
      await page.getByTestId('card-summary-subcopy').innerText(),
      /Custom piece amount is 100% credited/
    )
    assert.match(await page.getByTestId('card-pay-button').innerText(), /Pay \$165\.00 Securely/)
    await page
      .getByTestId(`card-item-${optionalCustom.custom_order_id}`)
      .locator('input[type="checkbox"]')
      .uncheck()
    assert.match(
      await page.getByTestId('card-summary-subcopy').innerText(),
      /^Covers shipping & delivery arrangements only\.$/
    )
    assert.match(await page.getByTestId('card-pay-button').innerText(), /Pay \$65\.00 Securely/)

    // 390px mobile: Order summary sits ABOVE form (DOM order matching /payit), zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 })
    const mobileMetrics = await page.evaluate(() => {
      const summary = document.querySelector('[data-testid="card-order-summary"]')!
      const form = document.querySelector('[data-testid="card-checkout-form"]')!
      return {
        summaryY: summary.getBoundingClientRect().y,
        formY: form.getBoundingClientRect().y,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      }
    })
    assert.ok(mobileMetrics.summaryY < mobileMetrics.formY, 'Order summary must render above form on 390px mobile')
    assert.equal(mobileMetrics.overflowX, false)
  })

  it('checks guest contact against the public mask and handles a same-mask mismatch without probing an account', async () => {
    const token = 'tok_item472_guest'
    state.cards.set(token, {
      card_no: 'CC-472-GUEST', status: 'open', effective_status: 'open', currency_code: 'usd',
      requires_matching_email: true, masked_customer_email: 'g***@example.test',
      total_amount_cents: 10000, suggested_total_cents: 10000, receipt: null,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      ocean_over_limit: false, ocean_exempt: false, payment_policy: FIVE_CHANNEL_POLICY,
      items: [DEPOSIT_ITEM],
    })
    state.intentReplies.set(token, [{ status: 400, body: { code: 'DEPOSIT_EMAIL_MISMATCH', message: 'Invalid email' } }])
    await page.goto(`/pay/${token}`)
    const pay = page.getByTestId('card-pay-button')
    await pay.waitFor()
    await fillDelivery({ email: 'another@example.test' })
    await pay.click()
    assert.match(await page.locator('#card-email-error').innerText(), /same email you entered for your deposit/)
    assert.equal(state.intentCalls.length, 0)

    await page.fill('#card-email', 'guess@example.test')
    await pay.click()
    assert.match(await page.locator('#card-error-message').innerText(), /start again from the product page/)
    assert.equal(state.intentCalls.length, 1)
    assert.deepEqual(consoleErrors, ['Failed to load resource: the server responded with a status of 400 (Bad Request)'])
    consoleErrors.length = 0
  })

  it('gates all five channels including deposits and missing US ZIP on Pay/Enter before requests or redirects', async () => {
    const token = 'tok_item378_gate_01'
    state.cards.set(token, {
      card_no: 'CC-378-GATE-01',
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'o***@example.test',
      currency_code: 'usd',
      total_amount_cents: 10000,
      suggested_total_cents: 10000,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      ocean_over_limit: false,
      ocean_exempt: false,
      payment_policy: FIVE_CHANNEL_POLICY,
      items: [DEPOSIT_ITEM],
      receipt: null,
    })

    const paypalUrl = 'https://www.sandbox.paypal.com/checkoutnow?token=item378ok'
    await page.route(paypalUrl, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<h1>PayPal OK</h1>' })
    )
    state.intentReplies.set(token, [
      {
        status: 201,
        body: {
          id: 'pi_378_paypal_ok',
          intent_no: 'd4u_ci_378_pp',
          return_ref: 'rt_item378paypal000000000000000000000000001',
          status: 'pending_gateway',
          amount_cents: 10000,
          currency_code: 'usd',
          payment_provider: 'paypal_ppcp',
          expires_at: '2099-12-31T00:00:00.000Z',
          session: { approval_url: paypalUrl },
        },
      },
    ])

    await page.goto(`/pay/${token}`)
    const pay = page.getByTestId('card-pay-button')
    await pay.waitFor()

    // 1. Blank form keeps Pay clickable on ALL 5 channels (Item 430: never silently disabled),
    //    and clicking Pay runs validation, shows summary banner, focuses #card-email, and fires 0 POSTs!
    for (const channel of [
      'paypal_ppcp',
      'ocean_card',
      'ocean_applepay',
      'klarna',
      'afterpay',
    ] as const) {
      await page.getByTestId(`card-payment-method-${channel}`).click()
      assert.equal(await pay.isDisabled(), false, `Blank form must keep Pay clickable for ${channel}`)
      await pay.click()
      await page.waitForFunction(() => document.activeElement?.id === 'card-email')
    }
    assert.equal(state.intentCalls.length, 0)
    assert.equal(await page.getByTestId('card-validation-summary').isVisible(), true)

    // 2. Back to PayPal on $100 deposit: Enter triggers inline errors & focuses #card-email
    await page.getByTestId('card-payment-method-paypal_ppcp').click()
    await page.locator('#card-shipping-address-1').press('Enter')
    await page.waitForFunction(() => document.activeElement?.id === 'card-email')
    assert.equal(await page.locator('#card-email').getAttribute('aria-invalid'), 'true')
    assert.equal(await page.locator('#card-email-error').isVisible(), true)
    assert.equal(state.intentCalls.length, 0)

    // 3. OWNER EXPLICIT REQUIREMENT: On PayPal, fill EVERY field EXCEPT US ZIP -> clicking Pay blocks submit, focuses ZIP, 0 requests, 0 redirect!
    await fillDelivery({ postalCode: '' })
    assert.equal(await pay.isDisabled(), false, 'PayPal missing US ZIP keeps Pay clickable to show validation')
    await pay.click()
    await page.waitForFunction(
      () => document.activeElement?.id === 'card-shipping-postal-code'
    )
    assert.equal(
      await page.locator('#card-shipping-postal-code').getAttribute('aria-invalid'),
      'true'
    )
    assert.equal(await page.locator('#card-shipping-postal-code-error').isVisible(), true)
    assert.equal(state.intentCalls.length, 0)
    assert.ok(page.url().includes(`/pay/${token}`))

    // Invalid US ZIP also blocks submit and focuses ZIP
    await page.fill('#card-shipping-postal-code', '1234')
    await page.locator('#card-shipping-postal-code').press('Enter')
    await page.waitForFunction(
      () => document.activeElement?.id === 'card-shipping-postal-code'
    )
    assert.equal(state.intentCalls.length, 0)

    // Completing valid US ZIP immediately clears the error & summary!
    await page.fill('#card-shipping-postal-code', '98101')
    assert.equal(await page.locator('#card-shipping-postal-code-error').count(), 0)
    assert.equal(await page.getByTestId('card-validation-summary').count(), 0)
    assert.equal(await pay.isDisabled(), false)

    // 4. Unchecking Terms blocks Pay and focuses #card-terms on Pay click
    await page.locator('#card-terms').uncheck()
    await pay.click()
    await page.waitForFunction(() => document.activeElement?.id === 'card-terms')
    assert.equal(await page.locator('#card-terms').getAttribute('aria-invalid'), 'true')
    assert.equal(state.intentCalls.length, 0)
    await page.locator('#card-terms').check()
    assert.equal(await pay.isDisabled(), false)

    // 5. Non-US/CA market (HK) with blank postal code: allowed on PayPal, gated on Ocean Card until postal provided
    await fillDelivery({
      country: 'HK',
      city: 'Central',
      province: '',
      postalCode: '',
    })
    assert.equal(await pay.isDisabled(), false, 'HK without postal code allowed on PayPal')
    await page.getByTestId('card-payment-method-ocean_card').click()
    await pay.click()
    await page.waitForFunction(
      () => document.activeElement?.id === 'card-shipping-postal-code'
    )
    assert.equal(state.intentCalls.length, 0)
    await page.fill('#card-shipping-postal-code', '999077')
    assert.equal(await page.locator('#card-shipping-postal-code-error').count(), 0)
    assert.equal(await pay.isDisabled(), false)

    // 6. Switch back to US + PayPal and submit: sends contact_version=1, same_address=true, omits billing_address
    await page.getByTestId('card-payment-method-paypal_ppcp').click()
    await fillDelivery()
    assert.equal(await pay.isDisabled(), false)
    await pay.click()
    await page.waitForURL(paypalUrl)

    assert.equal(state.intentCalls.length, 1)
    const sent = state.intentCalls[0].body
    assert.equal(sent.contact_version, 1)
    assert.equal(sent.email, 'payer.378@example.test')
    assert.equal(sent.same_address, true)
    assert.equal('billing_address' in sent, false)
    assert.equal('amount_cents' in sent, false)
    assert.equal('expected_version' in sent, false)
    assert.deepEqual(sent.shipping_address, {
      first_name: 'Casey',
      last_name: 'Example',
      address_1: '3 Main St',
      address_2: 'Apt 4B',
      city: 'Seattle',
      province: 'WA',
      postal_code: '98101',
      country_code: 'us',
      phone: '2065550123',
    })
  })

  it('handles separate billing (same_address=false), dynamic Klarna/Afterpay US billing eligibility, and inline fallback notice on billing country change', async () => {
    const token = 'tok_item378_billing_01'
    state.cards.set(token, {
      card_no: 'CC-378-BILL-01',
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'o***@example.test',
      currency_code: 'usd',
      total_amount_cents: 45000,
      suggested_total_cents: 45000,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      ocean_over_limit: false,
      ocean_exempt: false,
      payment_policy: FIVE_CHANNEL_POLICY,
      items: [{ ...DEPOSIT_ITEM, amount_cents: 45000, suggested_amount_cents: 45000 }],
      receipt: null,
    })

    const klarnaRedirect = 'https://secure.oceanpayment.com/gateway/klarna?t=item378sep'
    await page.route(klarnaRedirect, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<h1>Klarna OK</h1>' })
    )
    state.intentReplies.set(token, [
      {
        status: 201,
        body: {
          id: 'pi_378_klarna_sep',
          intent_no: 'd4u_ci_378_klarna_sep',
          return_ref: 'rt_item378klarna000000000000000000000000001',
          status: 'pending_gateway',
          amount_cents: 45000,
          currency_code: 'usd',
          payment_provider: 'klarna',
          expires_at: '2099-12-31T00:00:00.000Z',
          session: {
            kind: 'ocean_redirect',
            mode: 'installment',
            method: 'Klarna',
            sandbox: false,
            approval_url: klarnaRedirect,
          },
        },
      },
    ])

    await page.goto(`/pay/${token}`)
    const pay = page.getByTestId('card-pay-button')
    await pay.waitFor()

    // Select Klarna while same_address=true & US shipping, then fill CA shipping -> Klarna disqualifies with inline notice!
    await page.getByTestId('card-payment-method-klarna').click()
    await fillDelivery({
      country: 'CA',
      city: 'Toronto',
      province: 'ON',
      postalCode: 'M5V 3L9',
    })
    assert.equal(await page.getByTestId('card-payment-method-klarna').count(), 0)
    assert.equal(await page.getByTestId('card-payment-method-afterpay').count(), 0)
    const fallbackNotice = page.getByTestId('card-method-fallback-notice')
    await fallbackNotice.waitFor()
    assert.match(await fallbackNotice.innerText(), /Klarna is only available for US billing addresses in USD/i)

    // Uncheck "Use same address for billing" -> expands independent Billing section (default US, NO second email input!)
    // Klarna & Afterpay immediately become eligible again because effective billing country is now US!
    await page.getByTestId('card-same-billing-address').uncheck()
    assert.equal(
      await page.locator('[data-testid="card-checkout-form"] input[type="email"]').count(),
      1,
      'Must never render a second email input inside the checkout form'
    )
    await page.getByTestId('card-payment-method-klarna').waitFor()
    await page.getByTestId('card-payment-method-afterpay').waitFor()
    await page.getByTestId('card-payment-method-klarna').click()

    // Pay stays clickable while separate billing fields are empty; clicking Pay blocks submit & focuses #card-billing-first-name
    assert.equal(await pay.isDisabled(), false)
    await pay.click()
    await page.waitForFunction(
      () => document.activeElement?.id === 'card-billing-first-name'
    )
    assert.equal(state.intentCalls.length, 0)

    // Switching separate billing country to CA disqualifies Klarna with inline notice
    await page.selectOption('#card-billing-country', 'CA')
    assert.equal(await page.getByTestId('card-payment-method-klarna').count(), 0)
    await fallbackNotice.waitFor()
    assert.match(await fallbackNotice.innerText(), /Klarna is only available for US billing addresses in USD/i)

    // Switch billing back to US, fill separate US billing address, re-select Klarna, and submit!
    await fillSeparateBilling()
    await page.getByTestId('card-payment-method-klarna').waitFor()
    await page.getByTestId('card-payment-method-klarna').click()
    assert.equal(await pay.isDisabled(), false)
    await pay.click()
    await page.waitForURL(klarnaRedirect)

    assert.equal(state.intentCalls.length, 1)
    const body = state.intentCalls[0].body
    assert.equal(body.contact_version, 1)
    assert.equal(body.payment_provider, 'klarna')
    assert.equal(body.same_address, false)
    assert.equal((body.shipping_address as Record<string, string>).country_code, 'ca')
    assert.equal((body.shipping_address as Record<string, string>).city, 'Toronto')
    assert.equal((body.billing_address as Record<string, string>).country_code, 'us')
    assert.equal((body.billing_address as Record<string, string>).city, 'New York')
    assert.equal('email' in (body.billing_address as Record<string, unknown>), false)
  })

  it('Item 464 restores a verified cancelled card across unpaid reloads, scoped to the submitting tab, including separate billing, and clears on paid', async () => {
    const token = 'tok_item464_card_cancel'
    const ref = 'rt_item464paypal000000000000000000000000001'
    const provider = 'https://www.sandbox.paypal.com/checkoutnow?token=item464'
    state.cards.set(token, {
      card_no: 'CC-464', status: 'open', effective_status: 'open', currency_code: 'usd',
      total_amount_cents: 10000, suggested_total_cents: 10000, expires_at: null,
      ocean_over_limit: false, ocean_exempt: false, payment_policy: FIVE_CHANNEL_POLICY,
      items: [DEPOSIT_ITEM], receipt: null,
    })
    state.intentReplies.set(token, [{ status: 201, body: {
      id: 'pi_464', intent_no: 'ci_464', return_ref: ref, status: 'pending_gateway',
      amount_cents: 10000, currency_code: 'usd', payment_provider: 'paypal_ppcp',
      expires_at: '2099-12-31T00:00:00.000Z', session: { approval_url: provider },
    } }])
    state.returnReplies.set(ref, { status: 200, body: { status: 'cancelled', intent_id:'pi_464',safe_to_retry:true } })
    await page.route(provider, route => route.fulfill({ contentType: 'text/html', body: '<h1>Outside checkout</h1>' }))
    const link = '/pay/' + token
    await page.goto(link)
    await page.getByTestId('card-payment-method-paypal_ppcp').click()
    await fillDelivery()
    await page.getByTestId('card-same-billing-address').uncheck()
    await fillSeparateBilling()
    const response = page.waitForResponse(r => r.url().endsWith('/pay/api/checkout-draft'))
    await page.getByTestId('card-pay-button').click()
    await page.waitForURL(provider)
    assert.equal((await response).status(), 200)
    const cookie = (await page.context().cookies()).find(c => c.name.includes('checkout_draft'))
    assert.ok(cookie?.httpOnly && cookie.secure && cookie.sameSite === 'Lax')
    assert.equal(cookie.path, '/pay/api/checkout-draft')
    assert.doesNotMatch(cookie.value, /Casey|payer|Seattle|Fifth|2065550123/)
    await inspectDraft(page, origin, /payer\.378@|Seattle|Casey|2065550123|3 Main St|Morgan|725 Fifth|4111111111111111|cvv/i)
    const other = await page.context().newPage()
    await other.goto(link)
    assert.equal(await other.inputValue('#card-email'), '')
    await other.close()
    await page.goto(link)
    assert.equal(await page.inputValue('#card-email'), 'payer.378@example.test')
    assert.equal(await page.inputValue('#card-shipping-first-name'), 'Casey')
    assert.equal(await page.inputValue('#card-shipping-phone'), '2065550123')
    assert.equal(await page.inputValue('#card-shipping-address-1'), '3 Main St')
    assert.equal(await page.inputValue('#card-billing-address-1'), '725 Fifth Avenue')
    assert.equal(await page.inputValue('#card-billing-first-name'), 'Morgan')
    // Item 498 non-destructive unpaid reload keeps restoring from encrypted HttpOnly cookie
    // with zero plaintext PII in Web Storage until terminal/logout.
    await page.reload()
    assert.equal(await page.inputValue('#card-email'), 'payer.378@example.test')
    assert.equal(await page.inputValue('#card-shipping-phone'), '2065550123')
    await inspectDraft(page, origin, /payer\.378@|Seattle|Casey|2065550123|3 Main St|Morgan|725 Fifth|4111111111111111|cvv/i)
    state.cards.set(token, {
      ...state.cards.get(token)!,
      status: 'paid',
      effective_status: 'paid',
      receipt: {
        amount_cents: 10000,
        currency_code: 'usd',
        payment_method: 'paypal_ppcp',
        masked_customer_email: 'p***@example.test',
        paid_at: '2026-12-23T00:00:00.000Z',
        items: [{ item_type: 'custom_order', order_no: 'D4U-464', title: DEPOSIT_ITEM.label!, amount_cents: 10000 }],
      },
    })
    const cleared = page.waitForResponse(r => r.url().endsWith('/pay/api/checkout-draft'))
    await page.goto(link)
    await page.getByTestId('card-paid-receipt').waitFor()
    await cleared
    assert.equal((await page.context().cookies()).some(c => c.name.includes('checkout_draft')), false)
    assert.equal(await page.evaluate(() => sessionStorage.getItem('d4u_checkout_draft_v1')), null)
    assert.equal(state.intentCalls.length, 1)
  })

  it('rotates idempotency keys on contact edits & 409 conflicts, keeps raw PII out of storage/tracking/masked receipts', async () => {
    const token = 'tok_item378_privacy_01'
    const returnRef = 'rt_item378privacy00000000000000000000000001'
    const openCard: PublicPaymentCard = {
      card_no: 'CC-378-PRIV-01',
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'o***@example.test',
      currency_code: 'usd',
      total_amount_cents: 10000,
      suggested_total_cents: 10000,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      ocean_over_limit: false,
      ocean_exempt: false,
      payment_policy: FIVE_CHANNEL_POLICY,
      items: [DEPOSIT_ITEM],
      receipt: null,
    }
    const settledReceipt: PaymentCardReceipt = {
      amount_cents: 10000,
      currency_code: 'usd',
      payment_method: 'paypal_ppcp',
      masked_customer_email: 'o***@example.test',
      paid_at: '2026-12-21T12:00:00.000Z',
      items: [
        {
          item_type: 'custom_order',
          order_no: '#204825',
          title: DEPOSIT_ITEM.label!,
          amount_cents: 10000,
        },
      ],
    }

    state.cards.set(token, openCard)
    state.intentReplies.set(token, [
      // 1st attempt: transient 502 -> must preserve idempotency key on identical retry
      { status: 502, body: { code: 'SESSION_FAILED', message: 'Gateway timeout' } },
      // 2nd attempt (identical retry): returns 409 contact conflict -> clears attempt
      { status: 409, body: { code: 'SESSION_CONTACT_CONFLICT', message: 'Saved payment contact differs' } },
      // 3rd attempt (same contact after 409): fresh key -> returns 502
      { status: 502, body: { code: 'SESSION_FAILED', message: 'Temporary error' } },
      // 4th attempt (after editing street address): fresh key -> settles!
      {
        status: 201,
        body: {
          id: 'pi_378_settled_1',
          intent_no: 'd4u_ci_378_settled_1',
          return_ref: returnRef,
          status: 'settled',
          amount_cents: 10000,
          currency_code: 'usd',
          payment_provider: 'paypal_ppcp',
          expires_at: '2099-12-31T00:00:00.000Z',
        },
      },
    ])
    state.returnReplies.set(returnRef, {
      status: 200,
      body: { status: 'settled', receipt: settledReceipt },
    })

    await page.goto(`/pay/${token}`)
    await fillDelivery({
      email: 'secret.payer.378@example.test',
      firstName: 'SecretFirst',
      lastName: 'SecretLast',
      address1: '999 Private Lane',
      phone: '2065559876',
    })

    const pay = page.getByTestId('card-pay-button')
    // Attempt 1 (502)
    await pay.click()
    await page.locator('#card-error-message').waitFor()
    // Attempt 2 (identical retry -> MUST reuse exact same idempotency_key; receives 409)
    await pay.click()
    await page.waitForFunction(
      () => document.getElementById('card-error-message')?.textContent?.includes('payment details changed')
    )
    // Attempt 3 (after 409 -> MUST generate fresh key; receives 502)
    await pay.click()
    await page.waitForFunction(
      () => document.getElementById('card-error-message')?.textContent?.includes('initialize a checkout session')
    )
    // Edit address -> Attempt 4 MUST generate a brand new key and settle!
    await page.fill('#card-shipping-address-1', '1000 Updated Avenue')
    state.cards.set(token, {
      ...openCard,
      status: 'paid',
      effective_status: 'paid',
      receipt: settledReceipt,
      settled_total_cents: 10000,
    })
    await pay.click()
    await page.getByTestId('return-settled-receipt').waitFor()

    assert.equal(state.intentCalls.length, 4)
    const keys = state.intentCalls.map((c) => String(c.body.idempotency_key))
    assert.equal(keys[0], keys[1], 'Transient 502 retry must reuse idempotency_key')
    assert.notEqual(keys[1], keys[2], '409 conflict must rotate idempotency_key')
    assert.notEqual(keys[2], keys[3], 'Editing delivery address must rotate idempotency_key')

    // Zero raw PII in browser localStorage or sessionStorage
    const storageDump = await page.evaluate(() => ({
      local: Object.entries(window.localStorage),
      session: Object.entries(window.sessionStorage),
    }))
    const storageText = JSON.stringify(storageDump)
    for (const pii of [
      'secret.payer.378@example.test',
      'SecretFirst',
      'SecretLast',
      '999 Private Lane',
      '1000 Updated Avenue',
      '2065559876',
    ]) {
      assert.equal(storageText.includes(pii), false, `Browser storage leaked PII: ${pii}`)
    }

    // Tracking events (AddPaymentInfo) carry valid UUIDv4 anonymous_id and ZERO raw PII or card token
    const addPaymentEvents = state.trackingPosts.filter(
      (evt) => evt.event_name === 'add_payment_info'
    )
    assert.ok(addPaymentEvents.length >= 1, 'Expected AddPaymentInfo tracking POST')
    for (const evt of addPaymentEvents) {
      const anonId = (evt.attribution as Record<string, unknown> | undefined)?.anonymous_id
      assert.match(
        String(anonId ?? ''),
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
      )
    }
    const trackingDump = JSON.stringify(state.trackingPosts)
    for (const secret of [
      'secret.payer.378@example.test',
      'SecretFirst',
      '999 Private Lane',
      '1000 Updated Avenue',
      '2065559876',
      token,
    ]) {
      assert.equal(trackingDump.includes(secret), false, `Tracking leaked sensitive data: ${secret}`)
    }

    // Masked public receipts on BOTH /pay/return and /pay/[token] leak ZERO raw payer contact/address
    const returnText = await page.getByTestId('return-settled-receipt').innerText()
    assert.match(returnText, /Order #204825/)
    assert.doesNotMatch(returnText, /##|INV-/)
    assert.match(returnText, /o\*\*\*@example\.test/)
    for (const pii of [
      'secret.payer.378@example.test',
      'SecretFirst',
      '1000 Updated Avenue',
      '2065559876',
    ]) {
      assert.equal(returnText.includes(pii), false)
    }

    await page.goto(`/pay/${token}`)
    await page.getByTestId('card-paid-receipt').waitFor()
    const paidCardText = await page.getByTestId('card-paid-receipt').innerText()
    assert.match(paidCardText, /Card CC-378-PRIV-01 · Paid /)
    assert.match(paidCardText, /Order #204825/)
    assert.match(paidCardText, /o\*\*\*@example\.test/)
    for (const pii of [
      'secret.payer.378@example.test',
      'SecretFirst',
      '1000 Updated Avenue',
      '2065559876',
    ]) {
      assert.equal(paidCardText.includes(pii), false)
    }

    state.cards.set(token, { ...state.cards.get(token)!, card_no: 'CC_550e8400-e29b-41d4-a716-446655440378' })
    await page.reload()
    const reopened = await page.getByTestId('card-paid-receipt').innerText()
    assert.match(reopened, /Order #204825/)
    assert.match(reopened, /^Paid /m)
    assert.doesNotMatch(reopened, /Card CC_|##|INV-|· Paid /)

    // Only the three intentional mock 502/409/502 network error logs may appear; zero React/JS/unexpected console errors
    assert.deepEqual(consoleErrors, [
      'Failed to load resource: the server responded with a status of 502 (Bad Gateway)',
      'Failed to load resource: the server responded with a status of 409 (Conflict)',
      'Failed to load resource: the server responded with a status of 502 (Bad Gateway)',
    ])
    consoleErrors.length = 0
  })

  it('renders the CheckoutSuccess-aligned Order Confirmed layout for self-serve deposit receipts on both /pay/return and /pay/[token]', async () => {
    const token = 'tok_item444_self_serve_01'
    const returnRef = 'rt_item444selfserve000000000000000000000001'
    const selfServeReceipt: PaymentCardReceipt = {
      is_self_serve_deposit: true,
      amount_cents: 3000,
      currency_code: 'usd',
      payment_method: 'paypal_ppcp',
      masked_customer_email: 'm***@example.com',
      paid_at: '2026-12-22T06:15:00.000Z',
      items: [
        {
          item_type: 'custom_order',
          order_no: '#204825',
          title: 'Custom Oval Solitaire Ring',
          amount_cents: 3000,
        },
      ],
    }

    state.returnReplies.set(returnRef, {
      status: 200,
      body: { status: 'settled', receipt: selfServeReceipt },
    })
    state.cards.set(token, {
      card_no: 'CC_550e8400-e29b-41d4-a716-446655440444',
      status: 'paid',
      effective_status: 'paid',
      masked_customer_email: 'm***@example.com',
      currency_code: 'usd',
      total_amount_cents: 3000,
      suggested_total_cents: 3000,
      expires_at: '2026-12-25T00:00:00.000Z',
      ocean_over_limit: false,
      ocean_exempt: false,
      payment_policy: FIVE_CHANNEL_POLICY,
      items: [
        {
          ...DEPOSIT_ITEM,
          label: 'Custom Oval Solitaire Ring',
          amount_cents: 3000,
          suggested_amount_cents: 3000,
        },
      ],
      receipt: selfServeReceipt,
      settled_total_cents: 3000,
      deselected_order_ids: [],
      executed_at: '2026-12-22T06:15:00.000Z',
    })

    const assertConfirmedReceipt = async (
      url: string,
      testId: 'return-settled-receipt' | 'card-paid-receipt',
      totalTestId: 'return-receipt-total' | 'card-receipt-settled-total',
      expectedSubtitleFragment: string,
      expectedEmail: string
    ) => {
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 393, height: 852 },
      ]) {
        await page.setViewportSize(viewport)
        await page.goto(url)
        const card = page.getByTestId(testId)
        await card.waitFor()
        assert.equal(await card.getAttribute('data-receipt-layout'), 'self-serve-confirmed')
        assert.equal(await card.getByTestId('receipt-display-id').innerText(), '#204825')
        assert.equal(await card.getByTestId(totalTestId).innerText(), '$30.00')
        assert.equal(await card.getByTestId('receipt-email').innerText(), expectedEmail)

        const bodyText = await card.innerText()
        assert.match(bodyText, /ORDER CONFIRMED/i)
        assert.match(bodyText, /Thank You for Your Order/)
        assert.ok(bodyText.includes(expectedSubtitleFragment), bodyText)
        assert.match(bodyText, /Deposit Paid/)
        assert.match(bodyText, /Custom Oval Solitaire Ring/)
        assert.match(bodyText, /PayPal/)
        assert.ok(bodyText.includes(expectedEmail), bodyText)
        if (expectedEmail !== 'm***@example.com') {
          assert.equal(bodyText.includes('m***@example.com'), false)
        }
        assert.match(bodyText, /1\.5-year complimentary warranty/)
        assert.match(bodyText, /support@365d4u\.com/)

        assert.doesNotMatch(
          bodyText,
          /Settled Jewelry Pieces|This payment covers only the items listed above|Order updates belong to|Craftsmanship Guarantee|Card CC_|##|INV-|Pending/i
        )

        const trackLink = card.getByRole('link', { name: 'Track My Custom Order' })
        assert.equal(await trackLink.getAttribute('href'), '/account/products')
        assert.match(bodyText, /same email and a 6-digit code/)
        assert.doesNotMatch(bodyText,/marcus\.chen@example\.com/)
        const shopLink = card.getByRole('link', { name: 'Continue Shopping' })
        assert.equal(await shopLink.getAttribute('href'), '/')

        const metrics = await page.evaluate(() => {
          const overflow = document.documentElement.scrollWidth - window.innerWidth
          const hasBlur = Array.from(document.querySelectorAll('*')).some((el) => {
            const style = window.getComputedStyle(el)
            return (
              (style.backdropFilter && style.backdropFilter !== 'none') ||
              ((style as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter &&
                (style as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter !== 'none')
            )
          })
          return { overflow, hasBlur }
        })
        assert.equal(metrics.overflow, 0, `${url} overflowed at ${viewport.width}px`)
        assert.equal(metrics.hasBlur, false, `${url} used backdrop-filter at ${viewport.width}px`)
      }
    }

    await assertConfirmedReceipt(
      `/pay/return?ref=${encodeURIComponent(returnRef)}`,
      'return-settled-receipt',
      'return-receipt-total',
      'A confirmation email with next steps is on its way.',
      'm***@example.com'
    )
    await assertConfirmedReceipt(
      `/pay/${token}`,
      'card-paid-receipt',
      'card-receipt-settled-total',
      'This payment link has already been paid in full.',
      'm***@example.com'
    )

    // Verify long masked email wraps cleanly without horizontal overflow on 393px mobile
    const longEmail = 'a***@fine-jewelry-collector.example.com'
    state.cards.set(token, {
      ...state.cards.get(token)!,
      receipt: { ...selfServeReceipt, masked_customer_email: longEmail },
    })
    await assertConfirmedReceipt(
      `/pay/${token}`,
      'card-paid-receipt',
      'card-receipt-settled-total',
      'This payment link has already been paid in full.',
      longEmail
    )

    // Ignore any old server's plaintext field
    state.cards.set(token, {
      ...state.cards.get(token)!,
      receipt: Object.assign({}, selfServeReceipt, { receipt_email: 'marcus.chen@example.com' }),
    })
    await assertConfirmedReceipt(
      `/pay/${token}`,
      'card-paid-receipt',
      'card-receipt-settled-total',
      'This payment link has already been paid in full.',
      'm***@example.com'
    )

    assert.deepEqual(consoleErrors, [])
  })
})

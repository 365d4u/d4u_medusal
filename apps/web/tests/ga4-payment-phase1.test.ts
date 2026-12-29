import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, it, type TestContext } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import ts from 'typescript'
import type { CartContextValue } from '../src/components/cart/CartProvider'
import * as cardCheckoutHelpers from '../src/components/checkout/unified/card-checkout-helpers.ts'
import * as cartApi from '../src/lib/cart-api.ts'
import { projectStorefrontCart } from '../src/lib/cart-checkout-bff.ts'
import * as checkoutReturn from '../src/lib/checkout-return.ts'
import * as customProductPricing from '../src/lib/custom-product-pricing.ts'
import * as customTaxonomyMap from '../src/lib/custom-taxonomy-map.ts'
import * as depositCheckoutPolicy from '../src/lib/deposit-checkout-policy.ts'
import * as floatingContactBus from '../src/lib/floating-contact-bus.ts'
import * as invoiceApi from '../src/lib/invoice-api.ts'
import * as pdpOptionSwatches from '../src/lib/pdp-option-swatches.ts'
import * as pdpStickyBar from '../src/lib/pdp-sticky-bar.ts'
import * as pdpZoomMath from '../src/lib/pdp-zoom-math.ts'
import * as storeApi from '../src/lib/store-api.ts'
import * as tracking from '../src/lib/tracking/index.ts'
import { browser, component, find } from './cart-component.ts'

const SECRET_TOKEN = 'TokSecret43CharsLongValueForIsolationTest12'
const TEST_EMAIL = 'vip.buyer.phase1@example.test'
const TEST_PHONE = '+12125552345'

const validAddress = {
  first_name: 'Alice',
  last_name: 'Example',
  company: '',
  address_1: '123 Fifth Avenue',
  address_2: '',
  city: 'New York',
  province: 'NY',
  postal_code: '10001',
  country_code: 'US',
  phone: TEST_PHONE,
}

const freeShippingOption = {
  id: 'ship_free',
  name: 'Free Insured Express Delivery',
  is_free: true,
  amount: '0.00',
  currency_code: 'usd',
}

function makeStandardCart(id = 'cart_phase1_01', total = 450) {
  return projectStorefrontCart({
    id,
    email: TEST_EMAIL,
    shipping_address: validAddress,
    billing_address: validAddress,
    currency_code: 'usd',
    total,
    items: [
      {
        id: 'line_1',
        variant_id: 'var_ring_1',
        variant_sku: 'RING-14K',
        product_title: 'Custom Cuban Ring',
        unit_price: String(total),
        quantity: 1,
      },
    ],
    shipping_methods: [
      {
        shipping_option_id: freeShippingOption.id,
        name: freeShippingOption.name,
        amount: 0,
      },
    ],
  })
}

function observeGa4(t: TestContext, href = 'https://www.365d4u.com/checkout') {
  tracking.resetPaymentAnalyticsForTests()
  const events: tracking.DispatchedWebEvent[] = []
  const gtagCalls: Array<[string, string, Record<string, unknown>]> = []
  const fakeWin = {
    location: {
      href,
      origin: 'https://www.365d4u.com',
      pathname: new URL(href).pathname,
      search: new URL(href).search,
    },
    dataLayer: [] as unknown[],
    gtag(...args: unknown[]) {
      if (args[0] === 'event') {
        gtagCalls.push([
          String(args[0]),
          String(args[1]),
          (args[2] ?? {}) as Record<string, unknown>,
        ])
      }
    },
  }
  const fakeDoc = {
    title: 'Checkout - Secret Title',
    referrer: `https://www.365d4u.com/pay/${SECRET_TOKEN}?email=${TEST_EMAIL}`,
    querySelector: () => null,
    createElement: () => ({
      setAttribute() {},
    }),
    head: { appendChild() {} },
  } as unknown as Document

  const ga4Adapter = tracking.createGa4Adapter(
    { enabled: true, measurementId: 'G-TESTPHASE1' },
    { getWindow: () => fakeWin, getDocument: () => fakeDoc }
  )

  tracking.setTrackingAdaptersForTests([
    {
      name: 'ga4',
      isEnabled: () => true,
      track(event) {
        events.push(event)
        ga4Adapter.track(event)
      },
    },
  ])
  t.after(() => {
    tracking.resetGa4RuntimeForTests(fakeWin)
    tracking.resetTrackingDispatcherForTests()
    tracking.resetPaymentAnalyticsForTests()
  })
  return {
    events,
    gtagCalls,
    byName(name: string) {
      return gtagCalls.filter(([, eventName]) => eventName === name).map(([, , params]) => params)
    },
    setHref(nextHref: string) {
      const parsed = new URL(nextHref)
      fakeWin.location.href = nextHref
      fakeWin.location.origin = parsed.origin
      fakeWin.location.pathname = parsed.pathname
      fakeWin.location.search = parsed.search
    },
  }
}

function makeDraftApiStub() {
  return {
    restoreCheckoutDraft: async () => null,
    saveCheckoutDraft: async () => true,
    saveCheckoutDraftKeepalive: () => true,
    clearCheckoutDraft: () => {},
    clearCheckoutDraftsByKind: () => {},
    subscribeDraftGenChanged: () => () => {},
    getStoredDraftGenTag: () => null,
    verifyCheckoutDraftGeneration: async () => true,
  }
}

const uiStubs = {
  'next/link': { default: 'Link' },
  'lucide-react': new Proxy({}, { get: (_t, prop) => String(prop) }),
  '@/components/layout/PageContainer': { PageContainer: 'PageContainer' },
  '@/components/ui/Alert': { Alert: 'Alert' },
  '@/components/ui/Badge': { Badge: 'Badge' },
  '@/components/ui/Button': { Button: 'Button', ButtonLink: 'ButtonLink' },
  '@/components/ui/Card': { Card: 'Card' },
  '@/components/ui/MoneyText': { MoneyText: 'MoneyText' },
  '@/components/ComplianceAssurance': { ComplianceAssurance: 'ComplianceAssurance' },
  '@/components/checkout/SelfServeOrderConfirmedCard': {
    SelfServeOrderConfirmedCard: 'SelfServeOrderConfirmedCard',
  },
  '@/components/checkout/OceanEmbeddedPanel': {
    CardResources: 'CardResources',
    OceanEmbeddedPanel: 'OceanEmbeddedPanel',
  },
  './OceanEmbeddedPanel': {
    CardResources: 'CardResources',
    OceanEmbeddedPanel: 'OceanEmbeddedPanel',
  },
  './checkout/OceanEmbeddedPanel': {
    CardResources: 'CardResources',
    OceanEmbeddedPanel: 'OceanEmbeddedPanel',
  },
  './checkout/CheckoutLayout': { checkoutUI: { page: 'page', action: 'action' } },
  './CheckoutLayout': { checkoutUI: { page: 'page', action: 'action' } },
  './checkout/unified/card-checkout-helpers': cardCheckoutHelpers,
  './checkout/unified/CardOrderSummary': { CardOrderSummary: 'CardOrderSummary' },
  './checkout/unified/CardPaidReceiptView': { CardPaidReceiptView: 'CardPaidReceiptView' },
  './checkout/unified/CardStatusBanners': { CardStatusBanners: 'CardStatusBanners' },
  './checkout/unified/DepositOptionalBrief': { DepositOptionalBrief: 'DepositOptionalBrief' },
  './checkout/PaymentContactAddressForm': {
    revealCheckoutControl: () => {},
    PaymentAddressFields: 'PaymentAddressFields',
  },
  './PaymentContactAddressForm': {
    revealCheckoutControl: () => {},
    PaymentAddressFields: 'PaymentAddressFields',
  },
  './PaymentMethodSelector': {
    detectIosInAppBrowser: () => false,
  },
  '@/components/invoice/OrderPay.module.css': { default: {} },
  '@/components/invoice/InvoiceOrder': { InvoiceOrder: 'InvoiceOrder' },
  '@/components/invoice/InvoiceReceipt': {
    InvoiceAlreadyPaid: 'InvoiceAlreadyPaid',
    InvoiceOnHold: 'InvoiceOnHold',
    InvoiceReceipt: 'InvoiceReceipt',
  },
  '@/components/checkout/PaymentContactAddressForm': {
    revealCheckoutControl: () => {},
  },
  '@/components/PaymentMethodSelector': {
    detectIosInAppBrowser: () => false,
  },
}

describe('GA4 Payment Phase 1: Safety shell, pure normalizers, and Ga4Adapter whitelist', () => {
  it('normalizes every payment provider ID accurately and rejects unknown strings', () => {
    assert.equal(tracking.normalizePaymentType('pp_oceanpayment_oceanpayment'), 'card')
    assert.equal(tracking.normalizePaymentType('oceanpayment_card'), 'card')
    assert.equal(tracking.normalizePaymentType('ocean_card'), 'card')
    assert.equal(tracking.normalizePaymentType('card'), 'card')
    assert.equal(tracking.normalizePaymentType('pp_paypal_paypal'), 'paypal')
    assert.equal(tracking.normalizePaymentType('paypal_ppcp'), 'paypal')
    assert.equal(tracking.normalizePaymentType('paypal'), 'paypal')
    assert.equal(tracking.normalizePaymentType('pp_oceanpayment-applepay_oceanpayment'), 'apple_pay')
    assert.equal(tracking.normalizePaymentType('oceanpayment_applepay'), 'apple_pay')
    assert.equal(tracking.normalizePaymentType('ocean_applepay'), 'apple_pay')
    assert.equal(tracking.normalizePaymentType('applepay_hosted'), 'apple_pay')
    assert.equal(tracking.normalizePaymentType('pp_oceanpayment-klarna_oceanpayment'), 'klarna')
    assert.equal(tracking.normalizePaymentType('oceanpayment_klarna'), 'klarna')
    assert.equal(tracking.normalizePaymentType('klarna'), 'klarna')
    assert.equal(tracking.normalizePaymentType('pp_oceanpayment-afterpay_oceanpayment'), 'afterpay')
    assert.equal(tracking.normalizePaymentType('oceanpayment_afterpay'), 'afterpay')
    assert.equal(tracking.normalizePaymentType('afterpay'), 'afterpay')
    assert.equal(tracking.normalizePaymentType('raw_secret_provider'), undefined)
    assert.equal(tracking.normalizePaymentType(null), undefined)

    assert.equal(tracking.resolveAttemptBucket(0), '1')
    assert.equal(tracking.resolveAttemptBucket(1), '1')
    assert.equal(tracking.resolveAttemptBucket(2), '2')
    assert.equal(tracking.resolveAttemptBucket(3), '3_plus')
    assert.equal(tracking.resolveAttemptBucket(9), '3_plus')
  })

  it('silently swallows SecurityError from sessionStorage and throwing gtag, falling back to in-memory Map', (t) => {
    tracking.resetPaymentAnalyticsForTests()
    const prevWindow = (globalThis as Record<string, unknown>).window
    const securityError = Object.assign(new Error('Storage blocked'), { name: 'SecurityError' })
    const restrictedWin = {
      location: {
        href: 'https://www.365d4u.com/checkout',
        origin: 'https://www.365d4u.com',
        pathname: '/checkout',
        search: '',
      },
      get sessionStorage() {
        throw securityError
      },
      gtag() {
        throw new Error('gtag crashed')
      },
    }
    ;(globalThis as Record<string, unknown>).window = restrictedWin
    t.after(() => {
      ;(globalThis as Record<string, unknown>).window = prevWindow
      tracking.resetTrackingDispatcherForTests()
      tracking.resetPaymentAnalyticsForTests()
    })

    const captured: tracking.DispatchedWebEvent[] = []
    tracking.setTrackingAdaptersForTests([
      {
        name: 'ga4',
        isEnabled: () => true,
        track(ev) {
          captured.push(ev)
          restrictedWin.gtag()
        },
      },
    ])

    // Must never throw and must still increment attempt_bucket via memory Map fallback.
    assert.doesNotThrow(() => {
      tracking.safeTrackPaymentSubmit({
        orderSource: 'standard',
        provider: 'pp_oceanpayment_oceanpayment',
        amountCents: 19900,
        currency: 'USD',
        attemptScopeKey: 'cart:cart_priv_1',
      })
      tracking.safeTrackPaymentSubmit({
        orderSource: 'standard',
        provider: 'pp_oceanpayment_oceanpayment',
        amountCents: 19900,
        currency: 'USD',
        attemptScopeKey: 'cart:cart_priv_1',
      })
      tracking.safeTrackPaymentSubmit({
        orderSource: 'standard',
        provider: 'pp_oceanpayment_oceanpayment',
        amountCents: 19900,
        currency: 'USD',
        attemptScopeKey: 'cart:cart_priv_1',
      })
      tracking.safeTrackPaymentAttemptFailed({
        orderSource: 'standard',
        provider: 'pp_oceanpayment_oceanpayment',
        failureStage: 'client_validation',
        failureCode: 'invalid_email',
      })
      tracking.safeTrackPaymentMethodSelected({
        orderSource: 'standard',
        nextProvider: 'pp_paypal_paypal',
        previousProvider: 'pp_oceanpayment_oceanpayment',
      })
      tracking.safeTrackCustomDepositStart({
        placement: 'hero',
        authState: 'guest',
        productId: 'prod_1',
        depositCents: 5000,
      })
      tracking.safeTrackPaymentCardViewed({
        kind: 'custom',
        cardRef: 'PC-2026-009',
        cardNo: 'PC-2026-009',
        orderSource: 'custom_card',
        cardViewState: 'first_open',
      })
    })

    const submits = captured.filter((e) => e.event_name === 'add_payment_info')
    assert.deepEqual(
      submits.map((e) => e.properties.attempt_bucket),
      ['1', '2', '3_plus']
    )
  })

  it('Ga4Adapter strictly whitelists all 7 custom dimensions, drops free-text/PII/tokens, and preserves /pay/[redacted]', () => {
    // Reject free text on payment_attempt_failed
    const rejectedFailure = tracking.mapWebEventToGa4(
      {
        event_id: 'web_123456',
        event_name: 'payment_attempt_failed',
        event_time: new Date().toISOString(),
        source: 'web',
        items: [],
        attribution: {},
        metadata: { page_type: 'payment_card_custom' },
        properties: {
          order_source: 'custom_card',
          failure_stage: 'gateway_declined',
          failure_code: `Error: Card declined for ${TEST_EMAIL} token=${SECRET_TOKEN}`,
        },
      },
      { href: `https://www.365d4u.com/pay/${SECRET_TOKEN}?email=${TEST_EMAIL}`, origin: 'https://www.365d4u.com' }
    )
    assert.equal(rejectedFailure, null)

    // Valid payment_attempt_failed on /pay/[token] redacts URL/title/referrer and keeps only whitelisted enums
    const validFailure = tracking.mapWebEventToGa4(
      {
        event_id: 'web_123457',
        event_name: 'payment_attempt_failed',
        event_time: new Date().toISOString(),
        source: 'web',
        items: [],
        attribution: {},
        metadata: { page_type: 'payment_card_custom' },
        properties: {
          order_source: 'custom_deposit',
          payment_type: 'card',
          failure_stage: 'ocean_limit_blocked',
          failure_code: 'ocean_limit_1000',
          auth_state: 'guest',
          attempt_bucket: '2',
          raw_error_stack: `TypeError at ${SECRET_TOKEN}`,
          customer_email: TEST_EMAIL,
        },
        currency: 'USD',
        value_cents: 120000,
      },
      { href: `https://www.365d4u.com/pay/${SECRET_TOKEN}?token=${SECRET_TOKEN}`, origin: 'https://www.365d4u.com' }
    )
    assert.ok(validFailure)
    assert.equal(validFailure.name, 'payment_attempt_failed')
    assert.equal(validFailure.params.page_path, '/pay/[redacted]')
    assert.equal(validFailure.params.page_location, 'https://www.365d4u.com/pay/[redacted]')
    assert.equal(validFailure.params.page_title, 'Payment')
    assert.equal(validFailure.params.page_referrer, '')
    assert.equal(validFailure.params.order_source, 'custom_deposit')
    assert.equal(validFailure.params.payment_type, 'card')
    assert.equal(validFailure.params.failure_stage, 'ocean_limit_blocked')
    assert.equal(validFailure.params.failure_code, 'ocean_limit_1000')
    assert.equal(validFailure.params.auth_state, 'guest')
    assert.equal(validFailure.params.attempt_bucket, '2')
    assert.equal(validFailure.params.value, 1200)
    assert.equal('raw_error_stack' in validFailure.params, false)
    assert.equal('customer_email' in validFailure.params, false)
    const serialized = JSON.stringify(validFailure)
    assert.equal(serialized.includes(SECRET_TOKEN), false)
    assert.equal(serialized.includes(TEST_EMAIL), false)

    // payment_card_viewed preserves card_kind and whitelists order_source, card_view_state, auth_state
    const cardViewed = tracking.mapWebEventToGa4(
      {
        event_id: 'web_123458',
        event_name: 'payment_card_viewed',
        event_time: new Date().toISOString(),
        source: 'web',
        items: [],
        attribution: {},
        metadata: { page_type: 'payment_card_custom', payment_card_id: 'PC-2026-042' },
        properties: {
          card_kind: 'custom',
          order_source: 'flow_milestone',
          card_view_state: 'gateway_return',
          auth_state: 'invalid_free_text',
        },
        currency: 'USD',
        value_cents: 50000,
      },
      { href: `https://www.365d4u.com/pay/${SECRET_TOKEN}`, origin: 'https://www.365d4u.com' }
    )
    assert.ok(cardViewed)
    assert.equal(cardViewed.params.card_kind, 'custom')
    assert.equal(cardViewed.params.order_source, 'flow_milestone')
    assert.equal(cardViewed.params.card_view_state, 'gateway_return')
    assert.equal('auth_state' in cardViewed.params, false)
    assert.equal(cardViewed.params.page_path, '/pay/[redacted]')
  })

  it('Red Line 1: strictly isolates 3 new events & new properties from Meta, Outbox, GTM, Clarity, Pinterest, Google Ads, TikTok, and /preview/landing/*', async (t) => {
    tracking.resetPaymentAnalyticsForTests()
    const firstPartyBodies: string[] = []
    const fbqCalls: unknown[][] = []
    const metaFrames: unknown[] = []
    const gtmPushes: unknown[] = []
    const clarityCalls: unknown[][] = []
    const pinterestCalls: unknown[][] = []
    const googleAdsCalls: unknown[][] = []
    const tiktokCalls: unknown[][] = []
    const ga4Calls: Array<[string, Record<string, unknown>]> = []

    const prevWin = (globalThis as Record<string, unknown>).window
    const prevDoc = (globalThis as Record<string, unknown>).document

    let readyHandler: ((e: Partial<MessageEvent>) => void) | undefined
    const fakeFrame = {
      sandbox: { add() {} },
      isConnected: true,
      contentWindow: {
        postMessage(msg: unknown) {
          metaFrames.push(msg)
        },
      },
      src: '',
      referrerPolicy: '',
      onload: () => {},
    }
    const fakeWin = {
      location: {
        href: 'https://www.365d4u.com/checkout',
        origin: 'https://www.365d4u.com',
        pathname: '/checkout',
        search: '',
        hash: '',
      },
      dataLayer: [] as unknown[],
      gtag(...args: unknown[]) {
        if (args[0] === 'event') {
          ga4Calls.push([String(args[1]), (args[2] ?? {}) as Record<string, unknown>])
        }
      },
      fbq(...args: unknown[]) {
        fbqCalls.push(args)
      },
      clarity(...args: unknown[]) {
        clarityCalls.push(args)
      },
      pintrk(...args: unknown[]) {
        pinterestCalls.push(args)
      },
      ttq: {
        track(...args: unknown[]) {
          tiktokCalls.push(args)
        },
      },
      addEventListener(name: string, fn: (e: Partial<MessageEvent>) => void) {
        if (name === 'message') readyHandler = fn
      },
    }
    const fakeDoc = {
      title: 'Checkout',
      referrer: '',
      cookie: '',
      querySelector: () => null,
      createElement: (tag: string) =>
        tag === 'iframe' ? fakeFrame : { setAttribute() {} },
      head: { appendChild() {} },
      body: {
        appendChild() {
          readyHandler?.({
            origin: 'null',
            source: fakeFrame.contentWindow as unknown as Window,
            data: { type: 'd4u.meta-payment.ready' },
          })
        },
      },
    } as unknown as Document

    ;(globalThis as Record<string, unknown>).window = fakeWin
    ;(globalThis as Record<string, unknown>).document = fakeDoc
    tracking.setRuntimeTrackingConfig({
      version: 1,
      updated_at: null,
      environment: 'test',
      channels: {
        ga4: { enabled: true, measurement_id: 'G-ISOLATION1' },
        meta: { enabled: true, pixel_id: '123456789012345', advanced_matching_enabled: false },
        clarity: { enabled: true, project_id: 'clarityproj1' },
        pinterest: { enabled: true, tag_id: '2612345678901', enhanced_match_enabled: false },
        google_ads: { enabled: true, conversion_id: 'AW-123456789', enhanced_conversions_enabled: false, labels: {} },
        tiktok: { enabled: true, pixel_id: 'C1234567890ABCDEFG' },
        gtm_restricted: { enabled: true, container_id: 'GTM-TEST1234' },
      },
      site_verifications: [],
    })

    const gtmWin = {
      location: fakeWin.location,
      dataLayer: {
        push(entry: unknown) {
          gtmPushes.push(entry)
          return gtmPushes.length
        },
      } as unknown as unknown[],
    }
    const googleAdsWin = {
      location: fakeWin.location,
      dataLayer: [] as unknown[],
      gtag(...args: unknown[]) {
        if (args[0] === 'event') googleAdsCalls.push(args)
      },
    }

    tracking.setTrackingAdaptersForTests([
      tracking.createFirstPartyStoreAdapter({
        fetchImpl: async (_url, init) => {
          firstPartyBodies.push(String(init?.body ?? ''))
          return Response.json({ queued: true }, { status: 202 })
        },
      }),
      tracking.createGa4Adapter(
        { enabled: true, measurementId: 'G-ISOLATION1' },
        { getWindow: () => fakeWin, getDocument: () => fakeDoc }
      ),
      tracking.createMetaPixelAdapter(),
      tracking.createClarityAdapter(
        { enabled: true, projectId: 'clarityproj1' },
        { getWindow: () => fakeWin as never, getDocument: () => fakeDoc }
      ),
      tracking.createPinterestTagAdapter(
        { enabled: true, tagId: '2612345678901' },
        { getWindow: () => fakeWin as never, getDocument: () => fakeDoc }
      ),
      tracking.createGoogleAdsTagAdapter(
        { enabled: true, conversionId: 'AW-123456789' },
        { getWindow: () => googleAdsWin as never, getDocument: () => fakeDoc }
      ),
      tracking.createTikTokPixelAdapter(
        { enabled: true, pixelId: 'C1234567890ABCDEFG' },
        { getWindow: () => fakeWin as never, getDocument: () => fakeDoc }
      ),
      tracking.createGtmRestrictedAdapter(
        { enabled: true, containerId: 'GTM-TEST1234' },
        { getWindow: () => gtmWin, getDocument: () => fakeDoc }
      ),
    ])

    t.after(() => {
      tracking.resetGa4RuntimeForTests(fakeWin)
      tracking.resetMetaPixelStateForTests()
      tracking.resetRuntimeTrackingConfigForTests()
      tracking.resetTrackingDispatcherForTests()
      tracking.resetPaymentAnalyticsForTests()
      ;(globalThis as Record<string, unknown>).window = prevWin
      ;(globalThis as Record<string, unknown>).document = prevDoc
    })

    // 1. Fire all 3 GA4-only events -> ONLY GA4 receives them; 0 Outbox / Meta / GTM / Clarity / Ads
    tracking.safeTrackCustomDepositStart({
      placement: 'hero',
      authState: 'guest',
      productId: 'prod_custom_1',
      title: 'Custom Pendant',
      depositCents: 10000,
      currency: 'USD',
    })
    tracking.safeTrackPaymentMethodSelected({
      orderSource: 'standard',
      nextProvider: 'pp_paypal_paypal',
      previousProvider: 'pp_oceanpayment_oceanpayment',
    })
    tracking.safeTrackPaymentAttemptFailed({
      orderSource: 'standard',
      provider: 'pp_oceanpayment_oceanpayment',
      failureStage: 'client_validation',
      failureCode: 'invalid_email',
      amountCents: 45000,
      currency: 'USD',
    })

    await tick()
    assert.equal(firstPartyBodies.length, 0, 'GA4-only events must produce 0 Outbox HTTP calls')
    assert.equal(fbqCalls.length, 0, 'GA4-only events must produce 0 Meta Pixel calls')
    assert.equal(metaFrames.length, 0, 'GA4-only events must produce 0 /tracking/meta-payment calls')
    assert.equal(gtmPushes.length, 0, 'GA4-only events must produce 0 GTM pushes')
    assert.equal(clarityCalls.length, 0, 'GA4-only events must produce 0 Clarity calls')
    assert.equal(pinterestCalls.length, 0, 'GA4-only events must produce 0 Pinterest calls')
    assert.equal(googleAdsCalls.length, 0, 'GA4-only events must produce 0 Google Ads calls')
    assert.equal(tiktokCalls.length, 0, 'GA4-only events must produce 0 TikTok calls')
    assert.deepEqual(
      ga4Calls.map(([name]) => name),
      ['custom_deposit_start', 'payment_method_selected', 'payment_attempt_failed']
    )

    // 2. Existing add_payment_info & payment_card_viewed pass GA4 dimensions ONLY in properties,
    //    never leaking into FirstPartyStoreAdapter metadata/wire body or Meta AddPaymentInfo payload
    fakeWin.location.pathname = `/pay/${SECRET_TOKEN}`
    fakeWin.location.href = `https://www.365d4u.com/pay/${SECRET_TOKEN}`
    tracking.safeTrackPaymentCardViewed({
      kind: 'custom',
      cardRef: 'PC-2026-777',
      cardNo: 'PC-2026-777',
      amountCents: 10000,
      currency: 'USD',
      orderSource: 'custom_deposit',
      cardViewState: 'first_open',
      authState: 'member',
    })
    tracking.safeTrackPaymentSubmit({
      kind: 'custom',
      orderSource: 'custom_deposit',
      provider: 'ocean_card',
      amountCents: 10000,
      currency: 'USD',
      attemptScopeKey: 'card:PC-2026-777',
      authState: 'member',
    })
    await tick()

    assert.equal(firstPartyBodies.length, 2)
    for (const body of firstPartyBodies) {
      for (const ga4OnlyField of [
        'order_source',
        'payment_type',
        'attempt_bucket',
        'card_view_state',
        'auth_state',
        'failure_stage',
        'failure_code',
        'previous_payment_type',
      ]) {
        assert.equal(body.includes(ga4OnlyField), false, `Outbox leaked ${ga4OnlyField}: ${body}`)
      }
    }
    assert.equal(metaFrames.length, 1)
    assert.deepEqual(
      (metaFrames[0] as { params: Record<string, unknown> }).params,
      { currency: 'USD', value: 100 }
    )

    // 3. /preview/landing/* hard interception blocks ALL 5 safeTrack* helpers with 0 GA4 calls
    const countBeforePreview = ga4Calls.length
    fakeWin.location.pathname = '/preview/landing/drf_123'
    fakeWin.location.href = 'https://www.365d4u.com/preview/landing/drf_123'
    assert.equal(
      tracking.safeTrackCustomDepositStart({
        placement: 'hero',
        authState: 'guest',
        productId: 'prod_1',
        depositCents: 5000,
      }),
      null
    )
    assert.equal(
      tracking.safeTrackPaymentMethodSelected({
        orderSource: 'standard',
        nextProvider: 'pp_paypal_paypal',
        previousProvider: 'pp_oceanpayment_oceanpayment',
      }),
      null
    )
    assert.equal(
      tracking.safeTrackPaymentAttemptFailed({
        orderSource: 'standard',
        failureStage: 'client_validation',
        failureCode: 'invalid_email',
      }),
      null
    )
    assert.equal(
      tracking.safeTrackPaymentSubmit({
        orderSource: 'standard',
        provider: 'pp_paypal_paypal',
        amountCents: 5000,
        currency: 'USD',
      }),
      null
    )
    assert.equal(
      tracking.safeTrackPaymentCardViewed({
        kind: 'custom',
        cardRef: 'PC-2026-999',
        orderSource: 'custom_card',
        cardViewState: 'first_open',
      }),
      null
    )
    assert.equal(ga4Calls.length, countBeforePreview, '/preview/landing/* must emit 0 GA4 events')
  })
})

describe('GA4 Payment Phase 1: Component instrumentation across all 4 payment flows', () => {
  it('CheckoutPageClient: embedded card retry emits add_payment_info with incrementing attempt_bucket (1 -> 2 -> 3_plus), user switch emits payment_method_selected (default preselect does not), and Express PayPal + validation/ocean failures emit accurate enums', async (t) => {
    const ga4 = observeGa4(t, 'https://www.365d4u.com/checkout')
    const initialCart = makeStandardCart('cart_retry_01', 450)
    const providerRender = component(t, 'cart/CartProvider', {
      'next/navigation': { usePathname: () => '/checkout' },
      '@/lib/cart-api': { ...cartApi, fetchCart: async () => ({ cart: initialCart }) },
      '@/lib/tracking': tracking,
    })
    const ctx = (): CartContextValue => providerRender().props.value
    ctx()
    await tick()

    let inlineSubmitCalls = 0
    const createdAttempt: cartApi.PublicCheckoutAttemptView = {
      attempt_ref: 'att_card_retry_1',
      cart_id: initialCart.id,
      cart_revision: initialCart.cart_revision,
      provider_id: 'pp_oceanpayment_oceanpayment',
      state: 'awaiting_provider',
      amount: initialCart.total,
      currency_code: initialCart.currency_code,
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      safe_to_retry: false,
      action: {
        kind: 'ocean_embedded',
        method: 'Credit Card',
        sandbox: true,
        fields: { order_number: 'ORD1' },
      },
    }

    const render = component(t, 'checkout/CheckoutPageClient', {
      ...uiStubs,
      '@/components/cart/CartProvider': { useCart: ctx },
      'next/navigation': {
        useRouter: () => ({ replace() {}, push() {} }),
        useSearchParams: () => new URLSearchParams(),
      },
      '@/lib/tracking': { ...tracking, syncAttributionToBackend: async () => {} },
      '@/lib/checkout-draft': makeDraftApiStub(),
      '@/lib/checkout-return': checkoutReturn,
      '@/lib/countries': { COUNTRY_OPTIONS: [{ code: 'US', name: 'United States' }] },
      '@/lib/attribution': { readBrowserAttribution: () => null },
      '@/lib/account-api': {
        fetchAccountSession: async () => ({ authenticated: false, customer: null }),
        fetchAccountAddresses: async () => {
          throw new storeApi.StoreApiError(401, 'UNAUTHORIZED', 'Guest')
        },
        createAccountAddress: async () => ({ address: {} }),
      },
      '@/lib/cart-api': {
        ...cartApi,
        fetchCheckoutStatus: async () => createdAttempt,
        fetchCheckoutPaymentMethods: async () => ({
          ocean_sandbox: true,
          applepay_enabled: true,
          applepay_hosted: false,
          methods: [
            { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
            { id: 'pp_oceanpayment_oceanpayment', label: 'Card', enabled: true },
            { id: 'pp_oceanpayment-applepay_oceanpayment', label: 'Apple Pay', enabled: true },
          ],
        }),
        saveCheckoutAddress: async () => ({
          cart: initialCart,
          shipping_options: [freeShippingOption],
        }),
        prepareCheckoutPayment: async () => ({}),
        createCheckoutPayment: async () => createdAttempt,
        cancelCheckoutPayment: async () => ({ ...createdAttempt, state: 'cancelled', safe_to_retry: true }),
      },
    })

    browser(t)
    render()
    await tick()
    render()
    await tick()
    render()

    // Default preselection must NOT fire payment_method_selected
    assert.equal(ga4.byName('payment_method_selected').length, 0)

    // User clicks Card -> payment_method_selected (paypal -> card)
    const cardRadio = find(
      render(),
      (n) => n.props['data-testid'] === 'payment-method-pp_oceanpayment_oceanpayment'
    )
    assert.ok(cardRadio, 'Expected Card payment radio button')
    cardRadio.props.onClick()
    render()
    // Clicking already-selected Card again must NOT fire
    find(
      render(),
      (n) => n.props['data-testid'] === 'payment-method-pp_oceanpayment_oceanpayment'
    ).props.onClick()
    render()
    assert.deepEqual(
      ga4.byName('payment_method_selected').map((p) => ({
        order_source: p.order_source,
        payment_type: p.payment_type,
        previous_payment_type: p.previous_payment_type,
      })),
      [{ order_source: 'standard', payment_type: 'card', previous_payment_type: 'paypal' }]
    )

    // Register inline card control so Card submission can proceed
    const oceanPanel = find(render(), (n) => n.type === 'OceanEmbeddedPanel')
    assert.ok(oceanPanel, 'Expected OceanEmbeddedPanel for Card')
    oceanPanel.props.onInlineCardChange({
      submit: () => {
        inlineSubmitCalls += 1
        return true
      },
    })
    render()

    // 1st submit (main path) -> creates activeAttempt & emits add_payment_info with attempt_bucket = '1'
    await find(render(), (n) => n.props.id === 'checkout-form').props.onSubmit({ preventDefault() {} })
    render()
    assert.equal(inlineSubmitCalls, 1)

    // 2nd submit while activeAttempt is still set -> exercises activeAttempt retry branch & increments attempt_bucket = '2'!
    await find(render(), (n) => n.props.id === 'checkout-form').props.onSubmit({ preventDefault() {} })
    render()

    // Embedded card callback with incomplete card -> client_validation / incomplete_card (clears activeAttempt since sentCardRef was set)
    find(render(), (n) => n.type === 'OceanEmbeddedPanel').props.onDeclinedOrError(
      'Card number is incomplete'
    )
    render()

    // 3rd submit -> attempt_bucket = '3_plus'
    await find(render(), (n) => n.props.id === 'checkout-form').props.onSubmit({ preventDefault() {} })
    render()

    const addPayInfos = ga4.byName('add_payment_info')
    assert.equal(addPayInfos.length, 3)
    assert.deepEqual(
      addPayInfos.map((p) => ({
        order_source: p.order_source,
        payment_type: p.payment_type,
        attempt_bucket: p.attempt_bucket,
      })),
      [
        { order_source: 'standard', payment_type: 'card', attempt_bucket: '1' },
        { order_source: 'standard', payment_type: 'card', attempt_bucket: '2' },
        { order_source: 'standard', payment_type: 'card', attempt_bucket: '3_plus' },
      ]
    )

    const failures = ga4.byName('payment_attempt_failed')
    assert.ok(
      failures.some(
        (p) =>
          p.order_source === 'standard' &&
          p.payment_type === 'card' &&
          p.failure_stage === 'client_validation' &&
          p.failure_code === 'incomplete_card'
      )
    )

    // Switching back from card -> paypal emits payment_method_selected
    find(render(), (n) => n.type === 'OceanEmbeddedPanel').props.onDeclinedOrError(
      'Declined',
      { clearAttempt: true }
    )
    render()
    find(
      render(),
      (n) => n.props['data-testid'] === 'payment-method-pp_paypal_paypal'
    ).props.onClick()
    await tick()
    render()
    const switches = ga4.byName('payment_method_selected')
    assert.equal(switches.length, 2)
    assert.equal(switches[1].payment_type, 'paypal')
    assert.equal(switches[1].previous_payment_type, 'card')
  })

  it('Custom PDP Hero & How-to-Start deposit CTAs emit custom_deposit_start with exact placement and guest/member auth_state', async (t) => {
    const ga4 = observeGa4(t, 'https://www.365d4u.com/product/custom-cuban-pendant')
    let sessionStatus: 'authenticated' | 'unauthenticated' = 'unauthenticated'
    const product = {
      id: 'prod_custom_pendant',
      handle: 'custom-cuban-pendant',
      title: 'Custom Cuban Pendant',
      subtitle: 'Custom VVS Pendant',
      currencyCode: 'usd',
      isCustomQuote: true,
      favoritesCount: 12,
      media: [{ id: 'm1', type: 'image', url: 'https://cdn.example/p.jpg', posterUrl: null, alt: 'Pendant' }],
      categories: [{ id: 'cat_1', handle: 'pendant', name: 'Pendant' }],
      tags: [],
      shortDescriptionBlocks: [],
      descriptionBlocks: [],
      customPricing: {
        pricing_mode: 'custom_quote',
        currency_code: 'usd',
        deposit_cents: 10000,
        estimated_total_min_cents: 120000,
        estimated_total_max_cents: 180000,
        estimated_price_note: null,
        self_serve_deposit_enabled: true,
      },
    }

    const source = readFileSync(
      new URL('../src/components/pdp/CustomProductDetailClient.tsx', import.meta.url),
      'utf8'
    )
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
        jsxFactory: 'element',
        jsxFragmentFactory: 'fragment',
      },
    })
    let hookIndex = 0
    const slots: Array<{ deps?: unknown[]; value?: unknown; cleanup?: (() => void) | void }> = []
    const effects: Array<() => void> = []
    const memo = <T,>(create: () => T, deps: unknown[]): T => {
      const i = hookIndex++
      if (!slots[i] || deps.some((v, j) => slots[i].deps?.[j] !== v)) {
        slots[i] = { deps, value: create() }
      }
      return slots[i].value as T
    }
    const hooks = {
      useId: () => memo(() => 'pdp-id-' + hookIndex, []),
      useState<T>(initial: T | (() => T)) {
        const i = hookIndex++
        if (!slots[i]) slots[i] = { value: typeof initial === 'function' ? (initial as () => T)() : initial }
        return [
          slots[i].value as T,
          (next: T | ((prev: T) => T)) => {
            slots[i].value = typeof next === 'function' ? (next as (prev: T) => T)(slots[i].value as T) : next
          },
        ]
      },
      useRef: <T,>(current: T) => memo(() => ({ current }), []),
      useMemo: memo,
      useCallback: <T,>(fn: T, deps: unknown[]) => memo(() => fn, deps),
      useEffect(run: () => void | (() => void), deps: unknown[]) {
        const i = hookIndex
        const old = slots[i]
        memo(() => {
          effects.push(() => {
            if (typeof old?.cleanup === 'function') old.cleanup()
            slots[i].cleanup = run()
          })
          return true
        }, deps)
      },
    }
    const cleanups: Array<() => void> = []
    t.after(() => {
      for (const fn of cleanups) fn()
    })
    const pdpImports: Record<string, unknown> = {
      ...uiStubs,
      react: hooks,
      '@/lib/format': {
        formatFavoritesAriaLabel: () => 'Save',
        formatFavoritesCount: (n: number) => String(n),
        normalizeFavoritesCount: (n: number) => n,
      },
      '@/lib/store-api': storeApi,
      'next/navigation': { useRouter: () => ({ push() {}, replace() {}, refresh() {} }) },
      '@/components/cart/CartProvider': { useCart: () => ({ drawerOpen: false }) },
      '@/components/pdp/CustomDepositActionContext': {
        CustomDepositActionProvider: 'CustomDepositActionProvider',
      },
      '@/components/storefront/DeferredVideo': { DeferredVideo: 'DeferredVideo' },
      '@/components/pdp/ProductGalleryLightbox': { ProductGalleryLightbox: 'ProductGalleryLightbox' },
      '@/components/pdp/ProductStickyActionBar': { ProductStickyActionBar: 'ProductStickyActionBar' },
      '@/components/storefront/ContactChannelMenuPanel': { ContactChannelMenuPanel: 'ContactChannelMenuPanel' },
      '@/components/storefront/SafeMediaImage': { SafeMediaImage: 'SafeMediaImage' },
      '@/components/storefront/StructuredBlocksView': { StructuredBlocksView: 'StructuredBlocksView' },
      '@/lib/custom-product-pricing': customProductPricing,
      '@/lib/custom-taxonomy-map': customTaxonomyMap,
      '@/lib/deposit-checkout-policy': depositCheckoutPolicy,
      '@/lib/floating-contact-bus': floatingContactBus,
      '@/lib/pdp-option-swatches': pdpOptionSwatches,
      '@/lib/pdp-sticky-bar': pdpStickyBar,
      '@/lib/pdp-zoom-math': pdpZoomMath,
      '@/lib/media-url': { PLACEHOLDER_JEWELRY_IMAGE: '/placeholder.jpg' },
      '@/lib/account-api': {
        beginInFlightWishlistMutation: () => {},
        clearPendingWishlistIntent: () => {},
        describeAccountError: () => '',
        endInFlightWishlistMutation: () => {},
        ensureFavoritesHydrated: async () => {},
        executePdpWishlistClick: async () => ({ action: 'save', saved: true, favoritesCount: 13 }),
        getWishlistSessionEpoch: () => 1,
        invalidateWishlistSessionState: () => {},
        isWishlistSessionEpochCurrent: () => true,
        peekPendingWishlistIntent: () => null,
        readWishlistProductState: () => ({ inFlight: null, confirmed: null, hydratedSaved: false, hydratedCount: null }),
        replayPendingWishlistSave: async () => ({ replayed: false }),
        resolvePdpWishlistClickAction: () => ({ action: 'save' }),
        savePendingWishlistIntent: () => {},
        subscribeWishlistProductState: () => () => {},
        writeConfirmedWishlistState: () => true,
      },
      '@/lib/feedback-auth-session': {
        invalidateFeedbackSessionCache: () => {},
        probeFeedbackSession: async () => ({ status: sessionStatus }),
        readFeedbackSessionSnapshot: () => ({ status: sessionStatus }),
        subscribeSessionChangesWithCache: () => () => {},
      },
      '@/lib/self-serve-deposit': {
        classifySelfServeDepositError: () => ({ kind: 'retryable', message: 'err', preserveIdempotencyKey: true }),
        createSelfServeDepositCheckout: async () => ({
          card_token: SECRET_TOKEN,
          pay_path: `/pay/${SECRET_TOKEN}`,
        }),
        generateSelfServeIdempotencyKey: () => 'idem_pdp_1',
        validateSelfServeDepositResponse: (r: { card_token: string; pay_path: string }) => ({
          ok: true,
          data: r,
          payPath: r.pay_path,
        }),
      },
      '@/lib/tracking': {
        ...tracking,
        navigateRespectingPrivacyBoundary: () => {},
      },
    }
    browser(t)
    Object.assign(globalThis.window, {
      innerWidth: 1280,
      innerHeight: 800,
      requestAnimationFrame: (fn: () => void) => {
        fn()
        return 1
      },
      cancelAnimationFrame: () => {},
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: () => 1,
      clearInterval: () => {},
      matchMedia: () => ({ matches: false }),
      scrollTo: () => {},
      history: { state: null, replaceState: () => {} },
    })

    const pdpExports: Record<string, (props: unknown) => unknown> = {}
    const pdpDoc = Object.assign(new EventTarget(), {
      querySelector: () => null,
      getElementById: () => null,
      visibilityState: 'visible',
    })
    new Function('require', 'exports', 'element', 'fragment', 'document', outputText)(
      (key: string) => pdpImports[key] ?? {},
      pdpExports,
      (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({
        type,
        props: props ?? {},
        children,
      }),
      'fragment',
      pdpDoc
    )
    const renderDetail = (props: object) => {
      hookIndex = 0
      const tree = pdpExports.CustomProductDetailClient(props)
      for (const run of effects.splice(0)) run()
      return tree
    }
    const mountFreshDetail = () => {
      const freshSlots: Array<{ deps?: unknown[]; value?: unknown; cleanup?: (() => void) | void }> = []
      const freshEffects: Array<() => void> = []
      let freshIdx = 0
      const freshMemo = <T,>(create: () => T, deps: unknown[]): T => {
        const i = freshIdx++
        if (!freshSlots[i] || deps.some((v, j) => freshSlots[i].deps?.[j] !== v)) {
          freshSlots[i] = { deps, value: create() }
        }
        return freshSlots[i].value as T
      }
      const freshHooks = {
        useId: () => freshMemo(() => 'pdp-m-' + freshIdx, []),
        useState<T>(initial: T | (() => T)) {
          const i = freshIdx++
          if (!freshSlots[i]) freshSlots[i] = { value: typeof initial === 'function' ? (initial as () => T)() : initial }
          return [
            freshSlots[i].value as T,
            (next: T | ((prev: T) => T)) => {
              freshSlots[i].value = typeof next === 'function' ? (next as (prev: T) => T)(freshSlots[i].value as T) : next
            },
          ]
        },
        useRef: <T,>(current: T) => freshMemo(() => ({ current }), []),
        useMemo: freshMemo,
        useCallback: <T,>(fn: T, deps: unknown[]) => freshMemo(() => fn, deps),
        useEffect(run: () => void | (() => void), deps: unknown[]) {
          const i = freshIdx
          const old = freshSlots[i]
          freshMemo(() => {
            freshEffects.push(() => {
              if (typeof old?.cleanup === 'function') old.cleanup()
              freshSlots[i].cleanup = run()
            })
            return true
          }, deps)
        },
      }
      cleanups.push(() => {
        for (const s of freshSlots) if (typeof s?.cleanup === 'function') s.cleanup()
      })
      const freshExports: Record<string, (props: unknown) => unknown> = {}
      new Function('require', 'exports', 'element', 'fragment', 'document', outputText)(
        (key: string) => (key === 'react' ? freshHooks : pdpImports[key] ?? {}),
        freshExports,
        (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({
          type,
          props: props ?? {},
          children,
        }),
        'fragment',
        pdpDoc
      )
      return (props: object) => {
        freshIdx = 0
        const tree = freshExports.CustomProductDetailClient(props)
        for (const run of freshEffects.splice(0)) run()
        return tree
      }
    }

    cleanups.push(() => {
      for (const s of slots) if (typeof s?.cleanup === 'function') s.cleanup()
    })
    const tree = renderDetail({ product })
    const heroBtn = find(tree, (n) => n.props['data-testid'] === 'pdp-self-serve-deposit-cta')
    heroBtn.props.onClick({ currentTarget: null })
    await tick()

    // Now test How-to-Start CTA as member in a fresh mount via context value
    sessionStatus = 'authenticated'
    const renderMemberDetail = mountFreshDetail()
    const depositCtxProvider = find(renderMemberDetail({ product }), (n) => n.props?.value?.onStartDeposit)
    depositCtxProvider.props.value.onStartDeposit(null, 'how_to_start')
    await tick()

    // Clean up component listeners while fake window is still active
    for (const fn of cleanups.splice(0)) fn()

    const depositStarts = ga4.byName('custom_deposit_start')
    assert.equal(depositStarts.length, 2)
    assert.equal(depositStarts[0].order_source, 'custom_deposit')
    assert.equal(depositStarts[0].placement, 'hero')
    assert.equal(depositStarts[0].auth_state, 'guest')
    assert.equal(depositStarts[0].pricing_mode, 'custom_quote')
    assert.equal(depositStarts[0].currency, 'USD')
    assert.equal(depositStarts[0].value, 100)
    assert.deepEqual(depositStarts[0].items, [
      { item_id: 'prod_custom_pendant', item_name: 'Custom Cuban Pendant', quantity: 1, price: 100 },
    ])

    assert.equal(depositStarts[1].order_source, 'custom_deposit')
    assert.equal(depositStarts[1].placement, 'how_to_start')
    assert.equal(depositStarts[1].auth_state, 'member')
  })

  it('CardCheckoutClient: guest deposit preview fires payment_card_viewed once (no dup after card creation), member deposit card identifies custom_deposit+member, card compositions map all 5 order_sources, and fallback does NOT fire payment_method_selected', async (t) => {
    const ga4 = observeGa4(t, 'https://www.365d4u.com/pay/deposit/custom-ring')

    const depositProduct = {
      id: 'prod_dep_1',
      handle: 'custom-ring',
      title: 'Custom Diamond Ring',
      thumbnail: null,
      depositCents: 10000,
      estimatedTotalMinCents: 150000,
      estimatedTotalMaxCents: 200000,
      currencyCode: 'usd',
      paymentPolicy: {
        ocean_sandbox: true,
        ocean_limit_cents: 100000,
        applepay_hosted: false,
        methods: {
          paypal_ppcp: { enabled: true },
          ocean_card: { enabled: true },
          ocean_applepay: { enabled: false },
          klarna: { enabled: false },
          afterpay: { enabled: false },
        },
      },
    }

    const issuedCard: storeApi.PublicPaymentCard = {
      card_no: 'PC-2026-501',
      status: 'open',
      effective_status: 'open',
      requires_matching_email: true,
      masked_customer_email: 'v***@example.test',
      currency_code: 'usd',
      total_amount_cents: 10000,
      suggested_total_cents: 10000,
      expires_at: null,
      ocean_over_limit: false,
      ocean_exempt: false,
      payment_policy: depositProduct.paymentPolicy as never,
      receipt: null,
      items: [
        {
          item_type: 'custom_order',
          custom_order_id: 'co_dep_1',
          custom_order_no: 'D4U-501',
          item_kind: 'new_draft_deposit',
          target_type: 'custom_draft',
          amount_cents: 10000,
          suggested_amount_cents: 10000,
          allow_customer_deselect: false,
        },
      ],
    }

    const renderGuestDeposit = component(t, 'CardCheckoutClient', {
      ...uiStubs,
      '@/lib/tracking': tracking,
      '@/lib/checkout-draft': makeDraftApiStub(),
      '@/lib/account-api': {
        fetchAccountSession: async () => ({ authenticated: false, customer: null }),
      },
      '@/lib/self-serve-deposit': {
        areSelfServeAttemptSnapshotsEqual: () => false,
        classifySelfServeDepositError: () => ({ kind: 'retryable', message: 'err', preserveIdempotencyKey: true }),
        createSelfServeDepositCheckout: async () => ({
          card_token: SECRET_TOKEN,
          pay_path: `/pay/${SECRET_TOKEN}`,
        }),
        EMPTY_SELF_SERVE_BRIEF: { metal_preference: '', size_note: '', preferred_contact: '', notes: '' },
        generateSelfServeIdempotencyKey: () => 'idem_dep_1',
        validateSelfServeDepositBrief: () => ({ valid: true, errors: {}, sanitized: {} }),
        validateSelfServeDepositResponse: (r: { card_token: string; pay_path: string }) => ({
          ok: true,
          data: r,
          payPath: r.pay_path,
        }),
      },
      '@/lib/store-api': {
        ...storeApi,
        fetchPaymentCard: async () => issuedCard,
        createCardPaymentIntent: async () => {
          throw new storeApi.StoreApiError(422, 'OCEAN_LIMIT_EXCEEDED', 'Over limit')
        },
      },
    })

    const memberCard = {
      ...issuedCard,
      id: 'cc_ss_member_1',
      card_no: 'PC-2026-502',
      requires_matching_email: false,
    }
    const renderMemberCard = component(t, 'CardCheckoutClient', {
      ...uiStubs,
      '@/lib/tracking': tracking,
      '@/lib/checkout-draft': makeDraftApiStub(),
      '@/lib/account-api': { fetchAccountSession: async () => ({ authenticated: true, customer: { email: TEST_EMAIL } }) },
      '@/lib/store-api': {
        ...storeApi,
        fetchPaymentCard: async () => memberCard,
      },
    })

    browser(t)
    Object.assign(globalThis.window, {
      setInterval: () => 1,
      clearInterval: () => {},
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      history: { state: null, replaceState: () => {} },
      location: { pathname: '/pay/deposit/custom-ring', search: '', assign: () => {}, replace: () => {} },
    })
    const prevDoc = (globalThis as Record<string, unknown>).document
    ;(globalThis as Record<string, unknown>).document = Object.assign(new EventTarget(), {
      querySelector: () => null,
      getElementById: () => null,
      visibilityState: 'visible',
    })
    t.after(() => {
      ;(globalThis as Record<string, unknown>).document = prevDoc
    })
    renderGuestDeposit({ depositProduct })
    await tick()
    renderGuestDeposit({ depositProduct })

    // Guest preview immediately emits payment_card_viewed even though card_no === ''
    const viewsAfterPreview = ga4.byName('payment_card_viewed')
    assert.equal(viewsAfterPreview.length, 1)
    assert.equal(viewsAfterPreview[0].order_source, 'custom_deposit')
    assert.equal(viewsAfterPreview[0].card_kind, 'custom')
    assert.equal(viewsAfterPreview[0].card_view_state, 'first_open')
    assert.equal(viewsAfterPreview[0].auth_state, 'guest')

    // Submitting with blank email emits client_validation / invalid_email
    await find(renderGuestDeposit({ depositProduct }), (n) => n.props['data-testid'] === 'card-checkout-form')
      .props.onSubmit({ preventDefault() {} })
    renderGuestDeposit({ depositProduct })
    assert.ok(
      ga4.byName('payment_attempt_failed').some(
        (p) =>
          p.order_source === 'custom_deposit' &&
          p.failure_stage === 'client_validation' &&
          p.failure_code === 'invalid_email'
      )
    )

    // Fill contact details (re-rendering after each field update), switch to ocean_card, and submit
    const addrFieldsInitial = find(
      renderGuestDeposit({ depositProduct }),
      (n) => n.type === 'PaymentAddressFields'
    )
    assert.ok(addrFieldsInitial, 'Expected PaymentAddressFields')
    addrFieldsInitial.props.onEmail(TEST_EMAIL)
    renderGuestDeposit({ depositProduct })
    for (const k of [
      'country_code',
      'first_name',
      'last_name',
      'address_1',
      'city',
      'province',
      'postal_code',
      'phone',
    ] as const) {
      const addrFields = find(
        renderGuestDeposit({ depositProduct }),
        (n) => n.type === 'PaymentAddressFields'
      )
      addrFields.props.onChange(k, validAddress[k])
      renderGuestDeposit({ depositProduct })
    }

    const cardMethodRadio = find(
      renderGuestDeposit({ depositProduct }),
      (n) => n.props['data-testid'] === 'card-payment-method-ocean_card'
    )
    assert.ok(cardMethodRadio, 'Expected card-payment-method-ocean_card radio')
    cardMethodRadio.props.onClick()
    renderGuestDeposit({ depositProduct })
    assert.equal(ga4.byName('payment_method_selected').length, 1)
    assert.equal(ga4.byName('payment_method_selected')[0].order_source, 'custom_deposit')
    assert.equal(ga4.byName('payment_method_selected')[0].payment_type, 'card')
    assert.equal(ga4.byName('payment_method_selected')[0].previous_payment_type, 'paypal')

    // Register inline card control if embedded card panel mounted
    const cardOceanPanel = find(
      renderGuestDeposit({ depositProduct }),
      (n) => n.type === 'OceanEmbeddedPanel'
    )
    if (cardOceanPanel?.props?.onInlineCardChange) {
      cardOceanPanel.props.onInlineCardChange({ submit: () => true })
      renderGuestDeposit({ depositProduct })
    }

    // Submit creates the card and hits 422 OCEAN_LIMIT_EXCEEDED -> auto-fallbacks to paypal_ppcp
    await find(renderGuestDeposit({ depositProduct }), (n) => n.props['data-testid'] === 'card-checkout-form')
      .props.onSubmit({ preventDefault() {} })
    await tick()
    renderGuestDeposit({ depositProduct })

    // Still ONLY 1 payment_card_viewed (deduped via deposit:<productId>, no duplicate after card creation!)
    assert.equal(ga4.byName('payment_card_viewed').length, 1)
    // Auto-fallback to PayPal on OCEAN_LIMIT_EXCEEDED must NOT emit a 2nd payment_method_selected
    assert.equal(ga4.byName('payment_method_selected').length, 1)
    // add_payment_info carries custom_deposit + guest + card + attempt_bucket '1'
    const depositSubmits = ga4.byName('add_payment_info')
    assert.equal(depositSubmits.length, 1)
    assert.equal(depositSubmits[0].order_source, 'custom_deposit')
    assert.equal(depositSubmits[0].auth_state, 'guest')
    assert.equal(depositSubmits[0].payment_type, 'card')
    assert.equal(depositSubmits[0].attempt_bucket, '1')
    // 422 session init error emits session_init / session_error without a 2nd payment_method_selected
    assert.ok(
      ga4.byName('payment_attempt_failed').some(
        (p) =>
          p.order_source === 'custom_deposit' &&
          p.failure_stage === 'session_init' &&
          p.failure_code === 'session_error'
      )
    )

    // Verify all 5 card order sources via resolveCardOrderSource & member deposit card mount
    assert.equal(tracking.resolveCardOrderSource({ cardId: 'cc_ss_99' }), 'custom_deposit')
    assert.equal(tracking.resolveCardOrderSource({ isShippingOnly: true }), 'shipping_fee_bill')
    assert.equal(tracking.resolveCardOrderSource({ hasFlowMilestone: true }), 'flow_milestone')
    assert.equal(tracking.resolveCardOrderSource({ isMixed: true }), 'custom_mixed')
    assert.equal(tracking.resolveCardOrderSource({}), 'custom_card')

    // Member enters /pay/<cc_ss_token> -> order_source='custom_deposit' + auth_state='member'
    ga4.setHref(`https://www.365d4u.com/pay/${SECRET_TOKEN}`)
    renderMemberCard({ token: SECRET_TOKEN })
    await tick()
    renderMemberCard({ token: SECRET_TOKEN })
    const memberView = ga4.byName('payment_card_viewed').at(-1)!
    assert.equal(memberView.order_source, 'custom_deposit')
    assert.equal(memberView.auth_state, 'member')
    assert.equal(memberView.card_view_state, 'first_open')
  })

  it('InvoiceCheckoutClient: differentiates card_view_state, logs passive ocean limit once, tracks ?payment_return=1 returned_unpaid, and tracks add_payment_info', async (t) => {
    const ga4 = observeGa4(t, `https://www.365d4u.com/payit/101/${SECRET_TOKEN}?payment_return=1`)
    const invoiceOverLimit: invoiceApi.PublicInvoiceView = {
      id: 'ord_inv_101',
      display_id: 101,
      status: 'unpaid',
      amount: 1500,
      currency_code: 'usd',
      email: TEST_EMAIL,
      shipping_address: validAddress,
      billing_address: validAddress,
      items: [{ title: 'Custom Gold Chain', quantity: 1, unit_price: 1500 }],
      ocean_allowed: false,
      payment_path: `/pay/${SECRET_TOKEN}`,
      payment_choice: { provider_id: 'pp_paypal_paypal', version: 1 },
      payment_config: { ocean_sandbox: true, ocean_limit_cents: 100000 },
    } as unknown as invoiceApi.PublicInvoiceView

    const renderInvoice = component(t, 'InvoiceCheckoutClient', {
      ...uiStubs,
      '@/lib/tracking': tracking,
      '@/lib/checkout-draft': makeDraftApiStub(),
      '@/lib/account-api': { fetchAccountSession: async () => ({ authenticated: false, customer: null }) },
      '@/lib/invoice-api': {
        ...invoiceApi,
        completeInvoicePaymentByToken: async () => ({ invoice: invoiceOverLimit }),
        fetchInvoiceByToken: async () => ({ invoice: invoiceOverLimit }),
        beginInvoicePaymentSession: async () => ({
          session: { id: 'sess_1', provider_id: 'pp_paypal_paypal', data: { approval_url: 'https://www.paypal.com/checkoutnow?token=EC1' } },
          payment_choice: { provider_id: 'pp_paypal_paypal', version: 1 },
        }),
      },
    })

    browser(t)
    renderInvoice({ token: SECRET_TOKEN, initialPaymentReturn: true })
    await tick()
    renderInvoice({ token: SECRET_TOKEN, initialPaymentReturn: true })
    await tick()
    renderInvoice({ token: SECRET_TOKEN, initialPaymentReturn: true })

    // payment_card_viewed has order_source='invoice' & card_view_state='gateway_return'
    const invViews = ga4.byName('payment_card_viewed')
    assert.equal(invViews.length, 1)
    assert.equal(invViews[0].order_source, 'invoice')
    assert.equal(invViews[0].card_kind, 'invoice')
    assert.equal(invViews[0].card_view_state, 'gateway_return')

    // Passive Ocean $1,000 limit notice logged ONCE per invoice
    const oceanBlocks = ga4
      .byName('payment_attempt_failed')
      .filter((p) => p.failure_stage === 'ocean_limit_blocked' && p.failure_code === 'ocean_limit_1000')
    assert.equal(oceanBlocks.length, 1)
    assert.equal(oceanBlocks[0].order_source, 'invoice')
    assert.equal(oceanBlocks[0].payment_type, 'card')

    // ?payment_return=1 returning unpaid logs returned_unpaid
    const returnedUnpaid = ga4
      .byName('payment_attempt_failed')
      .filter((p) => p.failure_stage === 'returned_unpaid' && p.failure_code === 'returned_unpaid')
    assert.equal(returnedUnpaid.length, 1)
    assert.equal(returnedUnpaid[0].order_source, 'invoice')

    // Verify paid_revisit and closed_revisit helper coverage
    assert.equal(tracking.resolveCardViewState({ kind: 'invoice', status: 'paid' }), 'paid_revisit')
    assert.equal(tracking.resolveCardViewState({ kind: 'invoice', status: 'canceled' }), 'closed_revisit')
    assert.equal(tracking.resolveCardViewState({ kind: 'invoice', status: 'refunded' }), 'closed_revisit')
    assert.equal(tracking.resolveCardViewState({ kind: 'invoice', status: 'on_hold' }), 'closed_revisit')
    assert.equal(tracking.resolveCardViewState({ kind: 'custom', status: 'expired' }), 'closed_revisit')
    assert.equal(tracking.resolveCardViewState({ kind: 'custom', status: 'paid', hasReceipt: true }), 'paid_revisit')
  })

  it('CheckoutReturnClient & PaymentReturnClient: PayPal ?cancelled=1 logs gateway_cancelled while Ocean/Klarna/Afterpay unpaid return logs returned_unpaid', async (t) => {
    // 1. CheckoutReturnClient with PayPal ?cancelled=1
    const ga4Cancel = observeGa4(t, 'https://www.365d4u.com/checkout/return?ref=chk_ref_123456&cancelled=1')
    const renderCheckoutCancel = component(t, 'checkout/CheckoutReturnClient', {
      ...uiStubs,
      'next/navigation': {
        useRouter: () => ({ replace() {} }),
        useSearchParams: () => new URLSearchParams('ref=chk_ref_123456&cancelled=1'),
      },
      '@/components/cart/CartProvider': { useCart: () => ({ cart: null, clearCartLocal() {} }) },
      '@/lib/checkout-draft': makeDraftApiStub(),
      '@/lib/checkout-return': checkoutReturn,
      '@/lib/tracking': tracking,
      '@/lib/cart-api': {
        ...cartApi,
        completeCheckoutAttempt: async () => ({
          attempt_ref: 'chk_ref_123456',
          cart_id: 'cart_ret_1',
          provider_id: 'pp_paypal_paypal',
          state: 'cancelled',
          safe_to_retry: true,
          amount: '120.00',
          currency_code: 'usd',
        }),
      },
    })
    renderCheckoutCancel()
    await tick()
    const cancelEvents = ga4Cancel.byName('payment_attempt_failed')
    assert.equal(cancelEvents.length, 1)
    assert.equal(cancelEvents[0].order_source, 'standard')
    assert.equal(cancelEvents[0].payment_type, 'paypal')
    assert.equal(cancelEvents[0].failure_stage, 'gateway_cancelled')
    assert.equal(cancelEvents[0].failure_code, 'cancelled')

    // 2. CheckoutReturnClient with Klarna unpaid return (single backUrl, no cancelled=1)
    const ga4Unpaid = observeGa4(t, 'https://www.365d4u.com/checkout/return?ref=chk_ref_654321')
    const renderCheckoutUnpaid = component(t, 'checkout/CheckoutReturnClient', {
      ...uiStubs,
      'next/navigation': {
        useRouter: () => ({ replace() {} }),
        useSearchParams: () => new URLSearchParams('ref=chk_ref_654321'),
      },
      '@/components/cart/CartProvider': { useCart: () => ({ cart: null, clearCartLocal() {} }) },
      '@/lib/checkout-draft': makeDraftApiStub(),
      '@/lib/checkout-return': checkoutReturn,
      '@/lib/tracking': tracking,
      '@/lib/cart-api': {
        ...cartApi,
        completeCheckoutAttempt: async () => ({
          attempt_ref: 'chk_ref_654321',
          cart_id: 'cart_ret_2',
          provider_id: 'pp_oceanpayment-klarna_oceanpayment',
          state: 'awaiting_provider',
          safe_to_retry: false,
          amount: '250.00',
          currency_code: 'usd',
        }),
      },
    })
    renderCheckoutUnpaid()
    await tick()
    const unpaidEvents = ga4Unpaid.byName('payment_attempt_failed')
    assert.equal(unpaidEvents.length, 1)
    assert.equal(unpaidEvents[0].order_source, 'standard')
    assert.equal(unpaidEvents[0].payment_type, 'klarna')
    assert.equal(unpaidEvents[0].failure_stage, 'returned_unpaid')
    assert.equal(unpaidEvents[0].failure_code, 'returned_unpaid')

    // 3. PaymentReturnClient: PayPal ?cancelled=1 vs Ocean/Afterpay unpaid pending return
    const ga4PayReturn = observeGa4(t, 'https://www.365d4u.com/pay/return?ref=ret_card_1&cancelled=1')
    const renderPayReturnCancel = component(t, 'PaymentReturnClient', {
      ...uiStubs,
      'next/navigation': {
        useRouter: () => ({ replace() {} }),
        useSearchParams: () => new URLSearchParams('ref=ret_card_1&cancelled=1'),
      },
      '@/lib/checkout-draft': makeDraftApiStub(),
      '@/lib/account-api': { captureBffOrderPaymentIntent: async () => ({}) },
      '@/lib/storage': {
        clearOrderReturnResume: () => {},
        ORDER_RETURN_LOGIN_PATH: '/account/login',
        prepareOrderReturnAuthAction: () => ({ loginHref: '/account/login', buttonLabel: 'Sign In', message: '' }),
        readOrderReturnResume: () => null,
      },
      '@/lib/tracking': tracking,
      '@/lib/store-api': {
        ...storeApi,
        resolvePaymentContext: () => ({
          target: 'card',
          card_token: SECRET_TOKEN,
          card_no: 'PC-2026-888',
          intent_id: 'pi_1',
          payment_provider: 'paypal_ppcp',
          amount_cents: 10000,
          currency_code: 'usd',
        }),
        runStatelessReturnCheck: async () => ({
          kind: 'cancelled',
          message: 'Ended',
          cleanupLocal: true,
        }),
      },
    })
    renderPayReturnCancel()
    await tick()
    const payReturnCancelled = ga4PayReturn.byName('payment_attempt_failed')
    assert.equal(payReturnCancelled.length, 1)
    assert.equal(payReturnCancelled[0].payment_type, 'paypal')
    assert.equal(payReturnCancelled[0].failure_stage, 'gateway_cancelled')
    assert.equal(payReturnCancelled[0].failure_code, 'cancelled')
    assert.equal(payReturnCancelled[0].page_path, '/pay/[redacted]')

    // Ocean/Afterpay single backUrl returned unpaid on PaymentReturnClient
    const ga4PayReturnUnpaid = observeGa4(t, 'https://www.365d4u.com/pay/return?ref=ret_card_2')
    const renderPayReturnUnpaid = component(t, 'PaymentReturnClient', {
      ...uiStubs,
      'next/navigation': {
        useRouter: () => ({ replace() {} }),
        useSearchParams: () => new URLSearchParams('ref=ret_card_2'),
      },
      '@/lib/checkout-draft': makeDraftApiStub(),
      '@/lib/account-api': { captureBffOrderPaymentIntent: async () => ({}) },
      '@/lib/storage': {
        clearOrderReturnResume: () => {},
        ORDER_RETURN_LOGIN_PATH: '/account/login',
        prepareOrderReturnAuthAction: () => ({ loginHref: '/account/login', buttonLabel: 'Sign In', message: '' }),
        readOrderReturnResume: () => null,
      },
      '@/lib/tracking': tracking,
      '@/lib/store-api': {
        ...storeApi,
        resolvePaymentContext: () => ({
          target: 'card',
          card_token: SECRET_TOKEN,
          card_no: 'PC-2026-889',
          intent_id: 'pi_2',
          payment_provider: 'afterpay',
          amount_cents: 30000,
          currency_code: 'usd',
        }),
        runStatelessReturnCheck: async () => ({
          kind: 'pending',
          message: 'Still confirming',
          cleanupLocal: false,
        }),
      },
    })
    renderPayReturnUnpaid()
    await tick()
    const payReturnUnpaidEv = ga4PayReturnUnpaid.byName('payment_attempt_failed')
    assert.equal(payReturnUnpaidEv.length, 1)
    assert.equal(payReturnUnpaidEv[0].payment_type, 'afterpay')
    assert.equal(payReturnUnpaidEv[0].failure_stage, 'returned_unpaid')
    assert.equal(payReturnUnpaidEv[0].failure_code, 'returned_unpaid')
  })

  it('UnifiedPaymentReturnClient & UnifiedCheckout: emits Phase 1 GA4 payment funnel events with zero PII', async (t) => {
    const ga4 = observeGa4(t, `https://www.365d4u.com/pay/return?ref=upi_test_cancel&cancelled=1`)
    browser(t)
    const renderReturn = component(t, 'checkout/unified/UnifiedPaymentReturnClient', {
      '@/lib/unified-payment': {
        approved: () => false,
        confirmPayment: async () => ({
          ref: 'upi_test_cancel',
          target_type: 'invoice',
          channel: 'klarna',
          status: 'cancelled',
          safe_to_retry: true,
          amount_cents: 12000,
          currency_code: 'usd',
          resume_path: null,
          error: null,
        }),
        failedPayment: 'Payment was not completed.',
        paymentReturnParams: () => ({ version: 1, intent_id: 'upi_test_cancel', cancelled: true }),
        PaymentRequestError: class PaymentRequestError extends Error {},
        takeDeparture: () => {},
        unavailable: 'Unavailable',
      },
      '@/lib/invoice-return-redirect': {
        isSafeInvoicePaymentPath: () => false,
      },
      '@/lib/tracking': tracking,
      '@/components/layout/PageContainer': {
        PageContainer: ({ children }: { children?: unknown }) => children,
      },
      '@/components/ui/Button': {
        Button: (props: Record<string, unknown>) => props,
        ButtonLink: (props: Record<string, unknown>) => props,
      },
      './UnifiedCheckoutLayout': {
        UnifiedCheckoutLoadingState: () => null,
        UnifiedCheckoutStatusCard: () => null,
      },
    })
    renderReturn({})
    await tick()
    const retFailures = ga4.byName('payment_attempt_failed')
    assert.equal(retFailures.length, 1)
    assert.equal(retFailures[0].order_source, 'invoice')
    assert.equal(retFailures[0].payment_type, 'klarna')
    assert.equal(retFailures[0].failure_stage, 'gateway_cancelled')
    assert.equal(retFailures[0].failure_code, 'cancelled')
    assert.equal(retFailures[0].value, 120)
    assert.equal(retFailures[0].currency, 'USD')
    assert.doesNotMatch(JSON.stringify(retFailures[0]), /upi_test_cancel|example\.test/i)

    // Verify UnifiedCheckout (apps/web/src/components/checkout/InvoiceCheckoutClient.tsx) wires all 4 Phase 1 GA4 helpers
    const unifiedSource = readFileSync(
      new URL('../src/components/checkout/InvoiceCheckoutClient.tsx', import.meta.url),
      'utf8'
    )
    for (const sym of [
      'safeTrackPaymentCardViewed',
      'safeTrackPaymentMethodSelected',
      'safeTrackPaymentSubmit',
      'safeTrackPaymentAttemptFailed',
    ]) {
      assert.ok(unifiedSource.includes(sym), `UnifiedCheckout must invoke ${sym}`)
    }
  })

  it('Privacy & Ad Isolation Guard: 0 edits to Meta/GTM/Clarity privacy isolation files', () => {
    const repoRoot = new URL('../../..', import.meta.url).pathname
    const changed = execFileSync('git', ['diff', '--name-only', 'origin/main'], {
      cwd: repoRoot,
      encoding: 'utf8',
    })
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)

    for (const forbidden of [
      'apps/web/src/lib/tracking/meta-pixel.ts',
      'apps/web/src/lib/tracking/meta-payment.ts',
      'apps/web/src/lib/tracking/gtm-restricted.ts',
      'apps/web/src/lib/tracking/clarity.ts',
    ]) {
      assert.equal(changed.includes(forbidden), false, `Must not modify ${forbidden}`)
    }
  })
})

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { component, find } from './cart-component.ts'
import * as cartApi from '../src/lib/cart-api.ts'
import * as checkoutReturn from '../src/lib/checkout-return.ts'
import * as storeApi from '../src/lib/store-api.ts'
import * as invoiceApi from '../src/lib/invoice-api.ts'
import * as cardHelpers from '../src/components/checkout/unified/card-checkout-helpers.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')

const flushMicrotasks = async (rounds = 6) => {
  for (let i = 0; i < rounds; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

function findAll(tree: any, matches: (node: any) => boolean, out: any[] = []): any[] {
  if (!tree || typeof tree !== 'object') return out
  if (!Array.isArray(tree) && matches(tree)) out.push(tree)
  for (const child of Array.isArray(tree) ? tree : tree.children ?? []) {
    findAll(child, matches, out)
  }
  return out
}

function collectText(tree: any): string {
  if (tree == null || typeof tree === 'boolean') return ''
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
  if (Array.isArray(tree)) return tree.map(collectText).join(' ')
  if (typeof tree === 'object' && 'children' in tree) return collectText(tree.children)
  return ''
}

// Unmount in reverse order so effects clean up before their browser is removed.
const teardowns: Array<() => void> = []
afterEach(() => {
  while (teardowns.length) teardowns.pop()!()
})

function setupBrowserWindow(initialHref = 'https://shop.365d4u.test/checkout') {
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  let currentHref = initialHref
  const replacedUrls: string[] = []
  const assignedUrls: string[] = []
  const win = Object.assign(new EventTarget(), {
    location: {
      get href() {
        return currentHref
      },
      get origin() {
        return new URL(currentHref).origin
      },
      get pathname() {
        return new URL(currentHref).pathname
      },
      get search() {
        return new URL(currentHref).search
      },
      assign(url: string) {
        assignedUrls.push(url)
      },
      replace(url: string) {
        replacedUrls.push(url)
      },
    },
    history: {
      state: null,
      replaceState(_state: unknown, _title: string, url: string) {
        replacedUrls.push(url)
        currentHref = new URL(url, currentHref).href
      },
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    ApplePaySession: { canMakePayments: () => true },
  })
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    getElementById: () => null,
    querySelector: () => null,
  })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc })
  teardowns.push(() => {
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
    else Reflect.deleteProperty(globalThis, 'window')
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  return { win, doc, replacedUrls, assignedUrls, getHref: () => currentHref }
}

function mountCheckout(name: string, extraImports: Record<string, unknown>) {
  return component({ after: cleanup => { teardowns.push(cleanup) } }, name, {
    'next/link': { default: 'Link' },
    'lucide-react': new Proxy({}, { get: (_t, prop) => String(prop) }),
    '@/lib/checkout-return': checkoutReturn,
    '@/lib/invoice-api': invoiceApi,
    '@/lib/cart-api': cartApi,
    '@/lib/countries': { COUNTRY_OPTIONS: [{ code: 'US', name: 'United States' }] },
    '@/lib/attribution': { readBrowserAttribution: () => null },
    '@/lib/tracking': {
      syncAttributionToBackend: async () => {},
      trackBeginCheckout: () => {},
      trackAddShippingInfo: () => {},
      trackAddPaymentInfo: () => {},
      trackConfirmedPurchases: () => {},
      trackPaymentCardViewed: () => {},
    },
    '@/lib/account-api': {
      fetchAccountSession: async () => ({ authenticated: false, customer: null }),
      fetchAccountAddresses: async () => { throw new storeApi.StoreApiError(401, 'UNAUTHORIZED', 'Guest') },
      createAccountAddress: async () => ({ address: {} }),
    },
    '@/lib/checkout-draft': {
      restoreCheckoutDraft: async () => null,
      saveCheckoutDraft: async () => true,
      saveCheckoutDraftKeepalive: () => true,
      clearCheckoutDraft: () => {},
      clearCheckoutDraftsByKind: () => {},
      subscribeDraftGenChanged: () => () => {},
      getStoredDraftGenTag: () => null,
      verifyCheckoutDraftGeneration: async () => true,
    },
    '@/components/layout/PageContainer': { PageContainer: 'PageContainer' },
    '@/components/ui/Alert': { Alert: 'Alert' },
    '@/components/ui/Badge': { Badge: 'Badge' },
    '@/components/ui/Button': { Button: 'Button', ButtonLink: 'ButtonLink' },
    '@/components/ui/Card': { Card: 'Card' },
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
    './CheckoutLayout': { checkoutUI: { page: 'page', columns: 'cols', heading: 'h', methods: 'm', action: 'a' } },
    './checkout/CheckoutLayout': { checkoutUI: { page: 'page', columns: 'cols', heading: 'h', methods: 'm', action: 'a' } },
    './CheckoutValidationUI': {
      CheckoutFieldErrorText: 'CheckoutFieldErrorText',
      CheckoutValidationSummaryBanner: 'CheckoutValidationSummaryBanner',
    },
    './checkout/CheckoutValidationUI': {
      CheckoutFieldErrorText: 'CheckoutFieldErrorText',
      CheckoutValidationSummaryBanner: 'CheckoutValidationSummaryBanner',
    },
    './checkout/PaymentContactAddressForm': { revealCheckoutControl: () => {} },
    './PaymentMethodSelector': { detectIosInAppBrowser: () => false },
    './checkout/unified/card-checkout-helpers': cardHelpers,
    './checkout/unified/CardOrderSummary': { CardOrderSummary: 'CardOrderSummary' },
    './checkout/unified/CardPaidReceiptView': { CardPaidReceiptView: 'CardPaidReceiptView' },
    './checkout/unified/DepositOptionalBrief': { DepositOptionalBrief: 'DepositOptionalBrief' },
    './checkout/unified/CardStatusBanners': { CardStatusBanners: 'CardStatusBanners' },
    '@/components/invoice/InvoiceOrder': { InvoiceOrder: 'InvoiceOrder' },
    '@/components/invoice/InvoiceReceipt': {
      InvoiceAlreadyPaid: 'InvoiceAlreadyPaid',
      InvoiceOnHold: 'InvoiceOnHold',
      InvoiceReceipt: 'InvoiceReceipt',
    },
    '@/components/invoice/OrderPay.module.css': { default: {} },
    '@d4u/contracts/money': { formatCentsToMajorString: (c: number) => (c / 100).toFixed(2) },
    '@/lib/deposit-checkout-policy': {
      deriveDepositCardPolicy: () => null,
      matchesMaskedEmail: () => true,
    },
    '@/lib/self-serve-deposit': {
      areSelfServeAttemptSnapshotsEqual: () => false,
      classifySelfServeDepositError: () => ({ kind: 'unknown', message: 'err', preserveIdempotencyKey: false }),
      createSelfServeDepositCheckout: async () => ({}),
      EMPTY_SELF_SERVE_BRIEF: { metal_preference: '', size_note: '', preferred_contact: '', notes: '' },
      generateSelfServeIdempotencyKey: () => 'key',
      validateSelfServeDepositBrief: () => ({ valid: true, errors: {}, sanitized: {} }),
      validateSelfServeDepositResponse: () => ({ ok: false }),
    },
    ...extraImports,
  })
}

const SAMPLE_CART = {
  id: 'cart_651',
  cart_revision: 'rev_651',
  currency_code: 'usd',
  email: 'buyer@example.com',
  shipping_address: {
    first_name: 'Alex',
    last_name: 'Morgan',
    address_1: '725 Fifth Avenue',
    address_2: '',
    city: 'New York',
    province: 'NY',
    postal_code: '10022',
    country_code: 'US',
    phone: '+12125550194',
  },
  billing_address: {
    first_name: 'Alex',
    last_name: 'Morgan',
    address_1: '725 Fifth Avenue',
    address_2: '',
    city: 'New York',
    province: 'NY',
    postal_code: '10022',
    country_code: 'US',
    phone: '+12125550194',
  },
  item_count: 1,
  promotions: [],
  items: [{ id: 'li_1', variant_id: 'v_1', product_title: '14K Ring', quantity: 1, unit_price: '299.00', line_total: '299.00' }],
  shipping_methods: [{ shipping_option_id: 'std_free' }],
  item_subtotal: '299.00',
  total: '299.00',
  shipping_total: '0.00',
  discount_total: '0.00',
  tax_total: '0.00',
  region_countries: [{ iso_2: 'US', display_name: 'United States' }],
}

const ALL_METHODS = [
  { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
  { id: 'pp_oceanpayment_oceanpayment', label: 'Debit or Credit Card Payment', enabled: true },
  { id: 'pp_oceanpayment-applepay_oceanpayment', label: 'Apple Pay', enabled: true },
  { id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Klarna', enabled: true },
  { id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Afterpay', enabled: true },
]

describe('Item 651: Editable checkout during unconfirmed returns and protection after capture', () => {
  it('/checkout/return preserves drafts, routes cancellations silently, shows real declines and resumes unconfirmed returns', async (t) => {
    for (const returnState of ['initiating', 'verifying', 'awaiting_provider', 'network_error', 'cancelled', 'declined'] as const) {
      const replaced: string[] = []
      let cartCleared = 0
      let draftCleared = 0
      const ref = `chk_651_${returnState}`

      const render = component(t, 'checkout/CheckoutReturnClient', {
        'next/navigation': {
          useRouter: () => ({ replace: (href: string) => replaced.push(href), push: () => {} }),
          useSearchParams: () => new URLSearchParams(`ref=${ref}`),
        },
        'lucide-react': new Proxy({}, { get: (_t, p) => String(p) }),
        '@/components/layout/PageContainer': { PageContainer: 'PageContainer' },
        '@/components/ui/Alert': { Alert: 'Alert' },
        '@/components/ui/Button': { Button: 'Button', ButtonLink: 'ButtonLink' },
        '@/components/ui/Card': { Card: 'Card' },
        '@/components/cart/CartProvider': {
          useCart: () => ({ cart: SAMPLE_CART, clearCartLocal: () => { cartCleared += 1 } }),
        },
        '@/lib/checkout-draft': {
          clearCheckoutDraft: () => { draftCleared += 1 },
        },
        '@/lib/checkout-return': checkoutReturn,
        '@/lib/cart-api': {
          ...cartApi,
          completeCheckoutAttempt: async () => {
            if (returnState === 'network_error') throw new Error('Timeout')
            return {
              attempt_ref: ref,
              cart_id: 'cart_651',
              provider_id: 'pp_paypal_paypal',
              state: returnState,
              safe_to_retry: returnState === 'cancelled' || returnState === 'declined',
              amount: '299.00',
              currency_code: 'usd',
            }
          },
          fetchCheckoutStatus: async () => {
            throw new Error('should not poll after unconfirmed complete')
          },
        },
      })

      // Initial render (loading state) must already expose a non-blocking Return to Checkout exit
      const loadingTree = render()
      const loadingReturnLink = find(
        loadingTree,
        (n) => n.type === 'ButtonLink' && n.props?.href === `/checkout?return_ref=${ref}`
      )
      assert.ok(loadingReturnLink, `${returnState}: loading screen must provide Return to Checkout link`)

      await flushMicrotasks()
      const postTree = render()

      if (returnState === 'declined') {
        assert.deepEqual(replaced, [])
        assert.match(collectText(postTree), /Payment Declined/)
      } else if (returnState === 'cancelled') {
        assert.deepEqual(replaced, ['/checkout'])
        assert.doesNotMatch(collectText(postTree), /Payment Declined|Payment Cancelled/)
      } else {
        assert.deepEqual(replaced, [`/checkout?return_ref=${ref}`])
      }
      assert.equal(cartCleared, 0, `${returnState}: must NOT clear cart cookie/local state`)
      assert.equal(draftCleared, 0, `${returnState}: must NOT clear user checkout draft`)
      assert.equal(find(postTree, (n) => n.props?.['data-testid'] === 'checkout-return-verifying'), undefined)
      assert.equal(find(postTree, (n) => n.props?.['data-testid'] === 'checkout-return-awaiting'), undefined)
      const text = collectText(postTree)
      assert.doesNotMatch(text, /Verifying Payment Status|Please don.?t pay again while we check/i)
    }
  })

  it('/checkout/return preserves real paid flows: completed jumps straight to /checkout/success and captured_order_pending keeps polling until completed', async (t) => {
    // 1. Direct completed -> /checkout/success
    {
      const replaced: string[] = []
      let cartCleared = 0
      let draftCleared = 0
      const render = component(t, 'checkout/CheckoutReturnClient', {
        'next/navigation': {
          useRouter: () => ({ replace: (href: string) => replaced.push(href), push: () => {} }),
          useSearchParams: () => new URLSearchParams('ref=chk_651_done'),
        },
        'lucide-react': new Proxy({}, { get: (_t, p) => String(p) }),
        '@/components/layout/PageContainer': { PageContainer: 'PageContainer' },
        '@/components/ui/Alert': { Alert: 'Alert' },
        '@/components/ui/Button': { Button: 'Button', ButtonLink: 'ButtonLink' },
        '@/components/ui/Card': { Card: 'Card' },
        '@/components/cart/CartProvider': {
          useCart: () => ({ cart: SAMPLE_CART, clearCartLocal: () => { cartCleared += 1 } }),
        },
        '@/lib/checkout-draft': {
          clearCheckoutDraft: () => { draftCleared += 1 },
        },
        '@/lib/checkout-return': checkoutReturn,
        '@/lib/cart-api': {
          ...cartApi,
          completeCheckoutAttempt: async () => ({
            attempt_ref: 'chk_651_done',
            cart_id: 'cart_651',
            provider_id: 'pp_oceanpayment_oceanpayment',
            state: 'completed',
            safe_to_retry: false,
            amount: '299.00',
            currency_code: 'usd',
            order: { id: 'ord_651', display_id: '6510', total: '299.00', currency_code: 'usd', status: 'pending' },
          }),
        },
      })
      render()
      await flushMicrotasks()
      assert.deepEqual(replaced, ['/checkout/success'])
      assert.equal(cartCleared, 1)
      assert.equal(draftCleared, 1)
    }

    // 2. captured_order_pending stays on Payment Approved and retries finalization until completed
    {
      const replaced: string[] = []
      let completeCalls = 0
      const render = component(t, 'checkout/CheckoutReturnClient', {
        'next/navigation': {
          useRouter: () => ({ replace: (href: string) => replaced.push(href), push: () => {} }),
          useSearchParams: () => new URLSearchParams('ref=chk_651_cap'),
        },
        'lucide-react': new Proxy({}, { get: (_t, p) => String(p) }),
        '@/components/layout/PageContainer': { PageContainer: 'PageContainer' },
        '@/components/ui/Alert': { Alert: 'Alert' },
        '@/components/ui/Button': { Button: 'Button', ButtonLink: 'ButtonLink' },
        '@/components/ui/Card': { Card: 'Card' },
        '@/components/cart/CartProvider': {
          useCart: () => ({ cart: SAMPLE_CART, clearCartLocal: () => {} }),
        },
        '@/lib/checkout-draft': { clearCheckoutDraft: () => {} },
        '@/lib/checkout-return': checkoutReturn,
        '@/lib/cart-api': {
          ...cartApi,
          completeCheckoutAttempt: async () => {
            completeCalls += 1
            if (completeCalls === 1) {
              return {
                attempt_ref: 'chk_651_cap',
                cart_id: 'cart_651',
                provider_id: 'pp_oceanpayment_oceanpayment',
                state: 'captured_order_pending',
                safe_to_retry: false,
                amount: '299.00',
                currency_code: 'usd',
                retry_after_seconds: 2,
              }
            }
            return {
              attempt_ref: 'chk_651_cap',
              cart_id: 'cart_651',
              provider_id: 'pp_oceanpayment_oceanpayment',
              state: 'completed',
              safe_to_retry: false,
              amount: '299.00',
              currency_code: 'usd',
              order: { id: 'ord_651_cap', display_id: '6511', total: '299.00', currency_code: 'usd', status: 'pending' },
            }
          },
        },
      })
      render()
      await flushMicrotasks()
      t.mock.timers.enable({ apis: ['setTimeout'] })
      const pendingTree = render()
      assert.ok(find(pendingTree, (n) => n.props?.['data-testid'] === 'checkout-return-captured-pending'))
      assert.deepEqual(replaced, [])
      // A captured payment finalizes on its own, only after the requested delay.
      t.mock.timers.tick(1999)
      assert.equal(completeCalls, 1)
      t.mock.timers.tick(1)
      await new Promise<void>((resolve) => setImmediate(resolve))
      render()
      t.mock.timers.tick(30_000)
      assert.deepEqual(replaced, ['/checkout/success'])
      assert.equal(completeCalls, 2)
    }
  })

  for (const response of ['conflict', 'timeout', 'expired']) {
    it('Item 698 preserves the ' + response + ' payment notice after an immediate non-retryable status read', async () => {
      const browser = setupBrowserWindow()
      const router = { replace: assert.fail, push: assert.fail }
      const cart = {
        cart: SAMPLE_CART, cartConfirmedSeq: 1, cartSignalVersion: 1, getCartSignalVersion: () => 1,
        loading: false, mutating: false, refreshCart: async () => SAMPLE_CART, getSessionEpoch: () => 1,
        beginCartWrite: () => 1, setCartDirect: () => {}, clearCartLocal: () => {},
      }
      const blocked = {
        attempt_ref: 'chk_698', cart_id: SAMPLE_CART.id, cart_revision: SAMPLE_CART.cart_revision,
        provider_id: 'pp_paypal_paypal', state: 'expired', safe_to_retry: false, amount: '299.00', currency_code: 'usd',
      }
      let submitted = false, recoveryReads = 0
      const render = mountCheckout('checkout/CheckoutPageClient', {
        'next/navigation': { useRouter: () => router, useSearchParams: () => new URL(browser.getHref()).searchParams },
        '@/components/cart/CartProvider': { useCart: () => cart },
        '@/lib/cart-api': {
          ...cartApi,
          fetchCheckoutPaymentMethods: async () => ({ methods: ALL_METHODS, ocean: { enabled: true, threshold: 1000 } }),
          saveCheckoutAddress: async () => ({
            cart: SAMPLE_CART, shipping_options: [{ id: 'std_free', name: 'Free shipping', amount: '0.00', is_free: true }],
          }),
          prepareCheckoutPayment: async () => ({ prepared: true }),
          createCheckoutPayment: async () => {
            submitted = true
            if (response === 'expired') return blocked
            if (response === 'timeout') throw new storeApi.StoreApiError(503, 'PAYPAL_EVIDENCE_UNAVAILABLE', 'unavailable')
            throw new storeApi.StoreApiError(409, 'CHECKOUT_ALREADY_IN_PROGRESS', 'conflict')
          },
          fetchCheckoutStatus: async () => {
            if (submitted) recoveryReads++
            return blocked
          },
        },
      })
      render()
      await flushMicrotasks()
      render()
      await flushMicrotasks()
      await find(render(), n => n.props?.id === 'checkout-form').props.onSubmit({ preventDefault() {} })
      await flushMicrotasks()
      const notice = response === 'conflict' ? /A payment is pending/ :
        response === 'timeout' ? /couldn’t verify your previous PayPal payment/ : /couldn’t confirm your previous payment/
      assert.match(collectText(render()), notice)
      await flushMicrotasks()
      assert.ok(recoveryReads > 0)
      const restored = render()
      assert.match(collectText(restored), notice)
      assert.equal(find(restored, n => n.props?.['data-testid'] === 'checkout-pay-button').props.disabled, false)
    })
  }

  it('/checkout: return_ref silently checks once without disabling controls, clears URL when unpaid, redirects to /checkout/success if paid, and never kicks initiating/verifying to /checkout/return', async (t) => {
    // 1. Unpaid return_ref: silent status check clears URL, zero warnings, Pay & methods remain enabled
    {
      const browserState = setupBrowserWindow('https://shop.365d4u.test/checkout?return_ref=chk_651_unpaid')
      const replaced: string[] = []
      const pushed: string[] = []
      const statusRefs: Array<string | null | undefined> = []
      let paymentCalls = 0

      const render = mountCheckout('checkout/CheckoutPageClient', {
        'next/navigation': {
          useRouter: () => ({
            replace: (href: string) => replaced.push(href),
            push: (href: string) => pushed.push(href),
          }),
          useSearchParams: () => new URL(browserState.getHref()).searchParams,
        },
        '@/components/cart/CartProvider': {
          useCart: () => ({
            cart: SAMPLE_CART,
            cartConfirmedSeq: 1,
            cartSignalVersion: 1,
            getCartSignalVersion: () => 1,
            loading: false,
            mutating: false,
            refreshCart: async () => SAMPLE_CART,
            getSessionEpoch: () => 1,
            beginCartWrite: () => 1,
            setCartDirect: () => {},
            clearCartLocal: () => {},
            applyPromo: async () => ({ ok: true }),
            removePromo: async () => ({ ok: true }),
          }),
        },
        '@/lib/cart-api': {
          ...cartApi,
          fetchCheckoutPaymentMethods: async () => ({
            methods: ALL_METHODS,
            applepay_enabled: true,
            applepay_hosted: false,
            ocean_sandbox: false,
            ocean: { enabled: true, threshold: 1000 },
          }),
          fetchCheckoutStatus: async (ref?: string | null) => {
            statusRefs.push(ref)
            return {
              attempt_ref: ref ?? 'chk_651_unpaid',
              cart_id: SAMPLE_CART.id,
              cart_revision: SAMPLE_CART.cart_revision,
              provider_id: 'pp_paypal_paypal',
              state: 'verifying',
              safe_to_retry: false,
              amount: '299.00',
              currency_code: 'usd',
            }
          },
          saveCheckoutAddress: async () => ({
            cart: SAMPLE_CART,
            shipping_options: [{ id: 'std_free', name: 'Free shipping', amount: '0.00', is_free: true }],
          }),
          prepareCheckoutPayment: async () => ({ prepared: true }),
          createCheckoutPayment: async () => {
            paymentCalls++
            return {
              attempt_ref: 'chk_651_mid',
              cart_id: SAMPLE_CART.id,
              cart_revision: SAMPLE_CART.cart_revision,
              provider_id: 'pp_paypal_paypal',
              state: 'initiating',
              safe_to_retry: false,
              amount: '299.00',
              currency_code: 'usd',
            }
          },
        },
      })

      render()
      await flushMicrotasks()
      let tree = render()
      await flushMicrotasks()
      tree = render()

      assert.equal(paymentCalls, 0)
      assert.equal(statusRefs.filter(ref => ref === 'chk_651_unpaid').length, 1, 'must silently check the return_ref once')
      assert.equal(new URL(browserState.getHref()).searchParams.has('return_ref'), false, 'must silently clean return_ref when unpaid')
      assert.deepEqual(replaced, [])
      assert.deepEqual(pushed, [])

      const payBtn = find(tree, (n) => n.props?.['data-testid'] === 'checkout-pay-button')
      assert.ok(payBtn)
      assert.equal(payBtn.props.disabled, false, 'Pay button must stay enabled')
      const expressBtn = find(tree, (n) => n.props?.id === 'express-paypal')
      assert.equal(expressBtn.props.disabled, false, 'Express PayPal must stay enabled')
      const radios = findAll(tree, (n) => n.props?.role === 'radio')
      assert.equal(radios.length, 5)
      for (const radio of radios) {
        assert.equal(radio.props.disabled, false, 'all 5 payment methods must stay enabled')
      }

      // Submitting payment that returns `initiating` must stay on /checkout (never kick to /checkout/return)
      const form = find(tree, (n) => n.type === 'form' && n.props?.id === 'checkout-form')
      await form.props.onSubmit({ preventDefault() {} })
      await flushMicrotasks()
      tree = render()
      assert.equal(paymentCalls, 1, 'only the explicit submit may create a payment')
      assert.deepEqual(pushed, [], 'must NOT kick initiating state to /checkout/return')
      assert.deepEqual(replaced, [], 'must NOT redirect initiating state away from /checkout')
      const payBtnAfter = find(tree, (n) => n.props?.['data-testid'] === 'checkout-pay-button')
      assert.equal(payBtnAfter.props.disabled, false, 'Pay button must stay enabled after unconfirmed initiating response')
    }

    // 2. A paid return_ref wins even if the shopper clicks Pay during the read.
    {
      setupBrowserWindow('https://shop.365d4u.test/checkout?return_ref=chk_651_paid')
      const replaced: string[] = []
      const router = { replace: (href: string) => replaced.push(href), push: () => {} }
      const statusRead = Promise.withResolvers<void>()
      const addressWrite = Promise.withResolvers<void>()
      const getSessionEpoch = () => 1
      let addressCalls = 0
      let paymentCalls = 0
      const render = mountCheckout('checkout/CheckoutPageClient', {
        'next/navigation': {
          useRouter: () => router,
          useSearchParams: () => new URLSearchParams('return_ref=chk_651_paid'),
        },
        '@/components/cart/CartProvider': {
          useCart: () => ({
            cart: SAMPLE_CART,
            cartConfirmedSeq: 1,
            cartSignalVersion: 1,
            getCartSignalVersion: () => 1,
            loading: false,
            mutating: false,
            refreshCart: async () => SAMPLE_CART,
            getSessionEpoch,
            beginCartWrite: () => 1,
            setCartDirect: () => {},
            clearCartLocal: () => {},
            applyPromo: async () => ({ ok: true }),
            removePromo: async () => ({ ok: true }),
          }),
        },
        '@/lib/cart-api': {
          ...cartApi,
          fetchCheckoutPaymentMethods: async () => ({
            methods: ALL_METHODS,
            applepay_enabled: true,
            applepay_hosted: false,
            ocean_sandbox: false,
            ocean: { enabled: true, threshold: 1000 },
          }),
          saveCheckoutAddress: async () => {
            addressCalls++
            await addressWrite.promise
            return {
              cart: SAMPLE_CART,
              shipping_options: [{ id: 'std_free', name: 'Free shipping', amount: '0.00', is_free: true }],
            }
          },
          prepareCheckoutPayment: async () => { paymentCalls++ },
          createCheckoutPayment: async () => { paymentCalls++ },
          fetchCheckoutStatus: () => statusRead.promise.then(() => ({
            attempt_ref: 'chk_651_paid',
            cart_id: SAMPLE_CART.id,
            cart_revision: SAMPLE_CART.cart_revision,
            provider_id: 'pp_oceanpayment_oceanpayment',
            state: 'completed',
            safe_to_retry: false,
            amount: '299.00',
            currency_code: 'usd',
            order: { id: 'ord_651_ok', display_id: '6512', total: '299.00', currency_code: 'usd', status: 'pending' },
          })),
        },
      })
      render()
      await flushMicrotasks()
      render()
      await flushMicrotasks()
      const tree = render()
      assert.equal(find(tree, n => n.props?.['data-testid'] === 'checkout-pay-button').props.disabled, false)
      const form = find(tree, n => n.props?.id === 'checkout-form')
      const submitted = form.props.onSubmit({ preventDefault() {} })
      assert.equal(addressCalls, 1)
      statusRead.resolve()
      await flushMicrotasks()
      addressWrite.resolve()
      await submitted
      await flushMicrotasks()
      assert.deepEqual(replaced, ['/checkout/success'])
      assert.equal(paymentCalls, 0, 'a late paid response must preempt another payment')
    }
  })

  it('/pay/[token]: unconfirmed in_flight_or_authorized pending_attempt leaves Pay button and all 5 payment methods unlocked; real captured_pending_allocation locks', async (t) => {
    setupBrowserWindow('https://shop.365d4u.test/pay/tok_651_test')
    const baseCard: storeApi.PublicPaymentCard = {
      card_no: 'PC-651',
      status: 'open',
      effective_status: 'open',
      currency_code: 'usd',
      total_amount_cents: 15000,
      suggested_total_cents: 15000,
      expires_at: '2099-01-01T00:00:00.000Z',
      ocean_over_limit: false,
      ocean_exempt: false,
      receipt: null,
      payment_policy: {
        methods: {
          paypal_ppcp: { enabled: true },
          ocean_card: { enabled: true },
          ocean_applepay: { enabled: true },
          klarna: { enabled: true },
          afterpay: { enabled: true },
        },
        ocean_embedded: { enabled: true, applepay_enabled: true, sandbox: false },
        applepay_hosted: false,
        ocean_sandbox: false,
        ocean: { enabled: true, threshold: 1000, currency: 'usd' },
        installment_currencies: ['USD'],
        installment_countries: ['US'],
      },
      items: [
        {
          item_type: 'custom_order',
          target_type: 'custom_order',
          custom_order_id: 'co_651',
          custom_order_no: 'CD-651',
          item_kind: 'new_draft_deposit',
          label: 'Custom Deposit',
          amount_cents: 15000,
          suggested_amount_cents: 15000,
          allow_customer_deselect: false,
        },
      ],
    }

    // 1. Unconfirmed in_flight_or_authorized -> MUST NOT lock
    {
      const render = mountCheckout('CardCheckoutClient', {
        '@/lib/store-api': {
          ...storeApi,
          readCapturedReviewLock: () => null,
          readShippingConflictLock: () => null,
          readCardPaymentHandoff: () => null,
          clearShippingConflictLock: () => {},
          subscribePaymentSessionChanges: () => () => {},
          fetchPaymentCard: async () => ({
            ...baseCard,
            pending_attempt: {
              intent_id: 'pi_651_inflight',
              status: 'pending_gateway',
              status_classification: 'in_flight_or_authorized',
              method: 'paypal_ppcp',
              safe_to_retry: false,
              can_request_cancel: true,
              manual_review: false,
            },
          }),
        },
      })
      render({ token: 'tok_651_test' })
      await flushMicrotasks()
      const tree = render({ token: 'tok_651_test' })

      assert.equal(find(tree, (n) => n.type === 'CardStatusBanners').props.pendingVerification, null)
      const payBtn = find(tree, (n) => n.props?.['data-testid'] === 'card-pay-button')
      assert.ok(payBtn)
      assert.equal(payBtn.props.disabled, false, '/pay/[token]: unconfirmed pending_attempt must NOT disable Pay button')
      const radios = findAll(tree, (n) => n.type === 'input' && n.props?.type === 'radio')
      assert.equal(radios.length, 5)
      for (const radio of radios) {
        assert.equal(radio.props.disabled, false, '/pay/[token]: unconfirmed pending_attempt must NOT disable payment radios')
      }
    }

    // Confirmed capture and review stay protected even if the public status still says pending.
    for (const probe of [
      { status: 'captured_pending_allocation' },
      { status: 'pending', status_classification: 'captured' },
      { status: 'pending', manual_review: true },
    ]) {
      const render = mountCheckout('CardCheckoutClient', {
        '@/lib/store-api': {
          ...storeApi,
          readCapturedReviewLock: () => null,
          readShippingConflictLock: () => null,
          readCardPaymentHandoff: () => null,
          clearShippingConflictLock: () => {},
          subscribePaymentSessionChanges: () => () => {},
          fetchPaymentCard: async () => ({
            ...baseCard,
            pending_attempt: {
              intent_id: 'pi_651_captured',
              ...probe,
              method: 'ocean_card',
              safe_to_retry: false,
            },
          }),
        },
      })
      render({ token: 'tok_651_cap' })
      await flushMicrotasks()
      const tree = render({ token: 'tok_651_cap' })

      assert.equal(find(tree, (n) => n.type === 'CardStatusBanners').props.pendingVerification.status, probe.status)
      const payBtn = find(tree, (n) => n.props?.['data-testid'] === 'card-pay-button')
      assert.equal(payBtn.props.disabled, true, '/pay/[token]: confirmed captured_pending_allocation must lock Pay button')
    }
  })

  it('/payit/[id]/[token]: failed payment_return verify falls back straight to editable invoice checkout (never Payment Confirmation Pending deadlock) and background refresh never disables Pay or methods', async (t) => {
    const browserState = setupBrowserWindow('https://shop.365d4u.test/pay/inv_651?payment_return=1')
    const sampleInvoice: invoiceApi.PublicInvoiceView = {
      display_id: 200651,
      id: 'order_651',
      created_at: '2026-12-24T00:00:00.000Z',
      status: 'unpaid',
      payment_path: '/pay/inv_651',
      amount: 280,
      currency_code: 'usd',
      email: 'buyer@example.com',
      shipping_address: SAMPLE_CART.shipping_address,
      billing_address: SAMPLE_CART.billing_address,
      items: [{ title: 'Custom Ring', quantity: 1, unit_price: 280 }],
      payment_choice: { provider_id: 'pp_paypal_paypal', version: 1 },
      ocean_allowed: true,
      payment_config: { ocean_sandbox: false, applepay_enabled: true, applepay_hosted: false },
      payment_methods: ALL_METHODS,
    }

    let completeCalled = 0
    let fetchCalled = 0
    let switches = 0
    let paymentCalls = 0
    const refresh = Promise.withResolvers<void>()
    const methodChange = Promise.withResolvers<void>()
    const render = mountCheckout('InvoiceCheckoutClient', {
      '@/lib/store-api': {
        ...storeApi,
        subscribePaymentSessionChanges: () => () => {},
      },
      '@/lib/invoice-api': {
        ...invoiceApi,
        completeInvoicePaymentByToken: async () => {
          completeCalled += 1
          throw new storeApi.StoreApiError(502, 'GATEWAY_TIMEOUT', 'Upstream timeout')
        },
        fetchInvoiceByToken: async () => {
          if (++fetchCalled === 1) return { invoice: sampleInvoice }
          await refresh.promise
          return { invoice: { ...sampleInvoice, status: 'paid' } }
        },
        switchInvoicePaymentMethod: async () => {
          switches++
          await methodChange.promise
          throw new Error('Late method response')
        },
        beginInvoicePaymentSession: async () => {
          paymentCalls++
          throw new Error('The invoice was already paid')
        },
      },
    })

    // Initial loading state offers a non-blocking Return to Invoice escape
    render({ token: 'inv_651', initialPaymentReturn: true })
    const initialTree = render({ token: 'inv_651', initialPaymentReturn: true })
    assert.ok(find(initialTree, n => n.type === 'Button' && collectText(n) === 'Return to Invoice'))
    await flushMicrotasks()
    const tree = render({ token: 'inv_651', initialPaymentReturn: true })

    assert.equal(completeCalled, 1)
    assert.equal(fetchCalled, 1, 'failed verify must fall back directly to fetchInvoiceByToken')
    assert.equal(new URL(browserState.getHref()).searchParams.has('payment_return'), false)
    assert.equal(find(tree, (n) => n.props?.['data-testid'] === 'invoice-error-card'), undefined)
    assert.ok(find(tree, (n) => n.props?.['data-testid'] === 'invoice-unpaid-checkout'))
    assert.equal(find(tree, n => n.props?.title === 'Payment Failed'), undefined)
    assert.doesNotMatch(collectText(tree), /Payment Confirmation Pending|do not pay twice/i)

    const payBtn = find(tree, (n) => n.props?.['data-testid'] === 'invoice-pay-button')
    assert.ok(payBtn)
    assert.equal(payBtn.props.disabled, false, '/payit: Pay button must stay enabled after unconfirmed verify failure')
    const radios = findAll(tree, (n) => n.type === 'input' && n.props?.type === 'radio')
    assert.equal(radios.length, 5)
    for (const radio of radios) {
      assert.equal(radio.props.disabled, false, '/payit: all 5 payment radios must stay enabled')
    }

    // Allow an explicit payment during a read. A late paid response must win
    // over the switch even if that switch fails and would normally fall through.
    find(tree, n => n.type === 'button' && collectText(n) === 'Refresh Status').props.onClick()
    const checking = render({ token: 'inv_651', initialPaymentReturn: true })
    assert.equal(fetchCalled, 2)
    assert.equal(find(checking, n => n.props?.['data-testid'] === 'invoice-pay-button').props.disabled, false)
    const klarna = find(checking, n => n.props?.['data-testid'] === 'invoice-method-pp_oceanpayment-klarna_oceanpayment')
    assert.equal(klarna.props.disabled, false)
    klarna.props.onChange()
    const switched = render({ token: 'inv_651', initialPaymentReturn: true })
    const submit = find(switched, n => n.type === 'form').props.onSubmit
    submit({ preventDefault() {} })
    submit({ preventDefault() {} })
    assert.equal(switches, 1)
    refresh.resolve()
    await flushMicrotasks()
    methodChange.resolve()
    await flushMicrotasks()
    assert.equal(paymentCalls, 0)
    assert.equal(browserState.replacedUrls.at(-1), '/pay/inv_651/thank-you')
  })

  it('recognizes captured status even when the public probe still says pending', () => {
    assert.equal(cardHelpers.isConfirmedCapturedCardAttempt({ status: 'pending', status_classification: 'captured' }), true)
    assert.equal(cardHelpers.isConfirmedCapturedCardAttempt({ status: 'pending', status_classification: 'in_flight_or_authorized' }), false)
    assert.equal(cardHelpers.isConfirmedCapturedCardAttempt({ status: 'pending', manual_review: true }), true)
  })

  it('enforces zero deadlock copy, zero checkingAttempt locks, zero backdrop-blur, and zero fixed bottom-0 across all checkout surfaces', () => {
    const returnSrc = readFileSync(path.join(WEB_ROOT, 'src/components/checkout/CheckoutReturnClient.tsx'), 'utf8')
    const checkoutSrc = readFileSync(path.join(WEB_ROOT, 'src/components/checkout/CheckoutPageClient.tsx'), 'utf8')
    const cardSrc = readFileSync(path.join(WEB_ROOT, 'src/components/CardCheckoutClient.tsx'), 'utf8')
    const invoiceSrc = readFileSync(path.join(WEB_ROOT, 'src/components/InvoiceCheckoutClient.tsx'), 'utf8')
    const bannersSrc = readFileSync(path.join(WEB_ROOT, 'src/components/checkout/unified/CardStatusBanners.tsx'), 'utf8')

    assert.doesNotMatch(returnSrc, /Verifying Payment Status|Please don.?t pay again while we check|checkout-return-verifying|checkout-return-awaiting/i)
    assert.equal(checkoutSrc.includes('checkingAttempt'), false, 'CheckoutPageClient must not keep checkingAttempt locks')
    assert.equal(cardSrc.includes('in_flight_or_authorized'), false, 'CardCheckoutClient must not hard-lock on unconfirmed in_flight_or_authorized')
    assert.doesNotMatch(invoiceSrc, /Payment Confirmation Pending|do not pay twice/i)
    assert.doesNotMatch(bannersSrc, /Payment Confirmation Pending/i)

    for (const src of [returnSrc, checkoutSrc, cardSrc, invoiceSrc, bannersSrc]) {
      assert.doesNotMatch(src, /backdrop-blur|backdrop-filter/i)
      assert.doesNotMatch(src, /fixed\s+[^"']*bottom-0/)
    }
  })
})

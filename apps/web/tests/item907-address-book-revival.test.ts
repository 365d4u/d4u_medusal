import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { browser, component, find } from './cart-component.ts'
import * as cartApi from '../src/lib/cart-api.ts'
import * as invoiceApi from '../src/lib/invoice-api.ts'
import * as storeApi from '../src/lib/store-api.ts'
import * as accountApi from '../src/lib/account-api.ts'
import * as checkoutValidation from '../src/lib/checkout-validation.ts'
import { projectStorefrontCart } from '../src/lib/cart-checkout-bff.ts'
import {
  accountAddressToFormShape,
  canOfferSaveAddressToAccount,
  isCheckoutAddressEmpty,
  isThirdPartyPayment,
  pickDefaultBillingAddress,
  pickDefaultShippingAddress,
  saveAddressToAccountQuietly,
  shouldAutoPrefillSavedBilling,
  shouldAutoPrefillSavedShipping,
  upsertSavedAccountAddress,
} from '../src/lib/address-book-helpers.ts'
import type { AccountAddress } from '../src/lib/account-api.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')

const US_ADDR: AccountAddress = {
  id: 'cuaddr_us_default',
  address_name: 'Manhattan Home',
  first_name: 'Elena',
  last_name: 'Rossi',
  company: null,
  address_1: '725 Fifth Ave',
  address_2: 'Suite 1400',
  city: 'New York',
  province: 'NY',
  postal_code: '10022',
  country_code: 'US',
  phone: '+13105552345',
  is_default_shipping: true,
  is_default_billing: false,
}

const UK_ADDR: AccountAddress = {
  id: 'cuaddr_uk_billing',
  address_name: 'London Atelier',
  first_name: 'Elena',
  last_name: 'Rossi',
  company: 'Atelier Ltd',
  address_1: '10 Downing Street',
  address_2: null,
  city: 'London',
  province: null,
  postal_code: 'SW1A 2AA',
  country_code: 'GB',
  phone: '+447911123456',
  is_default_shipping: false,
  is_default_billing: true,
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

async function flush(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await tick()
  }
}

async function settleRender<T>(renderFn: () => T, cycles = 5): Promise<T> {
  let tree!: T
  for (let i = 0; i < cycles; i++) {
    tree = renderFn()
    await flush(4)
  }
  return renderFn()
}

describe('Item 907 — Address book pure helpers & anti-proxy guards', () => {
  it('picks default shipping (or newest saved) and explicit default billing only', () => {
    assert.equal(pickDefaultShippingAddress([UK_ADDR, US_ADDR])?.id, US_ADDR.id)
    const noDefault = [
      { ...US_ADDR, is_default_shipping: false },
      { ...UK_ADDR, is_default_shipping: false },
    ]
    assert.equal(pickDefaultShippingAddress(noDefault)?.id, UK_ADDR.id)
    assert.equal(pickDefaultBillingAddress([US_ADDR]), null)
    assert.equal(pickDefaultBillingAddress([US_ADDR, UK_ADDR])?.id, UK_ADDR.id)
    assert.equal(
      shouldAutoPrefillSavedBilling({
        savedAddresses: [US_ADDR, UK_ADDR],
        currentBilling: { first_name: '', last_name: '', address_1: '', address_2: '', city: '', province: '', postal_code: '', country_code: 'US', phone: '' },
      })?.id,
      UK_ADDR.id
    )
    assert.equal(
      shouldAutoPrefillSavedBilling({
        savedAddresses: [US_ADDR, UK_ADDR],
        currentBilling: accountAddressToFormShape(US_ADDR),
      }),
      null
    )
  })

  it('prevents auto-prefill when server prefilled, draft restored, user interacted, or third-party payer', () => {
    const empty = { first_name: '', last_name: '', address_1: '', address_2: '', city: '', province: '', postal_code: '', country_code: 'US', phone: '' }
    assert.equal(isCheckoutAddressEmpty(empty), true)
    assert.equal(
      shouldAutoPrefillSavedShipping({ savedAddresses: [US_ADDR], currentShipping: empty })?.id,
      US_ADDR.id
    )
    for (const blocker of [
      { hasServerPrefill: true },
      { draftRestored: true },
      { userInteracted: true },
      { isThirdParty: true },
    ]) {
      assert.equal(
        shouldAutoPrefillSavedShipping({
          savedAddresses: [US_ADDR],
          currentShipping: empty,
          ...blocker,
        }),
        null
      )
    }
  })

  it('detects proxy payment across owner email, masked card email, and typed form email', () => {
    assert.equal(
      isThirdPartyPayment({
        sessionEmail: 'elena@example.com',
        orderOwnerEmail: 'elena@example.com',
        formEmail: 'elena@example.com',
      }),
      false
    )
    assert.equal(
      isThirdPartyPayment({
        sessionEmail: 'friend@example.com',
        orderOwnerEmail: 'elena@example.com',
      }),
      true
    )
    assert.equal(
      isThirdPartyPayment({
        sessionEmail: 'friend@example.com',
        maskedOwnerEmail: 'e***@example.com',
      }),
      true
    )
    assert.equal(
      isThirdPartyPayment({
        sessionEmail: 'elena@example.com',
        maskedOwnerEmail: 'e***@example.com',
      }),
      false
    )
    assert.equal(
      canOfferSaveAddressToAccount({
        signedIn: true,
        sessionEmail: 'elena@example.com',
        formEmail: 'gift@recipient.com',
      }),
      false
    )
    assert.equal(
      canOfferSaveAddressToAccount({
        signedIn: true,
        sessionEmail: 'elena@example.com',
        formEmail: 'elena@example.com',
      }),
      true
    )
  })

  it('saveAddressToAccountQuietly normalizes phone to E.164 and fails open without throwing', async () => {
    const sent: unknown[] = []
    const ok = await saveAddressToAccountQuietly(
      {
        first_name: 'Elena',
        last_name: 'Rossi',
        address_1: '725 Fifth Ave',
        city: 'New York',
        province: 'NY',
        postal_code: '10022',
        country_code: 'US',
        phone: '(310) 555-2345',
      },
      {
        createAddress: async (payload) => {
          sent.push(payload)
          return { address: US_ADDR }
        },
      }
    )
    assert.equal(ok?.id, US_ADDR.id)
    assert.equal((sent[0] as { phone: string }).phone, '+13105552345')

    const failed = await saveAddressToAccountQuietly(accountAddressToFormShape(US_ADDR), {
      createAddress: async () => {
        throw new Error('upstream down')
      },
    })
    assert.equal(failed, null)

    const merged = upsertSavedAccountAddress([US_ADDR], { ...US_ADDR, city: 'Brooklyn' })
    assert.equal(merged.length, 1)
    assert.equal(merged[0].city, 'Brooklyn')
  })
})

function setupTestWindow(t: TestContext, pathname = '/checkout') {
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const stored = new Map<string, string>()
  const tab = Object.assign(new EventTarget(), {
    location: { pathname, search: '', hash: '', href: `https://shop.365d4u.test${pathname}` },
    history: { state: null, replaceState() {} },
    localStorage: { setItem: (key: string, value: string) => stored.set(key, value), getItem: (key: string) => stored.get(key) ?? null },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
  })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: tab })
  const cleanups: Array<() => void> = []
  t.after(() => {
    while (cleanups.length) cleanups.pop()!()
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  return {
    tab,
    scope: { after: (fn: () => void) => cleanups.push(fn) },
  }
}

describe('Item 907 — /checkout auto-prefill, billing default, quick-switch & default-checked save', () => {
  function mountCartCheckout(
    t: TestContext,
    opts: {
      cartShipping?: Record<string, unknown> | null
      savedAddresses?: AccountAddress[]
      restoredDraft?: Record<string, unknown> | null
      createAccountAddress?: (payload: any) => Promise<{ address: AccountAddress }>
    } = {}
  ) {
    const { scope } = setupTestWindow(t, '/checkout')
    const cart = projectStorefrontCart({
      id: 'cart_item907',
      email: 'elena@example.com',
      currency_code: 'usd',
      total: 120,
      ...(opts.cartShipping !== undefined ? { shipping_address: opts.cartShipping } : {}),
      items: [{ id: 'li_1', variant_id: 'var_1', title: 'Gold Band', quantity: 1, unit_price: 120, total: 120 }],
      shipping_methods: [{ id: 'sm_1', shipping_option_id: 'free_ship', name: 'Free shipping', amount: 0 }],
      region: {
        countries: [
          { iso_2: 'us', display_name: 'United States' },
          { iso_2: 'gb', display_name: 'United Kingdom' },
        ],
      },
    })
    const cartRender = component(scope, 'cart/CartProvider', {
      'next/navigation': { usePathname: () => '/checkout' },
      '@/lib/cart-api': { ...cartApi, fetchCart: async () => ({ cart }) },
    })
    const useCart = () => cartRender().props.value
    cartRender()

    const savedPayloads: unknown[] = []
    const createAccountAddress =
      opts.createAccountAddress ??
      (async (payload: any) => {
        savedPayloads.push(payload)
        return { address: US_ADDR }
      })

    const render = component(scope, 'checkout/CheckoutPageClient', {
      '@/components/cart/CartProvider': { useCart },
      'next/navigation': {
        useRouter: () => ({ replace: () => {}, push: () => {} }),
        useSearchParams: () => new URLSearchParams(),
      },
      './CheckoutLayout': {
        checkoutUI: {},
        SameBillingAddress: 'SameBillingAddress',
      },
      './CheckoutForm': {
        CheckoutAddress: 'CheckoutAddress',
        CheckoutField: 'CheckoutField',
      },
      '@/lib/checkout-draft': {
        restoreCheckoutDraft: async () => opts.restoredDraft ?? null,
        saveCheckoutDraft: async () => true,
        saveCheckoutDraftKeepalive: () => true,
        clearCheckoutDraft: () => {},
        clearCheckoutDraftsByKind: () => {},
        getStoredDraftGenTag: () => null,
        subscribeDraftGenChanged: () => () => {},
        verifyCheckoutDraftGeneration: async () => true,
      },
      '@/lib/account-api': {
        fetchAccountSession: async () => ({
          authenticated: true,
          customer: { id: 'cus_1', email: 'elena@example.com' },
        }),
        fetchAccountAddresses: async () => ({
          addresses: opts.savedAddresses ?? [US_ADDR, UK_ADDR],
        }),
        createAccountAddress,
      },
      '@/lib/cart-api': {
        ...cartApi,
        fetchCheckoutPaymentMethods: async () => ({
          methods: [{ id: 'pp_paypal_paypal', enabled: true }],
          ocean: {},
        }),
        bindCartToAccount: async () => ({ cart }),
        quoteCheckoutDelivery: async () => ({
          cart,
          shipping_options: [{ id: 'free_ship', name: 'Free shipping', amount: '0.00', currency_code: 'usd', is_free: true }],
        }),
        saveCheckoutAddress: async () => ({
          cart,
          shipping_options: [{ id: 'free_ship', name: 'Free shipping', amount: '0.00', currency_code: 'usd', is_free: true }],
        }),
        selectCheckoutShippingOption: async () => ({ cart }),
        prepareCheckoutPayment: async () => {},
        createCheckoutPayment: async () => ({ state: 'completed', order: { id: 'ord_1' } }),
      },
    })

    return { render, savedPayloads }
  }

  it('auto-prefills default shipping, supports one-click switch, auto-fills default billing on uncheck, and defaults save checkbox to true', async (t) => {
    const { render } = mountCartCheckout(t)
    await flush()
    render()
    await flush()
    render()
    await flush()
    const tree = render()

    // 1. Default shipping auto-prefilled
    const shippingNode = find(tree, (n) => n.props.kind === 'shipping')
    assert.equal(shippingNode.props.value.address_1, US_ADDR.address_1)
    assert.equal(shippingNode.props.value.phone, '+13105552345')
    assert.equal(shippingNode.props.value.country_code, 'US')

    // 2. Save checkbox defaults to true
    const saveCheckbox = find(tree, (n) => n.props['data-testid'] === 'save-address-to-account')
    assert.equal(saveCheckbox.props.checked, true)

    // 3. One-click quick-switch pill changes shipping address + international phone
    const ukPill = find(shippingNode.props.topSlot, (n) => n.props?.['data-testid'] === `saved-address-pill-${UK_ADDR.id}`)
    assert.ok(ukPill)
    ukPill.props.onClick()
    await flush(2)
    const afterSwitch = render()
    const switchedShipping = find(afterSwitch, (n) => n.props.kind === 'shipping')
    assert.equal(switchedShipping.props.value.address_1, UK_ADDR.address_1)
    assert.equal(switchedShipping.props.value.country_code, 'GB')
    assert.equal(switchedShipping.props.value.phone, '+447911123456')

    // 4. Unchecking "Same as shipping" auto-prefills explicit default billing address
    const sameBillingNode = find(afterSwitch, (n) => n.type === 'SameBillingAddress')
    sameBillingNode.props.onChange(false)
    await flush(2)
    const afterBilling = render()
    const billingNode = find(afterBilling, (n) => n.props.kind === 'billing')
    assert.equal(billingNode.props.value.address_1, UK_ADDR.address_1)
    assert.equal(billingNode.props.value.country_code, 'GB')
  })

  it('restores unchecked saveAddressToAccount preference from draft and does not overwrite restored shipping', async (t) => {
    const { render } = mountCartCheckout(t, {
      restoredDraft: {
        email: 'elena@example.com',
        shipping: {
          first_name: 'Custom',
          last_name: 'Draft',
          address_1: '999 Draft Blvd',
          address_2: '',
          city: 'Miami',
          province: 'FL',
          postal_code: '33101',
          country_code: 'US',
          phone: '+13055552345',
        },
        sameAddress: true,
        saveAddressToAccount: false,
      },
    })
    await flush()
    render()
    await flush()
    render()
    await flush()
    const tree = render()
    const shippingNode = find(tree, (n) => n.props.kind === 'shipping')
    assert.equal(shippingNode.props.value.address_1, '999 Draft Blvd')
    const saveCheckbox = find(tree, (n) => n.props['data-testid'] === 'save-address-to-account')
    assert.equal(saveCheckbox.props.checked, false)
  })
})

describe('Item 907 — Unified /pay & /payit auto-prefill, third-party guard, and fail-open save', () => {
  function mountUnifiedPay(
    t: TestContext,
    opts: {
      sessionEmail: string | null
      savedAddresses?: AccountAddress[]
      invoiceEmail?: string
      invoiceShipping?: Record<string, unknown> | null
      cardMaskedEmail?: string | null
      isCard?: boolean
      createAccountAddress?: (payload: any) => Promise<{ address: AccountAddress }>
    }
  ) {
    const { scope } = setupTestWindow(t, '/pay/inv_907_tok')
    const created: unknown[] = []
    const submitted: unknown[] = []

    const quote = opts.isCard
      ? {
          target_type: 'payment_card',
          target_revision: 'rev_1',
          display_ref: 'PC-907',
          currency_code: 'usd',
          amount_cents: 15000,
          channels: ['paypal'],
          current: null,
          card: {
            card_no: 'PC-907',
            status: 'open',
            effective_status: 'open',
            currency_code: 'usd',
            total_amount_cents: 15000,
            masked_customer_email: opts.cardMaskedEmail ?? 'e***@example.com',
            expires_at: null,
            ocean_sandbox: true,
            items: [{ id: 'co_1', custom_order_id: 'co_1', title: 'Ring', amount_cents: 15000, suggested_amount_cents: 15000, allow_customer_deselect: false }],
          },
        }
      : {
          target_type: 'invoice',
          target_revision: 'rev_1',
          display_ref: '907',
          currency_code: 'usd',
          amount_cents: 15000,
          channels: ['paypal'],
          current: null,
          invoice: {
            id: 'ord_907',
            status: 'unpaid',
            email: opts.invoiceEmail ?? '',
            shipping_address: opts.invoiceShipping ?? null,
            billing_address: null,
            items: [{ title: 'Ring', quantity: 1, unit_price: 150 }],
            ocean_sandbox: true,
          },
        }

    const render = component(
      scope,
      'checkout/InvoiceCheckoutClient',
      {
        'next/link': { default: 'Link' },
        'lucide-react': new Proxy({}, { get: (_t, prop) => String(prop) }),
        './PaymentContactAddressForm': {
          PaymentAddressFields: 'PaymentAddressFields',
          revealCheckoutControl: () => {},
        },
        './CheckoutLayout': {
          checkoutUI: {},
          SameBillingAddress: 'SameBillingAddress',
        },
        '@/lib/checkout-draft': {
          restoreCheckoutDraft: async () => null,
          saveCheckoutDraft: async () => true,
          saveCheckoutDraftKeepalive: () => true,
          clearCheckoutDraft: () => {},
          subscribeDraftGenChanged: () => () => {},
        },
        '@/lib/account-api': {
          fetchAccountSession: async () =>
            opts.sessionEmail
              ? { authenticated: true, customer: { id: 'cus_1', email: opts.sessionEmail } }
              : { authenticated: false, customer: null },
          fetchAccountAddresses: async () =>
            opts.sessionEmail
              ? { addresses: opts.savedAddresses ?? [US_ADDR, UK_ADDR] }
              : (() => {
                  throw new storeApi.StoreApiError(401, 'UNAUTHORIZED', 'Guest')
                })(),
          createAccountAddress:
            opts.createAccountAddress ??
            (async (payload: any) => {
              created.push(payload)
              return { address: US_ADDR }
            }),
        },
        './unified/useUnifiedPaymentFlow': {
          useUnifiedPaymentFlow: () => ({
            quote,
            current: null,
            ready: true,
            busy: false,
            error: '',
            inlineCard: null,
            setInlineCard: () => {},
            submit: async (sub: unknown, beforeDispatch?: () => Promise<unknown>) => {
              await beforeDispatch?.()
              submitted.push(sub)
            },
            switchMethod: () => {},
            refresh: async () => true,
            confirm: async () => {},
            decline: () => {},
            invalidate: () => {},
            setError: () => {},
          }),
        },
        '@/lib/invoice-api': invoiceApi,
        '@/lib/store-api': { ...storeApi, subscribePaymentSessionChanges: () => () => {} },
        '@/lib/tracking': {
          classifyCardFrameFailure: () => ({ failureStage: 'gateway_declined', failureCode: 'declined' }),
          classifySessionInitFailureCode: () => 'session_error',
          mapValidationFieldToFailureCode: () => 'invalid_form',
          resolveCardOrderSource: () => 'custom_card',
          resolveCardViewState: () => 'first_open',
          safeTrackPaymentAttemptFailed: () => {},
          safeTrackPaymentCardViewed: () => {},
          safeTrackPaymentMethodSelected: () => {},
          safeTrackPaymentSubmit: () => {},
          trackConfirmedPurchases: () => {},
        },
      },
      'UnifiedCheckout'
    )

    const props = opts.isCard
      ? { token: 'tok_card_907', cardTarget: { kind: 'payment_card' as const, token: 'tok_card_907' } }
      : { token: 'inv_907_tok' }
    return { render: () => render(props), created, submitted }
  }

  it('auto-prefills owner invoice, allows one-click switch, and silently saves address fail-open on submit', async (t) => {
    let saveAttempted = 0
    const { render, submitted } = mountUnifiedPay(t, {
      sessionEmail: 'elena@example.com',
      invoiceEmail: 'elena@example.com',
      createAccountAddress: async () => {
        saveAttempted++
        throw new Error('simulated address book outage')
      },
    })
    const tree = await settleRender(() => render())

    const shippingFields = find(tree, (n) => n.type === 'PaymentAddressFields' && n.props.kind === 'shipping')
    assert.equal(shippingFields.props.address.address_1, US_ADDR.address_1)
    assert.equal(shippingFields.props.address.phone, '+13105552345')

    // One-click switch pill updates shipping address & international phone
    const ukPill = find(shippingFields.props.topSlot, (n) => n.props?.['data-testid'] === `saved-address-pill-${UK_ADDR.id}`)
    assert.ok(ukPill)
    ukPill.props.onClick()
    await flush(2)
    const afterSwitch = render()
    const switchedFields = find(afterSwitch, (n) => n.type === 'PaymentAddressFields' && n.props.kind === 'shipping')
    assert.equal(switchedFields.props.address.address_1, UK_ADDR.address_1)
    assert.equal(switchedFields.props.address.phone, '+447911123456')

    const saveCheckbox = find(afterSwitch, (n) => n.props['data-testid'] === 'save-address-to-account')
    assert.equal(saveCheckbox.props.checked, true)

    // Submit payment: even when createAccountAddress throws, payment submit still completes (fail-open)!
    const form = find(afterSwitch, (n) => n.type === 'form')
    form.props.onSubmit({ preventDefault() {} })
    await flush(6)
    assert.equal(saveAttempted, 1)
    assert.equal(submitted.length, 1)
  })

  it('never auto-overwrites recipient or offers save checkbox for third-party proxy payer on invoice or card', async (t) => {
    const invoiceProxy = mountUnifiedPay(t, {
      sessionEmail: 'friend@other.com',
      invoiceEmail: 'elena@example.com',
    })
    invoiceProxy.render()
    await flush()
    invoiceProxy.render()
    await flush()
    const invTree = invoiceProxy.render()
    const invShipping = find(invTree, (n) => n.type === 'PaymentAddressFields' && n.props.kind === 'shipping')
    assert.equal(invShipping.props.address.address_1, '')
    assert.equal(
      findAll(invTree, (n) => n.props?.['data-testid'] === 'save-address-to-account').length,
      0
    )

    const cardProxy = mountUnifiedPay(t, {
      sessionEmail: 'friend@other.com',
      isCard: true,
      cardMaskedEmail: 'e***@example.com',
    })
    cardProxy.render()
    await flush()
    cardProxy.render()
    await flush()
    const cardTree = cardProxy.render()
    const cardShipping = find(cardTree, (n) => n.type === 'PaymentAddressFields' && n.props.kind === 'shipping')
    assert.equal(cardShipping.props.address.address_1, '')
    assert.equal(
      findAll(cardTree, (n) => n.props?.['data-testid'] === 'save-address-to-account').length,
      0
    )
  })

  it('never auto-overwrites an invoice that already has a server prefilled shipping address', async (t) => {
    const { render } = mountUnifiedPay(t, {
      sessionEmail: 'elena@example.com',
      invoiceEmail: 'elena@example.com',
      invoiceShipping: {
        first_name: 'Elena',
        last_name: 'Rossi',
        address_1: '500 Existing Invoice Way',
        city: 'Boston',
        province: 'MA',
        postal_code: '02108',
        country_code: 'US',
        phone: '+16175552345',
      },
    })
    render()
    await flush()
    render()
    await flush()
    const tree = render()
    const shippingFields = find(tree, (n) => n.type === 'PaymentAddressFields' && n.props.kind === 'shipping')
    assert.equal(shippingFields.props.address.address_1, '500 Existing Invoice Way')
  })

  it('legacy InvoiceCheckoutClient (/pay & /payit rollback mode) auto-prefills owner invoice and blocks proxy payer', async (t) => {
    const mountLegacyInvoice = (sessionEmail: string, invoiceEmail: string) => {
      const { scope } = setupTestWindow(t, '/pay/inv_legacy_907')
      return component(scope, 'InvoiceCheckoutClient', {
        'next/link': { default: 'Link' },
        'lucide-react': new Proxy({}, { get: (_t, prop) => String(prop) }),
        './checkout/PaymentContactAddressForm': {
          PaymentAddressFields: 'PaymentAddressFields',
          revealCheckoutControl: () => {},
        },
        './PaymentContactAddressForm': {
          PaymentAddressFields: 'PaymentAddressFields',
          revealCheckoutControl: () => {},
        },
        './checkout/CheckoutLayout': { checkoutUI: {}, SameBillingAddress: 'SameBillingAddress' },
        './CheckoutLayout': { checkoutUI: {}, SameBillingAddress: 'SameBillingAddress' },
        '@/lib/checkout-draft': {
          restoreCheckoutDraft: async () => null,
          saveCheckoutDraft: async () => true,
          saveCheckoutDraftKeepalive: () => true,
          clearCheckoutDraft: () => {},
          subscribeDraftGenChanged: () => () => {},
        },
        '@/lib/account-api': {
          fetchAccountSession: async () => ({ authenticated: true, customer: { id: 'cus_1', email: sessionEmail } }),
          fetchAccountAddresses: async () => ({ addresses: [US_ADDR, UK_ADDR] }),
          createAccountAddress: async () => ({ address: US_ADDR }),
        },
        '@/lib/invoice-api': {
          ...invoiceApi,
          fetchInvoiceByToken: async () => ({
            invoice: {
              id: 'ord_legacy_907',
              display_id: 907,
              status: 'unpaid',
              email: invoiceEmail,
              amount: 150,
              currency_code: 'usd',
              shipping_address: null,
              billing_address: null,
              items: [{ title: 'Ring', quantity: 1, unit_price: 150 }],
              payment_choice: { provider_id: 'pp_paypal_paypal', version: 1 },
              payment_config: { ocean_sandbox: true },
              ocean_allowed: true,
              payment_path: '/pay/inv_legacy_907',
            },
          }),
        },
        '@/lib/store-api': { ...storeApi, subscribePaymentSessionChanges: () => () => {} },
        '@/lib/tracking': {
          classifyCardFrameFailure: () => ({ failureStage: 'gateway_declined', failureCode: 'declined' }),
          classifySessionInitFailureCode: () => 'session_error',
          mapValidationFieldToFailureCode: () => 'invalid_form',
          resolveCardViewState: () => 'first_open',
          safeTrackPaymentAttemptFailed: () => {},
          safeTrackPaymentCardViewed: () => {},
          safeTrackPaymentMethodSelected: () => {},
          safeTrackPaymentSubmit: () => {},
          trackConfirmedPurchases: () => {},
        },
      })
    }

    const ownerRender = mountLegacyInvoice('elena@example.com', 'elena@example.com')
    const ownerTree = await settleRender(() => ownerRender({ token: 'inv_legacy_907' }))
    const ownerShipping = find(ownerTree, (n) => n.type === 'PaymentAddressFields' && n.props.kind === 'shipping')
    assert.equal(ownerShipping.props.address.address_1, US_ADDR.address_1)
    assert.equal(find(ownerTree, (n) => n.props?.['data-testid'] === 'save-address-to-account').props.checked, true)

    const proxyRender = mountLegacyInvoice('friend@other.com', 'elena@example.com')
    const proxyTree = await settleRender(() => proxyRender({ token: 'inv_legacy_907' }))
    const proxyShipping = find(proxyTree, (n) => n.type === 'PaymentAddressFields' && n.props.kind === 'shipping')
    assert.equal(proxyShipping.props.address.address_1, '')
    assert.equal(findAll(proxyTree, (n) => n.props?.['data-testid'] === 'save-address-to-account').length, 0)
  })
})

describe('Item 907 — /account/addresses PhoneNumberInput upgrade & payment-grade validation', () => {
  it('renders PhoneNumberInput, removes fictional 555-0194 placeholder, validates US/CA + E.164, and normalizes phone on save', async (t) => {
    const { scope } = setupTestWindow(t, '/account/addresses')
    const createdPayloads: unknown[] = []
    const render = component(
      scope,
      'account/AccountAddressesClient',
      {
        '@/components/checkout/PhoneNumberInput': { PhoneNumberInput: 'PhoneNumberInput' },
        '@/components/ui/Alert': { Alert: 'Alert' },
        '@/components/ui/Badge': { Badge: 'Badge' },
        '@/components/ui/Button': { Button: 'Button' },
        '@/components/ui/Card': { Card: 'Card' },
        '@/components/ui/Input': { Input: 'Input', Select: 'Select' },
        '@/lib/countries': {
          findCountryByCode: (c: string) => ({ code: c, name: c }),
          PRIMARY_COUNTRIES: [{ code: 'US', name: 'United States' }, { code: 'GB', name: 'United Kingdom' }],
          OTHER_COUNTRIES: [],
        },
        '@/lib/us-states': { states: { NY: 'New York', CA: 'California' } },
        '@/lib/account-api': {
          ...accountApi,
          fetchAccountAddresses: async () => ({ addresses: [] }),
          createAccountAddress: async (payload: unknown) => {
            createdPayloads.push(payload)
            return { address: US_ADDR }
          },
          updateAccountAddress: async () => ({ address: US_ADDR }),
          deleteAccountAddress: async () => ({ ok: true }),
        },
        '@/lib/checkout-validation': checkoutValidation,
      },
      'AddressesContent'
    )

    const ctx = {
      customer: { id: 'cus_1', email: 'elena@example.com', first_name: 'Elena', last_name: 'Rossi', phone: null },
      redirectToLogin: () => {},
    }
    render({ ctx })
    await flush()

    // Open create form
    const addBtn = find(render({ ctx }), (n) => n.type === 'Button' && collectText(n).includes('Add New Address'))
    addBtn.props.onClick()
    await flush(2)
    let tree = render({ ctx })

    // PhoneNumberInput mounted with countryCode sync & maxLength 50
    const phoneInput = find(tree, (n) => n.type === 'PhoneNumberInput' && n.props?.id === 'addr-phone')
    assert.ok(phoneInput)
    assert.equal(phoneInput.props.countryCode, 'US')
    assert.equal(phoneInput.props.maxLength, 50)
    assert.equal(phoneInput.props.required, true)

    // Submitting with invalid fictional phone & missing US state/ZIP blocks save and sets field-level errors
    find(tree, (n) => n.props?.id === 'addr-line1').props.onChange({ target: { value: '725 Fifth Ave' } })
    find(tree, (n) => n.props?.id === 'addr-city').props.onChange({ target: { value: 'New York' } })
    phoneInput.props.onChange('212-555-0194')
    await flush(2)
    tree = render({ ctx })
    await find(tree, (n) => n.type === 'form').props.onSubmit({ preventDefault() {} })
    await flush(2)
    assert.equal(createdPayloads.length, 0)
    tree = render({ ctx })
    assert.equal(find(tree, (n) => n.props?.id === 'addr-province').props.error, 'Select a state.')
    assert.equal(find(tree, (n) => n.props?.id === 'addr-postal').props.error, 'Enter your ZIP code.')
    assert.ok(find(tree, (n) => n.props?.id === 'addr-phone').props.error)

    // Fix US state, ZIP, and valid SMS-reachable phone -> submits normalized E.164!
    find(tree, (n) => n.props?.id === 'addr-province').props.onChange({ target: { value: 'NY' } })
    find(tree, (n) => n.props?.id === 'addr-postal').props.onChange({ target: { value: '10022' } })
    find(tree, (n) => n.props?.id === 'addr-phone').props.onChange('(310) 555-2345')
    await flush(2)
    tree = render({ ctx })
    await find(tree, (n) => n.type === 'form').props.onSubmit({ preventDefault() {} })
    await flush(2)
    assert.equal(createdPayloads.length, 1)
    assert.equal((createdPayloads[0] as { phone: string }).phone, '+13105552345')
  })

  it('keeps SavedAddressQuickPicker monochrome solid with zero backdrop-blur, fixed bottom-0, or fictional placeholder', () => {
    const pickerSource = readFileSync(
      path.join(WEB_ROOT, 'src/components/checkout/SavedAddressQuickPicker.tsx'),
      'utf8'
    )
    assert.equal(pickerSource.includes('backdrop-blur'), false)
    assert.equal(pickerSource.includes('fixed bottom-0'), false)
    const addressesSource = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountAddressesClient.tsx'),
      'utf8'
    )
    assert.equal(addressesSource.includes('555-0194'), false)
    assert.equal(addressesSource.includes('PhoneNumberInput'), true)
  })
})

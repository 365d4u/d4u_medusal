import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  resolvePaymentCardChannelLabel,
  resolvePaymentCardChannels,
} from '../src/lib/store-api.ts'
import { deriveDepositCardPolicy } from '../src/lib/deposit-checkout-policy.ts'
import {
  resolveInvoicePaymentMethods,
  type PublicInvoiceView,
} from '../src/lib/invoice-api.ts'

const WEB_SRC = path.resolve(import.meta.dirname, '..', 'src')

describe('Item 1159: storefront payment settings alignment across /checkout, /pay, /payit, and /account/orders', () => {
  it('deriveDepositCardPolicy and resolvePaymentCardChannels preserve custom admin order, labels, and Klarna/Afterpay disable flags', () => {
    const policy = deriveDepositCardPolicy({
      methods: [
        { id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Afterpay 4x', enabled: true },
        { id: 'pp_oceanpayment_oceanpayment', label: 'Credit / Debit Card', enabled: true },
        { id: 'pp_paypal_paypal', label: 'PayPal Wallet', enabled: true },
        { id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Klarna Flex', enabled: false },
        { id: 'pp_oceanpayment-applepay_oceanpayment', label: 'Apple Pay Express', enabled: true },
      ],
      ocean: { enabled: false, threshold: 1000, currency: 'usd' },
      ocean_sandbox: false,
      applepay_enabled: true,
      applepay_hosted: true,
      ocean_embedded: { enabled: true, applepay_enabled: false, sandbox: false },
    })

    assert.ok(policy)
    assert.deepEqual(policy.order, [
      'afterpay',
      'ocean_card',
      'paypal_ppcp',
      'klarna',
      'ocean_applepay',
    ])
    assert.deepEqual(policy.labels, {
      afterpay: 'Afterpay 4x',
      ocean_card: 'Credit / Debit Card',
      paypal_ppcp: 'PayPal Wallet',
      klarna: 'Klarna Flex',
      ocean_applepay: 'Apple Pay Express',
    })

    const resolved = resolvePaymentCardChannels({
      policy,
      currencyCode: 'usd',
      billingCountry: 'US',
      applePaySupported: false,
    })
    assert.deepEqual(
      resolved.map((c) => c.id),
      ['afterpay', 'ocean_card', 'paypal_ppcp', 'ocean_applepay']
    )

    assert.equal(
      resolvePaymentCardChannelLabel(policy, 'afterpay', 'Afterpay'),
      'Afterpay 4x'
    )
    assert.equal(
      resolvePaymentCardChannelLabel(policy, 'paypal_ppcp', 'PayPal'),
      'PayPal Wallet'
    )
    assert.equal(
      resolvePaymentCardChannelLabel(null, 'paypal_ppcp', 'PayPal'),
      'PayPal'
    )
  })

  it('resolveInvoicePaymentMethods preserves backend order and custom admin labels for all 5 methods including hosted Apple Pay', () => {
    const invoice: PublicInvoiceView = {
      id: 'ord_inv_1159',
      display_id: 201159,
      created_at: '2027-01-01T00:00:00.000Z',
      amount: 320,
      currency_code: 'usd',
      status: 'unpaid',
      email: 'client@example.com',
      items: [{ title: 'Custom Cuban Ring', quantity: 1, unit_price: 320 }],
      payment_choice: { provider_id: 'pp_paypal_paypal', version: 0 },
      ocean_allowed: true,
      payment_methods: [
        { id: 'pp_oceanpayment-applepay_oceanpayment', label: 'Apple Pay Instant', enabled: true },
        { id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Afterpay 4x', enabled: true },
        { id: 'pp_oceanpayment_oceanpayment', label: 'Card Checkout', enabled: true },
        { id: 'pp_paypal_paypal', label: 'PayPal Express', enabled: true },
        { id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Klarna Disabled', enabled: false },
      ],
      payment_config: {
        ocean_sandbox: false,
        applepay_enabled: true,
        applepay_hosted: true,
      },
      payment_path: '/pay/inv_test',
    }

    const resolved = resolveInvoicePaymentMethods(invoice, false, 'US')
    assert.deepEqual(
      resolved.map((m) => ({ id: m.id, label: m.label })),
      [
        { id: 'pp_oceanpayment-applepay_oceanpayment', label: 'Apple Pay Instant' },
        { id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Afterpay 4x' },
        { id: 'pp_oceanpayment_oceanpayment', label: 'Card Checkout' },
        { id: 'pp_paypal_paypal', label: 'PayPal Express' },
      ]
    )
  })

  it('Checkout, Unified/Legacy Invoice, Card, Selector, and OrderDetail source files consume backend order and labels without hardcoded sort overrides', () => {
    const checkoutSrc = readFileSync(
      path.join(WEB_SRC, 'components/checkout/CheckoutPageClient.tsx'),
      'utf8'
    )
    assert.equal(checkoutSrc.includes('.sort((a, b) => order.indexOf(a.id)'), false)
    assert.ok(checkoutSrc.includes('method.label?.trim() || fallbackLabel'))

    const unifiedInvoiceSrc = readFileSync(
      path.join(WEB_SRC, 'components/checkout/InvoiceCheckoutClient.tsx'),
      'utf8'
    )
    assert.ok(
      unifiedInvoiceSrc.includes('quote?.channel_labels?.[method.channel]?.trim() || fallbackLabel')
    )

    const legacyInvoiceSrc = readFileSync(
      path.join(WEB_SRC, 'components/InvoiceCheckoutClient.tsx'),
      'utf8'
    )
    assert.equal(legacyInvoiceSrc.includes('methodOrder.indexOf(a.id)'), false)
    assert.ok(legacyInvoiceSrc.includes('method.label?.trim() || fallbackLabel'))

    const cardCheckoutSrc = readFileSync(
      path.join(WEB_SRC, 'components/CardCheckoutClient.tsx'),
      'utf8'
    )
    assert.ok(cardCheckoutSrc.includes('card.payment_policy?.labels?.[channel.id]?.trim()'))

    const selectorSrc = readFileSync(
      path.join(WEB_SRC, 'components/PaymentMethodSelector.tsx'),
      'utf8'
    )
    assert.ok(selectorSrc.includes('paymentPolicy?.labels?.[channel.id]?.trim()'))

    const orderDetailSrc = readFileSync(
      path.join(WEB_SRC, 'components/OrderDetailClient.tsx'),
      'utf8'
    )
    assert.ok(orderDetailSrc.includes('fetchStorePaymentPolicy'))
    assert.ok(orderDetailSrc.includes('paymentPolicy={paymentPolicy}'))
  })
})

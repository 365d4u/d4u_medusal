import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as formatLib from '../src/lib/format.ts'
import * as installmentsLib from '../src/lib/installments.ts'
import * as invoiceApiLib from '../src/lib/invoice-api.ts'
import * as storeApiLib from '../src/lib/store-api.ts'
import * as unifiedPaymentLib from '../src/lib/unified-payment.ts'

const srcRoot = join(import.meta.dirname, '..', 'src')
const readSrc = (rel: string) => readFileSync(join(srcRoot, rel), 'utf8')

async function loadTsxModule<T>(
  relPath: string,
  mocks: Record<string, unknown>
): Promise<T> {
  const { default: ts } = await import('typescript')
  const source = readFileSync(new URL(relPath, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  })
  const mod: { exports: T } = { exports: {} as T }
  new Function('require', 'module', 'exports', 'React', outputText)(
    (specifier: string) => {
      if (specifier in mocks) return mocks[specifier]
      throw new Error(`Unmocked import "${specifier}" in ${relPath}`)
    },
    mod,
    mod.exports,
    React
  )
  return mod.exports
}

const sharedMocks = {
  react: React,
  'lucide-react': {
    CheckCircle2: () => React.createElement('svg', { 'data-icon': 'check-circle-2' }),
    Clock: () => React.createElement('svg', { 'data-icon': 'clock' }),
    ShieldCheck: () => React.createElement('svg', { 'data-icon': 'shield-check' }),
  },
  '@/components/layout/PageContainer': {
    PageContainer: ({ children }: { children?: React.ReactNode }) =>
      React.createElement('div', { 'data-ui': 'page-container' }, children),
  },
  '@/components/tracking/TrackedContactLink': {
    TrackedContactLink: ({
      href,
      children,
      className,
    }: {
      href: string
      children?: React.ReactNode
      className?: string
    }) => React.createElement('a', { href, className }, children),
  },
  '@/components/ui/Badge': {
    Badge: ({
      variant,
      children,
      className,
    }: {
      variant?: string
      children?: React.ReactNode
      className?: string
    }) => React.createElement('span', { 'data-badge-variant': variant, className }, children),
  },
  '@/components/ui/Button': {
    Button: ({ children }: { children?: React.ReactNode }) =>
      React.createElement('button', { type: 'button' }, children),
    ButtonLink: ({
      href,
      variant,
      children,
      className,
    }: {
      href: string
      variant?: string
      children?: React.ReactNode
      className?: string
    }) => React.createElement('a', { href, 'data-button-variant': variant, className }, children),
  },
  '@/components/ui/Card': {
    Card: ({
      children,
      className,
      ...rest
    }: {
      children?: React.ReactNode
      className?: string
      [key: string]: unknown
    }) => React.createElement('div', { className, ...rest }, children),
  },
  '@/content/pages/contact-config': {
    SITE_CONTACT_CONFIG: {
      email: { href: 'mailto:support@365d4u.com', displayValue: 'support@365d4u.com' },
    },
  },
  '@/lib/format': formatLib,
  '@/lib/installments': installmentsLib,
  '@/lib/invoice-api': invoiceApiLib,
  '@/lib/store-api': storeApiLib,
  '@/lib/unified-payment': unifiedPaymentLib,
  '@/lib/invoice-return-redirect': {
    isSafeInvoicePaymentPath: () => true,
  },
  '@/lib/tracking': {
    safeTrackPaymentAttemptFailed: () => {},
  },
  './UnifiedCheckoutLayout': {
    UnifiedCheckoutLoadingState: ({ title }: { title: string }) =>
      React.createElement('div', { 'data-ui': 'loading' }, title),
    UnifiedCheckoutStatusCard: ({
      testId,
      badge,
      title,
      body,
      actions,
    }: {
      testId?: string
      badge?: { label: string; variant?: string }
      title: string
      body: React.ReactNode
      actions?: React.ReactNode
    }) =>
      React.createElement(
        'div',
        { 'data-testid': testId, 'data-ui': 'status-card' },
        badge ? React.createElement('span', { 'data-badge-variant': badge.variant }, badge.label) : null,
        React.createElement('h1', null, title),
        React.createElement('p', null, body),
        actions
      ),
  },
}

describe('Item 1030: /payit & /pay/inv_ paid receipt alignment + Klarna/Afterpay 80000 confirmation card', () => {
  it('removes legacy red-box warning styling (#d20d0d / #fff1f1 / #cf1010) and backdrop-blur from InvoiceReceipt', () => {
    const receiptSrc = readSrc('components/invoice/InvoiceReceipt.tsx')

    assert.equal(
      existsSync(join(srcRoot, 'components/invoice/InvoiceReceipt.module.css')),
      false,
      'Legacy Woo InvoiceReceipt.module.css must be removed'
    )
    assert.equal(receiptSrc.includes('#d20d0d'), false)
    assert.equal(receiptSrc.includes('#fff1f1'), false)
    assert.equal(receiptSrc.includes('#cf1010'), false)
    assert.equal(receiptSrc.includes('backdrop-blur'), false)
    assert.equal(receiptSrc.includes("approved ? '✓' : '!'"), false)
    assert.equal(receiptSrc.includes('<table'), false, 'Legacy Woo <table> must be replaced with clean list rows')
  })

  it('renders luxury InvoiceReceipt in both return and reopen variants without red warning or internal IDs', async () => {
    const { InvoiceReceipt, InvoiceAlreadyPaid } = await loadTsxModule<{
      InvoiceReceipt: React.FC<{ invoice: invoiceApiLib.PublicInvoiceView; variant?: 'return' | 'reopen' }>
      InvoiceAlreadyPaid: React.FC<{ number: number; receiptPath: string }>
    }>('../src/components/invoice/InvoiceReceipt.tsx', sharedMocks)

    const sampleInvoice: invoiceApiLib.PublicInvoiceView = {
      id: 'order_internal_secret_999',
      display_id: 201755,
      created_at: '2026-12-20T04:00:00.000Z',
      amount: 100,
      currency_code: 'usd',
      status: 'paid',
      email: 'alex@example.com',
      payment_choice: { provider_id: 'pp_oceanpayment-klarna_oceanpayment', version: 1 },
      ocean_allowed: true,
      payment_path: '/pay/inv_201755.secret',
      receipt_payment: {
        provider_id: 'pp_oceanpayment-klarna_oceanpayment',
        paid_at: '2026-12-20T06:00:17.200Z',
        held_at: '2026-12-20T05:00:59.951Z',
        time_basis: 'receipt_received_at',
      },
      items: [
        { title: 'Custom 18K Gold Signet Ring', quantity: 1, unit_price: 100 },
      ],
      customer_note: 'Engrave inside: Forever 365',
      billing_address: {
        first_name: 'Alex',
        last_name: 'Morgan',
        address_1: '100 Fifth Ave',
        city: 'New York',
        province: 'NY',
        postal_code: '10011',
        country_code: 'US',
      },
    }

    const reopenHtml = renderToStaticMarkup(
      React.createElement(InvoiceReceipt, { invoice: sampleInvoice, variant: 'reopen' })
    )
    assert.match(reopenHtml, /data-testid="invoice-paid-receipt"/)
    assert.match(reopenHtml, /data-receipt-variant="reopen"/)
    assert.match(reopenHtml, /Order Confirmed/)
    assert.match(reopenHtml, /Payment Confirmed/)
    assert.match(reopenHtml, /Your payment was successful and this payment link has already been paid in full\./)
    assert.match(reopenHtml, /#201755/)
    assert.match(reopenHtml, /\$100\.00/)
    assert.match(reopenHtml, /Klarna/)
    assert.match(reopenHtml, /Custom 18K Gold Signet Ring/)
    assert.match(reopenHtml, /Engrave inside: Forever 365/)
    assert.match(reopenHtml, /100 Fifth Ave/)
    assert.match(reopenHtml, /href="\/contact"[^>]*>Message Us<\/a>/)
    assert.match(reopenHtml, /href="\/"[^>]*>Continue Shopping<\/a>/)
    assert.equal(reopenHtml.includes('order_internal_secret_999'), false, 'Internal order ID must never render')
    assert.equal(reopenHtml.includes('backdrop-blur'), false)
    assert.equal(reopenHtml.includes('#d20d0d'), false)
    assert.equal(reopenHtml.includes('#fff1f1'), false)
    assert.equal(reopenHtml.includes('#cf1010'), false)
    assert.equal(reopenHtml.includes('<table'), false)

    // Fallback InvoiceAlreadyPaid export is also non-red luxury green confirmation card
    const alreadyPaidHtml = renderToStaticMarkup(
      React.createElement(InvoiceAlreadyPaid, {
        number: 201755,
        receiptPath: '/pay/inv_201755.secret/thank-you',
      })
    )
    assert.match(alreadyPaidHtml, /Order #201755 Paid/)
    assert.match(alreadyPaidHtml, /data-badge-variant="success"/)
    assert.match(alreadyPaidHtml, /Message Us/)
    assert.equal(alreadyPaidHtml.includes('#d20d0d'), false)
    assert.equal(alreadyPaidHtml.includes('#fff1f1'), false)
  })

  it('renders InvoiceReceipt in-place for paid invoices in both unified and legacy InvoiceCheckoutClient (preserving /thank-you compatibility)', () => {
    const unifiedSrc = readSrc('components/checkout/InvoiceCheckoutClient.tsx')
    const legacySrc = readSrc('components/InvoiceCheckoutClient.tsx')
    const thankYouPageSrc = readSrc('app/pay/[token]/thank-you/page.tsx')

    assert.equal(unifiedSrc.includes('<InvoiceAlreadyPaid'), false)
    assert.equal(legacySrc.includes('<InvoiceAlreadyPaid'), false)
    assert.match(unifiedSrc, /<InvoiceReceipt invoice=\{invoice\} variant=\{variant\} \/>/)
    assert.match(legacySrc, /<InvoiceReceipt invoice=\{invoice\} variant=\{variant\} \/>/)
    assert.match(thankYouPageSrc, /receiptMode/)
  })

  it('renders unified green Payment Approved confirmation card for ocean_80000 and keeps paypal_pending distinct', async () => {
    const returnMod = await loadTsxModule<{
      PaymentProgress: React.FC<{
        view: unifiedPaymentLib.PaymentView
        refresh: () => void
        orderReference?: string | null
      }>
      formatApprovedAmount: (cents: number, currency: string) => string
      formatApprovedChannelLabel: (channel?: string | null) => string
      sanitizeApprovedOrderReference: (ref?: string | null) => string | null
    }>('../src/components/checkout/unified/UnifiedPaymentReturnClient.tsx', sharedMocks)

    const baseView: unifiedPaymentLib.PaymentView = {
      version: 1,
      ref: 'upi_1030_test',
      platform: 'web',
      target_type: 'invoice',
      status: 'awaiting_clearing',
      channel: 'klarna',
      amount_cents: 10000,
      currency_code: 'usd',
      clearing_kind: 'ocean_80000',
      safe_to_retry: false,
      error: null,
      next_action: { type: 'none' },
      receipt: null,
      expires_at: '2026-12-30T12:00:00.000Z',
    }

    const klarnaHtml = renderToStaticMarkup(
      React.createElement(returnMod.PaymentProgress, {
        view: baseView,
        refresh: () => {},
        orderReference: 'Order #201755',
      })
    )
    assert.match(klarnaHtml, /data-testid="payment-progress"/)
    assert.match(klarnaHtml, /data-payment-clearing="ocean_80000"/)
    assert.match(klarnaHtml, /Payment Approved/)
    assert.match(klarnaHtml, /Thank You! Your Payment Is Confirmed/)
    assert.match(klarnaHtml, /Your Klarna payment has been approved\./)
    assert.match(klarnaHtml, /Order #201755/)
    assert.match(klarnaHtml, /\$100\.00 USD/)
    assert.match(klarnaHtml, /Approved · Auto-Settling/)
    assert.match(klarnaHtml, /Continue Shopping/)
    assert.match(klarnaHtml, /Need assistance with your order\?[\s\S]*?href="\/contact"[^>]*>Message Us<\/a>/)
    assert.equal(klarnaHtml.includes('Refresh Status'), false, 'ocean_80000 must not show anxious Refresh Status button')
    assert.equal(klarnaHtml.includes('backdrop-blur'), false)
    assert.equal(klarnaHtml.includes('fixed bottom-0'), false)

    // Cart ocean_80000 without public order number hides Order Reference cleanly and never leaks cart ID
    const cartHtml = renderToStaticMarkup(
      React.createElement(returnMod.PaymentProgress, {
        view: { ...baseView, target_type: 'cart', channel: 'afterpay' },
        refresh: () => {},
        orderReference: 'cart_01INTERNAL',
      })
    )
    assert.match(cartHtml, /Your Afterpay payment has been approved\./)
    assert.equal(cartHtml.includes('cart_01INTERNAL'), false)
    assert.equal(cartHtml.includes('Order Reference'), false)

    // paypal_pending stays distinct: Your Payment Is Being Processed + Refresh Status, NOT green confirmation card
    const paypalHtml = renderToStaticMarkup(
      React.createElement(returnMod.PaymentProgress, {
        view: { ...baseView, channel: 'paypal', clearing_kind: 'paypal_pending' },
        refresh: () => {},
      })
    )
    assert.match(paypalHtml, /Your Payment Is Being Processed/)
    assert.match(paypalHtml, /Refresh Status/)
    assert.equal(paypalHtml.includes('Thank You! Your Payment Is Confirmed'), false)
    assert.equal(paypalHtml.includes('Approved · Auto-Settling'), false)

    // Helper assertions
    assert.equal(returnMod.formatApprovedChannelLabel('klarna'), 'Klarna')
    assert.equal(returnMod.formatApprovedChannelLabel('afterpay'), 'Afterpay')
    assert.equal(returnMod.formatApprovedChannelLabel('pp_oceanpayment-klarna_oceanpayment'), 'Klarna')
    assert.equal(returnMod.formatApprovedChannelLabel('pp_oceanpayment-afterpay_oceanpayment'), 'Afterpay')
    assert.equal(returnMod.formatApprovedAmount(10000, 'usd'), '$100.00 USD')
    assert.equal(returnMod.formatApprovedAmount(135050, 'usd'), '$1,350.50 USD')

    assert.equal(returnMod.sanitizeApprovedOrderReference('201755'), 'Order #201755')
    assert.equal(returnMod.sanitizeApprovedOrderReference('Order #201755'), 'Order #201755')
    assert.equal(returnMod.sanitizeApprovedOrderReference('CD26DEC0709'), 'Order CD26DEC0709')
    assert.equal(returnMod.sanitizeApprovedOrderReference('CC-709'), null)
    assert.equal(returnMod.sanitizeApprovedOrderReference('CC_12345'), null)
    assert.equal(returnMod.sanitizeApprovedOrderReference('CO_550e8400-e29b-41d4-a716-446655440001'), null)
    assert.equal(returnMod.sanitizeApprovedOrderReference('550e8400-e29b-41d4-a716-446655440000'), null)
    assert.equal(returnMod.sanitizeApprovedOrderReference('cart_01ABC'), null)
    assert.equal(returnMod.sanitizeApprovedOrderReference('inv_201755.abc'), null)
    assert.equal(returnMod.sanitizeApprovedOrderReference('upi_123'), null)

    const unifiedCheckoutSrc = readSrc('components/checkout/InvoiceCheckoutClient.tsx')
    assert.match(
      unifiedCheckoutSrc,
      /if \(invoice\?\.status === 'approved'\)[\s\S]*?<InstallmentApprovedCard/
    )
  })
})

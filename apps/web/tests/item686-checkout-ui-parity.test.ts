import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import type { PaymentBrandBadgeId } from '../src/components/payments/PaymentBrandBadges.tsx'
import {
  FOOTER_PAYMENT_BADGES,
  getActiveFooterPaymentBadges,
} from '../src/lib/payment-methods-registry.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')
const read = (rel: string) => readFileSync(path.join(WEB_ROOT, 'src', rel), 'utf8')

function loadTranspiledModule<T>(
  rel: string,
  mocks: Record<string, unknown>
): T {
  const source = read(rel)
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  })
  const mod = { exports: {} as T }
  const req = (spec: string) => {
    if (spec === 'react') return React
    if (spec in mocks) return mocks[spec]
    throw new Error(`Unexpected import ${spec} in ${rel}`)
  }
  new Function('require', 'module', 'exports', 'React', outputText)(
    req,
    mod,
    mod.exports,
    React
  )
  return mod.exports
}

describe('Item 686: 3-page checkout pixel-level UI parity + unified footer vector badges (Style B)', () => {
  it('provides all 14 uniform vector badges (12 payment + 2 security) and removes Visa Electron and cash.svg', () => {
    const expectedIds: PaymentBrandBadgeId[] = [
      'paypal',
      'apple-pay',
      'visa',
      'mastercard',
      'maestro',
      'amex',
      'jcb',
      'diners',
      'discover',
      'unionpay',
      'klarna',
      'afterpay',
      'ssl-secure',
      'secure-checkout',
    ]

    const badgesMod = loadTranspiledModule<{
      PaymentBrandBadge: React.FC<{
        id: PaymentBrandBadgeId
        size?: 'checkout' | 'footer'
        surface?: 'light' | 'dark'
        decorative?: boolean
      }>
      CardOverflowSlot: React.FC<{ count?: number; size?: 'checkout' | 'footer' }>
      CARD_NETWORK_BADGE_IDS: readonly PaymentBrandBadgeId[]
      COMPACT_CARD_NETWORK_BADGE_IDS: readonly PaymentBrandBadgeId[]
      PAYMENT_BRAND_BADGE_META: Record<PaymentBrandBadgeId, { id: PaymentBrandBadgeId; label: string }>
    }>('components/payments/PaymentBrandBadges.tsx', {})

    assert.deepEqual(Object.keys(badgesMod.PAYMENT_BRAND_BADGE_META), expectedIds)
    assert.deepEqual(badgesMod.CARD_NETWORK_BADGE_IDS, [
      'visa',
      'mastercard',
      'maestro',
      'amex',
      'jcb',
      'diners',
      'discover',
      'unionpay',
    ])
    assert.deepEqual(badgesMod.COMPACT_CARD_NETWORK_BADGE_IDS, [
      'visa',
      'mastercard',
      'amex',
    ])

    for (const id of expectedIds) {
      const html = renderToStaticMarkup(
        React.createElement(badgesMod.PaymentBrandBadge, { id, size: 'footer', surface: 'dark' })
      )
      assert.match(html, new RegExp(`data-payment-badge="${id}"`))
      assert.match(html, /<svg\b[^>]*viewBox="0 0 96 60"/)
      assert.doesNotMatch(html, /<img\b/i)
    }

    const afterpayHtml = renderToStaticMarkup(
      React.createElement(badgesMod.PaymentBrandBadge, { id: 'afterpay', size: 'checkout' })
    )
    assert.match(afterpayHtml, /#B2FCE4/i, 'Afterpay badge must use official mint green #B2FCE4')
    assert.match(afterpayHtml, /#0B0B0B/i, 'Afterpay badge must use official black #0B0B0B mark')
    assert.doesNotMatch(afterpayHtml, /cash\.svg/i)

    const installmentMod = loadTranspiledModule<{
      InstallmentBadge: React.FC<{ provider: string; compact?: boolean }>
    }>('components/checkout/InstallmentBadge.tsx', {
      '@/lib/installments': {
        installmentMethod: (p: string) =>
          p === 'pp_oceanpayment-klarna_oceanpayment'
            ? 'Klarna'
            : p === 'pp_oceanpayment-afterpay_oceanpayment'
              ? 'Afterpay'
              : null,
      },
      '@/components/payments/PaymentBrandBadges': badgesMod,
    })

    const collapsedCardHtml = renderToStaticMarkup(
      React.createElement(installmentMod.InstallmentBadge, {
        provider: 'pp_oceanpayment_oceanpayment',
        compact: true,
      })
    )
    assert.match(collapsedCardHtml, /data-payment-badge="visa"/)
    assert.match(collapsedCardHtml, /data-payment-badge="mastercard"/)
    assert.match(collapsedCardHtml, /data-payment-badge="amex"/)
    assert.match(collapsedCardHtml, /data-payment-badge="card-overflow"[^>]*>\+5</)

    const expandedCardHtml = renderToStaticMarkup(
      React.createElement(installmentMod.InstallmentBadge, {
        provider: 'pp_oceanpayment_oceanpayment',
        compact: false,
      })
    )
    for (const id of badgesMod.CARD_NETWORK_BADGE_IDS) {
      assert.match(expandedCardHtml, new RegExp(`data-payment-badge="${id}"`))
    }
    assert.doesNotMatch(expandedCardHtml, /electron/i)
    assert.doesNotMatch(expandedCardHtml, /card-overflow/)

    assert.equal(FOOTER_PAYMENT_BADGES.length, 14)
    assert.deepEqual(
      getActiveFooterPaymentBadges().map((b) => b.id),
      expectedIds
    )
  })

  it('enforces exact production /checkout copy, button-radio, unified Button CTA, and Style B trust pillars across all 3 pages', () => {
    const checkout = read('components/checkout/CheckoutPageClient.tsx')
    const card = read('components/CardCheckoutClient.tsx')
    const invoice = read('components/InvoiceCheckoutClient.tsx')

    // All 3 pages use button-radio (zero native-radio)
    for (const [name, src] of [
      ['CheckoutPageClient', checkout],
      ['CardCheckoutClient', card],
      ['InvoiceCheckoutClient', invoice],
    ] as const) {
      assert.match(src, /variant="button-radio"/, `${name} must use button-radio`)
      assert.doesNotMatch(src, /variant="native-radio"/, `${name} must not use native-radio`)
      assert.match(src, /Continue to PayPal to complete your purchase\./, `${name} PayPal detailNote`)
      assert.match(src, /Pay with Apple Pay on a compatible Apple device\./, `${name} Apple Pay detailNote`)
      assert.match(src, /Proceed to PayPal/, `${name} PayPal CTA`)
      assert.match(src, /Pay Securely/, `${name} Card CTA`)
      assert.match(src, /Loading card form…/, `${name} Card loading CTA`)
      assert.match(src, /Continue with Apple Pay/, `${name} Apple Pay CTA`)
      assert.match(src, /className=\{checkoutUI\.action\}/, `${name} unified Button CTA class`)
      assert.doesNotMatch(src, /Pay in 4/i, `${name} must never expose Pay in 4`)
      assert.doesNotMatch(src, /backdrop-blur|backdrop-filter/i, `${name} zero backdrop-blur`)
      assert.doesNotMatch(src, /fixed\s+[^"']*bottom-0/, `${name} zero fixed bottom-0`)
    }

    assert.match(card, /Continue to Klarna to view your payment options\./)
    assert.match(card, /Continue to Afterpay to view your payment options\./)
    assert.match(card, /Continue to Klarna/)
    assert.match(card, /Continue to Afterpay/)
    assert.match(invoice, /'Continue to ' \+ plan \+ ' to view your payment options\.'/)
    assert.match(invoice, /`Continue to \$\{selectedInstallment\}`/)
    assert.match(invoice, /<Button[\s\S]*?data-testid="invoice-pay-button"/)

    // Apartment collapse toggle & unified select label breakpoint in PaymentContactAddressForm
    const paymentForm = read('components/checkout/PaymentContactAddressForm.tsx')
    assert.match(paymentForm, /\+ Add apartment, suite, etc\./)
    assert.match(paymentForm, /text-\[11px\] lg:text-xs/)
    assert.doesNotMatch(paymentForm, /styles\.selectLabel/)

    // StorefrontChrome covers /pay/deposit/
    const chrome = read('components/layout/StorefrontChrome.tsx')
    assert.match(chrome, /\\\/pay\\\/deposit\\\//)

    // CheckoutLayout unified tokens
    const layout = read('components/checkout/CheckoutLayout.tsx')
    assert.match(layout, /lg:pb-24/)
    assert.match(layout, /lg:sticky/)
    assert.match(layout, /order-1 lg:order-none/)
    assert.match(layout, /!h-\[56px\]/)
    assert.match(layout, /!rounded-\[8px\]/)
    assert.match(layout, /!text-\[15px\]/)
    assert.match(layout, /rounded-\[12px\] border border-\[#DEDEDE\]/)
  })
})

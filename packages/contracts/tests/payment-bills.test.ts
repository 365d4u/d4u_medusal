import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PAYMENT_BILL_ORIGINS, PAYMENT_BILL_SOURCES, parseOrderQuery, type PaymentBillSummary } from '../src'

test('the dashboard and billing report share all four settlement sources', () => {
  const totals: PaymentBillSummary['today_by_source'] = {
    medusa_invoice: { count: 0, gross_cents: 0 }, woo_legacy: { count: 0, gross_cents: 0 },
    self_serve_deposit: { count: 1, gross_cents: 12500 },
    standard_checkout: { count: 1, gross_cents: 6500 },
  }
  assert.deepEqual(Object.keys(totals), PAYMENT_BILL_SOURCES)
  assert.ok(PAYMENT_BILL_ORIGINS.includes('self_serve_deposit'))
  assert.ok(PAYMENT_BILL_ORIGINS.includes('standard_checkout'))
  assert.equal(parseOrderQuery({ source: 'storefront_self_serve' }).source, 'storefront_self_serve')
  assert.throws(() => parseOrderQuery({ source: 'self_serve_deposit' }))
})

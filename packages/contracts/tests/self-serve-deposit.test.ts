import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertSelfServeDepositRequest as parse, normalizeCustomProductPricingInput as normalize } from '../src'

test('only deposit-configured custom quotes default to enabled, with a staff opt-out', () => {
  const quote = { pricing_mode: 'custom_quote', deposit_cents: 1 }
  assert.equal(normalize(quote).self_serve_deposit_enabled, true)
  assert.equal(normalize({ ...quote, self_serve_deposit_enabled: false }).self_serve_deposit_enabled, false)
  assert.equal(normalize({ ...quote, deposit_cents: null, self_serve_deposit_enabled: true }).self_serve_deposit_enabled, false)
  assert.equal(normalize({ ...quote, pricing_mode: 'standard', self_serve_deposit_enabled: true }).self_serve_deposit_enabled, false)
})

test('deposit checkout requires a product, one matching key, and a bounded plain-text brief', () => {
  const input = { product_id: 'prod_test', idempotency_key: 'checkout-1' }
  assert.deepEqual(parse({ product_id: input.product_id }, input.idempotency_key), input)
  assert.deepEqual(parse({ ...input, notes: '  A\nB\u0000 ', size_note: '  ' }, input.idempotency_key), { ...input, notes: 'A B' })
  assert.equal(parse({ ...input, notes: '💎'.repeat(1000) }).notes, '💎'.repeat(1000))
  for (const value of [null, [], {}, { idempotency_key: 'key' }, { product_id: 'p' }, { ...input, product_id: ' ' },
    { ...input, idempotency_key: 'bad key' }, { ...input, idempotency_key: 'k'.repeat(129) },
    { ...input, notes: '<img src=x>' }, { ...input, preferred_contact: 'x'.repeat(161) },
    { ...input, metal_preference: 'x'.repeat(101) }, { ...input, size_note: 8 }, { ...input, notes: '💎'.repeat(1001) },
    ...['customer_id', 'email', 'price', 'amount_cents', 'currency_code', 'deposit_cents', 'shipping_cents', 'sku']
      .map(field => ({ ...input, [field]: 'forged' }))]) assert.throws(() => parse(value), { httpStatus: 400 })
  assert.throws(() => parse(input, 'different'), { httpStatus: 400 })
})

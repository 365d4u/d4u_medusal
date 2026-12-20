import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ContractValidationError, formatCustomProductPricingDisplay as format, normalizeCustomProductPricingInput as normalize,
} from '../src'

const quote = { pricing_mode: 'custom_quote' }
const empty = {
  currency_code: 'usd', deposit_cents: null, estimated_total_min_cents: null,
  estimated_total_max_cents: null, estimated_price_note: null, self_serve_deposit_enabled: false,
}

test('standard mode clears all quote fields and public pricing excludes audit data', () => {
  assert.deepEqual(normalize({ ...quote, updated_by: 'staff', metadata: {}, product_id: 'p' }), { ...quote, ...empty })
  assert.deepEqual(normalize({
    pricing_mode: 'standard', deposit_cents: 100, estimated_total_min_cents: 500,
    estimated_total_max_cents: 600, estimated_price_note: 'note', self_serve_deposit_enabled: true,
  }), { pricing_mode: 'standard', ...empty })
  for (const input of [null, [], {}, 'standard', { pricing_mode: 'unknown' }, { ...quote, self_serve_deposit_enabled: 1 }])
    assert.throws(() => normalize(input), ContractValidationError)
})

test('each amount is optional or an integer from one cent to one million dollars', () => {
  for (const key of ['deposit_cents', 'estimated_total_min_cents', 'estimated_total_max_cents'] as const) {
    for (const amount of [null, undefined, 1, 100_000_000])
      assert.equal(normalize({ ...quote, [key]: amount })[key], amount ?? null)
    for (const amount of [-1, 0, 1.01, 100_000_001, NaN, Infinity, '100', false])
      assert.throws(() => normalize({ ...quote, [key]: amount }), ContractValidationError)
  }
})

test('single estimates have equal bounds and deposits cannot exceed the lower bound', () => {
  const min = { estimated_total_min_cents: 5000 }
  const max = { estimated_total_max_cents: 5000 }
  for (const bounds of [min, max, { ...min, ...max }]) {
    assert.deepEqual(normalize({ ...quote, ...bounds, deposit_cents: 5000 }),
      { ...empty, ...quote, ...min, ...max, deposit_cents: 5000, self_serve_deposit_enabled: true })
    assert.throws(() => normalize({ ...quote, ...bounds, deposit_cents: 5001 }), ContractValidationError)
  }
  assert.throws(() => normalize({ ...quote, ...min, estimated_total_max_cents: 4999 }), ContractValidationError)
  assert.throws(() => normalize({ ...quote, ...min, estimated_total_max_cents: 6000, deposit_cents: 5001 }), ContractValidationError)
})

test('notes count trimmed Unicode characters and currency codes normalize to three lowercase letters', () => {
  const note = '💎'.repeat(240)
  assert.equal(normalize({ ...quote, estimated_price_note: '  ' + note + ' ' }).estimated_price_note, note)
  assert.equal(normalize({ ...quote, estimated_price_note: '   ' }).estimated_price_note, null)
  assert.equal(normalize({ ...quote, currency_code: ' EUR ' }).currency_code, 'eur')
  for (const estimated_price_note of [note + 'a', 12])
    assert.throws(() => normalize({ ...quote, estimated_price_note }), ContractValidationError)
  for (const currency_code of ['US', 'USDD', 'US1', '', null])
    assert.throws(() => normalize({ ...quote, currency_code }), ContractValidationError)
})

test('four display kinds distinguish deposits from estimates and preserve nonzero cents in dollar labels', () => {
  const deposit = { deposit_cents: 10000 }
  const estimate = { estimated_total_min_cents: 95000, estimated_total_max_cents: 150000 }
  const labels = {
    deposit_label: 'Start with $100 Deposit', deposit_amount_label: '$100',
    deposit_credit_note: '100% credited toward your final piece',
  }
  const unpriced = {
    deposit_label: null, deposit_amount_label: null, deposit_credit_note: null,
    card_secondary_label: 'Made to order · Request a quote',
  }
  assert.deepEqual(format(normalize({ ...quote, ...estimate, ...deposit })), {
    ...labels, kind: 'range', primary_label: 'Est. $950 – $1,500', range_label: '$950 – $1,500',
    card_secondary_label: '$100 deposit to start',
  })
  assert.equal(format(normalize({ ...quote, ...estimate })).card_secondary_label, unpriced.card_secondary_label)
  assert.deepEqual(format(normalize({ ...quote, estimated_total_max_cents: 95050 })), {
    ...unpriced, kind: 'single', primary_label: 'Est. $950.50', range_label: '$950.50',
  })
  assert.deepEqual(format(normalize({ ...quote, ...deposit })), {
    ...labels, kind: 'deposit_only', primary_label: 'Custom Quote', range_label: null,
    card_secondary_label: 'Start with $100 deposit',
  })
  assert.deepEqual(format(normalize(quote)), {
    ...unpriced, kind: 'quote_only', primary_label: 'Custom Quote', range_label: null,
  })
})

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  computeUnifiedOrderStageThresholds,
  evaluateUnifiedOrderStagePaymentGate,
  type UnifiedOrderThresholdInput,
} from '../src'

function makeOrder(overrides: Partial<UnifiedOrderThresholdInput> = {}): UnifiedOrderThresholdInput {
  return {
    fulfillment_mode: 'bespoke',
    product_total_cents: '120000',
    shipping_fee_cents: '0',
    adjustment_cents: '0',
    grand_total_cents: '120000',
    total_paid_cents: '42000',
    threshold_policy_code: 'policy_b_default',
    threshold_policy_snapshot_json: null,
    ...overrides,
  }
}

test('computeUnifiedOrderStageThresholds matches Policy B default, Policy A cumulative, caps, and unpriced boundaries', () => {
  // Policy B on $1,200 bespoke order, paid $420 (35%)
  const planB = computeUnifiedOrderStageThresholds(makeOrder())
  assert.ok(planB)
  assert.equal(planB.policy_mode, 'deposit_plus_ratio')
  assert.deepEqual(
    planB.stages.map(s => [s.stage, s.threshold_cents, s.is_met, s.shortfall_cents]),
    [
      ['sketch', '10000', true, '0'],
      ['cad', '34000', true, '0'],
      ['production', '70000', false, '28000'],
      ['shipping', '120000', false, '78000'],
    ]
  )

  // Policy A cumulative on $2,800 + $50 shipping, paid $600
  const planA = computeUnifiedOrderStageThresholds(
    makeOrder({
      product_total_cents: '280000',
      shipping_fee_cents: '5000',
      grand_total_cents: '285000',
      total_paid_cents: '60000',
      threshold_policy_code: 'policy_a_cumulative',
    })
  )
  assert.ok(planA)
  assert.equal(planA.policy_mode, 'cumulative_ratio')
  assert.deepEqual(
    planA.stages.map(s => [s.stage, s.threshold_cents, s.is_met]),
    [
      ['sketch', '10000', true],
      ['cad', '56000', true],
      ['production', '140000', false],
      ['shipping', '285000', false],
    ]
  )

  // Small product total ($80 < $100 deposit) caps stages 1..3 cleanly
  const smallPlan = computeUnifiedOrderStageThresholds(
    makeOrder({
      product_total_cents: '8000',
      shipping_fee_cents: '2000',
      grand_total_cents: '10000',
      total_paid_cents: '8000',
    })
  )
  assert.ok(smallPlan)
  assert.deepEqual(
    smallPlan.stages.map(s => s.threshold_cents),
    ['8000', '8000', '8000', '10000']
  )

  // Unpriced / zero product total returns null
  assert.equal(computeUnifiedOrderStageThresholds(makeOrder({ product_total_cents: null })), null)
  assert.equal(computeUnifiedOrderStageThresholds(makeOrder({ product_total_cents: '0' })), null)
})

test('evaluateUnifiedOrderStagePaymentGate distinguishes met, intermediate-overridable, and delivery hard-blocked states', () => {
  const bespokePartial = makeOrder({
    product_total_cents: '120000',
    shipping_fee_cents: '3000',
    grand_total_cents: '123000',
    total_paid_cents: '42000',
  })

  // 1) Intermediate stage met (cad requires $340, paid $420)
  const cadMet = evaluateUnifiedOrderStagePaymentGate(bespokePartial, 'cad')
  assert.equal(cadMet.is_met, true)
  assert.equal(cadMet.requires_full_payment, false)
  assert.equal(cadMet.can_confirm_under_threshold, false)
  assert.equal(cadMet.is_hard_blocked, false)
  assert.equal(cadMet.threshold_cents, '34000')
  assert.equal(cadMet.shortfall_cents, '0')
  assert.equal(cadMet.paid_ratio_bps, 3500)

  // 2) Intermediate stage under threshold (production requires $700, paid $420 -> shortfall $280, explicit confirm allowed)
  const prodUnder = evaluateUnifiedOrderStagePaymentGate(bespokePartial, 'production')
  assert.equal(prodUnder.is_met, false)
  assert.equal(prodUnder.requires_full_payment, false)
  assert.equal(prodUnder.can_confirm_under_threshold, true)
  assert.equal(prodUnder.is_hard_blocked, false)
  assert.equal(prodUnder.threshold_cents, '70000')
  assert.equal(prodUnder.shortfall_cents, '28000')

  // 3) Delivery under full payment (including shipping -> hard blocked, never bypassable)
  const shipBlocked = evaluateUnifiedOrderStagePaymentGate(
    makeOrder({
      product_total_cents: '120000',
      shipping_fee_cents: '3000',
      grand_total_cents: '123000',
      total_paid_cents: '120000',
    }),
    'shipping'
  )
  assert.equal(shipBlocked.requires_full_payment, true)
  assert.equal(shipBlocked.is_met, false)
  assert.equal(shipBlocked.can_confirm_under_threshold, false)
  assert.equal(shipBlocked.is_hard_blocked, true)
  assert.equal(shipBlocked.shortfall_cents, '3000')

  // 4) Delivery 100% settled including shipping
  const shipMet = evaluateUnifiedOrderStagePaymentGate(
    makeOrder({
      product_total_cents: '95000',
      shipping_fee_cents: '3000',
      grand_total_cents: '98000',
      total_paid_cents: '98000',
    }),
    'shipping'
  )
  assert.equal(shipMet.requires_full_payment, true)
  assert.equal(shipMet.is_met, true)
  assert.equal(shipMet.is_hard_blocked, false)
  assert.equal(shipMet.paid_ratio_bps, 10000)
  assert.equal(shipMet.shortfall_cents, '0')

  // Unpriced bespoke intermediate -> under threshold (overridable), delivery -> hard blocked
  const unpriced = makeOrder({
    product_total_cents: null,
    grand_total_cents: null,
    total_paid_cents: '10000',
  })
  const unpricedSketch = evaluateUnifiedOrderStagePaymentGate(unpriced, 'sketch')
  assert.equal(unpricedSketch.is_unpriced, true)
  assert.equal(unpricedSketch.can_confirm_under_threshold, true)
  assert.equal(unpricedSketch.is_hard_blocked, false)

  const unpricedDeliver = evaluateUnifiedOrderStagePaymentGate(unpriced, 'delivered')
  assert.equal(unpricedDeliver.is_unpriced, true)
  assert.equal(unpricedDeliver.is_hard_blocked, true)
  assert.equal(unpricedDeliver.can_confirm_under_threshold, false)
})

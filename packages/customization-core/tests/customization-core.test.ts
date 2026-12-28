import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  ContractErrorCode,
  ContractValidationError,
  POLICY_A_CUMULATIVE,
  POLICY_B_DEFAULT,
  createDefaultGenericJewelryAnchor,
  type CombinedPaymentCardDTO,
  type PhysicalJewelryAnchor,
  type ThresholdPolicyTemplate,
} from '../../contracts/src/index'
import {
  applyQuoteRevision,
  calculateCancellationRefund,
  computeStageThresholds,
  evaluateCombinedCardConflicts,
  evaluateOrderProgress,
  evaluateStageRelease,
  resolveThresholdPolicy,
  planCombinedPaymentAllocations,
  type LiveCustomOrderSnapshot,
} from '../src/index'

it('a released stage never waives outstanding shipping charges',()=>{
  const progress=evaluateOrderProgress({custom_order_id:'co_ship',status:'ready_to_ship',current_unlocked_stage:4,
    product_total_cents:200000,shipping_fee_cents:5000,prior_captured_cents:200000,tranches:[],
    approved_artifact_stages:[1,2,3],policy:{...POLICY_B_DEFAULT,policy_id:'local',lock_final_shipment_full_payment:false}})
  assert.equal(progress.can_ship,false)
  assert.equal(progress.ship_blocked_reason,'FINAL_PAYMENT_REQUIRED_BEFORE_SHIP')
})

const genericAnchor: PhysicalJewelryAnchor = createDefaultGenericJewelryAnchor({
  physical_product_id: 'prod_generic_custom',
  physical_variant_id: 'var_generic_custom',
})

describe('@d4u/customization-core — 1. Threshold Policy Calculation', () => {
  it('Policy B default: $1,500 product + $35 shipping -> $100 / $400 / $850 / $1,535', () => {
    const result = computeStageThresholds(150_000, 3_500, POLICY_B_DEFAULT)
    assert.equal(result.policy_id, 'policy_b_default')
    assert.equal(result.grand_total_cents, 153_500)
    assert.deepEqual(result.stages, {
      1: 10_000,
      2: 40_000,
      3: 85_000,
      4: 153_500,
    })
  })

  it('Policy B low-ticket cap protection: $180 product + $0 shipping -> $100 / $136 / $180 / $180', () => {
    const result = computeStageThresholds(18_000, 0, POLICY_B_DEFAULT)
    assert.deepEqual(result.stages, {
      1: 10_000,
      2: 13_600,
      3: 18_000,
      4: 18_000,
    })
  })

  it('Policy B ultra-low-ticket cap protection: $80 product + $20 shipping -> $80 / $80 / $80 / $100', () => {
    const result = computeStageThresholds(8_000, 2_000, POLICY_B_DEFAULT)
    assert.deepEqual(result.stages, {
      1: 8_000,
      2: 8_000,
      3: 8_000,
      4: 10_000,
    })
  })

  it('Policy A cumulative switch: $1,500 product + $35 shipping -> $100 / $300 / $750 / $1,535', () => {
    const result = computeStageThresholds(150_000, 3_500, 'policy_a_cumulative')
    assert.equal(result.policy_id, POLICY_A_CUMULATIVE.policy_id)
    assert.deepEqual(result.stages, {
      1: 10_000,
      2: 30_000,
      3: 75_000,
      4: 153_500,
    })
  })

  it('Custom template and per-order overrides validate monotonicity and ceiling', () => {
    const customPolicy: ThresholdPolicyTemplate = {
      policy_id: 'vip_high_jewelry_v1',
      policy_version: '1.0.0',
      name: 'VIP 高珠定制策略',
      mode: 'custom',
      fixed_deposit_cents: 50_000,
      stage_2_ratio_bps: 3_000,
      stage_3_ratio_bps: 6_000,
      stage_4_requires_full_settlement: true,
      ratio_base: 'product_total_only',
      allow_stage_override_for_stages: [1, 2, 3],
      lock_final_shipment_full_payment: true,
      custom_stage_thresholds_cents: {
        stage_1_cents: 50_000,
        stage_2_cents: 150_000,
        stage_3_cents: 300_000,
      },
    }
    const ok = computeStageThresholds(500_000, 5_000, customPolicy)
    assert.deepEqual(ok.stages, {
      1: 50_000,
      2: 150_000,
      3: 300_000,
      4: 505_000,
    })

    // Non-monotonic custom override rejected
    assert.throws(
      () =>
        computeStageThresholds(150_000, 3_500, {
          ...POLICY_B_DEFAULT,
          policy_id: 'test_thresholds',
          custom_stage_thresholds_cents: {
            stage_2_cents: 90_000,
            stage_3_cents: 80_000,
          },
        }),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.THRESHOLD_NON_MONOTONIC
    )

    // Exceeding grand total rejected
    assert.throws(
      () =>
        computeStageThresholds(150_000, 3_500, {
          ...POLICY_B_DEFAULT,
          policy_id: 'test_thresholds',
          custom_stage_thresholds_cents: {
            stage_3_cents: 200_000,
          },
        }),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.THRESHOLD_EXCEEDS_GRAND_TOTAL
    )
  })
})

describe('@d4u/customization-core — 2. Cumulative Pool, Free-form Payments & Stage Gates', () => {
  it('accumulates arbitrary tranches ($100 + $200 + $200 = $500), shows exact $350 shortfall to production, then auto-unlocks at $850', () => {
    const progressAt500 = evaluateOrderProgress({
      custom_order_id: 'co_1',
      product_total_cents: 150_000,
      shipping_fee_cents: 3_500,
      policy: POLICY_B_DEFAULT,
      tranches: [
        { amount_cents: 10_000, status: 'captured' },
        { amount_cents: 20_000, status: 'captured' },
        { amount_cents: 20_000, status: 'captured' },
        { amount_cents: 99_900, status: 'failed' }, // ignored
        { amount_cents: 5_000, status: 'pending' }, // ignored
      ],
      current_unlocked_stage: 2, // currently in 3D design
      approved_artifact_stages: [1, 2], // concept & 3D approved
    })

    assert.equal(progressAt500.total_paid_cents, 50_000)
    assert.equal(progressAt500.remaining_balance_cents, 103_500)
    assert.equal(progressAt500.is_promoted_from_draft, true)
    assert.equal(progressAt500.next_stage_no, 3)
    assert.equal(progressAt500.next_stage_shortfall_cents, 35_000) // $850 - $500 = $350
    assert.equal(progressAt500.can_auto_unlock_next_stage, false)
    assert.match(progressAt500.stages[2].shortfall_message!, /\$350\.00/)

    const blockedRelease = evaluateStageRelease({
      actor: { is_superadmin: false },
      progress: progressAt500,
      target_stage_no: 3,
    })
    assert.equal(blockedRelease.allowed, false)
    if (!blockedRelease.allowed) {
      assert.equal(blockedRelease.code, ContractErrorCode.STAGE_GATE_NOT_MET)
      assert.equal(blockedRelease.shortfall_cents, 35_000)
    }

    // Pay another $350 -> total $850, 3D already approved -> auto-unlocks Stage 3 (Production)
    const progressAt850 = evaluateOrderProgress({
      custom_order_id: 'co_1',
      product_total_cents: 150_000,
      shipping_fee_cents: 3_500,
      policy: POLICY_B_DEFAULT,
      tranches: [
        { amount_cents: 10_000, status: 'captured' },
        { amount_cents: 20_000, status: 'captured' },
        { amount_cents: 20_000, status: 'captured' },
        { amount_cents: 35_000, status: 'captured' },
      ],
      current_unlocked_stage: 2,
      approved_artifact_stages: [1, 2],
    })
    assert.equal(progressAt850.total_paid_cents, 85_000)
    assert.equal(progressAt850.next_stage_shortfall_cents, 0)
    assert.equal(progressAt850.can_auto_unlock_next_stage, true)

    const allowedRelease = evaluateStageRelease({
      actor: { is_superadmin: false },
      progress: progressAt850,
      target_stage_no: 3,
    })
    assert.equal(allowedRelease.allowed, true)
    if (allowedRelease.allowed) {
      assert.equal(allowedRelease.release_mode, 'auto_threshold_met')
      assert.equal(allowedRelease.audit, null)
    }
  })

  it('requires previous stage deliverable approval even if full $1,535 is paid upfront', () => {
    const paidInFullAtStart = evaluateOrderProgress({
      custom_order_id: 'co_1',
      product_total_cents: 150_000,
      shipping_fee_cents: 3_500,
      policy: POLICY_B_DEFAULT,
      tranches: [{ amount_cents: 153_500, status: 'captured' }],
      current_unlocked_stage: 1, // in Concept Design
      approved_artifact_stages: [], // Concept sketch NOT approved yet
    })

    assert.equal(paidInFullAtStart.is_fully_paid, true)
    assert.equal(paidInFullAtStart.paid_ratio_bps, 10_000)
    assert.equal(paidInFullAtStart.paid_percentage, 100)
    assert.equal(paidInFullAtStart.highest_threshold_met_stage_no, 4)
    assert.equal(paidInFullAtStart.stages.every((s) => s.is_threshold_met), true)
    // Still cannot auto-unlock 3D until Stage 1 deliverable is confirmed
    assert.equal(paidInFullAtStart.can_auto_unlock_next_stage, false)

    const releaseBlockedByArtifact = evaluateStageRelease({
      actor: { is_superadmin: false },
      progress: paidInFullAtStart,
      target_stage_no: 2,
    })
    assert.equal(releaseBlockedByArtifact.allowed, false)
    if (!releaseBlockedByArtifact.allowed) {
      assert.equal(
        releaseBlockedByArtifact.code,
        ContractErrorCode.PREVIOUS_STAGE_NOT_APPROVED
      )
    }
  })
})

describe('@d4u/customization-core — 3. Quote Revision Never Rolls Back or Locks Current Stage', () => {
  it('repricing $1,500 -> $2,000 while in 3D ($400 paid) preserves 3D unlocked and updates Production shortfall to $700', () => {
    const result = applyQuoteRevision(
      {
        current_revision_no: 0,
        custom_order_id: 'co_reprice_1',
        status: 'in_3d_design',
        product_total_cents: 150_000,
        shipping_fee_cents: 3_500,
        policy: POLICY_B_DEFAULT,
        tranches: [{ amount_cents: 40_000, status: 'captured' }],
        current_unlocked_stage: 2, // 3D already started
        approved_artifact_stages: [1],
      },
      {
        custom_order_id: 'co_reprice_1',
        revised_by_staff_id: 'staff_3',
        new_product_total_cents: 200_000,
        revision_reason: 'Customer upgraded main diamond from 1.5ct to 2.0ct',
      },
      { now_iso: '2026-12-09T03:00:00Z' }
    )

    assert.equal(result.current_stage_preserved, true)
    assert.equal(result.delta_product_total_cents, 50_000)
    assert.equal(result.delta_grand_total_cents, 50_000)

    // New thresholds under Policy B for $2,000 + $35: $100 / $500 / $1,100 / $2,035
    assert.deepEqual(result.updated_progress.thresholds.stages, {
      1: 10_000,
      2: 50_000,
      3: 110_000,
      4: 203_500,
    })

    // Paid ratio drops below 20% ($400 / $2,035 = 19.66%), Stage 2 threshold is now $500 > $400
    assert.equal(result.updated_progress.paid_ratio_bps, 1966)
    assert.equal(result.updated_progress.current_unlocked_stage, 2)
    assert.equal(result.updated_progress.current_stage_locked_by_repricing, false)
    assert.equal(result.updated_progress.stages[1].is_already_unlocked, true)
    assert.equal(result.updated_progress.stages[1].is_underfunded_after_repricing, true)
    assert.deepEqual(result.updated_progress.stages[1].blocking_reasons, [])

    // Evaluating Stage 2 release confirms it stays unlocked
    const stage2Release = evaluateStageRelease({
      actor: { is_superadmin: false },
      progress: result.updated_progress,
      target_stage_no: 2,
    })
    assert.equal(stage2Release.allowed, true)
    if (stage2Release.allowed) {
      assert.equal(stage2Release.release_mode, 'already_unlocked')
    }

    // Next stage (Stage 3 Production) new threshold is $1,100 -> shortfall is $1,100 - $400 = $700
    assert.equal(result.updated_progress.next_stage_no, 3)
    assert.equal(result.updated_progress.next_stage_shortfall_cents, 70_000)
    assert.equal(result.updated_progress.remaining_balance_cents, 163_500)
  })

  it('rejects negative product totals and revisions on shipped/cancelled orders', () => {
    assert.throws(
      () =>
        applyQuoteRevision(
          {
            current_revision_no: 0,
            custom_order_id: 'co_1',
            status: 'in_3d_design',
            product_total_cents: 150_000,
            shipping_fee_cents: 0,
            tranches: [],
            current_unlocked_stage: 2,
          },
          {
            custom_order_id: 'co_1',
            revised_by_staff_id: 'staff_1',
            new_product_total_cents: -100,
            revision_reason: 'bad input',
          }
        ),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.INVALID_AMOUNT_CENTS
    )

    assert.throws(
      () =>
        applyQuoteRevision(
          {
            current_revision_no: 0,
            custom_order_id: 'co_1',
            status: 'cancelled',
            product_total_cents: 150_000,
            shipping_fee_cents: 0,
            tranches: [],
            current_unlocked_stage: 1,
          },
          {
            custom_order_id: 'co_1',
            revised_by_staff_id: 'staff_1',
            new_product_total_cents: 180_000,
            revision_reason: 'cancelled order',
          }
        ),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.INVALID_ORDER_TRANSITION
    )
  })
})

describe('@d4u/customization-core — 4. Supervisor Override & Stage 4 Final Shipment Hard Lock', () => {
  it('blocks Stage 3 when $50 short, succeeds with audited supervisor override', () => {
    const progress = evaluateOrderProgress({
      custom_order_id: 'co_ovr_1',
      product_total_cents: 150_000,
      shipping_fee_cents: 3_500,
      policy: POLICY_B_DEFAULT,
      tranches: [{ amount_cents: 80_000, status: 'captured' }], // $800 paid, $50 short of $850
      current_unlocked_stage: 2,
      approved_artifact_stages: [1, 2],
    })

    // Without override -> blocked
    const denied = evaluateStageRelease({
      actor: { is_superadmin: false },
      progress,
      target_stage_no: 3,
    })
    assert.equal(denied.allowed, false)
    if (!denied.allowed) {
      assert.equal(denied.code, ContractErrorCode.STAGE_GATE_NOT_MET)
      assert.equal(denied.shortfall_cents, 5_000)
    }

    // With missing reason -> throws OVERRIDE_AUDIT_REQUIRED
    assert.throws(
      () =>
        evaluateStageRelease({
          actor: { is_superadmin: false },
          progress,
          target_stage_no: 3,
          override: {
            custom_order_id: 'co_ovr_1',
            target_stage_no: 3,
            approved_by_staff_id: 'mgr_01',
            override_reason: '   ',
          },
        }),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.OVERRIDE_AUDIT_REQUIRED
    )

    // With valid supervisor override -> allowed with complete audit trail
    const granted = evaluateStageRelease({
      actor: { is_superadmin: false },
      progress,
      target_stage_no: 3,
      override: {
        custom_order_id: 'co_ovr_1',
        target_stage_no: 3,
        approved_by_staff_id: 'mgr_01',
        override_reason: 'VIP customer promised remaining $50 with balance payment',
      },
      now_iso: '2026-12-09T04:00:00Z',
    })
    assert.equal(granted.allowed, true)
    if (granted.allowed) {
      assert.equal(granted.release_mode, 'supervisor_override')
      assert.ok(granted.audit)
      assert.equal(granted.audit.approved_by_staff_id, 'mgr_01')
      assert.equal(granted.audit.shortfall_cents_at_override, 5_000)
      assert.equal(granted.audit.is_final_shipment_override, false)
    }
  })

  it('hard-locks Stage 4 Final Shipment against regular supervisor override when shipping/balance unpaid', () => {
    const progressUnpaidShipping = evaluateOrderProgress({
      custom_order_id: 'co_ship_1',
      product_total_cents: 150_000,
      shipping_fee_cents: 3_500,
      policy: POLICY_B_DEFAULT,
      tranches: [{ amount_cents: 150_000, status: 'captured' }], // $35 shipping still unpaid
      current_unlocked_stage: 3,
      approved_artifact_stages: [1, 2, 3],
    })

    // Regular supervisor override WITHOUT allow_final_shipment_override -> STRICTLY REJECTED (403)
    const rejected = evaluateStageRelease({
      actor: { is_superadmin: false },
      progress: progressUnpaidShipping,
      target_stage_no: 4,
      override: {
        custom_order_id: 'co_ship_1',
        target_stage_no: 4,
        approved_by_staff_id: 'mgr_01',
        override_reason: 'Trying regular override on shipment',
      },
    })
    assert.equal(rejected.allowed, false)
    if (!rejected.allowed) {
      assert.equal(rejected.code, ContractErrorCode.FINAL_SHIPMENT_OVERRIDE_LOCKED)
      assert.equal(rejected.http_status, 403)
      assert.equal(rejected.shortfall_cents, 3_500)
    }

    const request = {
      progress: progressUnpaidShipping, target_stage_no: 4 as const,
      override: { custom_order_id: 'co_ship_1', target_stage_no: 4 as const, approved_by_staff_id: 'admin_01',
        override_reason: 'Approved shipping exception', request_final_shipment_override: true, superadmin_approval_ref: 'REF-4' },
    }
    assert.equal(evaluateStageRelease({ ...request, actor: { is_superadmin:false } }).allowed, false)
    const actor = { is_superadmin:false, can_override_stage_4:true }
    const delegated = evaluateStageRelease({ ...request, actor })
    assert.ok(delegated.allowed)
    assert.equal(delegated.audit?.is_superadmin, undefined)
    assert.equal(delegated.audit?.approved_by_staff_id,'admin_01')
    assert.equal(delegated.audit?.superadmin_approval_ref,'REF-4')
    assert.throws(() => evaluateStageRelease({ ...request, actor, override:{...request.override,superadmin_approval_ref:''} }))

    // The authenticated superadmin can grant the requested and audited waiver.
    const superadminGranted = evaluateStageRelease({
      actor: { is_superadmin: true },
      progress: progressUnpaidShipping,
      target_stage_no: 4,
      override: {
        custom_order_id: 'co_ship_1',
        target_stage_no: 4,
        approved_by_staff_id: 'superadmin_ceo',
        override_reason: 'Executive shipping waiver for VIP press sample',
        allow_final_shipment_override: true,
        superadmin_approval_ref: 'EXEC-2026-0042',
      },
      now_iso: '2026-12-09T04:10:00Z',
    })
    assert.equal(superadminGranted.allowed, true)
    if (superadminGranted.allowed) {
      assert.equal(
        superadminGranted.release_mode,
        'superadmin_final_shipment_override'
      )
      assert.equal(superadminGranted.audit?.is_final_shipment_override, true)
      assert.equal(superadminGranted.audit?.superadmin_approval_ref, 'EXEC-2026-0042')
    }
  })
})

describe('@d4u/customization-core — 5. Cancellation & Refund Reference Breakdown', () => {
  it('refunds exactly $170 through either entry point after starting Stage 1 with a $30 threshold', () => {
    const cancel = { custom_order_id: 'co_override', highest_started_stage_no: 1 as const, total_paid_cents: 20_000 }
    const amounts = { product_total_cents: 50_000, shipping_fee_cents: 0, policy: POLICY_B_DEFAULT }
    const overrides = { stage_1_cents: 3_000 }
    const thresholds = computeStageThresholds(amounts.product_total_cents, amounts.shipping_fee_cents, amounts.policy, overrides)
    const fromSnapshot = calculateCancellationRefund({ ...cancel, thresholds })
    const recalculated = calculateCancellationRefund({ ...cancel, ...amounts, custom_stage_thresholds_cents: overrides })
    assert.equal(fromSnapshot.approved_refund_cents, 17_000)
    assert.deepEqual(recalculated, fromSnapshot)
  })

  it('rejects inconsistent threshold snapshots before computing a refund', () => {
    const amounts = computeStageThresholds(50_000, 1_000)
    const { stages } = amounts
    const cancel = { custom_order_id: 'co_invalid', highest_started_stage_no: 1 as const, total_paid_cents: 20_000 }
    for (const thresholds of [
      { ...amounts, stages: { ...stages, 1: stages[2] + 1 } },
      { ...amounts, stages: { ...stages, 2: stages[3] + 1 } },
      { ...amounts, stages: { ...stages, 3: 50_001 } },
      { ...amounts, shipping_fee_cents: 0 },
      { ...amounts, stages: { ...stages, 4: 50_000 } },
      { ...amounts, product_total_cents: 0, grand_total_cents: 1_000, stages: { 1: 0, 2: 0, 3: 0, 4: 1_000 } },
    ]) {
      assert.throws(() => calculateCancellationRefund({ ...cancel, thresholds }), { code: ContractErrorCode.INVALID_THRESHOLD_POLICY })
    }
    assert.throws(() => calculateCancellationRefund({
      ...cancel, product_total_cents: 50_000, shipping_fee_cents: 1_000, custom_stage_thresholds_cents: { stage_3_cents: 50_001 },
    }), { code: ContractErrorCode.INVALID_THRESHOLD_POLICY })
  })

  it('$1,500 order with $500 paid cancelled during Stage 1 Concept Design -> $100 consumed, $400 refundable reference', () => {
    const breakdown = calculateCancellationRefund({
      custom_order_id: 'co_cancel_1',
      total_paid_cents: 50_000,
      highest_started_stage_no: 1, // Concept Design only ($100 threshold)
      product_total_cents: 150_000,
      shipping_fee_cents: 3_500,
      policy: POLICY_B_DEFAULT,
    })

    assert.equal(breakdown.highest_started_stage_code, 'CONCEPT_DESIGN')
    assert.equal(breakdown.highest_started_stage_threshold_cents, 10_000)
    assert.equal(breakdown.reference_consumed_cents, 10_000)
    assert.equal(breakdown.reference_refundable_cents, 40_000)
    assert.equal(breakdown.approved_refund_cents, 40_000)
    assert.equal(breakdown.final_retained_cents, 10_000)
    assert.equal(breakdown.is_finance_override, false)
  })

  it('supports finance override within [0, total_paid_cents] and rejects out-of-range refunds', () => {
    const goodwill = calculateCancellationRefund({
      custom_order_id: 'co_cancel_2',
      total_paid_cents: 50_000,
      highest_started_stage_no: 2, // 3D started ($400 threshold -> $100 reference refundable)
      product_total_cents: 150_000,
      shipping_fee_cents: 3_500,
      approved_refund_cents: 25_000,
      refund_approved_by_staff_id: 'fin_01',
      refund_decision_note: 'Partial goodwill refund approved by finance director',
    })
    assert.equal(goodwill.reference_consumed_cents, 40_000)
    assert.equal(goodwill.reference_refundable_cents, 10_000)
    assert.equal(goodwill.approved_refund_cents, 25_000)
    assert.equal(goodwill.final_retained_cents, 25_000)
    assert.equal(goodwill.is_finance_override, true)

    assert.throws(
      () =>
        calculateCancellationRefund({
          custom_order_id: 'co_cancel_2',
          total_paid_cents: 50_000,
          highest_started_stage_no: 1,
          product_total_cents: 150_000,
          approved_refund_cents: 50_001,
        }),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.INVALID_REFUND_AMOUNT
    )
  })
})

describe('@d4u/customization-core — 6. Combined Payment Card (Plan B) Conflict Detection & Split', () => {
  const sampleCard: CombinedPaymentCardDTO = {
    card_id: 'card_100',
    customer_email: 'vip@example.com',
    currency_code: 'usd',
    status: 'open',
    items: [
      {
        card_item_id: 'ci_1',
        custom_order_id: 'co_new_draft',
        custom_order_no: 'CO-101',
        target_type: 'custom_draft',
        item_kind: 'new_draft_deposit',
        label: 'New Necklace Draft Deposit',
        suggested_amount_cents: 30_000,
        allow_customer_deselect: true,
        allow_amount_edit: false,
        expected_order_status: 'draft',
        physical_anchor: genericAnchor,
      },
      {
        card_item_id: 'ci_2',
        custom_order_id: 'co_active_ring',
        custom_order_no: 'CO-088',
        target_type: 'custom_order',
        item_kind: 'active_order_balance',
        label: 'Ring Final Balance',
        suggested_amount_cents: 75_000,
        allow_customer_deselect: true,
        allow_amount_edit: true,
        physical_anchor: genericAnchor,
      },
    ],
    total_suggested_amount_cents: 105_000,
    requires_ocean_limit_waiver: true,
    created_by_staff_id: 'staff_1',
    created_at: '2026-12-09T01:00:00Z',
  }

  const liveOrders: Record<string, LiveCustomOrderSnapshot> = {
    co_new_draft: {
      custom_order_id: 'co_new_draft',
      custom_order_no: 'CO-101',
      customer_email: 'vip@example.com',
      currency_code: 'usd',
      status: 'draft',
      grand_total_cents: 120_000,
      total_paid_cents: 0,
      remaining_balance_cents: 120_000,
      physical_anchor: genericAnchor,
    },
    co_active_ring: {
      custom_order_id: 'co_active_ring',
      custom_order_no: 'CO-088',
      customer_email: 'vip@example.com',
      currency_code: 'usd',
      status: 'in_production',
      grand_total_cents: 150_000,
      total_paid_cents: 75_000,
      remaining_balance_cents: 75_000,
      physical_anchor: genericAnchor,
    },
  }

  it('rejects terminal card states, invalid expiries, and stale balance snapshots before allocating', () => {
    const cases = [
      ...(['completed', 'cancelled', 'expired'] as const).map(status => ({
        card: { ...sampleCard, status }, reason: 'CARD_NOT_PAYABLE',
      })),
      ...['invalid', '', '2099-02-30T12:00:00Z', '2026-12-09T02:00:00Z'].map(expires_at => ({
        card: { ...sampleCard, expires_at }, reason: 'CARD_EXPIRED',
      })),
      { card: { ...sampleCard, items: sampleCard.items.map(item => ({ ...item, expected_remaining_balance_cents: 91_000 })) },
        reason: 'REMAINING_BALANCE_CHANGED' },
    ]
    const options = { batch_idempotency_key: 'retry', now_iso: '2026-12-09T02:00:00Z' }
    for (const { card, reason } of cases) {
      assert.ok(evaluateCombinedCardConflicts(card, liveOrders, options).conflict_payload?.conflicts.some(c => c.reason === reason))
      assert.throws(() => planCombinedPaymentAllocations(card, ['co_new_draft'], liveOrders, options),
        { code: ContractErrorCode.COMBINED_PAYMENT_CONFLICT, httpStatus: 409 })
    }
    assert.equal(planCombinedPaymentAllocations(
      { ...sampleCard, status: 'partially_executed', expires_at: '2099-12-09T02:00:00+08:00' },
      ['co_new_draft'], liveOrders, options
    ).allocations.length, 1)
  })

  it('plans combined payment for both orders, ignores historical Ocean limits, and supports customer deselecting an item', () => {
    const fullPlan = planCombinedPaymentAllocations(
      sampleCard,
      ['co_new_draft', 'co_active_ring'],
      liveOrders,
      { batch_idempotency_key: 'batch_idem_1' }
    )
    assert.equal(fullPlan.total_charged_cents, 105_000) // $1,050 >= $1,000
    assert.equal(fullPlan.requires_ocean_limit_waiver, false)
    assert.equal(fullPlan.ocean_limit_notice, undefined)
    assert.equal(fullPlan.allocations.length, 2)
    assert.equal(fullPlan.allocations[0].will_promote_draft, true)
    assert.equal(fullPlan.allocations[0].tranche_idempotency_key, 'batch_idem_1:co_new_draft')
    assert.equal(fullPlan.allocations[1].remaining_balance_after_cents, 0)

    // Customer deselects the draft and pays only the $750 ring balance -> under $1,000
    const partialPlan = planCombinedPaymentAllocations(
      sampleCard,
      ['co_active_ring'],
      liveOrders,
      { batch_idempotency_key: 'batch_idem_2' }
    )
    assert.equal(partialPlan.total_charged_cents, 75_000)
    assert.equal(partialPlan.requires_ocean_limit_waiver, false)
    assert.deepEqual(partialPlan.deselected_order_ids, ['co_new_draft'])
  })

  it('detects concurrent double-payment conflicts and returns HTTP 409 COMBINED_PAYMENT_CONFLICT', () => {
    const staleLiveOrders: Record<string, LiveCustomOrderSnapshot> = {
      co_new_draft: {
        ...liveOrders.co_new_draft,
        status: 'paid_pending_onboarding', // already promoted concurrently!
        total_paid_cents: 30_000,
        remaining_balance_cents: 90_000,
      },
      co_active_ring: {
        ...liveOrders.co_active_ring,
        total_paid_cents: 150_000,
        remaining_balance_cents: 0, // already paid in full concurrently!
      },
    }

    const check = evaluateCombinedCardConflicts(sampleCard, staleLiveOrders)
    assert.equal(check.has_conflicts, true)
    assert.equal(check.conflict_payload?.code, ContractErrorCode.COMBINED_PAYMENT_CONFLICT)
    assert.equal(check.conflict_payload?.http_status, 409)
    assert.equal(check.conflict_payload?.conflicts.length, 2)
    assert.equal(check.conflict_payload?.conflicts[0].reason, 'ORDER_ALREADY_PROMOTED')
    assert.equal(check.conflict_payload?.conflicts[1].reason, 'ORDER_ALREADY_PAID_IN_FULL')

    assert.throws(
      () =>
        planCombinedPaymentAllocations(
          sampleCard,
          ['co_new_draft', 'co_active_ring'],
          staleLiveOrders,
          { batch_idempotency_key: 'batch_idem_3' }
        ),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.COMBINED_PAYMENT_CONFLICT &&
        err.httpStatus === 409
    )
  })
})


describe('Payment and release boundaries', () => {
  const state = {
    custom_order_id: 'co_a', status: 'in_production' as const,
    product_total_cents: 100_000, shipping_fee_cents: 0, current_unlocked_stage: 3 as const,
    approved_artifact_stages: [3] as const, tranches: [{ status: 'captured' as const, amount_cents: 80_000 }],
    current_revision_no: 2,
  }

  it('binds an override to its order and evaluated policy, trusted actor and approval reference', () => {
    const progress = evaluateOrderProgress(state)
    const override = {
      custom_order_id: 'co_a', target_stage_no: 4 as const, approved_by_staff_id: 'staff',
      override_reason: 'Approved by management', request_final_shipment_override: true,
    }
    const request = { progress, target_stage_no: 4 as const, override, actor: { is_superadmin: false } }
    // Out-of-contract policy and request-body actor cannot grant authorization.
    const untrusted = {
      ...request, policy: { ...POLICY_B_DEFAULT, lock_final_shipment_full_payment: false },
      override: { ...override, allow_final_shipment_override: true, actor: { is_superadmin: true }, superadmin_approval_ref: 'ref' },
    }
    const denied = evaluateStageRelease(untrusted)
    assert.ok(!denied.allowed)
    assert.equal(denied.code, ContractErrorCode.FINAL_SHIPMENT_OVERRIDE_LOCKED)
    assert.equal(denied.http_status, 403)
    for (const ref of [undefined, '  ']) {
      assert.throws(() => evaluateStageRelease({
        ...request, actor: { is_superadmin: true }, override: { ...override, superadmin_approval_ref: ref },
      }), { code: ContractErrorCode.OVERRIDE_AUDIT_REQUIRED })
    }
    assert.throws(() => evaluateStageRelease({ ...request, override: { ...override, custom_order_id: 'co_b' } }),
      { code: ContractErrorCode.OVERRIDE_AUDIT_REQUIRED })
    const softLock = { ...POLICY_B_DEFAULT, policy_id: 'supervised', lock_final_shipment_full_payment: false }
    const blocked = evaluateStageRelease({ ...request, progress: evaluateOrderProgress({ ...state, policy: softLock }) })
    assert.ok(!blocked.allowed)
    assert.equal(blocked.code, ContractErrorCode.STAGE_GATE_NOT_MET)
    assert.equal(blocked.http_status, 403)
    const unlocked = evaluateOrderProgress({ ...state, policy: { ...softLock, allow_stage_override_for_stages: [1, 2, 3, 4] } })
    const decision = evaluateStageRelease({ ...request, progress: unlocked })
    assert.ok(decision.allowed)
    assert.equal(decision.release_mode, 'supervisor_override')
    assert.equal(decision.audit?.superadmin_approval_ref, undefined)
  })

  it('deducts whole and partial refunds once and rejects inconsistent refund amounts', () => {
    const tranches = [
      { amount_cents: 50_000, status: 'captured' as const, refunded_cents: 10_000 },
      { amount_cents: 20_000, status: 'refunded' as const, refunded_cents: 20_000 },
    ]
    assert.equal(evaluateOrderProgress({ ...state, tranches }).total_paid_cents, 40_000)
    assert.equal(evaluateOrderProgress({ ...state, tranches, refunded_cents: 30_000 }).total_paid_cents, 40_000)
    assert.throws(() => evaluateOrderProgress({ ...state, tranches, refunded_cents: 80_000 }), { code: ContractErrorCode.INVALID_REFUND_AMOUNT })
    assert.throws(() => evaluateOrderProgress({ ...state, tranches: [{ ...tranches[0], refunded_cents: 50_001 }] }), { code: ContractErrorCode.INVALID_REFUND_AMOUNT })
  })

  it('keeps cumulative captures and refunds in safe integer cents while applying the per-payment ceiling to each new tranche', () => {
    const ledger = { ...state, product_total_cents: 100_000_000, shipping_fee_cents: 0,
      prior_captured_cents: 200_000_001, refunded_cents: 100_000_002,
      tranches: [{ amount_cents: 1, status: 'captured' as const }] }
    assert.equal(evaluateOrderProgress(ledger).total_paid_cents, 100_000_000)
    for (const patch of [{prior_captured_cents:-1}, {prior_captured_cents:Number.MAX_SAFE_INTEGER},
        {tranches:[{amount_cents:100_000_001,status:'captured' as const}]}])
      assert.throws(() => evaluateOrderProgress({...ledger,...patch}), {code:ContractErrorCode.INVALID_AMOUNT_CENTS})
  })

  it('revises stage overrides, carries final settlement forward, and flags overpayment for finance', () => {
    const old = { ...state, policy: {
      ...POLICY_B_DEFAULT, policy_id: 'staff_policy', custom_stage_thresholds_cents: { stage_4_cents: 100_000 },
    } }
    const request = { custom_order_id: state.custom_order_id, new_product_total_cents: 60_000, revised_by_staff_id: 'staff', revision_reason: 'Reduced quote' }
    const result = applyQuoteRevision(old, request)
    assert.equal(result.revision.revision_no, 3)
    assert.equal(result.revision.new_thresholds.stages[4], 60_000)
    assert.equal(result.revision.overpaid_cents, 20_000)
    assert.equal(result.revision.requires_refund_review, true)
    const repriced = { ...old, current_revision_no: result.revision.revision_no,
      product_total_cents: result.revision.new_product_total_cents,
      custom_stage_thresholds_cents: result.revision.new_custom_stage_thresholds_cents }
    const increased = applyQuoteRevision(repriced, {
      ...request, new_product_total_cents: 200_000, new_custom_stage_thresholds_cents: { stage_3_cents: 120_000, stage_4_cents: 200_000 },
    }).revision
    assert.equal(increased.revision_no, 4)
    assert.equal(increased.new_thresholds.stages[3], 120_000)
    assert.equal(increased.overpaid_cents, 0)
    assert.equal(increased.requires_refund_review, false)
    for (const value of [undefined, -1, 0.1, NaN, Number.MAX_SAFE_INTEGER]) {
      assert.throws(() => applyQuoteRevision({ ...old, current_revision_no: value as number }, request), { code: ContractErrorCode.INVALID_QUOTE_REVISION })
    }
  })

  it('validates monetary ceilings, positive product value, and policy IDs', () => {
    assert.throws(() => resolveThresholdPolicy('toString' as never), { code: ContractErrorCode.INVALID_THRESHOLD_POLICY })
    for (const [product, shipping] of [[0, 3500], [100_000_000, 1], [100_000_001, 0]]) {
      assert.throws(() => computeStageThresholds(product, shipping), { code: ContractErrorCode.INVALID_AMOUNT_CENTS })
    }
    assert.equal(computeStageThresholds(100_000_000).grand_total_cents, 100_000_000)
  })

  it('validates every precomputed threshold and audits even an explicit refund equal to the reference', () => {
    const thresholds = computeStageThresholds(100_000)
    const cancel = { custom_order_id: 'co_a', highest_started_stage_no: 1 as const, total_paid_cents: 20_000, thresholds }
    for (const invalid of [NaN, -1]) {
      assert.throws(() => calculateCancellationRefund({ ...cancel, thresholds: { ...thresholds, stages: { ...thresholds.stages, 3: invalid } } }),
        { code: ContractErrorCode.INVALID_THRESHOLD_POLICY })
    }
    const approved = { ...cancel, approved_refund_cents: 10_000, refund_approved_by_staff_id: 'finance', refund_decision_note: 'Reviewed' }
    assert.equal(calculateCancellationRefund(approved).is_finance_override, true)
    for (const field of ['refund_approved_by_staff_id', 'refund_decision_note'] as const) {
      assert.throws(() => calculateCancellationRefund({ ...approved, [field]: ' ' }), { code: ContractErrorCode.INVALID_CANCELLATION_REQUEST })
      const invalidAudit = { [field]: 42 }
      assert.throws(() => calculateCancellationRefund({ ...approved, ...invalidAudit }), { code: ContractErrorCode.INVALID_CANCELLATION_REQUEST })
      assert.equal(field in calculateCancellationRefund({ ...cancel, ...invalidAudit }), false)
    }
  })
})

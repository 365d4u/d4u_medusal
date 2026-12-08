import {
  ContractErrorCode,
  ContractValidationError,
  FULFILLMENT_STAGES,
  FULFILLMENT_STAGE_NUMBERS,
  assertApproveStageOverrideRequest,
  assertNonNegativeCents,
  computeRatioBps,
  formatCentsUsd,
  isFulfillmentStageNo,
  type ApproveStageOverrideRequest,
  type BasisPoints,
  type BuiltinThresholdPolicyId,
  type Cents,
  type ComputedStageThresholds,
  type FulfillmentStageCode,
  type FulfillmentStageNo,
  type PaymentTrancheDTO,
  type StageOverrideAuditDTO,
  type ThresholdPolicyTemplate,
} from '../../contracts/src/index'
import { computeStageThresholds, resolveThresholdPolicy } from './threshold-policy'

export type StageBlockingReason =
  | 'NOT_NEXT_STAGE'
  | 'PREVIOUS_STAGE_ARTIFACT_UNAPPROVED'
  | 'INSUFFICIENT_PAYMENT'

export interface StageGateStatus {
  stage_no: FulfillmentStageNo
  stage_code: FulfillmentStageCode
  label: string
  unlock_threshold_cents: Cents
  is_already_unlocked: boolean
  is_threshold_met: boolean
  /**
   * True when a quote increase pushed this already-unlocked stage's threshold above total_paid_cents.
   * Informational only: NEVER locks or rolls back an already-unlocked stage.
   */
  is_underfunded_after_repricing: boolean
  shortfall_cents: Cents
  previous_stage_artifact_approved: boolean
  has_supervisor_override: boolean
  can_auto_unlock: boolean
  blocking_reasons: StageBlockingReason[]
  shortfall_message: string | null
}

export interface OrderProgressInput {
  product_total_cents: Cents
  shipping_fee_cents?: Cents
  policy?: ThresholdPolicyTemplate | BuiltinThresholdPolicyId
  tranches: ReadonlyArray<Pick<PaymentTrancheDTO, 'amount_cents' | 'status'>>
  /** Optional cumulative refunded amount in cents (deducted from captured sum, floored at 0). */
  refunded_cents?: Cents
  /**
   * Highest fulfillment stage already unlocked/started (0 = not started / draft).
   * Core invariant: NEVER rolled back or locked when quote price increases.
   */
  current_unlocked_stage: 0 | FulfillmentStageNo
  /** Stages (1, 2, or 3) whose deliverable artifact has been approved by customer or staff_proxy. */
  approved_artifact_stages?: ReadonlyArray<1 | 2 | 3>
  /** Existing supervisor/superadmin overrides granted on this order. */
  stage_overrides?: ReadonlyArray<Pick<StageOverrideAuditDTO, 'target_stage_no'>>
}

export interface OrderProgressEvaluation {
  thresholds: ComputedStageThresholds
  total_paid_cents: Cents
  grand_total_cents: Cents
  remaining_balance_cents: Cents
  overpaid_cents: Cents
  paid_ratio_bps: BasisPoints
  /** Exact 2-decimal percentage derived from paid_ratio_bps (e.g. 26.06). */
  paid_percentage: number
  is_fully_paid: boolean
  /** Any captured payment > 0 promotes a draft into the active onboarding/tracking pool. */
  is_promoted_from_draft: boolean
  current_unlocked_stage: 0 | FulfillmentStageNo
  /** Invariant: an already-started stage is NEVER locked due to repricing. */
  current_stage_locked_by_repricing: false
  next_stage_no: FulfillmentStageNo | null
  next_stage_shortfall_cents: Cents
  can_auto_unlock_next_stage: boolean
  highest_threshold_met_stage_no: 0 | FulfillmentStageNo
  stages: StageGateStatus[]
}

export type StageReleaseMode =
  | 'already_unlocked'
  | 'auto_threshold_met'
  | 'supervisor_override'
  | 'superadmin_final_shipment_override'

export interface StageReleaseEvaluationInput {
  progress: OrderProgressEvaluation
  target_stage_no: FulfillmentStageNo
  policy?: ThresholdPolicyTemplate | BuiltinThresholdPolicyId
  override?: ApproveStageOverrideRequest
  override_id?: string
  now_iso?: string
}

export type StageReleaseDecision =
  | {
      allowed: true
      target_stage_no: FulfillmentStageNo
      target_stage_code: FulfillmentStageCode
      release_mode: StageReleaseMode
      shortfall_cents: Cents
      audit: StageOverrideAuditDTO | null
    }
  | {
      allowed: false
      target_stage_no: FulfillmentStageNo
      target_stage_code: FulfillmentStageCode
      code: ContractErrorCode
      http_status: number
      shortfall_cents: Cents
      message: string
    }

function assertCurrentUnlockedStage(value: unknown): 0 | FulfillmentStageNo {
  if (value !== 0 && !isFulfillmentStageNo(value)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_ORDER_STATUS,
      'current_unlocked_stage must be 0, 1, 2, 3, or 4',
      { received: value }
    )
  }
  return value
}

/**
 * Evaluates an order's cumulative payment pool against its configured stage release thresholds.
 *
 * Iron Rules:
 * 1. All captured payments accumulate into a single order payment pool (`total_paid_cents`).
 * 2. Gate checks apply ONLY when entering the NEXT stage (`current_unlocked_stage + 1`).
 * 3. An already-unlocked current stage is NEVER rolled back or locked if quote price increases.
 */
export function evaluateOrderProgress(input: OrderProgressInput): OrderProgressEvaluation {
  const currentUnlocked = assertCurrentUnlockedStage(input.current_unlocked_stage)
  const thresholds = computeStageThresholds(
    input.product_total_cents,
    input.shipping_fee_cents ?? 0,
    input.policy
  )

  let capturedSum: Cents = 0
  for (const tranche of input.tranches) {
    const amount = assertNonNegativeCents(tranche.amount_cents, 'tranche.amount_cents')
    if (tranche.status === 'captured') {
      capturedSum += amount
    }
  }

  const refunded =
    input.refunded_cents === undefined
      ? 0
      : assertNonNegativeCents(input.refunded_cents, 'refunded_cents')

  const totalPaid: Cents = Math.max(0, capturedSum - refunded)
  const grandTotal = thresholds.grand_total_cents
  const remainingBalance = Math.max(0, grandTotal - totalPaid)
  const overpaid = Math.max(0, totalPaid - grandTotal)
  const paidRatioBps = computeRatioBps(totalPaid, grandTotal)
  const paidPercentage = paidRatioBps / 100

  const approvedArtifacts = new Set<1 | 2 | 3>(input.approved_artifact_stages ?? [])
  const overrideStages = new Set<FulfillmentStageNo>(
    (input.stage_overrides ?? []).map((o) => o.target_stage_no)
  )

  const nextStageNo: FulfillmentStageNo | null =
    currentUnlocked < 4 ? ((currentUnlocked + 1) as FulfillmentStageNo) : null

  let highestThresholdMet: 0 | FulfillmentStageNo = 0
  const stages: StageGateStatus[] = []

  for (const stageNo of FULFILLMENT_STAGE_NUMBERS) {
    const meta = FULFILLMENT_STAGES[stageNo]
    const thresholdCents = thresholds.stages[stageNo]
    const isAlreadyUnlocked = stageNo <= currentUnlocked
    const isThresholdMet = totalPaid >= thresholdCents
    const shortfallCents = Math.max(0, thresholdCents - totalPaid)
    const previousArtifactApproved =
      stageNo === 1 ? true : approvedArtifacts.has((stageNo - 1) as 1 | 2 | 3)
    const hasOverride = overrideStages.has(stageNo)

    if (isThresholdMet) {
      highestThresholdMet = stageNo
    }

    const blockingReasons: StageBlockingReason[] = []
    if (!isAlreadyUnlocked) {
      if (stageNo !== nextStageNo) {
        blockingReasons.push('NOT_NEXT_STAGE')
      }
      if (!previousArtifactApproved) {
        blockingReasons.push('PREVIOUS_STAGE_ARTIFACT_UNAPPROVED')
      }
      if (!isThresholdMet) {
        blockingReasons.push('INSUFFICIENT_PAYMENT')
      }
    }

    const canAutoUnlock =
      !isAlreadyUnlocked &&
      stageNo === nextStageNo &&
      previousArtifactApproved &&
      isThresholdMet

    const shortfallMessage =
      shortfallCents > 0
        ? `距离放行【${meta.label}】还差 ${formatCentsUsd(shortfallCents)}`
        : null

    stages.push({
      stage_no: stageNo,
      stage_code: meta.code,
      label: meta.label,
      unlock_threshold_cents: thresholdCents,
      is_already_unlocked: isAlreadyUnlocked,
      is_threshold_met: isThresholdMet,
      is_underfunded_after_repricing: isAlreadyUnlocked && !isThresholdMet,
      shortfall_cents: shortfallCents,
      previous_stage_artifact_approved: previousArtifactApproved,
      has_supervisor_override: hasOverride,
      can_auto_unlock: canAutoUnlock,
      blocking_reasons: blockingReasons,
      shortfall_message: shortfallMessage,
    })
  }

  const nextStageStatus = nextStageNo !== null ? stages[nextStageNo - 1] : null

  return {
    thresholds,
    total_paid_cents: totalPaid,
    grand_total_cents: grandTotal,
    remaining_balance_cents: remainingBalance,
    overpaid_cents: overpaid,
    paid_ratio_bps: paidRatioBps,
    paid_percentage: paidPercentage,
    is_fully_paid: totalPaid >= grandTotal,
    is_promoted_from_draft: totalPaid > 0,
    current_unlocked_stage: currentUnlocked,
    current_stage_locked_by_repricing: false,
    next_stage_no: nextStageNo,
    next_stage_shortfall_cents: nextStageStatus ? nextStageStatus.shortfall_cents : 0,
    can_auto_unlock_next_stage: nextStageStatus ? nextStageStatus.can_auto_unlock : false,
    highest_threshold_met_stage_no: highestThresholdMet,
    stages,
  }
}

/**
 * Evaluates whether an order may be released into `target_stage_no` (auto-threshold or supervisor override).
 *
 * Rules:
 * - Already-unlocked stages remain unlocked (no rollback).
 * - Stages must advance sequentially (`current_unlocked_stage + 1`).
 * - Previous stage deliverable artifact must be approved before advancing (Stages 2, 3, 4).
 * - If payment threshold is met -> auto release.
 * - If shortfall exists:
 *     - Without override -> blocked with `STAGE_GATE_NOT_MET` and exact shortfall.
 *     - With override:
 *         - Validates required `approved_by_staff_id` & `override_reason`.
 *         - Stage 4 (Final Shipment) is LOCKED by default to 100% full settlement (including shipping);
 *           regular supervisor override is strictly rejected with `FINAL_SHIPMENT_OVERRIDE_LOCKED` (403)
 *           unless `allow_final_shipment_override: true` is explicitly set.
 *         - Stages 1-3 allowed when listed in `policy.allow_stage_override_for_stages`, returning full audit DTO.
 */
export function evaluateStageRelease(
  input: StageReleaseEvaluationInput
): StageReleaseDecision {
  if (!isFulfillmentStageNo(input.target_stage_no)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_ORDER_TRANSITION,
      'target_stage_no must be 1, 2, 3, or 4',
      { received: input.target_stage_no }
    )
  }

  const policy = resolveThresholdPolicy(input.policy)
  const stageStatus = input.progress.stages[input.target_stage_no - 1]
  const meta = FULFILLMENT_STAGES[input.target_stage_no]

  // Already unlocked: never locked or rolled back
  if (stageStatus.is_already_unlocked) {
    return {
      allowed: true,
      target_stage_no: input.target_stage_no,
      target_stage_code: meta.code,
      release_mode: 'already_unlocked',
      shortfall_cents: stageStatus.shortfall_cents,
      audit: null,
    }
  }

  // Must unlock next sequential stage
  if (input.progress.next_stage_no !== input.target_stage_no) {
    return {
      allowed: false,
      target_stage_no: input.target_stage_no,
      target_stage_code: meta.code,
      code: ContractErrorCode.INVALID_ORDER_TRANSITION,
      http_status: 409,
      shortfall_cents: stageStatus.shortfall_cents,
      message: `Cannot unlock stage ${input.target_stage_no} (${meta.label}) before stage ${input.progress.next_stage_no}`,
    }
  }

  // Previous stage deliverable must be confirmed before moving forward
  if (!stageStatus.previous_stage_artifact_approved) {
    return {
      allowed: false,
      target_stage_no: input.target_stage_no,
      target_stage_code: meta.code,
      code: ContractErrorCode.PREVIOUS_STAGE_NOT_APPROVED,
      http_status: 409,
      shortfall_cents: stageStatus.shortfall_cents,
      message: `Stage ${input.target_stage_no - 1} deliverable must be approved before entering【${meta.label}】`,
    }
  }

  // Payment threshold met -> automatic release
  if (stageStatus.is_threshold_met) {
    return {
      allowed: true,
      target_stage_no: input.target_stage_no,
      target_stage_code: meta.code,
      release_mode: 'auto_threshold_met',
      shortfall_cents: 0,
      audit: null,
    }
  }

  // Shortfall exists and no override requested -> reject cleanly
  if (!input.override) {
    return {
      allowed: false,
      target_stage_no: input.target_stage_no,
      target_stage_code: meta.code,
      code: ContractErrorCode.STAGE_GATE_NOT_MET,
      http_status: 409,
      shortfall_cents: stageStatus.shortfall_cents,
      message:
        stageStatus.shortfall_message ??
        `距离放行【${meta.label}】还差 ${formatCentsUsd(stageStatus.shortfall_cents)}`,
    }
  }

  // Validate override audit fields strictly (throws OVERRIDE_AUDIT_REQUIRED if missing)
  const validatedOverride = assertApproveStageOverrideRequest(input.override)
  if (validatedOverride.target_stage_no !== input.target_stage_no) {
    throw new ContractValidationError(
      ContractErrorCode.OVERRIDE_AUDIT_REQUIRED,
      `Override target_stage_no (${validatedOverride.target_stage_no}) does not match requested target_stage_no (${input.target_stage_no})`
    )
  }

  const nowIso = input.now_iso ?? new Date().toISOString()
  const overrideId =
    input.override_id ??
    `ovr_${validatedOverride.custom_order_id}_s${input.target_stage_no}_${Date.parse(nowIso) || 0}`

  // Stage 4 Final Shipment Hard Lock Check
  if (input.target_stage_no === 4) {
    if (
      policy.lock_final_shipment_full_payment &&
      validatedOverride.allow_final_shipment_override !== true
    ) {
      return {
        allowed: false,
        target_stage_no: 4,
        target_stage_code: meta.code,
        code: ContractErrorCode.FINAL_SHIPMENT_OVERRIDE_LOCKED,
        http_status: 403,
        shortfall_cents: stageStatus.shortfall_cents,
        message: `正式发货（Stage 4）默认锁死必须 100% 含运费结清，当前还差 ${formatCentsUsd(stageStatus.shortfall_cents)}；常规主管特批无法放行发货`,
      }
    }

    const audit: StageOverrideAuditDTO = {
      override_id: overrideId,
      custom_order_id: validatedOverride.custom_order_id,
      target_stage_no: 4,
      approved_by_staff_id: validatedOverride.approved_by_staff_id,
      override_reason: validatedOverride.override_reason,
      shortfall_cents_at_override: stageStatus.shortfall_cents,
      total_paid_cents_at_override: input.progress.total_paid_cents,
      threshold_cents_at_override: stageStatus.unlock_threshold_cents,
      is_final_shipment_override: true,
      ...(validatedOverride.superadmin_approval_ref
        ? { superadmin_approval_ref: validatedOverride.superadmin_approval_ref }
        : {}),
      approved_at: nowIso,
    }

    return {
      allowed: true,
      target_stage_no: 4,
      target_stage_code: meta.code,
      release_mode: 'superadmin_final_shipment_override',
      shortfall_cents: stageStatus.shortfall_cents,
      audit,
    }
  }

  // Stages 1-3: check policy allows override for this stage
  if (!policy.allow_stage_override_for_stages.includes(input.target_stage_no)) {
    return {
      allowed: false,
      target_stage_no: input.target_stage_no,
      target_stage_code: meta.code,
      code: ContractErrorCode.STAGE_GATE_NOT_MET,
      http_status: 403,
      shortfall_cents: stageStatus.shortfall_cents,
      message: `Policy '${policy.policy_id}' does not permit supervisor override for stage ${input.target_stage_no}`,
    }
  }

  const audit: StageOverrideAuditDTO = {
    override_id: overrideId,
    custom_order_id: validatedOverride.custom_order_id,
    target_stage_no: input.target_stage_no,
    approved_by_staff_id: validatedOverride.approved_by_staff_id,
    override_reason: validatedOverride.override_reason,
    shortfall_cents_at_override: stageStatus.shortfall_cents,
    total_paid_cents_at_override: input.progress.total_paid_cents,
    threshold_cents_at_override: stageStatus.unlock_threshold_cents,
    is_final_shipment_override: false,
    approved_at: nowIso,
  }

  return {
    allowed: true,
    target_stage_no: input.target_stage_no,
    target_stage_code: meta.code,
    release_mode: 'supervisor_override',
    shortfall_cents: stageStatus.shortfall_cents,
    audit,
  }
}

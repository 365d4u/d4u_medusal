// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import {
  ContractErrorCode,
  ContractValidationError,
  FULFILLMENT_STAGES,
  FULFILLMENT_STAGE_NUMBERS,
  MAX_ORDER_CENTS,
  assertNonEmptyString,
  assertNonNegativeCents,
  isFulfillmentStageNo,
  isIntegerCents,
  isNonEmptyString,
  type BuiltinThresholdPolicyId,
  type CancellationRefundBreakdownDTO,
  type Cents,
  type ComputedStageThresholds,
  type FulfillmentStageCode,
  type FulfillmentStageNo,
  type StageThresholdOverrides,
  type ThresholdPolicyTemplate,
} from '../contracts/index'
import { computeStageThresholds } from './threshold-policy'

export interface CancellationRefundInput {
  custom_order_id: string
  total_paid_cents: Cents
  /** Highest fulfillment stage that has actually started/unlocked (0 if cancelled before Stage 1). */
  highest_started_stage_no: 0 | FulfillmentStageNo
  /** Provide precomputed thresholds OR (product_total_cents + optional shipping_fee_cents + policy). */
  thresholds?: ComputedStageThresholds
  product_total_cents?: Cents
  shipping_fee_cents?: Cents
  policy?: ThresholdPolicyTemplate | BuiltinThresholdPolicyId
  custom_stage_thresholds_cents?: StageThresholdOverrides
  /** Optional finance/supervisor final approved refund amount (must be 0 <= x <= total_paid_cents). */
  approved_refund_cents?: Cents
  refund_approved_by_staff_id?: string
  refund_decision_note?: string
}

/**
 * Pure cancellation & refund reference calculator.
 *
 * Formula:
 * - highest_started_stage_threshold_cents =
 *     0 if highest_started_stage_no === 0,
 *     else thresholds.stages[highest_started_stage_no]
 * - reference_consumed_cents = min(total_paid_cents, highest_started_stage_threshold_cents)
 * - reference_refundable_cents = total_paid_cents - reference_consumed_cents
 * - approved_refund_cents defaults to reference_refundable_cents; finance/supervisor may override
 *   strictly within [0, total_paid_cents].
 */
export function calculateCancellationRefund(
  input: CancellationRefundInput
): CancellationRefundBreakdownDTO {
  const customOrderId = assertNonEmptyString(
    input.custom_order_id,
    'custom_order_id',
    ContractErrorCode.INVALID_CANCELLATION_REQUEST
  )
  const totalPaid = assertNonNegativeCents(input.total_paid_cents, 'total_paid_cents')

  if (input.highest_started_stage_no !== 0 && !isFulfillmentStageNo(input.highest_started_stage_no)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_CANCELLATION_REQUEST,
      'highest_started_stage_no must be 0, 1, 2, 3, or 4',
      { received: input.highest_started_stage_no }
    )
  }

  let thresholds: ComputedStageThresholds
  if (input.thresholds !== undefined) {
    thresholds = input.thresholds
    if (!thresholds?.stages) {
      throw new ContractValidationError(ContractErrorCode.INVALID_THRESHOLD_POLICY, 'Cancellation threshold snapshot must include stages')
    }
    const { product_total_cents: product, shipping_fee_cents: shipping, grand_total_cents: grand, stages } = thresholds
    const amounts = [product, shipping, grand, ...FULFILLMENT_STAGE_NUMBERS.map(stage => stages[stage])]
    if (!amounts.every(amount => isIntegerCents(amount) && amount >= 0 && amount <= MAX_ORDER_CENTS) ||
        product === 0 || grand !== product + shipping ||
        stages[1] > stages[2] || stages[2] > stages[3] || stages[3] > product || stages[4] !== grand) {
      throw new ContractValidationError(ContractErrorCode.INVALID_THRESHOLD_POLICY, 'Invalid order totals or stages in cancellation threshold snapshot')
    }
  } else if (input.product_total_cents !== undefined) {
    thresholds = computeStageThresholds(
      input.product_total_cents,
      input.shipping_fee_cents ?? 0,
      input.policy,
      input.custom_stage_thresholds_cents
    )
  } else {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_CANCELLATION_REQUEST,
      'Either thresholds or product_total_cents must be provided'
    )
  }

  const highestStartedThreshold: Cents =
    input.highest_started_stage_no === 0
      ? 0
      : thresholds.stages[input.highest_started_stage_no]

  const highestStartedCode: 'NONE' | FulfillmentStageCode =
    input.highest_started_stage_no === 0
      ? 'NONE'
      : FULFILLMENT_STAGES[input.highest_started_stage_no].code

  const referenceConsumed: Cents = Math.min(totalPaid, highestStartedThreshold)
  const referenceRefundable: Cents = totalPaid - referenceConsumed

  let approvedRefund: Cents = referenceRefundable
  let isFinanceOverride = false

  if (input.approved_refund_cents !== undefined) {
    if (
      !isIntegerCents(input.approved_refund_cents) ||
      input.approved_refund_cents < 0 ||
      input.approved_refund_cents > totalPaid
    ) {
      throw new ContractValidationError(
        ContractErrorCode.INVALID_REFUND_AMOUNT,
        `approved_refund_cents (${String(input.approved_refund_cents)}) must be an integer between 0 and total_paid_cents (${totalPaid})`,
        {
          approved_refund_cents: input.approved_refund_cents,
          total_paid_cents: totalPaid,
        }
      )
    }
    approvedRefund = input.approved_refund_cents
    assertNonEmptyString(input.refund_approved_by_staff_id, 'refund_approved_by_staff_id', ContractErrorCode.INVALID_CANCELLATION_REQUEST)
    assertNonEmptyString(input.refund_decision_note, 'refund_decision_note', ContractErrorCode.INVALID_CANCELLATION_REQUEST)
    isFinanceOverride = true
  }

  return {
    custom_order_id: customOrderId,
    total_paid_cents: totalPaid,
    highest_started_stage_no: input.highest_started_stage_no,
    highest_started_stage_code: highestStartedCode,
    highest_started_stage_threshold_cents: highestStartedThreshold,
    reference_consumed_cents: referenceConsumed,
    reference_refundable_cents: referenceRefundable,
    approved_refund_cents: approvedRefund,
    final_retained_cents: totalPaid - approvedRefund,
    is_finance_override: isFinanceOverride,
    ...(isNonEmptyString(input.refund_approved_by_staff_id)
      ? { refund_approved_by_staff_id: input.refund_approved_by_staff_id.trim() }
      : {}),
    ...(isNonEmptyString(input.refund_decision_note)
      ? { refund_decision_note: input.refund_decision_note.trim() }
      : {}),
  }
}

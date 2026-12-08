import {
  ContractErrorCode,
  ContractValidationError,
  assertReviseCustomQuoteRequest,
  type BuiltinThresholdPolicyId,
  type Cents,
  type CustomOrderStatus,
  type FulfillmentStageNo,
  type PaymentTrancheDTO,
  type QuoteRevisionDTO,
  type ReviseCustomQuoteRequest,
  type StageOverrideAuditDTO,
  type ThresholdPolicyTemplate,
} from '../../contracts/src/index'
import { evaluateOrderProgress, type OrderProgressEvaluation } from './progress-gate'

export interface QuoteRevisionOrderState {
  custom_order_id: string
  status: CustomOrderStatus
  product_total_cents: Cents
  shipping_fee_cents: Cents
  policy?: ThresholdPolicyTemplate | BuiltinThresholdPolicyId
  tranches: ReadonlyArray<Pick<PaymentTrancheDTO, 'amount_cents' | 'status'>>
  refunded_cents?: Cents
  current_unlocked_stage: 0 | FulfillmentStageNo
  approved_artifact_stages?: ReadonlyArray<1 | 2 | 3>
  stage_overrides?: ReadonlyArray<Pick<StageOverrideAuditDTO, 'target_stage_no'>>
  current_revision_no?: number
}

export interface QuoteRevisionResult {
  revision: QuoteRevisionDTO
  previous_progress: OrderProgressEvaluation
  updated_progress: OrderProgressEvaluation
  /** Invariant: revising quote NEVER rolls back or locks current_unlocked_stage. */
  current_stage_preserved: true
  delta_product_total_cents: Cents
  delta_shipping_fee_cents: Cents
  delta_grand_total_cents: Cents
}

const NON_REVISABLE_STATUSES: ReadonlySet<CustomOrderStatus> = new Set([
  'shipped',
  'completed',
  'cancelled',
])

/**
 * Pure quote revision engine.
 * Recomputes all 4 stage thresholds under the new price while strictly preserving:
 * - total_paid_cents (all captured tranches unchanged)
 * - current_unlocked_stage (NEVER rolled back or locked even when new price raises its threshold)
 */
export function applyQuoteRevision(
  currentState: QuoteRevisionOrderState,
  revisionInput: ReviseCustomQuoteRequest,
  options?: { revision_id?: string; now_iso?: string }
): QuoteRevisionResult {
  const validated = assertReviseCustomQuoteRequest(revisionInput)

  if (validated.custom_order_id !== currentState.custom_order_id) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_QUOTE_REVISION,
      `Revision custom_order_id '${validated.custom_order_id}' does not match order '${currentState.custom_order_id}'`
    )
  }

  if (NON_REVISABLE_STATUSES.has(currentState.status)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_ORDER_TRANSITION,
      `Cannot revise quote for order in '${currentState.status}' status`,
      { status: currentState.status }
    )
  }

  const previousProgress = evaluateOrderProgress({
    product_total_cents: currentState.product_total_cents,
    shipping_fee_cents: currentState.shipping_fee_cents,
    policy: currentState.policy,
    tranches: currentState.tranches,
    refunded_cents: currentState.refunded_cents,
    current_unlocked_stage: currentState.current_unlocked_stage,
    approved_artifact_stages: currentState.approved_artifact_stages,
    stage_overrides: currentState.stage_overrides,
  })

  const newProductTotal = validated.new_product_total_cents
  const newShippingFee = validated.new_shipping_fee_cents ?? currentState.shipping_fee_cents

  const updatedProgress = evaluateOrderProgress({
    product_total_cents: newProductTotal,
    shipping_fee_cents: newShippingFee,
    policy: currentState.policy,
    tranches: currentState.tranches,
    refunded_cents: currentState.refunded_cents,
    current_unlocked_stage: currentState.current_unlocked_stage,
    approved_artifact_stages: currentState.approved_artifact_stages,
    stage_overrides: currentState.stage_overrides,
  })

  const revisionNo = (currentState.current_revision_no ?? 0) + 1
  const nowIso = options?.now_iso ?? new Date().toISOString()
  const revisionId =
    options?.revision_id ?? `qrev_${currentState.custom_order_id}_${revisionNo}`

  const revision: QuoteRevisionDTO = {
    revision_id: revisionId,
    custom_order_id: currentState.custom_order_id,
    revision_no: revisionNo,
    previous_product_total_cents: currentState.product_total_cents,
    new_product_total_cents: newProductTotal,
    previous_shipping_fee_cents: currentState.shipping_fee_cents,
    new_shipping_fee_cents: newShippingFee,
    previous_grand_total_cents: previousProgress.grand_total_cents,
    new_grand_total_cents: updatedProgress.grand_total_cents,
    previous_thresholds: previousProgress.thresholds,
    new_thresholds: updatedProgress.thresholds,
    revised_by_staff_id: validated.revised_by_staff_id,
    revision_reason: validated.revision_reason,
    customer_acknowledged: Boolean(validated.customer_acknowledged),
    ...(validated.crm_message_ref ? { crm_message_ref: validated.crm_message_ref } : {}),
    revised_at: nowIso,
  }

  return {
    revision,
    previous_progress: previousProgress,
    updated_progress: updatedProgress,
    current_stage_preserved: true,
    delta_product_total_cents: newProductTotal - currentState.product_total_cents,
    delta_shipping_fee_cents: newShippingFee - currentState.shipping_fee_cents,
    delta_grand_total_cents:
      updatedProgress.grand_total_cents - previousProgress.grand_total_cents,
  }
}

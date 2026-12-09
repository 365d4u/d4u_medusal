// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import {
  ContractErrorCode,
  ContractValidationError,
  assertReviseCustomQuoteRequest,
  type Cents,
  type CustomOrderStatus,
  type QuoteRevisionDTO,
  type ReviseCustomQuoteRequest,
} from '../contracts/index'
import { evaluateOrderProgress, type OrderProgressEvaluation, type OrderProgressInput } from './progress-gate'

export interface QuoteRevisionOrderState extends OrderProgressInput {
  status: CustomOrderStatus
  shipping_fee_cents: Cents
  current_revision_no: number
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

  const currentRevision = currentState.current_revision_no
  if (!Number.isSafeInteger(currentRevision) || currentRevision < 0 || currentRevision >= Number.MAX_SAFE_INTEGER) {
    throw new ContractValidationError(ContractErrorCode.INVALID_QUOTE_REVISION, 'current_revision_no must be a non-negative safe integer')
  }

  const revisionNo = currentRevision + 1
  const previousProgress = evaluateOrderProgress(currentState)
  const newProductTotal = validated.new_product_total_cents
  const newShippingFee = validated.new_shipping_fee_cents ?? currentState.shipping_fee_cents
  const previousOverrides = {
    ...previousProgress.policy.custom_stage_thresholds_cents, ...currentState.custom_stage_thresholds_cents,
  }
  const newOverrides = {
    ...previousOverrides,
    ...(previousOverrides.stage_4_cents !== undefined ? { stage_4_cents: newProductTotal + newShippingFee } : {}),
    ...validated.new_custom_stage_thresholds_cents,
  }

  const updatedProgress = evaluateOrderProgress({
    ...currentState,
    product_total_cents: newProductTotal,
    shipping_fee_cents: newShippingFee,
    custom_stage_thresholds_cents: newOverrides,
  })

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
    overpaid_cents: updatedProgress.overpaid_cents,
    requires_refund_review: updatedProgress.overpaid_cents > 0,
    previous_thresholds: previousProgress.thresholds,
    new_thresholds: updatedProgress.thresholds,
    new_custom_stage_thresholds_cents: newOverrides,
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

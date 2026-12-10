// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import {
  ContractErrorCode,
  ContractValidationError,
  OCEAN_LIMIT_THRESHOLD_CENTS,
  assertNonNegativeCents,
  assertPhysicalJewelryAnchor,
  assertPositiveCents,
  formatCentsUsd,
  isValidCardExpiry,
  requiresOceanLimitWaiver,
  type Cents,
  type CombinedPaymentAllocationDTO,
  cardTargetType,
  type CombinedPaymentCardDTO,
  type CombinedPaymentCardItemDTO,
  type CombinedPaymentConflictItem,
  type CombinedPaymentConflictPayload,
  type CurrencyCode,
  type CustomOrderStatus,
  type PhysicalJewelryAnchor,
} from '../contracts/index'

export interface LiveCustomOrderSnapshot {
  custom_order_id: string
  custom_order_no: string
  customer_email: string
  currency_code: CurrencyCode
  status: CustomOrderStatus
  grand_total_cents: Cents
  total_paid_cents: Cents
  remaining_balance_cents: Cents
  physical_anchor: PhysicalJewelryAnchor
}

export interface EvaluateCombinedConflictsOptions {
  selected_order_ids?: readonly string[]
  amount_overrides_cents?: Readonly<Record<string, Cents>>
  /** A reserved PSP amount may still fit after repricing. New cards retain their issuance snapshot checks. */
  bound_intent?: boolean
  now_iso?: string
}

export interface EvaluateCombinedConflictsResult {
  has_conflicts: boolean
  conflict_payload: CombinedPaymentConflictPayload | null
}

export interface PlanCombinedAllocationsOptions {
  amount_overrides_cents?: Readonly<Record<string, Cents>>
  batch_idempotency_key: string
  ocean_limit_cents?: Cents
  /** A reserved PSP amount may still fit after repricing. New cards retain their issuance snapshot checks. */
  bound_intent?: boolean
  now_iso?: string
}

export interface CombinedPaymentAllocationPlan {
  card_id: string
  currency_code: CurrencyCode
  total_charged_cents: Cents
  requires_ocean_limit_waiver: boolean
  ocean_limit_cents: Cents
  ocean_limit_notice?: string
  allocations: CombinedPaymentAllocationDTO[]
  deselected_order_ids: string[]
}

function getLiveOrder(
  liveOrdersById:
    | ReadonlyMap<string, LiveCustomOrderSnapshot>
    | Readonly<Record<string, LiveCustomOrderSnapshot>>,
  orderId: string
): LiveCustomOrderSnapshot | undefined {
  if (liveOrdersById instanceof Map) {
    return liveOrdersById.get(orderId)
  }
  return (liveOrdersById as Readonly<Record<string, LiveCustomOrderSnapshot>>)[orderId]
}

/**
 * Evaluates live order states against a combined payment card to detect concurrent double-payment,
 * already-promoted drafts, cancelled orders, overpayments, or expired cards.
 * Produces the structured HTTP 409 `COMBINED_PAYMENT_CONFLICT` payload when conflicts exist.
 */
export function evaluateCombinedCardConflicts(
  card: Pick<
    CombinedPaymentCardDTO,
    'card_id' | 'customer_email' | 'currency_code' | 'status' | 'items' | 'expires_at'
  >,
  liveOrdersById:
    | ReadonlyMap<string, LiveCustomOrderSnapshot>
    | Readonly<Record<string, LiveCustomOrderSnapshot>>,
  options?: EvaluateCombinedConflictsOptions
): EvaluateCombinedConflictsResult {
  const conflicts: CombinedPaymentConflictItem[] = []
  const nowMs = options?.now_iso ? Date.parse(options.now_iso) : Date.now()

  const payable = card.status === 'open' || card.status === 'partially_executed'
  const expired = card.expires_at !== undefined &&
    (!isValidCardExpiry(card.expires_at) || !(nowMs < Date.parse(card.expires_at)))
  if (!payable || expired) {
    return {
      has_conflicts: true,
      conflict_payload: {
        code: ContractErrorCode.COMBINED_PAYMENT_CONFLICT,
        http_status: 409,
        card_id: card.card_id,
        conflicts: [{
          custom_order_id: '*',
          reason: payable ? 'CARD_EXPIRED' : 'CARD_NOT_PAYABLE',
          message: payable ? `Card ${card.card_id} has expired or has an invalid expiry`
            : `Card ${card.card_id} cannot accept payments in status '${card.status}'`,
        }],
      },
    }
  }

  // Detect duplicate order IDs inside the card itself
  const seenCardOrderIds = new Set<string>()
  for (const item of card.items) {
    if (seenCardOrderIds.has(item.custom_order_id)) {
      conflicts.push({
        custom_order_id: item.custom_order_id,
        custom_order_no: item.custom_order_no,
        reason: 'DUPLICATE_ORDER_IN_CARD',
        message: `Order ${item.custom_order_no} appears multiple times in card ${card.card_id}`,
      })
    }
    seenCardOrderIds.add(item.custom_order_id)
  }

  const selectedSet =
    options?.selected_order_ids !== undefined
      ? new Set(options.selected_order_ids)
      : null

  const itemsToCheck: CombinedPaymentCardItemDTO[] = selectedSet
    ? card.items.filter((item) => selectedSet.has(item.custom_order_id))
    : card.items

  const normalizedCardEmail = card.customer_email.trim().toLowerCase()
  const normalizedCardCurrency = card.currency_code.trim().toLowerCase()

  for (const item of itemsToCheck) {
    const requestedAmount =
      options?.amount_overrides_cents?.[item.custom_order_id] ??
      item.suggested_amount_cents
    const live = getLiveOrder(liveOrdersById, item.custom_order_id)

    if (!live) {
      conflicts.push({
        custom_order_id: item.custom_order_id,
        custom_order_no: item.custom_order_no,
        reason: 'ORDER_NOT_FOUND',
        message: `Custom order ${item.custom_order_no} (${item.custom_order_id}) was not found`,
        requested_amount_cents: requestedAmount,
      })
      continue
    }

    if (live.customer_email.trim().toLowerCase() !== normalizedCardEmail) {
      conflicts.push({
        custom_order_id: live.custom_order_id,
        custom_order_no: live.custom_order_no,
        reason: 'CUSTOMER_MISMATCH',
        message: `Order ${live.custom_order_no} belongs to a different customer`,
        live_status: live.status,
        live_remaining_balance_cents: live.remaining_balance_cents,
        requested_amount_cents: requestedAmount,
      })
      continue
    }

    if (live.currency_code.trim().toLowerCase() !== normalizedCardCurrency) {
      conflicts.push({
        custom_order_id: live.custom_order_id,
        custom_order_no: live.custom_order_no,
        reason: 'CURRENCY_MISMATCH',
        message: `Order ${live.custom_order_no} currency (${live.currency_code}) does not match card currency (${card.currency_code})`,
        live_status: live.status,
        live_remaining_balance_cents: live.remaining_balance_cents,
        requested_amount_cents: requestedAmount,
      })
      continue
    }

    if (live.status === 'shipped' || live.status === 'cancelled') {
      conflicts.push({
        custom_order_id: live.custom_order_id,
        custom_order_no: live.custom_order_no,
        reason: live.status === 'shipped' ? 'ORDER_SHIPPED' : 'ORDER_CANCELLED',
        message: `Order ${live.custom_order_no} is ${live.status} and cannot accept payment`,
        live_status: live.status,
        live_remaining_balance_cents: live.remaining_balance_cents,
        requested_amount_cents: requestedAmount,
      })
      continue
    }

    if (live.status === 'completed' || live.remaining_balance_cents <= 0) {
      conflicts.push({
        custom_order_id: live.custom_order_id,
        custom_order_no: live.custom_order_no,
        reason: 'ORDER_ALREADY_PAID_IN_FULL',
        message: `Order ${live.custom_order_no} is already paid in full`,
        live_status: live.status,
        live_remaining_balance_cents: live.remaining_balance_cents,
        requested_amount_cents: requestedAmount,
      })
      continue
    }

    if (
      (item.item_kind === 'new_draft_deposit' || item.expected_order_status === 'draft') &&
      live.status !== 'draft'
    ) {
      conflicts.push({
        custom_order_id: live.custom_order_id,
        custom_order_no: live.custom_order_no,
        reason: 'ORDER_ALREADY_PROMOTED',
        message: `Draft order ${live.custom_order_no} was already paid/promoted (live status: ${live.status})`,
        live_status: live.status,
        live_remaining_balance_cents: live.remaining_balance_cents,
        requested_amount_cents: requestedAmount,
      })
      continue
    }

    if (!options?.bound_intent && item.expected_remaining_balance_cents !== undefined &&
        item.expected_remaining_balance_cents !== live.remaining_balance_cents) {
      conflicts.push({
        custom_order_id: live.custom_order_id,
        custom_order_no: live.custom_order_no,
        reason: 'REMAINING_BALANCE_CHANGED',
        message: `Refresh the card for the current balance of ${live.custom_order_no}`,
        live_remaining_balance_cents: live.remaining_balance_cents,
      })
    }
    if (requestedAmount > live.remaining_balance_cents) {
      conflicts.push({
        custom_order_id: live.custom_order_id,
        custom_order_no: live.custom_order_no,
        reason: 'AMOUNT_EXCEEDS_REMAINING_BALANCE',
        message: `Requested payment ${formatCentsUsd(requestedAmount)} for order ${live.custom_order_no} exceeds live remaining balance ${formatCentsUsd(live.remaining_balance_cents)}`,
        live_status: live.status,
        live_remaining_balance_cents: live.remaining_balance_cents,
        requested_amount_cents: requestedAmount,
      })
    }
  }

  if (conflicts.length === 0) {
    return { has_conflicts: false, conflict_payload: null }
  }

  return {
    has_conflicts: true,
    conflict_payload: {
      code: ContractErrorCode.COMBINED_PAYMENT_CONFLICT,
      http_status: 409,
      card_id: card.card_id,
      conflicts,
    },
  }
}

/**
 * Plans exact per-order payment allocations for a customer's selected items on a combined card.
 * - Supports customer deselecting optional items before paying.
 * - Rejects concurrent double-payment conflicts with HTTP 409 `COMBINED_PAYMENT_CONFLICT`.
 * - Enforces iOS Guideline 3.1.3(e) physical jewelry anchor on every allocated order.
 * - Computes exact merged total and Oceanpayment >= $1,000 limit notice.
 */
export function planCombinedPaymentAllocations(
  card: Pick<
    CombinedPaymentCardDTO,
    'card_id' | 'customer_email' | 'currency_code' | 'status' | 'items' | 'expires_at'
  >,
  selectedOrderIds: readonly string[],
  liveOrdersById:
    | ReadonlyMap<string, LiveCustomOrderSnapshot>
    | Readonly<Record<string, LiveCustomOrderSnapshot>>,
  options: PlanCombinedAllocationsOptions
): CombinedPaymentAllocationPlan {
  // Run live conflict detection before planning allocations
  const conflictCheck = evaluateCombinedCardConflicts(card, liveOrdersById, {
    selected_order_ids: Array.isArray(selectedOrderIds) ? selectedOrderIds : [],
    amount_overrides_cents: options.amount_overrides_cents,
    now_iso: options.now_iso,
    bound_intent: options.bound_intent,
  })
  if (conflictCheck.has_conflicts && conflictCheck.conflict_payload) {
    throw new ContractValidationError(
      ContractErrorCode.COMBINED_PAYMENT_CONFLICT,
      `Combined payment conflict detected on card '${card.card_id}' (${conflictCheck.conflict_payload.conflicts.length} conflict(s))`,
      conflictCheck.conflict_payload as unknown as Record<string, unknown>,
      409
    )
  }

  if (!Array.isArray(selectedOrderIds) || selectedOrderIds.length === 0) {
    throw new ContractValidationError(
      ContractErrorCode.COMBINED_CARD_EMPTY,
      'At least one custom order must be selected for combined payment'
    )
  }

  if (!options.batch_idempotency_key || !options.batch_idempotency_key.trim()) {
    throw new ContractValidationError(
      ContractErrorCode.IDEMPOTENCY_KEY_REQUIRED,
      'batch_idempotency_key is required'
    )
  }

  const cardItemsByOrderId = new Map<string, CombinedPaymentCardItemDTO>()
  for (const item of card.items) {
    cardItemsByOrderId.set(item.custom_order_id, item)
  }

  const selectedSet = new Set<string>()
  for (const orderId of selectedOrderIds) {
    if (!cardItemsByOrderId.has(orderId)) {
      throw new ContractValidationError(
        ContractErrorCode.COMBINED_CARD_ITEM_INVALID,
        `Order '${orderId}' does not exist in combined payment card '${card.card_id}'`,
        { card_id: card.card_id, custom_order_id: orderId }
      )
    }
    if (selectedSet.has(orderId)) {
      throw new ContractValidationError(
        ContractErrorCode.COMBINED_CARD_ITEM_INVALID,
        `Duplicate selected order '${orderId}'`
      )
    }
    selectedSet.add(orderId)
  }

  // Ensure customer did not deselect a non-deselectable item
  const deselectedOrderIds: string[] = []
  for (const item of card.items) {
    if (!selectedSet.has(item.custom_order_id)) {
      if (item.allow_customer_deselect === false) {
        throw new ContractValidationError(
          ContractErrorCode.COMBINED_CARD_ITEM_INVALID,
          `Order ${item.custom_order_no} cannot be deselected from card '${card.card_id}'`,
          { custom_order_id: item.custom_order_id }
        )
      }
      deselectedOrderIds.push(item.custom_order_id)
    }
  }

  // Validate amount overrides
  if (options.amount_overrides_cents) {
    for (const [orderId, amount] of Object.entries(options.amount_overrides_cents)) {
      const item = cardItemsByOrderId.get(orderId)
      if (!item) {
        throw new ContractValidationError(
          ContractErrorCode.COMBINED_CARD_ITEM_INVALID,
          `Amount override specified for unknown order '${orderId}'`
        )
      }
      if (!item.allow_amount_edit) {
        throw new ContractValidationError(
          ContractErrorCode.COMBINED_CARD_ITEM_INVALID,
          `Amount editing is not allowed for order ${item.custom_order_no}`
        )
      }
      assertPositiveCents(amount, `amount_overrides_cents.${orderId}`)
    }
  }

  const batchKey = options.batch_idempotency_key.trim()
  const allocations: CombinedPaymentAllocationDTO[] = []
  let totalCharged: Cents = 0

  for (const orderId of selectedOrderIds) {
    const item = cardItemsByOrderId.get(orderId)!
    const live = getLiveOrder(liveOrdersById, orderId)!

    // Enforce physical jewelry compliance on every billable item
    assertPhysicalJewelryAnchor(
      live.physical_anchor,
      `combined_card[${card.card_id}].order[${live.custom_order_no}].physical_anchor`
    )

    const allocated = assertPositiveCents(
      options.amount_overrides_cents?.[orderId] ?? item.suggested_amount_cents,
      `allocation.${orderId}`
    )
    assertNonNegativeCents(live.remaining_balance_cents, `live.remaining_balance_cents`)

    totalCharged += allocated
    allocations.push({
      custom_order_id: live.custom_order_id,
      custom_order_no: live.custom_order_no,
      allocated_amount_cents: allocated,
      target_type: item.target_type ?? cardTargetType(item.item_kind),
      item_kind: item.item_kind,
      tranche_idempotency_key: `${batchKey}:${live.custom_order_id}`,
      will_promote_draft: live.status === 'draft',
      remaining_balance_after_cents: live.remaining_balance_cents - allocated,
    })
  }

  const oceanLimit = options.ocean_limit_cents ?? OCEAN_LIMIT_THRESHOLD_CENTS
  const requiresWaiver = requiresOceanLimitWaiver(totalCharged, oceanLimit)

  return {
    card_id: card.card_id,
    currency_code: card.currency_code,
    total_charged_cents: totalCharged,
    requires_ocean_limit_waiver: requiresWaiver,
    ocean_limit_cents: oceanLimit,
    ...(requiresWaiver
      ? {
          ocean_limit_notice: `合并实付总额 ${formatCentsUsd(totalCharged)} 达到或超过 ${formatCentsUsd(oceanLimit)}，信用卡/Apple Pay 通道将触发 Oceanpayment 限额拦截，请使用 PayPal、拆分支付或申请豁免`,
        }
      : {}),
    allocations,
    deselected_order_ids: deselectedOrderIds,
  }
}

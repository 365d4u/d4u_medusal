// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { ContractValidationError } from './errors'
import type { ArtifactKind, PublicArtifactReviewFields } from './custom-order'
import type { FulfillmentStageNo } from './threshold-policy'

export const ORDER_FILTERS = {
  order_kind: ['standard', 'custom', 'invoice'],
  source: ['storefront', 'admin_workbench', 'crm_inbox', 'customization', 'manual_invoice'],
  order_status: ['active', 'cancelled', 'completed', 'review'],
  payment_status: ['unpaid', 'partial', 'settled', 'overpaid', 'review'],
  refund_status: ['none', 'pending', 'partial', 'full', 'review'],
  fulfillment_status: ['unfulfilled', 'partially_fulfilled', 'fulfilled', 'partially_shipped', 'shipped',
    'partially_delivered', 'delivered', 'design', 'production', 'ready_to_ship', 'manual', 'review'],
  risk_status: ['clear', 'review'],
} as const

type OrderStates = { [K in keyof typeof ORDER_FILTERS]: typeof ORDER_FILTERS[K][number] }
export type OrderKind = OrderStates['order_kind']
export type OrderQuery = Partial<OrderStates> & {
  q?: string
  currency_code?: string
  limit: number
  offset: number
}

export function parseOrderId(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 128 || /[\s\x00-\x1f\x7f/\\]/.test(value))
    throw new ContractValidationError('INVALID_ORDER_QUERY', 'Invalid order ID')
  return value
}

export function parseOrderQuery(input: Record<string, unknown>): OrderQuery {
  function invalid(): never {
    throw new ContractValidationError('INVALID_ORDER_QUERY', 'Invalid order filter or pagination')
  }
  const result: OrderQuery = { limit: 25, offset: 0 }
  for (const [key, raw] of Object.entries(input)) {
    if (typeof raw !== 'string' || !raw.trim()) invalid()
    const value = raw.trim()
    if (key === 'limit' || key === 'offset') {
      if (!/^\d+$/.test(value) || Number(value) > (key === 'limit' ? 100 : 2147483647) ||
        (key === 'limit' && !Number(value))) invalid()
      result[key] = Number(value)
    } else if (key === 'q') {
      if (value.length > 128 || /[\x00-\x1f\x7f]/.test(raw)) invalid()
      result.q = value
    } else if (key === 'currency_code') {
      if (!/^[a-z]{3}$/i.test(value)) invalid()
      result.currency_code = value.toLowerCase()
    } else if (Object.hasOwn(ORDER_FILTERS, key) &&
      (ORDER_FILTERS[key as keyof OrderStates] as readonly string[]).includes(value)) {
      Object.assign(result, { [key]: value })
    } else invalid()
  }
  return result
}

/** All fields use the order currency's minor unit. Unknown financials are never zero-filled. */
export interface OrderAmounts {
  total_minor: number
  captured_minor: number
  refunded_minor: number
  net_minor: number
  due_minor: number
  overpaid_minor: number
}
export function orderAmounts(total: number, captured: number, refunded: number): OrderAmounts {
  if (![total, captured, refunded].every(n => Number.isSafeInteger(n) && n >= 0) || refunded > captured)
    throw new ContractValidationError('INVALID_AMOUNT_CENTS', 'Invalid order ledger')
  const net = captured - refunded
  return { total_minor: total, captured_minor: captured, refunded_minor: refunded,
    net_minor: net, due_minor: Math.max(0, total - net), overpaid_minor: Math.max(0, net - total) }
}

export type OrderAction = import('./order-commands').OrderCommand['action']
export type OrderBlock = 'FORBIDDEN' | 'REVIEW_REQUIRED' | 'CLOSED' | 'NO_BALANCE' | 'NO_PENDING_REVIEW'
  | 'REFUND_LIMIT' | 'FINAL_PAYMENT_REQUIRED' | 'FULFILLMENT_REQUIRED' | 'ADDRESS_UNVERIFIED' | 'NATIVE_WORKFLOW'
export interface OrderActions {
  allowed_actions: OrderAction[]
  blocked_actions: Partial<Record<OrderAction, OrderBlock>>
}

/** Created from the locked ledger. Only the specialist refund endpoint accepts
 * an independent after-sales approval, via AfterSalesRefundEvidence. */
export type CustomRefundAuthorization =
  | { purpose: 'confirmed_reduction'; revision: number; limit_minor: number }
  | { purpose: 'cancellation'; retained_minor: number; limit_minor: number }
  | { purpose: 'after_sales'; reference: string }
export interface AfterSalesRefundEvidence { after_sales_reference: string }

/** Advice for existing workflows. Never grants write access. */
export function orderActions(order: OrderStates & { amounts: OrderAmounts | null }, actor: {
  customer: boolean
  finance: boolean
  pendingReview: boolean
  refundable: number
  addressVerified: boolean
  manage?: boolean
  nativeAdmin?: boolean
  pendingQuote?: boolean
  approvedQuoteOnly?: boolean
  /** Every historical refund is a posted reduction against a verified revision. */
  reductionsOnly?: boolean
  /** A structurally valid proposal can be withdrawn despite a financial hold. */
  canVoidQuote?: boolean
  hasAddress?: boolean
  nativeRefund?: boolean
  nativeCancel?: boolean
  hasRemaining?: boolean
  hasUnshipped?: boolean
  hasUndelivered?: boolean
  productionApproved?: boolean
  busy?: boolean
  /** Server verified the approved adjustment and found no other risk. */
  approvedAdjustment?: 'confirmed_reduction' | 'cancellation'
}): OrderActions {
  const result: OrderActions = { allowed_actions: [], blocked_actions: {} }
  function decide(action: OrderAction, reason?: OrderBlock) {
    if (reason) result.blocked_actions[action] = reason
    else result.allowed_actions.push(action)
  }
  const custom = order.order_kind === 'custom'
  const standard = order.order_kind === 'standard'
  const manage = actor.manage === true && !actor.customer
  const native = actor.nativeAdmin === true && !actor.customer
  const blocked = actor.busy || order.risk_status !== 'clear' || !order.amounts ||
    [order.order_status, order.payment_status, order.refund_status, order.fulfillment_status].includes('review') ||
    order.refund_status === 'pending' || order.payment_status === 'overpaid' ? 'REVIEW_REQUIRED'
    : order.order_status !== 'active' ? 'CLOSED'
    : order.order_kind !== 'custom' ? 'NATIVE_WORKFLOW' : undefined
  const shipped = ['shipped','delivered','partially_shipped','partially_delivered'].includes(order.fulfillment_status)
  const closed = shipped ? 'CLOSED' : blocked
  const adjustment = !actor.busy && order.order_kind === 'custom' && order.payment_status === 'overpaid' &&
    order.amounts && order.amounts.overpaid_minor > 0 && order.risk_status === 'review' &&
    order.fulfillment_status !== 'review' && ['none','partial'].includes(order.refund_status) &&
    ((order.order_status === 'active' && actor.approvedAdjustment === 'confirmed_reduction') ||
      (order.order_status === 'cancelled' && actor.approvedAdjustment === 'cancellation'))
  const canCollect = order.refund_status === 'none' || (order.refund_status === 'partial' && actor.reductionsOnly === true)
  decide('pay', !actor.customer ? 'FORBIDDEN' : closed ??
    (!canCollect ? 'REVIEW_REQUIRED' : !order.amounts?.due_minor ? 'NO_BALANCE' : undefined))
  decide('review_artifact', !actor.customer && !manage ? 'FORBIDDEN' : closed ?? (!actor.pendingReview ? 'NO_PENDING_REVIEW' : undefined))
  const active = order.order_status === 'active'
  const nativeClear = !actor.busy && active && order.amounts && order.risk_status === 'clear'
  const nativeDelivery = !native || !standard ? 'FORBIDDEN' : !nativeClear ? 'REVIEW_REQUIRED'
    : !['none','partial'].includes(order.refund_status) ? 'REVIEW_REQUIRED'
    : order.payment_status !== 'settled' ? 'FINAL_PAYMENT_REQUIRED' : undefined
  const nativeShip = nativeDelivery ?? (order.refund_status !== 'none' ? 'REVIEW_REQUIRED'
    : !actor.addressVerified ? 'ADDRESS_UNVERIFIED' : undefined)
  const quote = custom && active && actor.pendingQuote && actor.approvedQuoteOnly && !actor.busy
  decide('propose_quote', !custom || !manage ? 'FORBIDDEN'
    : adjustment && active && !shipped ? undefined : closed)
  decide('confirm_quote', !custom || (!actor.customer && !manage) ? 'FORBIDDEN' : quote ? undefined : 'REVIEW_REQUIRED')
  decide('void_quote', !custom || !manage ? 'FORBIDDEN'
    : quote || (active && actor.pendingQuote && actor.canVoidQuote && !actor.busy) ? undefined : 'REVIEW_REQUIRED')
  decide('record_payment', !custom || !manage || !actor.finance ? 'FORBIDDEN' : closed ??
    (!canCollect ? 'REVIEW_REQUIRED' : !order.amounts?.due_minor ? 'NO_BALANCE' : undefined))
  decide('refund', !actor.finance || actor.customer || (custom && !manage) ? 'FORBIDDEN'
    : !(adjustment || (!custom && native && actor.nativeRefund && !actor.busy)) ? blocked ?? 'REFUND_LIMIT'
    : actor.refundable > 0 ? undefined : 'REFUND_LIMIT')
  // The existing staff cancellation workflow uses the stage-based retention.
  // A final-stage decision or any explicit refund override requires finance.
  decide('cancel', custom ? !manage || (order.fulfillment_status==='ready_to_ship' && !actor.finance) ? 'FORBIDDEN' : closed
    : standard && native && nativeClear && actor.nativeCancel===true && order.payment_status === 'unpaid' && order.fulfillment_status === 'unfulfilled'
      ? undefined : 'NATIVE_WORKFLOW')
  decide('set_address', !custom || !manage ? 'FORBIDDEN' : closed)
  decide('verify_address', !(custom ? manage : standard && native) ? 'FORBIDDEN'
    : !nativeClear || (custom && shipped) || !actor.hasAddress ? 'REVIEW_REQUIRED' : undefined)
  decide('fulfill', nativeShip ?? (actor.hasRemaining ? undefined : 'FULFILLMENT_REQUIRED'))
  decide('ship', custom ? !manage ? 'FORBIDDEN' : blocked ??
    (order.payment_status !== 'settled' || order.amounts?.due_minor ? 'FINAL_PAYMENT_REQUIRED'
      : order.fulfillment_status !== 'ready_to_ship' || actor.productionApproved === false ? 'FULFILLMENT_REQUIRED'
      : !actor.addressVerified ? 'ADDRESS_UNVERIFIED' : undefined)
    : nativeShip ?? (actor.hasUnshipped ? undefined : 'FULFILLMENT_REQUIRED'))
  decide('complete', custom ? !manage ? 'FORBIDDEN' : blocked ??
    (order.fulfillment_status === 'shipped' ? undefined : 'FULFILLMENT_REQUIRED')
    : nativeDelivery ?? (actor.hasUndelivered ? undefined : 'FULFILLMENT_REQUIRED'))
  return result
}

export interface OrderSummary extends OrderStates, OrderActions {
  order_id: string
  order_no: string
  currency_code: string
  minor_digits: number | null
  amounts: OrderAmounts | null
  /** 0 = promoted, awaiting stage 1. Null for non-custom or missing ledger. */
  custom_stage: 0 | FulfillmentStageNo | null
  version: string
  created_at: string
  updated_at: string
}
export interface OrderAlias {
  source: 'medusa' | 'custom_id' | 'custom_number' | 'invoice' | 'cd_no'
  value: string
}
export interface OrderDetail extends OrderSummary {
  custom: null | {
    custom_order_id: string
    version: number
    quote_revision: number
    pending_quote?: { revision: number; product_minor: number; shipping_minor: number }
    product_minor: number
    shipping_minor: number
    stages: { stage: FulfillmentStageNo; threshold_minor: number; previous_approved: boolean }[]
    artifacts: (Pick<PublicArtifactReviewFields, 'review_status'> & {
      id: string; stage: FulfillmentStageNo; kind: ArtifactKind
    })[]
  }
}
export interface OrderFinance {
  /** Upper bound for a documented difference or cancellation, never the whole payment by default. */
  approved_difference_minor?: number
  reserved_minor: number
  /** Aggregate headroom only. A native payment may include several captures. */
  refundable_minor: number
  allocations: {
    basis: 'payment' | 'custom_tranche'
    /** No per-capture authorization can be derived from a payment-level refund. */
    capture_refundable_minor: null
    allocation_id: string
    captured_minor: number
    refunded_minor: number
    reserved_minor: number
    refundable_minor: number
  }[]
}
export interface StaffOrderDetail extends OrderDetail {
  aliases: OrderAlias[]
  review_reasons: string[]
  finance?: OrderFinance
}
export interface OrderPage {
  orders: OrderSummary[]
  count: number
  limit: number
  offset: number
  totals: (OrderAmounts & { currency_code: string; minor_digits: number; count: number })[]
  /** Rows with unknown financials, excluded from totals. */
  unpriced_count: number
}

/** Reserved v1 identity, independent of any current transport or channel. */
export type OrderEventCause = { event_type: 'payment_recorded'; allocation_id: string }
  | { event_type: 'fully_paid'; settlement_sequence: number }
export type OrderCenterEvent = OrderEventCause & {
  event_id: string
  environment: string
  order_id: string
  version: string
  occurred_at: string
  currency_code: string
  amount_minor: number
}
export function orderEventId(environment: string, orderId: string, cause: OrderEventCause): string {
  const key = cause.event_type === 'fully_paid' ? cause.settlement_sequence : cause.allocation_id
  if (!environment.trim() || !orderId.trim() || (cause.event_type === 'fully_paid'
    ? !Number.isSafeInteger(cause.settlement_sequence) || cause.settlement_sequence <= 0
    : !cause.allocation_id.trim())) throw new ContractValidationError('INVALID_EVENT_PAYLOAD', 'Missing event identity')
  return ['order-v1', environment, orderId, cause.event_type, String(key)].map(encodeURIComponent).join(':')
}

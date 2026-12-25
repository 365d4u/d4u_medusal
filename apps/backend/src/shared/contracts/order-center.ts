// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { ContractValidationError } from './errors'
import type { ArtifactKind, PublicArtifactReviewFields } from './custom-order'
import type { FulfillmentStageNo } from './threshold-policy'

export const ORDER_FILTERS = {
  order_kind: ['standard', 'custom', 'invoice'],
  source: ['storefront', 'admin_workbench', 'crm_inbox', 'customization', 'manual_invoice', 'storefront_self_serve'],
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
  nativeFulfillment?: boolean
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
  const fulfillment = native || (actor.nativeFulfillment === true && !actor.customer)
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
  const nativeDelivery = !fulfillment || !standard ? 'FORBIDDEN' : !nativeClear ? 'REVIEW_REQUIRED'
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
    : standard && fulfillment && nativeClear && actor.nativeCancel===true && order.payment_status === 'unpaid' && order.fulfillment_status === 'unfulfilled'
      ? undefined : 'NATIVE_WORKFLOW')
  decide('set_address', !custom || !manage ? 'FORBIDDEN' : closed)
  decide('verify_address', !(custom ? manage : standard && fulfillment) ? 'FORBIDDEN'
    : !nativeClear || (custom && shipped) || !actor.hasAddress ? 'REVIEW_REQUIRED' : undefined)
  decide('fulfill', nativeShip ?? (actor.hasRemaining ? undefined : 'FULFILLMENT_REQUIRED'))
  decide('ship', custom ? !manage ? 'FORBIDDEN' : blocked ??
    (!canCollect ? 'REVIEW_REQUIRED'
      : order.payment_status !== 'settled' || order.amounts?.due_minor ? 'FINAL_PAYMENT_REQUIRED'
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

export const ORDER_EVENT_KEYS = {
  'order.payment_recorded': 'allocation_id',
  'order.fully_paid': 'settlement_sequence',
  'order.fulfillment_ready': 'task_id',
  'order.cancelled': 'cancellation_id',
  'order.refund_settled': 'refund_id',
} as const
export type OrderEventType = keyof typeof ORDER_EVENT_KEYS
export type OrderEventCause =
  | { event_type: 'order.payment_recorded'; allocation_id: string; amount_minor: number }
  | { event_type: 'order.fully_paid'; settlement_sequence: number }
  | { event_type: 'order.fulfillment_ready'; task_id: string; reductions_only?: true }
  | { event_type: 'order.cancelled'; cancellation_id: string }
  | { event_type: 'order.refund_settled'; refund_id: string; amount_minor: number }

export type OrderCenterEvent = OrderEventCause & {
  environment: 'test' | 'production'
  event_id: string
  order_id: string
  order_no: string
  order_kind: OrderKind
  version: string
  occurred_at: string
  amounts: OrderAmounts & { currency_code: string }
  crm_contact_id?: string
  crm_channel?: string
  crm_conversation_id?: string
  crm_agent_id?: string
}

function invalidEvent(): never {
  throw new ContractValidationError('INVALID_EVENT_PAYLOAD', 'Invalid order event')
}
function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 &&
    value === value.trim() && !/[\x00-\x1f\x7f]/.test(value)
}

export const ORDER_CRM_FIELDS = ['crm_contact_id','crm_channel','crm_conversation_id','crm_agent_id'] as const

/** Outbound routing is an opaque identifier, never a URL, free text or a payment credential. */
export function isOrderCrmIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,199}$/.test(value) &&
    !/(?:https?:|bearer|password|passwd|secret|credential|token|api[_.:-]?key|authorization|private[_.:-]?key)/i.test(value) &&
    !/^(?:inv_|mo_|wc_order_|sk[_-]|eyJ[\w-]+\.|[a-f0-9]{64}$)/i.test(value)
}

// The reserved three-argument API and the wire names resolve to the same identity.
type ReservedCause = { event_type: 'payment_recorded'; allocation_id: string }
  | { event_type: 'fully_paid'; settlement_sequence: number }
export function orderEventId(environment: string, orderId: string, cause: ReservedCause): string
export function orderEventId(environment: string, orderId: string, eventType: OrderEventType, causeKey: string | number): string
export function orderEventId(environment: string, orderId: string, cause: ReservedCause | OrderEventType, key?: string | number): string {
  if (typeof cause !== 'string') {
    return cause.event_type === 'fully_paid'
      ? orderEventId(environment, orderId, 'order.fully_paid', cause.settlement_sequence)
      : orderEventId(environment, orderId, 'order.payment_recorded', cause.allocation_id)
  }
  if (!identifier(environment) || !identifier(orderId) || !Object.hasOwn(ORDER_EVENT_KEYS, cause) ||
    (cause === 'order.fully_paid' ? typeof key !== 'number' || !Number.isSafeInteger(key) || key < 1 : !identifier(key)))
    invalidEvent()
  return ['order-v1', environment, orderId, cause.slice(6), String(key)].map(encodeURIComponent).join(':')
}

/** Validate again at dispatch. Never forward arbitrary outbox fields or inconsistent totals. */
export function assertOrderCenterEvent(input: unknown): OrderCenterEvent {
  const event = input as OrderCenterEvent
  if (!event || !Object.hasOwn(ORDER_EVENT_KEYS, event.event_type) ||
    !['test','production'].includes(event.environment) || !ORDER_FILTERS.order_kind.includes(event.order_kind) ||
    !identifier(event.order_no) || !identifier(event.version) || !identifier(event.occurred_at) ||
    !Number.isFinite(Date.parse(event.occurred_at)) || new Date(event.occurred_at).toISOString() !== event.occurred_at)
    invalidEvent()
  const key = ORDER_EVENT_KEYS[event.event_type]
  const fields = ['environment','event_id','event_type','order_id','order_no','order_kind','version','occurred_at','amounts',key,...ORDER_CRM_FIELDS]
  const raw = event as unknown as Record<string, string | number>
  if (event.event_id !== orderEventId(event.environment,event.order_id,event.event_type,raw[key]) ||
    ORDER_CRM_FIELDS.some(k => k in raw && !isOrderCrmIdentifier(raw[k]))) invalidEvent()
  const a = event.amounts
  if (!a || typeof a.currency_code !== 'string' || !/^[a-z]{3}$/.test(a.currency_code)) invalidEvent()
  const expected = orderAmounts(a.total_minor,a.captured_minor,a.refunded_minor)
  if (Object.keys(a).length !== 7 || Object.entries(expected).some(([k,v]) => a[k as keyof OrderAmounts] !== v)) invalidEvent()
  if (event.event_type === 'order.payment_recorded' || event.event_type === 'order.refund_settled') {
    fields.push('amount_minor')
    if (!Number.isSafeInteger(event.amount_minor) || event.amount_minor <= 0 ||
      event.amount_minor > (event.event_type === 'order.payment_recorded' ? a.captured_minor : a.refunded_minor)) invalidEvent()
  }
  if ((event.event_type === 'order.fully_paid' || event.event_type === 'order.fulfillment_ready') &&
    (a.due_minor || a.overpaid_minor || !a.total_minor)) invalidEvent()
  if (event.event_type === 'order.fulfillment_ready') {
    if (event.order_kind === 'invoice') invalidEvent()
    if (a.refunded_minor) {
      if (event.order_kind !== 'custom' || event.reductions_only !== true) invalidEvent()
      fields.push('reductions_only')
    }
  }
  if (Object.keys(event).some(k => !fields.includes(k))) invalidEvent()
  return event
}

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
  fulfillment_status: ['unfulfilled', 'design', 'production', 'ready_to_ship', 'shipped', 'delivered', 'manual', 'review'],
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
      if (value.length > 128 || /[\x00-\x1f\x7f]/.test(value)) invalid()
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

export type OrderAction = 'pay' | 'review_artifact' | 'refund' | 'ship'
export type OrderBlock = 'FORBIDDEN' | 'REVIEW_REQUIRED' | 'CLOSED' | 'NO_BALANCE' | 'NO_PENDING_REVIEW'
  | 'REFUND_LIMIT' | 'FINAL_PAYMENT_REQUIRED' | 'FULFILLMENT_REQUIRED' | 'ADDRESS_UNVERIFIED' | 'NATIVE_WORKFLOW'
export interface OrderActions {
  allowed_actions: OrderAction[]
  blocked_actions: Partial<Record<OrderAction, OrderBlock>>
}

/** Advice for existing workflows. Never grants write access. */
export function orderActions(order: OrderStates & { amounts: OrderAmounts | null }, actor: {
  customer: boolean
  finance: boolean
  pendingReview: boolean
  refundable: number
  addressVerified: boolean
}): OrderActions {
  const result: OrderActions = { allowed_actions: [], blocked_actions: {} }
  function decide(action: OrderAction, reason?: OrderBlock) {
    if (reason) result.blocked_actions[action] = reason
    else result.allowed_actions.push(action)
  }
  const blocked = order.risk_status !== 'clear' || !order.amounts ||
    [order.order_status, order.payment_status, order.refund_status, order.fulfillment_status].includes('review') ||
    order.refund_status === 'pending' || order.payment_status === 'overpaid' ? 'REVIEW_REQUIRED'
    : order.order_status !== 'active' ? 'CLOSED'
    : order.order_kind !== 'custom' ? 'NATIVE_WORKFLOW' : undefined
  decide('pay', !actor.customer ? 'FORBIDDEN' : blocked ??
    (order.refund_status !== 'none' ? 'REVIEW_REQUIRED' : !order.amounts?.due_minor ? 'NO_BALANCE' : undefined))
  decide('review_artifact', blocked ?? (!actor.pendingReview ? 'NO_PENDING_REVIEW' : undefined))
  decide('refund', !actor.finance || actor.customer ? 'FORBIDDEN' : blocked ??
    (actor.refundable > 0 ? undefined : 'REFUND_LIMIT'))
  decide('ship', actor.customer ? 'FORBIDDEN' : blocked ??
    (order.payment_status !== 'settled' || order.amounts?.due_minor ? 'FINAL_PAYMENT_REQUIRED'
      : order.fulfillment_status !== 'ready_to_ship' ? 'FULFILLMENT_REQUIRED'
      : !actor.addressVerified ? 'ADDRESS_UNVERIFIED' : undefined))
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
    product_minor: number
    shipping_minor: number
    stages: { stage: FulfillmentStageNo; threshold_minor: number; previous_approved: boolean }[]
    artifacts: (Pick<PublicArtifactReviewFields, 'review_status'> & {
      id: string; stage: FulfillmentStageNo; kind: ArtifactKind
    })[]
  }
}
export interface OrderFinance {
  reserved_minor: number
  refundable_minor: number
  allocations: {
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

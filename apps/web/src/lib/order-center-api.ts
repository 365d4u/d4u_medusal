import { formatMajorDecimalCurrency } from './format.ts'
import { parseRetryAfterSeconds, StoreApiError } from './store-api.ts'
import type {
  OrderAction,
  OrderAmounts,
  OrderBlock,
  OrderDetail,
  OrderKind,
  OrderPage,
  OrderSummary,
} from '../../../../packages/contracts/src/order-center.ts'
import type {
  DeliveryAddress,
  OrderCommandReceipt,
} from '../../../../packages/contracts/src/order-commands.ts'

export type {
  DeliveryAddress,
  OrderAction,
  OrderAmounts,
  OrderBlock,
  OrderCommandReceipt,
  OrderDetail,
  OrderKind,
  OrderPage,
  OrderSummary,
}

export type OrderCenterBadgeVariant =
  | 'neutral'
  | 'dark'
  | 'success'
  | 'warning'
  | 'danger'

export const UNDER_REVIEW_AMOUNT_LABEL = 'Under review'
export const ORDER_CENTER_EVIDENCE_MAX_LENGTH = 256

export interface OrderCenterListParams {
  order_kind?: OrderKind
  q?: string
  order_status?: OrderSummary['order_status']
  payment_status?: OrderSummary['payment_status']
  refund_status?: OrderSummary['refund_status']
  fulfillment_status?: OrderSummary['fulfillment_status']
  currency_code?: string
  limit?: number
  offset?: number
}

export type CustomerOrderActionPayload =
  | {
      action: 'confirm_quote'
      version: string
      idempotency_key: string
      revision: number
      evidence?: string
    }
  | {
      action: 'review_artifact'
      version: string
      idempotency_key: string
      artifact_id: string
      decision: 'approved' | 'revision_requested'
      evidence?: string
    }
  | {
      action: 'pay'
      version: string
      idempotency_key: string
      amount_minor: number
      currency_code: string
      payment_provider: string
      return_path?: string
      billing_address?: DeliveryAddress
    }

export interface OrderCenterActionResponse {
  receipt: OrderCommandReceipt
}

/**
 * Pure integer-to-decimal formatter for Order Center minor units.
 * Zero floating-point arithmetic. Returns `'Under review'` when amount or precision is missing.
 */
export function formatMinorMoney(
  amountMinor: number | null | undefined,
  currencyCode: string,
  minorDigits: number | null | undefined = 2,
  options: { nullLabel?: string } = {}
): string {
  const nullLabel = options.nullLabel ?? UNDER_REVIEW_AMOUNT_LABEL
  if (
    amountMinor === null ||
    amountMinor === undefined ||
    typeof amountMinor !== 'number' ||
    !Number.isSafeInteger(amountMinor)
  ) {
    return nullLabel
  }
  if (
    minorDigits === null ||
    minorDigits === undefined ||
    typeof minorDigits !== 'number' ||
    !Number.isSafeInteger(minorDigits) ||
    minorDigits < 0 ||
    minorDigits > 6
  ) {
    return nullLabel
  }

  const negative = amountMinor < 0
  const absStr = String(Math.abs(amountMinor))
  let decimalStr: string
  if (minorDigits === 0) {
    decimalStr = `${negative ? '-' : ''}${absStr}`
  } else {
    const padded = absStr.padStart(minorDigits + 1, '0')
    const intPart = padded.slice(0, padded.length - minorDigits)
    const fracPart = padded.slice(padded.length - minorDigits)
    decimalStr = `${negative ? '-' : ''}${intPart}.${fracPart}`
  }

  return formatMajorDecimalCurrency(decimalStr, currencyCode, { fractionDigits: minorDigits })
}

/**
 * Formats a specific field from an order's authoritative `amounts` snapshot.
 * Never fabricates `$0.00` when `amounts === null` or `minor_digits === null`.
 */
export function formatOrderAmountField(
  order: Pick<OrderSummary, 'amounts' | 'currency_code' | 'minor_digits'>,
  field: keyof OrderAmounts,
  options: { nullLabel?: string } = {}
): string {
  const nullLabel = options.nullLabel ?? UNDER_REVIEW_AMOUNT_LABEL
  if (!order.amounts || order.minor_digits === null) {
    return nullLabel
  }
  return formatMinorMoney(
    order.amounts[field],
    order.currency_code,
    order.minor_digits,
    { nullLabel }
  )
}

/** A positive accounting difference alone never authorizes a payment reminder. */
export function orderBalanceState(order: OrderSummary) {
  if (order.refund_status === 'full') return 'refunded'
  if (
    !order.amounts || order.minor_digits == null || order.risk_status !== 'clear' ||
    order.payment_status === 'review' || order.order_status === 'review' ||
    order.fulfillment_status === 'review' || order.refund_status === 'review' ||
    order.refund_status === 'pending'
  ) return 'review'
  if (order.order_status !== 'active') return 'closed'
  if (order.payment_status === 'settled' && order.amounts.due_minor === 0) return 'settled'
  if (
    order.allowed_actions.includes('pay') &&
    !['shipped', 'partially_shipped', 'delivered', 'partially_delivered'].includes(order.fulfillment_status) &&
    (order.payment_status === 'partial' || order.payment_status === 'unpaid') &&
    order.amounts.due_minor > 0 && order.amounts.overpaid_minor === 0
  ) return 'payable'
  return 'review'
}

export function orderBalanceLabel(order: OrderSummary): string {
  switch (orderBalanceState(order)) {
    case 'refunded': return 'Refunded'
    case 'closed': return 'Order closed'
    case 'settled': return 'Settled'
    case 'payable': return formatOrderAmountField(order, 'due_minor')
    case 'review': return UNDER_REVIEW_AMOUNT_LABEL
  }
}

export function orderPaymentBadge(order: OrderSummary) {
  const state = orderBalanceState(order)
  if (state === 'refunded') return formatRefundStatusBadge('full')
  if (state === 'review' && order.payment_status === 'settled') {
    return formatPaymentStatusBadge('review')
  }
  return formatPaymentStatusBadge(order.payment_status)
}

export function formatOrderKindBadge(kind: OrderKind): {
  label: string
  variant: OrderCenterBadgeVariant
} {
  switch (kind) {
    case 'custom':
      return { label: 'Custom', variant: 'dark' }
    case 'invoice':
      return { label: 'Invoice', variant: 'neutral' }
    case 'standard':
    default:
      return { label: 'Standard', variant: 'neutral' }
  }
}

export function formatOrderStatusBadge(
  status: OrderSummary['order_status']
): {
  label: string
  variant: OrderCenterBadgeVariant
} {
  switch (status) {
    case 'completed':
      return { label: 'Completed', variant: 'success' }
    case 'cancelled':
      return { label: 'Cancelled', variant: 'neutral' }
    case 'review':
      return { label: 'Under Review', variant: 'warning' }
    case 'active':
    default:
      return { label: 'Active', variant: 'dark' }
  }
}

export function formatPaymentStatusBadge(
  status: OrderSummary['payment_status']
): {
  label: string
  variant: OrderCenterBadgeVariant
} {
  switch (status) {
    case 'settled':
      return { label: 'Paid in Full', variant: 'success' }
    case 'partial':
      return { label: 'Partially Paid', variant: 'warning' }
    case 'unpaid':
      return { label: 'Unpaid', variant: 'warning' }
    case 'overpaid':
      return { label: 'Credit Adjustment', variant: 'warning' }
    case 'review':
    default:
      return { label: 'Payment Under Review', variant: 'warning' }
  }
}

export function formatRefundStatusBadge(
  status: OrderSummary['refund_status']
): {
  label: string
  variant: OrderCenterBadgeVariant
} {
  switch (status) {
    case 'none':
      return { label: 'No Refund', variant: 'neutral' }
    case 'pending':
      return { label: 'Refund Processing', variant: 'warning' }
    case 'partial':
      return { label: 'Partially Refunded', variant: 'warning' }
    case 'full':
      return { label: 'Refunded', variant: 'neutral' }
    case 'review':
    default:
      return { label: 'Refund Under Review', variant: 'warning' }
  }
}

export function formatFulfillmentStatusBadge(
  status: OrderSummary['fulfillment_status']
): {
  label: string
  variant: OrderCenterBadgeVariant
} {
  switch (status) {
    case 'unfulfilled':
      return { label: 'Preparing', variant: 'neutral' }
    case 'partially_fulfilled':
      return { label: 'Partially Packed', variant: 'dark' }
    case 'fulfilled':
      return { label: 'Packed', variant: 'dark' }
    case 'partially_shipped':
      return { label: 'Partially Shipped', variant: 'dark' }
    case 'shipped':
      return { label: 'Shipped', variant: 'dark' }
    case 'partially_delivered':
      return { label: 'Partially Delivered', variant: 'success' }
    case 'delivered':
      return { label: 'Delivered', variant: 'success' }
    case 'design':
      return { label: 'In Design', variant: 'dark' }
    case 'production':
      return { label: 'In Production', variant: 'dark' }
    case 'ready_to_ship':
      return { label: 'Ready to Ship', variant: 'success' }
    case 'manual':
      return { label: 'Concierge Managed', variant: 'neutral' }
    case 'review':
    default:
      return { label: 'Under Review', variant: 'warning' }
  }
}

/**
 * Normalizes optional customer note text so it complies with the Order Command
 * string contract (single line, no control characters, trimmed, max 256 chars).
 */
export function normalizeOrderCenterEvidence(
  raw: string | null | undefined
): string | undefined {
  if (typeof raw !== 'string') return undefined
  const normalized = raw
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized) return undefined
  return normalized.slice(0, ORDER_CENTER_EVIDENCE_MAX_LENGTH).trim() || undefined
}

export function createOrderActionIdempotencyKey(
  action: CustomerOrderActionPayload['action'],
  targetId: string
): string {
  const safeTarget = targetId
    .replace(/[^a-zA-Z0-9_.:-]/g, '')
    .slice(0, 32) || 'item'
  let nonce: string
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    nonce = crypto.randomUUID().replace(/-/g, '').slice(0, 20)
  } else if (
    typeof crypto !== 'undefined' &&
    typeof crypto.getRandomValues === 'function'
  ) {
    nonce = Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) =>
      b.toString(16).padStart(2, '0')
    ).join('')
  } else {
    nonce = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  }
  return `web.${action}.${safeTarget}.${nonce}`.slice(0, 128)
}

export function isOrderCenterConflictError(error: unknown): boolean {
  if (!(error instanceof StoreApiError)) return false
  return (
    error.status === 409 ||
    error.code === 'ORDER_VERSION_CONFLICT' ||
    error.code === 'ORDER_ACTION_CONFLICT' ||
    error.code === 'ORDER_ACTION_PENDING'
  )
}

export function describeOrderCenterError(error: unknown): string {
  if (error instanceof StoreApiError) {
    switch (error.code) {
      case 'ORDER_VERSION_CONFLICT':
        return 'This order was updated while you were viewing it. We have refreshed the latest details—please review and try again.'
      case 'ORDER_ACTION_CONFLICT':
        return 'This action is no longer available because your order status changed. We have refreshed the latest details.'
      case 'ORDER_ACTION_PENDING':
        return 'A previous update is still processing. Please wait a moment and refresh.'
      case 'ORDER_SIGN_IN_REQUIRED':
        return 'Please sign in to continue.'
      case 'ORDER_ACCESS_DENIED':
        return 'This action is not available for your account.'
      case 'ORDER_NOT_FOUND':
        return 'We could not find this order on your account.'
      case 'ORDER_SOURCE_UNAVAILABLE':
        return 'Order details are temporarily unavailable. Please try again in a moment.'
      case 'INVALID_ORDER_QUERY':
        return 'Please check your search or filter selection and try again.'
      case 'INVALID_ORDER_ACTION':
        return 'Please check your submission details and try again.'
      default:
        break
    }
    if (error.status === 409) {
      return 'This order was recently updated. We have refreshed the latest details—please review and try again.'
    }
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message
  }
  return 'We could not complete that request right now. Please try again.'
}

async function orderCenterBffRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST'
    body?: Record<string, unknown>
    fetchImpl?: typeof fetch
  } = {}
): Promise<T> {
  const { method = 'GET', body, fetchImpl = fetch } = options
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
  }

  const response = await fetchImpl(path, {
    method,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
    ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
  })

  const rawText = await response.text()
  let parsed: Record<string, unknown> = {}
  if (rawText) {
    try {
      const json = JSON.parse(rawText)
      if (json && typeof json === 'object' && !Array.isArray(json)) {
        parsed = json as Record<string, unknown>
      }
    } catch {
      parsed = {}
    }
  }

  if (!response.ok) {
    const code =
      typeof parsed.code === 'string' && parsed.code.trim()
        ? parsed.code.trim()
        : response.status === 401
          ? 'AUTH_REQUIRED'
          : response.status === 404
            ? 'ORDER_NOT_FOUND'
            : response.status === 409
              ? 'ORDER_VERSION_CONFLICT'
              : response.status === 429
                ? 'RATE_LIMITED'
                : `HTTP_${response.status}`
    const message =
      typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message.trim()
        : `Request failed with status ${response.status}`
    const retryAfterSeconds =
      response.status === 429
        ? parseRetryAfterSeconds(response.headers?.get?.('Retry-After'))
        : undefined
    throw new StoreApiError(
      response.status,
      code,
      message,
      undefined,
      retryAfterSeconds
    )
  }

  return parsed as T
}

export function buildOrderCenterListPath(params?: OrderCenterListParams): string {
  const qs = new URLSearchParams()
  if (params?.order_kind) qs.set('order_kind', params.order_kind)
  if (params?.q?.trim()) qs.set('q', params.q.trim())
  if (params?.order_status) qs.set('order_status', params.order_status)
  if (params?.payment_status) qs.set('payment_status', params.payment_status)
  if (params?.refund_status) qs.set('refund_status', params.refund_status)
  if (params?.fulfillment_status) {
    qs.set('fulfillment_status', params.fulfillment_status)
  }
  if (params?.currency_code?.trim()) {
    qs.set('currency_code', params.currency_code.trim().toLowerCase())
  }
  if (params?.limit !== undefined) qs.set('limit', String(params.limit))
  if (params?.offset !== undefined) qs.set('offset', String(params.offset))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return `/account/api/order-center/orders${suffix}`
}

export async function fetchOrderCenterOrders(
  params?: OrderCenterListParams,
  fetchImpl?: typeof fetch
): Promise<OrderPage> {
  return orderCenterBffRequest<OrderPage>(buildOrderCenterListPath(params), {
    method: 'GET',
    fetchImpl,
  })
}

export async function fetchOrderCenterOrderDetail(
  orderId: string,
  fetchImpl?: typeof fetch
): Promise<{ order: OrderDetail }> {
  return orderCenterBffRequest<{ order: OrderDetail }>(
    `/account/api/order-center/orders/${encodeURIComponent(orderId)}`,
    {
      method: 'GET',
      fetchImpl,
    }
  )
}

export async function executeOrderCenterAction(
  orderId: string,
  payload: CustomerOrderActionPayload,
  fetchImpl?: typeof fetch
): Promise<OrderCenterActionResponse> {
  return orderCenterBffRequest<OrderCenterActionResponse>(
    `/account/api/order-center/orders/${encodeURIComponent(orderId)}/actions`,
    {
      method: 'POST',
      body: payload as unknown as Record<string, unknown>,
      fetchImpl,
    }
  )
}

export type CustomOrderResolution =
  | { kind: 'draft' }
  | { kind: 'unlinked' }
  | { kind: 'resolved'; order: OrderDetail & { custom: NonNullable<OrderDetail['custom']> } }
  | { kind: 'unavailable'; matched: boolean }

/** Missing linkage data is not evidence that a promoted order has no native order. */
export async function resolveCustomOrderCenterDetail(
  customOrder: {
    id: string
    order_no: string
    status: string
    medusa_order_id?: string | null
  },
  fetchImpl?: typeof fetch
): Promise<CustomOrderResolution> {
  const directId = customOrder.medusa_order_id?.trim()
  if (customOrder.status === 'draft' && !directId) return { kind: 'draft' }

  const unavailable = { kind: 'unavailable' as const, matched: Boolean(directId) }
  const orderNo = customOrder.order_no.trim()
  if (!orderNo) return unavailable
  try {
    let candidateIds: string[]
    if (directId) {
      candidateIds = [directId]
    } else {
      const page = await fetchOrderCenterOrders(
        { order_kind: 'custom', q: orderNo, limit: 10, offset: 0 },
        fetchImpl
      )
      if (!Array.isArray(page.orders)) return unavailable
      if (!page.orders.length && page.count === 0 && customOrder.medusa_order_id === null) {
        return { kind: 'unlinked' }
      }
      candidateIds = page.orders
        .filter(row => row.order_kind === 'custom' && row.order_no === orderNo)
        .map(row => row.order_id)
    }

    for (const id of candidateIds) {
      unavailable.matched = true
      const { order } = await fetchOrderCenterOrderDetail(id, fetchImpl)
      if (
        order.order_id === id &&
        order.order_kind === 'custom' &&
        order.order_no === orderNo &&
        order.custom?.custom_order_id === customOrder.id &&
        Number.isSafeInteger(order.custom.version) &&
        typeof order.version === 'string' && /^[a-f0-9]{64}$/.test(order.version) &&
        Array.isArray(order.allowed_actions)
      ) {
        return { kind: 'resolved', order: { ...order, custom: order.custom } }
      }
    }
  } catch (err) {
    if (err instanceof StoreApiError && err.status === 401) throw err
  }
  return unavailable
}

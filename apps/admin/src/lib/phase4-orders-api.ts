import { AdminApiError } from './api-client'
import { withBasePath } from './base-path'
import { formatMinorAmount } from './format'
import type { AdminLocale } from './i18n'

/**
 * Explicit Medusa 2.23.2 `GET /admin/orders/:id` projection covering line items,
 * fulfillments + labels, payment collections + payments + captures + refunds,
 * statuses, currency, summary, customer, and shipping address.
 */
export const NATIVE_ORDER_DETAIL_FIELDS = [
  'id',
  'display_id',
  'status',
  'fulfillment_status',
  'payment_status',
  'currency_code',
  'email',
  'total',
  'created_at',
  'updated_at',
  'canceled_at',
  'metadata',
  'summary.*',
  'customer.*',
  'shipping_address.*',
  'items.*',
  'items.detail.*',
  'fulfillments.*',
  'fulfillments.items.*',
  'fulfillments.labels.*',
  'payment_collections.*',
  'payment_collections.payments.*',
  'payment_collections.payments.captures.*',
  'payment_collections.payments.refunds.*',
].join(',')

export const COMMON_SHIPPING_CARRIERS = [
  'DHL',
  'FedEx',
  'UPS',
  'USPS',
  'SF Express',
  'EMS',
] as const

export interface MedusaRawAmount {
  value: string | number
  precision?: number
}

export interface NativeOrderLineItemDetail {
  id?: string
  quantity?: number
  fulfilled_quantity?: number
  shipped_quantity?: number
  delivered_quantity?: number
  return_requested_quantity?: number
  return_received_quantity?: number
  return_dismissed_quantity?: number
  written_off_quantity?: number
}

export interface NativeOrderLineItem {
  id: string
  title: string
  quantity: number
  unit_price: number
  variant_sku?: string | null
  thumbnail?: string | null
  requires_shipping?: boolean
  detail?: NativeOrderLineItemDetail | null
}

export interface NativeOrderFulfillmentLabel {
  id?: string
  tracking_number: string
  tracking_url?: string | null
  label_url?: string | null
}

export interface NativeOrderFulfillmentItem {
  id?: string
  line_item_id?: string | null
  title?: string | null
  sku?: string | null
  quantity: number
  inventory_item_id?: string | null
}

export interface NativeOrderFulfillment {
  id: string
  location_id?: string | null
  provider_id?: string | null
  packed_at?: string | null
  shipped_at?: string | null
  delivered_at?: string | null
  canceled_at?: string | null
  created_at?: string | null
  items?: NativeOrderFulfillmentItem[]
  labels?: NativeOrderFulfillmentLabel[]
  metadata?: Record<string, unknown> | null
}

export interface NativePaymentCapture {
  id: string
  amount: number
  raw_amount?: MedusaRawAmount | null
  created_at?: string | null
}

export interface NativePaymentRefund {
  id: string
  amount: number
  raw_amount?: MedusaRawAmount | null
  note?: string | null
  refund_reason_id?: string | null
  created_at?: string | null
}

export interface NativeOrderPayment {
  id: string
  amount: number
  raw_amount?: MedusaRawAmount | null
  currency_code?: string | null
  provider_id?: string | null
  captured_at?: string | null
  canceled_at?: string | null
  created_at?: string | null
  captures?: NativePaymentCapture[]
  refunds?: NativePaymentRefund[]
  data?: Record<string, unknown> | null
}

export interface NativePaymentCollection {
  id: string
  status?: string | null
  currency_code?: string | null
  amount?: number
  authorized_amount?: number
  captured_amount?: number
  refunded_amount?: number
  payments?: NativeOrderPayment[]
}

export interface NativeOrderSummary {
  paid_total?: number
  refunded_total?: number
  accounting_total?: number
  current_order_total?: number
  original_order_total?: number
  transaction_total?: number
  pending_difference?: number
  credit_line_total?: number
}

export interface NativeMedusaOrderDetail {
  id: string
  display_id?: number
  status?: string
  fulfillment_status?: string
  payment_status?: string
  email?: string | null
  currency_code?: string
  total?: number
  created_at?: string
  updated_at?: string
  canceled_at?: string | null
  metadata?: Record<string, unknown> | null
  summary?: NativeOrderSummary | null
  customer?: {
    id?: string
    email?: string | null
    first_name?: string | null
    last_name?: string | null
  } | null
  items?: NativeOrderLineItem[]
  shipping_address?: {
    first_name?: string | null
    last_name?: string | null
    address_1?: string | null
    address_2?: string | null
    city?: string | null
    province?: string | null
    postal_code?: string | null
    country_code?: string | null
    phone?: string | null
  } | null
  fulfillments?: NativeOrderFulfillment[]
  payment_collections?: NativePaymentCollection[]
}

export interface UnfulfilledOrderItem {
  id: string
  title: string
  quantity: number
  variant_sku?: string | null
}

export interface NativeTrackingRecord {
  fulfillmentId: string
  trackingNumber: string
  trackingUrl: string | null
  labelUrl: string | null
  carrier: string | null
  shippedAt: string | null
  deliveredAt: string | null
}

export type NativeFulfillmentFlowMode =
  | 'canceled'
  | 'ship_existing'
  | 'create_and_ship'
  | 'all_shipped'
  | 'nothing_to_ship'

export interface NativeFulfillmentClassification {
  mode: NativeFulfillmentFlowMode
  activeFulfillments: NativeOrderFulfillment[]
  unshippedFulfillments: NativeOrderFulfillment[]
  shippedFulfillments: NativeOrderFulfillment[]
  unfulfilledItems: UnfulfilledOrderItem[]
  trackingRecords: NativeTrackingRecord[]
}

export type NativeCancelBlockReasonCode =
  | 'already_canceled'
  | 'already_completed'
  | 'already_shipped'
  | 'has_active_fulfillment'

export interface NativeCancelEligibility {
  allowed: boolean
  reason: string | null
  reasonCode: NativeCancelBlockReasonCode | null
}

export interface RefundableNativePayment {
  id: string
  paymentCollectionId: string
  providerId: string
  providerLabel: string
  currencyCode: string
  minorDigits: number
  authorizedMinor: number
  capturedMinor: number
  refundedMinor: number
  refundableMinor: number
  capturedAt: string | null
  createdAt: string | null
  refunds: Array<{
    id: string
    amountMinor: number
    note: string | null
    createdAt: string | null
  }>
}

export class NativeOrderPartialFulfillError extends AdminApiError {
  readonly createdFulfillmentId: string
  readonly updatedOrder: NativeMedusaOrderDetail

  constructor(
    status: number,
    message: string,
    code: string | undefined,
    createdFulfillmentId: string,
    updatedOrder: NativeMedusaOrderDetail
  ) {
    super(status, message, code)
    this.name = 'NativeOrderPartialFulfillError'
    this.createdFulfillmentId = createdFulfillmentId
    this.updatedOrder = updatedOrder
  }
}

const ZERO_DECIMAL_CURRENCIES = new Set([
  'bif',
  'clp',
  'djf',
  'gnf',
  'jpy',
  'kmf',
  'krw',
  'mga',
  'pyg',
  'rwf',
  'ugx',
  'vnd',
  'vuv',
  'xaf',
  'xof',
  'xpf',
])

const THREE_DECIMAL_CURRENCIES = new Set(['bhd', 'iqd', 'jod', 'kwd', 'lyd', 'omr', 'tnd'])

export function getCurrencyMinorDigits(
  currencyCode?: string | null,
  explicitMinorDigits?: number | null
): number {
  if (
    explicitMinorDigits !== null &&
    explicitMinorDigits !== undefined &&
    Number.isSafeInteger(explicitMinorDigits) &&
    explicitMinorDigits >= 0 &&
    explicitMinorDigits <= 6
  ) {
    return explicitMinorDigits
  }
  const code = (currencyCode || 'usd').trim().toLowerCase()
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3
  return 2
}

/**
 * Converts a Medusa 2.23.2 MAJOR-unit numeric/string value into exact integer minor units.
 */
export function majorToMinorSafe(
  amount: number | string | MedusaRawAmount | null | undefined,
  minorDigits = 2
): number {
  if (amount === null || amount === undefined || amount === '') return 0
  const raw =
    typeof amount === 'object' && amount !== null && 'value' in amount ? amount.value : amount
  if (raw === null || raw === undefined || raw === '') return 0
  const numeric = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(numeric)) return 0
  const scale = 10 ** minorDigits
  const minor = Math.round(numeric * scale)
  return Number.isSafeInteger(minor) ? minor : 0
}

/**
 * Converts exact integer minor units back to a Medusa 2.23.2 MAJOR-unit number
 * suitable for `POST /admin/payments/:payment_id/refund`.
 */
export function minorToMajorNumber(minor: number, minorDigits = 2): number {
  if (!Number.isFinite(minor)) return 0
  const scale = 10 ** minorDigits
  return Number((Math.trunc(minor) / scale).toFixed(minorDigits))
}

export function formatMinorToInput(minor: number, minorDigits = 2): string {
  if (!Number.isFinite(minor) || minor < 0) return ''
  const abs = Math.trunc(minor)
  if (minorDigits <= 0) return String(abs)
  const scale = 10 ** minorDigits
  const whole = Math.floor(abs / scale)
  const frac = String(abs % scale).padStart(minorDigits, '0')
  return `${whole}.${frac}`
}

export function parseMajorInputToMinor(
  raw: string,
  minorDigits = 2,
  maxMinor = 100_000_000
): number | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw.trim().replace(/^\$\s*/, '').trim()
  if (!cleaned) return null

  if (minorDigits === 0) {
    const match = /^(?:(\d+)|([1-9]\d{0,2}(?:,\d{3})+))$/.exec(cleaned)
    if (!match) return null
    const whole = (match[1] ?? match[2] ?? '').replace(/,/g, '')
    if (!whole || whole.length > 15) return null
    const val = Number(whole)
    if (!Number.isSafeInteger(val) || val <= 0 || val > maxMinor) return null
    return val
  }

  const reUngrouped = new RegExp(`^(\\d+)(?:\\.(\\d{1,${minorDigits}}))?$`)
  const reGrouped = new RegExp(`^([1-9]\\d{0,2}(?:,\\d{3})+)(?:\\.(\\d{1,${minorDigits}}))?$`)
  const match = reUngrouped.exec(cleaned) ?? reGrouped.exec(cleaned)
  if (!match) return null
  const whole = match[1].replace(/,/g, '')
  const frac = (match[2] ?? '').padEnd(minorDigits, '0')
  if (whole.length > 15) return null
  const scale = 10 ** minorDigits
  const minor = Number(whole) * scale + Number(frac)
  if (!Number.isSafeInteger(minor) || minor <= 0 || minor > maxMinor) return null
  return minor
}

/**
 * Matches Medusa 2.23.2 `safeHttpUrl` validator (`common-validators/common.js`):
 * allows empty string or `http:` / `https:` URLs only; rejects `javascript:`, `data:`, etc.
 */
export function isSafeHttpUrlInput(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return true
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export function getDisplaySafeTrackingUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '#') return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString()
    }
    return null
  } catch {
    return null
  }
}

/**
 * Strictly aligned with `apps/backend/src/lib/staff-access.ts`:
 * - Native standard write endpoints (`/admin/orders/:id/fulfillments`, `/shipments`, `/cancel`,
 *   `/admin/payments/:id/refund`) require `super_admin === true`.
 * - Custom orders (`custom`) MUST NEVER use native standard fulfillment or native refund.
 * - Legacy read-only invoices (`invoice`) MUST NEVER use native standard writes.
 */
export function canPerformNativeStandardWrite(
  orderKind: 'standard' | 'custom' | 'invoice' | undefined | null,
  isSuperAdmin: boolean
): boolean {
  return orderKind === 'standard' && isSuperAdmin === true
}

export function isNativeOrderCanceled(
  order: NativeMedusaOrderDetail,
  orderCenterStatus?: { order_status?: string | null } | null
): boolean {
  const nativeStatus = (order.status || '').toLowerCase()
  const centerStatus = (orderCenterStatus?.order_status || '').toLowerCase()
  return (
    nativeStatus === 'canceled' ||
    nativeStatus === 'cancelled' ||
    Boolean(order.canceled_at) ||
    centerStatus === 'canceled' ||
    centerStatus === 'cancelled'
  )
}

export function computeUnfulfilledItems(order: NativeMedusaOrderDetail): UnfulfilledOrderItem[] {
  const items = Array.isArray(order.items) ? order.items : []
  const activeFulfillments = (Array.isArray(order.fulfillments) ? order.fulfillments : []).filter(
    f => !f.canceled_at
  )

  const fulfilledByLineItem = new Map<string, number>()
  for (const fulfillment of activeFulfillments) {
    for (const fi of fulfillment.items || []) {
      if (!fi.line_item_id) continue
      const qty = Number(fi.quantity || 0)
      if (!Number.isFinite(qty) || qty <= 0) continue
      fulfilledByLineItem.set(fi.line_item_id, (fulfilledByLineItem.get(fi.line_item_id) ?? 0) + qty)
    }
  }

  const result: UnfulfilledOrderItem[] = []
  for (const item of items) {
    const totalQty = Math.max(0, Math.trunc(Number(item.quantity || 0)))
    if (totalQty <= 0) continue

    const detailFulfilled =
      typeof item.detail?.fulfilled_quantity === 'number' &&
      Number.isFinite(item.detail.fulfilled_quantity)
        ? Math.max(0, Math.trunc(item.detail.fulfilled_quantity))
        : null
    const detailWrittenOff =
      typeof item.detail?.written_off_quantity === 'number' &&
      Number.isFinite(item.detail.written_off_quantity)
        ? Math.max(0, Math.trunc(item.detail.written_off_quantity))
        : 0

    const alreadyFulfilled =
      detailFulfilled !== null ? detailFulfilled : Math.trunc(fulfilledByLineItem.get(item.id) ?? 0)
    const remaining = Math.max(0, totalQty - alreadyFulfilled - detailWrittenOff)
    if (remaining > 0) {
      result.push({
        id: item.id,
        title: item.title,
        quantity: remaining,
        variant_sku: item.variant_sku,
      })
    }
  }
  return result
}

export function deriveShipmentItemsForFulfillment(
  order: NativeMedusaOrderDetail,
  fulfillment: NativeOrderFulfillment
): Array<{ id: string; quantity: number }> {
  const grouped = new Map<string, number>()
  for (const fi of fulfillment.items || []) {
    if (!fi.line_item_id) continue
    const qty = Math.trunc(Number(fi.quantity || 0))
    if (qty <= 0) continue
    grouped.set(fi.line_item_id, (grouped.get(fi.line_item_id) ?? 0) + qty)
  }

  if (grouped.size > 0) {
    return Array.from(grouped.entries()).map(([id, quantity]) => ({ id, quantity }))
  }

  return (order.items || [])
    .filter(item => item.quantity > 0)
    .map(item => ({ id: item.id, quantity: Math.trunc(item.quantity) }))
}

export function extractCarrierFromFulfillment(fulfillment: NativeOrderFulfillment): string | null {
  const raw = fulfillment.metadata?.carrier
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  return null
}

export function classifyFulfillmentState(
  order: NativeMedusaOrderDetail,
  orderCenterStatus?: { order_status?: string | null } | null
): NativeFulfillmentClassification {
  const activeFulfillments = (Array.isArray(order.fulfillments) ? order.fulfillments : []).filter(
    f => !f.canceled_at
  )
  const unshippedFulfillments = activeFulfillments.filter(f => !f.shipped_at)
  const shippedFulfillments = activeFulfillments.filter(f => Boolean(f.shipped_at))
  const unfulfilledItems = computeUnfulfilledItems(order)

  const trackingRecords: NativeTrackingRecord[] = []
  for (const f of activeFulfillments) {
    const carrier = extractCarrierFromFulfillment(f)
    const labels = Array.isArray(f.labels) ? f.labels : []
    if (labels.length > 0) {
      for (const label of labels) {
        if (!label.tracking_number?.trim()) continue
        trackingRecords.push({
          fulfillmentId: f.id,
          trackingNumber: label.tracking_number.trim(),
          trackingUrl: getDisplaySafeTrackingUrl(label.tracking_url),
          labelUrl: getDisplaySafeTrackingUrl(label.label_url),
          carrier,
          shippedAt: f.shipped_at || null,
          deliveredAt: f.delivered_at || null,
        })
      }
    } else if (f.shipped_at) {
      trackingRecords.push({
        fulfillmentId: f.id,
        trackingNumber: '',
        trackingUrl: null,
        labelUrl: null,
        carrier,
        shippedAt: f.shipped_at,
        deliveredAt: f.delivered_at || null,
      })
    }
  }

  let mode: NativeFulfillmentFlowMode
  if (isNativeOrderCanceled(order, orderCenterStatus)) {
    mode = 'canceled'
  } else if (unshippedFulfillments.length > 0) {
    mode = 'ship_existing'
  } else if (unfulfilledItems.length > 0) {
    mode = 'create_and_ship'
  } else if (shippedFulfillments.length > 0) {
    mode = 'all_shipped'
  } else {
    mode = 'nothing_to_ship'
  }

  return {
    mode,
    activeFulfillments,
    unshippedFulfillments,
    shippedFulfillments,
    unfulfilledItems,
    trackingRecords,
  }
}

export function evaluateNativeOrderCancelEligibility(
  order: NativeMedusaOrderDetail,
  orderCenterStatus?: {
    order_status?: string | null
    fulfillment_status?: string | null
  } | null,
  locale: AdminLocale = 'zh-CN'
): NativeCancelEligibility {
  const isEn = locale === 'en'
  if (isNativeOrderCanceled(order, orderCenterStatus)) {
    return {
      allowed: false,
      reasonCode: 'already_canceled',
      reason: isEn ? 'Order is already cancelled.' : '订单已取消，不可重复取消。',
    }
  }

  const statusLower = (order.status || '').toLowerCase()
  const centerStatusLower = (orderCenterStatus?.order_status || '').toLowerCase()
  if (statusLower === 'completed' || centerStatusLower === 'completed') {
    return {
      allowed: false,
      reasonCode: 'already_completed',
      reason: isEn ? 'Completed orders cannot be cancelled.' : '已完成订单不可取消。',
    }
  }

  const classification = classifyFulfillmentState(order, orderCenterStatus)
  const fulfillStatusLower = (
    order.fulfillment_status ||
    orderCenterStatus?.fulfillment_status ||
    ''
  ).toLowerCase()

  if (
    classification.shippedFulfillments.length > 0 ||
    ['shipped', 'partially_shipped', 'delivered', 'partially_delivered'].includes(fulfillStatusLower)
  ) {
    return {
      allowed: false,
      reasonCode: 'already_shipped',
      reason: isEn ? 'Shipped orders cannot be cancelled.' : '已发货订单不可直接取消。',
    }
  }

  if (
    classification.unshippedFulfillments.length > 0 ||
    ['fulfilled', 'partially_fulfilled'].includes(fulfillStatusLower)
  ) {
    return {
      allowed: false,
      reasonCode: 'has_active_fulfillment',
      reason: isEn
        ? 'Active fulfillment exists; cancel fulfillment before cancelling order.'
        : '存在未作废的配货/发货单，暂不可直接取消订单。',
    }
  }

  return { allowed: true, reason: null, reasonCode: null }
}

export function translateNativeProviderId(
  providerId: string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  const isEn = locale === 'en'
  if (!providerId || !providerId.trim()) {
    return isEn ? 'Payment Gateway' : '支付通道'
  }
  const normalized = providerId.trim().toLowerCase()
  if (normalized.includes('paypal')) return 'PayPal'
  if (normalized.includes('stripe')) return 'Stripe'
  if (normalized.includes('oceanpayment') || normalized.includes('ocean')) return 'Oceanpayment'
  if (normalized.includes('system_default') || normalized === 'manual') {
    return isEn ? 'System Default' : '系统默认通道'
  }
  return providerId
    .replace(/^pp_/, '')
    .split('_')
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

export function extractRefundablePayments(
  order: NativeMedusaOrderDetail,
  explicitMinorDigits?: number | null,
  locale: AdminLocale = 'zh-CN'
): RefundableNativePayment[] {
  const collections = Array.isArray(order.payment_collections) ? order.payment_collections : []
  const out: RefundableNativePayment[] = []

  for (const col of collections) {
    const payments = Array.isArray(col.payments) ? col.payments : []
    for (const payment of payments) {
      if (!payment?.id || payment.canceled_at) continue
      const currencyCode = (payment.currency_code || col.currency_code || order.currency_code || 'usd')
        .trim()
        .toLowerCase()
      const minorDigits = getCurrencyMinorDigits(currencyCode, explicitMinorDigits)

      const authorizedMinor = majorToMinorSafe(payment.raw_amount ?? payment.amount, minorDigits)

      let capturedMinor = 0
      if (Array.isArray(payment.captures) && payment.captures.length > 0) {
        capturedMinor = payment.captures.reduce(
          (sum, c) => sum + majorToMinorSafe(c.raw_amount ?? c.amount, minorDigits),
          0
        )
      } else if (payment.captured_at) {
        capturedMinor = authorizedMinor
      }

      const refundsList = (Array.isArray(payment.refunds) ? payment.refunds : []).map(r => ({
        id: r.id,
        amountMinor: majorToMinorSafe(r.raw_amount ?? r.amount, minorDigits),
        note: r.note ?? null,
        createdAt: r.created_at ?? null,
      }))

      const refundedMinor = refundsList.reduce((sum, r) => sum + r.amountMinor, 0)
      const refundableMinor = Math.max(0, capturedMinor - refundedMinor)

      out.push({
        id: payment.id,
        paymentCollectionId: col.id,
        providerId: payment.provider_id || 'unknown',
        providerLabel: translateNativeProviderId(payment.provider_id, locale),
        currencyCode,
        minorDigits,
        authorizedMinor,
        capturedMinor,
        refundedMinor,
        refundableMinor,
        capturedAt: payment.captured_at ?? null,
        createdAt: payment.created_at ?? null,
        refunds: refundsList,
      })
    }
  }

  return out
}

export function validateShipmentInput(params: {
  carrier: string
  trackingNumber: string
  trackingUrl?: string
  locale?: AdminLocale
}):
  | { ok: true; carrier: string; trackingNumber: string; trackingUrl: string }
  | { ok: false; error: string } {
  const isEn = params.locale === 'en'
  const carrier = (params.carrier || '').trim()
  const trackingNumber = (params.trackingNumber || '').trim()
  const trackingUrl = (params.trackingUrl || '').trim()

  if (!trackingNumber) {
    return {
      ok: false,
      error: isEn ? 'Tracking number is required.' : '请填写快递单号。',
    }
  }
  if (trackingNumber.length > 120) {
    return {
      ok: false,
      error: isEn
        ? 'Tracking number must be 120 characters or fewer.'
        : '快递单号长度不能超过 120 个字符。',
    }
  }
  if (carrier.length > 60) {
    return {
      ok: false,
      error: isEn ? 'Carrier name must be 60 characters or fewer.' : '承运商名称不能超过 60 个字符。',
    }
  }
  if (trackingUrl && !isSafeHttpUrlInput(trackingUrl)) {
    return {
      ok: false,
      error: isEn
        ? 'Tracking URL must start with http:// or https://.'
        : '物流追踪链接必须使用 http:// 或 https:// 协议。',
    }
  }
  return { ok: true, carrier, trackingNumber, trackingUrl }
}

export function validateNativeRefundInput(params: {
  payment: RefundableNativePayment | null | undefined
  rawAmount: string
  note?: string
  locale?: AdminLocale
}):
  | { ok: true; amountMinor: number; amountMajor: number; note: string }
  | { ok: false; error: string } {
  const isEn = params.locale === 'en'
  const payment = params.payment
  if (!payment) {
    return {
      ok: false,
      error: isEn ? 'Select a target payment first.' : '请选择要退款的支付单。',
    }
  }
  if (payment.refundableMinor <= 0) {
    return {
      ok: false,
      error: isEn ? 'This payment has no refundable balance.' : '该笔支付单当前无可退余额。',
    }
  }

  const parsedMinor = parseMajorInputToMinor(params.rawAmount, payment.minorDigits)
  if (parsedMinor === null || parsedMinor <= 0) {
    return {
      ok: false,
      error: isEn
        ? 'Enter a valid refund amount greater than 0.'
        : '请输入大于 0 的有效退款金额。',
    }
  }

  if (parsedMinor > payment.refundableMinor) {
    const maxFormatted = formatMinorAmount(
      payment.refundableMinor,
      payment.currencyCode,
      payment.minorDigits
    )
    return {
      ok: false,
      error: isEn
        ? `Refund amount exceeds refundable balance (${maxFormatted}).`
        : `退款金额不能超过该笔支付的可退余额（${maxFormatted}）。`,
    }
  }

  const note = (params.note || '').trim()
  if (note.length > 500) {
    return {
      ok: false,
      error: isEn ? 'Refund note must be 500 characters or fewer.' : '退款备注不能超过 500 字。',
    }
  }

  return {
    ok: true,
    amountMinor: parsedMinor,
    amountMajor: minorToMajorNumber(parsedMinor, payment.minorDigits),
    note,
  }
}

export function buildStableRefundAttemptSignature(
  paymentId: string,
  amountMinor: number,
  note: string
): string {
  return `${paymentId}:${amountMinor}:${note.trim()}`
}

export function formatPhase4OrderError(err: unknown, locale: AdminLocale = 'zh-CN'): string {
  const isEn = locale === 'en'
  if (err instanceof AdminApiError) {
    if (err.status === 503 || err.code === 'UPSTREAM_UNAVAILABLE') {
      return isEn
        ? 'Backend service is temporarily unavailable (503). Please retry.'
        : '后端服务暂不可用（503），请稍后重试。'
    }
    if (err.status === 403 || err.code === 'FORBIDDEN' || err.code === 'PROXY_PREFIX_FORBIDDEN') {
      return isEn
        ? 'You do not have permission for this native order action (Super Admin required).'
        : '当前账号无权执行该原生订单写操作（仅限超级管理员）。'
    }
    if (err.status === 401 || err.code === 'UNAUTHORIZED') {
      return isEn ? 'Session expired. Please sign in again.' : '登录会话已过期，请重新登录。'
    }
    if (err.message && err.message.trim()) {
      return err.message.trim()
    }
    return isEn ? `Request failed (${err.status}).` : `请求失败（${err.status}）。`
  }
  if (err instanceof Error && err.message) {
    return err.message
  }
  return isEn ? 'Network request failed.' : '网络请求失败，请检查服务连接。'
}

async function phase4Request<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
    body?: Record<string, unknown>
    headers?: Record<string, string>
    signal?: AbortSignal
  } = {}
): Promise<T> {
  const { method = 'GET', body, headers = {}, signal } = options
  const requestUrl = withBasePath(url)
  const res = await fetch(requestUrl, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>
    } catch {
      parsed = { message: text }
    }
  }
  if (!res.ok) {
    const code = typeof parsed.code === 'string' ? parsed.code : undefined
    const rawMsg =
      typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message.trim()
        : `Request failed (${res.status})`
    throw new AdminApiError(res.status, rawMsg, code)
  }
  return parsed as T
}

function buildDetailFieldsQuery(): string {
  return `?fields=${encodeURIComponent(NATIVE_ORDER_DETAIL_FIELDS)}`
}

export const phase4OrdersApi = {
  async getNativeOrderDetail(
    orderId: string,
    signal?: AbortSignal
  ): Promise<NativeMedusaOrderDetail> {
    const res = await phase4Request<{ order?: NativeMedusaOrderDetail }>(
      `/api/admin/orders/${encodeURIComponent(orderId)}${buildDetailFieldsQuery()}`,
      { signal }
    )
    if (!res?.order || res.order.id !== orderId) {
      throw new AdminApiError(502, 'Native order detail response mismatch', 'INVALID_ORDER_RESPONSE')
    }
    return res.order
  },

  async createOrderFulfillment(
    orderId: string,
    body: {
      items: Array<{ id: string; quantity: number }>
      location_id?: string | null
      no_notification?: boolean
      metadata?: Record<string, unknown>
    },
    signal?: AbortSignal
  ): Promise<NativeMedusaOrderDetail> {
    const res = await phase4Request<{ order?: NativeMedusaOrderDetail }>(
      `/api/admin/orders/${encodeURIComponent(orderId)}/fulfillments${buildDetailFieldsQuery()}`,
      { method: 'POST', body, signal }
    )
    if (!res?.order || res.order.id !== orderId) {
      throw new AdminApiError(
        502,
        'Order fulfillment response mismatch',
        'INVALID_FULFILLMENT_RESPONSE'
      )
    }
    return res.order
  },

  async createOrderShipment(
    orderId: string,
    fulfillmentId: string,
    body: {
      items: Array<{ id: string; quantity: number }>
      labels: Array<{ tracking_number: string; tracking_url: string; label_url: string }>
      no_notification?: boolean
      metadata?: Record<string, unknown>
    },
    signal?: AbortSignal
  ): Promise<NativeMedusaOrderDetail> {
    const res = await phase4Request<{ order?: NativeMedusaOrderDetail }>(
      `/api/admin/orders/${encodeURIComponent(orderId)}/fulfillments/${encodeURIComponent(fulfillmentId)}/shipments${buildDetailFieldsQuery()}`,
      { method: 'POST', body, signal }
    )
    if (!res?.order || res.order.id !== orderId) {
      throw new AdminApiError(502, 'Order shipment response mismatch', 'INVALID_SHIPMENT_RESPONSE')
    }
    return res.order
  },

  /**
   * 1-click Fulfill & Ship orchestration:
   * - If `existingFulfillment` is present (already packed, unshipped), directly attaches tracking labels and marks shipped.
   * - Otherwise creates a fulfillment for all unfulfilled line items first, resolves the new fulfillment ID,
   *   and then creates the shipment with tracking labels.
   * - If fulfillment succeeds but shipment fails (e.g. 503), throws `NativeOrderPartialFulfillError` carrying
   *   the updated order so the caller refreshes state and subsequent retries go straight to shipment creation.
   */
  async fulfillAndShipNativeOrder(params: {
    order: NativeMedusaOrderDetail
    existingFulfillment?: NativeOrderFulfillment | null
    carrier: string
    trackingNumber: string
    trackingUrl?: string
    locationId?: string | null
    noNotification?: boolean
    signal?: AbortSignal
  }): Promise<{
    order: NativeMedusaOrderDetail
    fulfillmentId: string
    createdNewFulfillment: boolean
  }> {
    const {
      order,
      existingFulfillment,
      carrier,
      trackingNumber,
      trackingUrl = '',
      locationId,
      noNotification,
      signal,
    } = params

    const metadata = carrier.trim() ? { carrier: carrier.trim() } : undefined
    const labels = [
      {
        tracking_number: trackingNumber.trim(),
        tracking_url: trackingUrl.trim(),
        label_url: '',
      },
    ]

    if (existingFulfillment) {
      const shipmentItems = deriveShipmentItemsForFulfillment(order, existingFulfillment)
      const updated = await phase4OrdersApi.createOrderShipment(
        order.id,
        existingFulfillment.id,
        {
          items: shipmentItems,
          labels,
          ...(noNotification !== undefined ? { no_notification: noNotification } : {}),
          ...(metadata ? { metadata } : {}),
        },
        signal
      )
      return {
        order: updated,
        fulfillmentId: existingFulfillment.id,
        createdNewFulfillment: false,
      }
    }

    const unfulfilled = computeUnfulfilledItems(order)
    if (unfulfilled.length === 0) {
      throw new AdminApiError(400, 'No unfulfilled items available to ship', 'NO_UNFULFILLED_ITEMS')
    }

    const beforeIds = new Set((order.fulfillments || []).map(f => f.id))
    const fulfillItems = unfulfilled.map(i => ({ id: i.id, quantity: i.quantity }))

    let afterFulfill = await phase4OrdersApi.createOrderFulfillment(
      order.id,
      {
        items: fulfillItems,
        ...(locationId ? { location_id: locationId } : {}),
        ...(noNotification !== undefined ? { no_notification: noNotification } : {}),
        ...(metadata ? { metadata } : {}),
      },
      signal
    )

    let createdFulfillment = (afterFulfill.fulfillments || []).find(
      f => !beforeIds.has(f.id) && !f.canceled_at && !f.shipped_at
    )
    if (!createdFulfillment) {
      afterFulfill = await phase4OrdersApi.getNativeOrderDetail(order.id, signal)
      createdFulfillment =
        (afterFulfill.fulfillments || []).find(
          f => !beforeIds.has(f.id) && !f.canceled_at && !f.shipped_at
        ) || (afterFulfill.fulfillments || []).find(f => !f.canceled_at && !f.shipped_at)
    }

    if (!createdFulfillment) {
      throw new AdminApiError(
        502,
        'Fulfillment created but fulfillment ID could not be resolved',
        'FULFILLMENT_ID_MISSING'
      )
    }

    const shipmentItems = deriveShipmentItemsForFulfillment(afterFulfill, createdFulfillment)
    try {
      const shipped = await phase4OrdersApi.createOrderShipment(
        order.id,
        createdFulfillment.id,
        {
          items: shipmentItems.length > 0 ? shipmentItems : fulfillItems,
          labels,
          ...(noNotification !== undefined ? { no_notification: noNotification } : {}),
          ...(metadata ? { metadata } : {}),
        },
        signal
      )
      return {
        order: shipped,
        fulfillmentId: createdFulfillment.id,
        createdNewFulfillment: true,
      }
    } catch (err) {
      const status = err instanceof AdminApiError ? err.status : 500
      const code = err instanceof AdminApiError ? err.code : undefined
      const msg = err instanceof Error ? err.message : 'Shipment creation failed'
      throw new NativeOrderPartialFulfillError(
        status,
        msg,
        code,
        createdFulfillment.id,
        afterFulfill
      )
    }
  },

  async cancelNativeOrder(
    orderId: string,
    signal?: AbortSignal
  ): Promise<NativeMedusaOrderDetail> {
    const res = await phase4Request<{ order?: NativeMedusaOrderDetail }>(
      `/api/admin/orders/${encodeURIComponent(orderId)}/cancel${buildDetailFieldsQuery()}`,
      { method: 'POST', body: {}, signal }
    )
    if (!res?.order || res.order.id !== orderId) {
      throw new AdminApiError(502, 'Cancel order response mismatch', 'INVALID_CANCEL_RESPONSE')
    }
    return res.order
  },

  /**
   * Medusa 2.23.2 `POST /admin/payments/:payment_id/refund`
   * Strictly sends ONLY `AdminCreatePaymentRefund.strict()` fields:
   * `amount` (MAJOR units, positive number), optional `note`, optional `refund_reason_id`,
   * and `idempotency_key` (required by PayPal provider and used by Medusa workflow replay detection).
   */
  async refundNativePayment(
    paymentId: string,
    body: {
      amount: number
      note?: string
      refund_reason_id?: string
      idempotency_key: string
    },
    signal?: AbortSignal
  ): Promise<NativeOrderPayment> {
    const strictPayload: Record<string, unknown> = {
      amount: body.amount,
      idempotency_key: body.idempotency_key,
    }
    if (body.note && body.note.trim()) {
      strictPayload.note = body.note.trim()
    }
    if (body.refund_reason_id && body.refund_reason_id.trim()) {
      strictPayload.refund_reason_id = body.refund_reason_id.trim()
    }

    const res = await phase4Request<{ payment?: NativeOrderPayment }>(
      `/api/admin/payments/${encodeURIComponent(paymentId)}/refund`,
      {
        method: 'POST',
        body: strictPayload,
        headers: {
          'Idempotency-Key': body.idempotency_key,
        },
        signal,
      }
    )
    if (!res?.payment || res.payment.id !== paymentId) {
      throw new AdminApiError(502, 'Payment refund response mismatch', 'INVALID_REFUND_RESPONSE')
    }
    return res.payment
  },
}

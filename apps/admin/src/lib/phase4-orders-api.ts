import { AdminApiError } from './api-client'
import type { OrderCenterDetail, UnpaidShippingBillWarning } from './admin-types'
import { withBasePath } from './base-path'
import { formatMinorAmount, generateIdempotencyKey } from './format'
import type { AdminLocale } from './i18n'
import { extractUnpaidShippingBillWarning } from './shipping-bills-helpers'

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

export const MAX_NATIVE_REFUND_NOTE_LENGTH = 256
export const NATIVE_REFUND_NOTE_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
export const NATIVE_REFUND_INTENTS_STORAGE_KEY = 'd4u_admin_native_refund_intents_v1'
export const NATIVE_FULFILL_INTENTS_STORAGE_KEY = 'd4u_admin_native_fulfill_intents_v1'
export const CREATE_NEW_SHIP_TARGET_ID = '__create_new__'
export const POST_MUTATION_VERIFY_TARGET_ID = '__post_mutation_verify__'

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

export interface OrderCenterFinanceAllocation {
  basis: 'payment' | 'custom_tranche' | string
  capture_refundable_minor: number | null
  allocation_id: string
  captured_minor: number
  refunded_minor: number
  reserved_minor: number
  refundable_minor: number
}

export interface OrderCenterFinanceSummary {
  approved_difference_minor?: number
  reserved_minor: number
  refundable_minor: number
  allocations: OrderCenterFinanceAllocation[]
}

export interface OrderCenterDetailWithFinance extends OrderCenterDetail {
  finance?: OrderCenterFinanceSummary | null
}

export interface StockLocationSummary {
  id: string
  name: string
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
  | 'blocked_by_order_center'

export interface NativeCancelEligibility {
  allowed: boolean
  reason: string | null
  reasonCode: NativeCancelBlockReasonCode | null
}

export interface NativeActionGate {
  allowed: boolean
  reason: string | null
  blockCode: string | null
}

export interface NativeOrderActionGates {
  fulfill: NativeActionGate
  ship: NativeActionGate
  cancel: NativeActionGate
  refund: NativeActionGate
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
  reservedMinor: number
  refundableMinor: number
  capturedAt: string | null
  createdAt: string | null
  hasUniqueCapture: boolean
  hasCompleteEvidence: boolean
  evidenceBlockReason: string | null
  isUnsupportedNativeRefund: boolean
  unsupportedRefundReason: string | null
  canNativeRefund: boolean
  refunds: Array<{
    id: string
    amountMinor: number
    note: string | null
    createdAt: string | null
  }>
}

export interface PersistedNativeRefundIntent {
  signature: string
  orderId: string
  paymentId: string
  amountMinor: number
  amountMajor: number
  currencyCode: string
  note: string
  idempotencyKey: string
  status: 'uncertain' | 'pending_confirmation'
  updatedAt: string
}

export interface NativeRefundResponse {
  payment: NativeOrderPayment
  status: 'completed' | 'pending'
  httpStatus: 200 | 202
  idempotencyKey: string
}

export type NativeOrderWriteAction = 'ship' | 'cancel' | 'refund'

export type NativePartialFulfillReason =
  | 'shipment_failed'
  | 'shipment_uncertain'
  | 'shipment_unpaid_bill_warning'
  | 'create_uncertain'
  | 'ambiguous_fulfillment'
  | 'already_shipped_fulfillment'
  | 'canceled_fulfillment'
  | 'refetch_failed'
  | 'missing_fulfillment'

export interface PersistedNativeFulfillmentIntent {
  signature: string
  orderId: string
  locationId: string
  carrier: string
  itemsFingerprint: string
  clientRef: string
  updatedAt: string
}

export interface ShipmentDraftTargetTransitionResult {
  nextDraftTargetId: string
  shouldClearDraft: boolean
  reason: 'none' | 'target_changed' | 'target_shipped_or_removed' | 'post_mutation_verify'
}

export interface NativeShipmentRequestSnapshot {
  fulfillmentId: string
  items: Array<{ id: string; quantity: number }>
  labels: Array<{ tracking_number: string; tracking_url: string; label_url: string }>
  noNotification?: boolean
}

export class NativeOrderPartialFulfillError extends AdminApiError {
  readonly createdFulfillmentId: string | null
  readonly updatedOrder: NativeMedusaOrderDetail | null
  readonly requiresHardWriteLock: boolean
  readonly reason: NativePartialFulfillReason
  readonly unpaidShippingBillWarning: UnpaidShippingBillWarning | null
  readonly shipmentRequestSnapshot: NativeShipmentRequestSnapshot | null
  readonly createdNewFulfillment: boolean

  constructor(
    status: number,
    message: string,
    code: string | undefined,
    createdFulfillmentId: string | null,
    updatedOrder: NativeMedusaOrderDetail | null,
    options: {
      requiresHardWriteLock?: boolean
      reason?: NativePartialFulfillReason
      unpaidShippingBillWarning?: UnpaidShippingBillWarning | null
      shipmentRequestSnapshot?: NativeShipmentRequestSnapshot | null
      createdNewFulfillment?: boolean
      data?: Record<string, unknown>
    } = {}
  ) {
    super(status, message, code, undefined, options.data)
    this.name = 'NativeOrderPartialFulfillError'
    this.createdFulfillmentId = createdFulfillmentId
    this.updatedOrder = updatedOrder
    this.requiresHardWriteLock = options.requiresHardWriteLock === true
    this.reason = options.reason ?? 'shipment_failed'
    this.unpaidShippingBillWarning = options.unpaidShippingBillWarning ?? null
    this.shipmentRequestSnapshot = options.shipmentRequestSnapshot ?? null
    this.createdNewFulfillment = options.createdNewFulfillment ?? true
  }
}

export class NativeRefundStorageError extends Error {
  readonly code: 'STORAGE_UNAVAILABLE' | 'STORAGE_WRITE_FAILED'

  constructor(code: 'STORAGE_UNAVAILABLE' | 'STORAGE_WRITE_FAILED', message?: string) {
    super(message || code)
    this.name = 'NativeRefundStorageError'
    this.code = code
  }
}

// ============================================================================
// P0-1 & P1-1: Module-level per-orderId Write & Pending-Reload State Machine
// Covers Submit -> Reload across unmount/reopen so stale snapshots NEVER unlock!
// ============================================================================

export interface NativeOrderCoordinationState {
  readonly inFlight: boolean
  readonly inFlightAction: NativeOrderWriteAction | null
  readonly mutationEpoch: number
  readonly pendingReload: boolean
  readonly pendingError: unknown | null
}

const DEFAULT_NATIVE_ORDER_COORD_STATE: NativeOrderCoordinationState = Object.freeze({
  inFlight: false,
  inFlightAction: null,
  mutationEpoch: 0,
  pendingReload: false,
  pendingError: null,
})

const nativeOrderCoordinationMap = new Map<string, NativeOrderCoordinationState>()
const nativeWriteLockListeners = new Set<() => void>()

function emitNativeWriteLockChange() {
  for (const listener of nativeWriteLockListeners) {
    try {
      listener()
    } catch {
      // Ignore listener errors
    }
  }
}

export function getNativeOrderCoordinationState(
  orderId: string | null | undefined
): NativeOrderCoordinationState {
  if (!orderId) return DEFAULT_NATIVE_ORDER_COORD_STATE
  return nativeOrderCoordinationMap.get(orderId.trim()) ?? DEFAULT_NATIVE_ORDER_COORD_STATE
}

export function isNativeOrderWriteInFlight(orderId: string | null | undefined): boolean {
  return getNativeOrderCoordinationState(orderId).inFlight
}

export function getNativeOrderInFlightAction(
  orderId: string | null | undefined
): NativeOrderWriteAction | null {
  return getNativeOrderCoordinationState(orderId).inFlightAction
}

export function tryAcquireNativeOrderWriteLock(
  orderId: string,
  action: NativeOrderWriteAction
): boolean {
  const clean = orderId.trim()
  if (!clean) return false
  const prev = getNativeOrderCoordinationState(clean)
  if (prev.inFlight || prev.pendingReload) return false
  nativeOrderCoordinationMap.set(
    clean,
    Object.freeze({
      ...prev,
      inFlight: true,
      inFlightAction: action,
    })
  )
  emitNativeWriteLockChange()
  return true
}

/**
 * Atomically ends an in-flight write for `orderId`:
 * - When `bumpEpoch` is true (default), increments `mutationEpoch` and sets `pendingReload = true`
 *   BEFORE clearing `inFlight = false`, guaranteeing ZERO unlocked gap for any mounted or reopened view!
 * - When `bumpEpoch` is false (pure terminal 400/422 rejection where server state did not mutate),
 *   clears `inFlight` without forcing a reload.
 */
export function completeNativeOrderWrite(
  orderId: string,
  options: {
    bumpEpoch?: boolean
    pendingReload?: boolean
    pendingError?: unknown | null
  } = {}
): NativeOrderCoordinationState {
  const clean = orderId.trim()
  if (!clean) return DEFAULT_NATIVE_ORDER_COORD_STATE
  const prev = getNativeOrderCoordinationState(clean)
  const bumpEpoch = options.bumpEpoch !== false
  const next: NativeOrderCoordinationState = Object.freeze({
    inFlight: false,
    inFlightAction: null,
    mutationEpoch: bumpEpoch ? prev.mutationEpoch + 1 : prev.mutationEpoch,
    pendingReload: bumpEpoch ? (options.pendingReload ?? true) : prev.pendingReload,
    pendingError: bumpEpoch ? (options.pendingError ?? null) : prev.pendingError,
  })
  nativeOrderCoordinationMap.set(clean, next)
  emitNativeWriteLockChange()
  return next
}

export function markNativeOrderPendingReload(
  orderId: string,
  pendingError: unknown | null = null
): NativeOrderCoordinationState {
  const clean = orderId.trim()
  if (!clean) return DEFAULT_NATIVE_ORDER_COORD_STATE
  const prev = getNativeOrderCoordinationState(clean)
  const next: NativeOrderCoordinationState = Object.freeze({
    ...prev,
    mutationEpoch: prev.mutationEpoch + 1,
    pendingReload: true,
    pendingError,
  })
  nativeOrderCoordinationMap.set(clean, next)
  emitNativeWriteLockChange()
  return next
}

/**
 * Unlocks `pendingReload` / `pendingError` ONLY when no write is currently in flight
 * AND `mutationEpoch` has not advanced since the reload started.
 */
export function acknowledgeNativeOrderReloadSuccess(
  orderId: string,
  expectedEpoch: number
): boolean {
  const clean = orderId.trim()
  if (!clean) return false
  const prev = getNativeOrderCoordinationState(clean)
  if (prev.inFlight || prev.mutationEpoch !== expectedEpoch) {
    return false
  }
  if (!prev.pendingReload && prev.pendingError === null) {
    return true
  }
  nativeOrderCoordinationMap.set(
    clean,
    Object.freeze({
      ...prev,
      pendingReload: false,
      pendingError: null,
    })
  )
  emitNativeWriteLockChange()
  return true
}

export function acknowledgeNativeOrderReloadFailure(
  orderId: string,
  expectedEpoch: number,
  error: unknown
): void {
  const clean = orderId.trim()
  if (!clean) return
  const prev = getNativeOrderCoordinationState(clean)
  if (prev.mutationEpoch !== expectedEpoch) return
  nativeOrderCoordinationMap.set(
    clean,
    Object.freeze({
      ...prev,
      pendingReload: true,
      pendingError: error,
    })
  )
  emitNativeWriteLockChange()
}

export function releaseNativeOrderWriteLock(orderId: string): void {
  completeNativeOrderWrite(orderId, { bumpEpoch: false })
}

export function subscribeNativeOrderWriteLocks(listener: () => void): () => void {
  nativeWriteLockListeners.add(listener)
  return () => {
    nativeWriteLockListeners.delete(listener)
  }
}

export function resetAllNativeOrderWriteLocksForTest(): void {
  nativeOrderCoordinationMap.clear()
  emitNativeWriteLockChange()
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
 * Strictly aligned with `apps/backend/src/lib/staff-access.ts` and `native-order-boundary.ts`:
 * - Standard fulfillment requires orders access. Refund authorization is separate.
 * - Authoritative order kind MUST be `'standard'` (NEVER `'custom'` or `'invoice'`),
 *   even if the caller entered via `?openId=` with a guessed placeholder row!
 */
export function canPerformNativeStandardWrite(
  authoritativeOrderKind: 'standard' | 'custom' | 'invoice' | string | undefined | null,
  canFulfill: boolean
): boolean {
  return authoritativeOrderKind === 'standard' && canFulfill === true
}

/**
 * Verifies that `paymentId` strictly belongs to `order.payment_collections[].payments[]`
 * (P0-1 cross-order refund guard).
 */
export function doesPaymentBelongToOrder(
  order: NativeMedusaOrderDetail | null | undefined,
  paymentId: string | null | undefined
): boolean {
  if (!order || !paymentId) return false
  for (const col of order.payment_collections || []) {
    for (const p of col.payments || []) {
      if (p?.id === paymentId && !p.canceled_at) return true
    }
  }
  return false
}

export function isOceanpaymentProvider(providerId: string | null | undefined): boolean {
  if (!providerId) return false
  return providerId.trim().toLowerCase().includes('ocean')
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

export type ExactFulfillmentItemsResult =
  | { ok: true; items: Array<{ id: string; quantity: number }> }
  | { ok: false; reason: 'empty' | 'incomplete_item' }

/**
 * R3 P1-3: Strictly validate & aggregate fulfillment.items with ZERO silent filtering
 * and ZERO fallback to whole-order line items!
 * Rejects empty arrays, missing/null line_item_id, and non-positive/non-integer quantities.
 */
export function validateExactFulfillmentItems(
  fulfillment: NativeOrderFulfillment
): ExactFulfillmentItemsResult {
  const rawItems = fulfillment.items
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { ok: false, reason: 'empty' }
  }
  const grouped = new Map<string, number>()
  for (const fi of rawItems) {
    if (!fi || typeof fi !== 'object') {
      return { ok: false, reason: 'incomplete_item' }
    }
    const lineItemId = typeof fi.line_item_id === 'string' ? fi.line_item_id.trim() : ''
    if (!lineItemId) {
      return { ok: false, reason: 'incomplete_item' }
    }
    const rawQty = fi.quantity
    if (
      typeof rawQty !== 'number' ||
      !Number.isFinite(rawQty) ||
      !Number.isInteger(rawQty) ||
      rawQty <= 0
    ) {
      return { ok: false, reason: 'incomplete_item' }
    }
    grouped.set(lineItemId, (grouped.get(lineItemId) ?? 0) + rawQty)
  }
  if (grouped.size === 0) {
    return { ok: false, reason: 'empty' }
  }
  return {
    ok: true,
    items: Array.from(grouped.entries()).map(([id, quantity]) => ({ id, quantity })),
  }
}

export function extractExactFulfillmentItems(
  fulfillment: NativeOrderFulfillment
): Array<{ id: string; quantity: number }> {
  const res = validateExactFulfillmentItems(fulfillment)
  return res.ok ? res.items : []
}

export function areShipmentItemSnapshotsEqual(
  a: ReadonlyArray<{ id: string; quantity: number }>,
  b: ReadonlyArray<{ id: string; quantity: number }>
): boolean {
  const mapA = new Map<string, number>()
  for (const item of a) {
    const qty = Math.trunc(Number(item.quantity || 0))
    if (!item.id || qty <= 0) return false
    mapA.set(item.id, (mapA.get(item.id) ?? 0) + qty)
  }
  const mapB = new Map<string, number>()
  for (const item of b) {
    const qty = Math.trunc(Number(item.quantity || 0))
    if (!item.id || qty <= 0) return false
    mapB.set(item.id, (mapB.get(item.id) ?? 0) + qty)
  }
  if (mapA.size === 0 || mapA.size !== mapB.size) return false
  for (const [id, qty] of mapA.entries()) {
    if (mapB.get(id) !== qty) return false
  }
  return true
}

export function deriveShipmentItemsForFulfillment(
  _order: NativeMedusaOrderDetail,
  fulfillment: NativeOrderFulfillment
): Array<{ id: string; quantity: number }> {
  // R3 P1-3: NEVER fall back to whole-order items for an existing fulfillment!
  const res = validateExactFulfillmentItems(fulfillment)
  return res.ok ? res.items : []
}

export function extractCarrierFromFulfillment(fulfillment: NativeOrderFulfillment): string | null {
  const raw = fulfillment.metadata?.carrier
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  return null
}

export function resolveDefaultFulfillmentLocationId(
  order: NativeMedusaOrderDetail,
  locations: readonly StockLocationSummary[],
  storeDefaultLocationId: string | null | undefined
): string {
  for (const f of order.fulfillments || []) {
    if (typeof f.location_id === 'string' && f.location_id.trim()) {
      return f.location_id.trim()
    }
  }
  if (typeof storeDefaultLocationId === 'string' && storeDefaultLocationId.trim()) {
    return storeDefaultLocationId.trim()
  }
  if (locations.length > 0 && locations[0].id.trim()) {
    return locations[0].id.trim()
  }
  return ''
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

export function translateOrderActionBlockReason(
  action: 'fulfill' | 'ship' | 'cancel' | 'refund',
  blockCode: string | null | undefined,
  orderCenterDetail: OrderCenterDetailWithFinance | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  const isEn = locale === 'en'
  const code = (blockCode || '').toUpperCase()

  if (action === 'cancel') {
    if (orderCenterDetail?.order_status === 'cancelled') {
      return isEn ? 'Order is already cancelled.' : '订单已取消，不可重复取消。'
    }
    if (orderCenterDetail?.order_status === 'completed') {
      return isEn ? 'Completed orders cannot be cancelled.' : '已完成订单不可取消。'
    }
    if (
      orderCenterDetail &&
      ['shipped', 'partially_shipped', 'delivered', 'partially_delivered'].includes(
        orderCenterDetail.fulfillment_status
      )
    ) {
      return isEn ? 'Shipped orders cannot be cancelled.' : '已发货订单不可直接取消。'
    }
    if (
      orderCenterDetail &&
      ['fulfilled', 'partially_fulfilled'].includes(orderCenterDetail.fulfillment_status)
    ) {
      return isEn
        ? 'Active fulfillment exists; cancel fulfillment first.'
        : '存在未作废的发货单，暂不可直接取消。'
    }
    if (orderCenterDetail && orderCenterDetail.payment_status !== 'unpaid') {
      return isEn
        ? 'Paid orders cannot be cancelled directly; process refund first.'
        : '已支付订单不可直接取消，请先处理退款。'
    }
  }

  switch (code) {
    case 'ADDRESS_UNVERIFIED':
      return isEn
        ? 'Shipping address must be verified before shipping.'
        : '收货地址尚未核验，暂不可发货。'
    case 'FINAL_PAYMENT_REQUIRED':
      return isEn
        ? 'Order must be fully settled before shipping.'
        : '订单尚未全额结清，暂不可发货。'
    case 'REVIEW_REQUIRED':
      return isEn
        ? 'Blocked by pending refund, risk review, or order conflict.'
        : '订单存在待复核/处理中退款，暂不可执行该操作。'
    case 'FULFILLMENT_REQUIRED':
      return action === 'ship'
        ? isEn
          ? 'No packed unshipped fulfillment available.'
          : '暂无待发货的配货单。'
        : isEn
          ? 'No remaining items available to fulfill.'
          : '暂无可发货的剩余商品。'
    case 'REFUND_LIMIT':
      return isEn ? 'No refundable balance available.' : '当前无可退余额。'
    case 'CLOSED':
      return isEn ? 'Order is closed or cancelled.' : '订单已关闭或已取消。'
    case 'FORBIDDEN':
      return isEn
        ? 'Super Admin permission required for this action.'
        : '当前账号无权执行该操作（需超级管理员）。'
    case 'NATIVE_WORKFLOW':
      return action === 'cancel'
        ? isEn
          ? 'Only unpaid, unfulfilled standard orders can be cancelled.'
          : '仅未支付且未发货的现货订单可直接取消。'
        : isEn
          ? 'Action blocked by order-center policy.'
          : '当前订单状态不满足该操作条件。'
    default:
      return isEn
        ? 'Action unavailable for current order state.'
        : '当前订单状态暂不允许该操作。'
  }
}

/**
 * Evaluates authoritative `orderCenterDetail.allowed_actions` & `blocked_actions`
 * aligned with `packages/contracts/src/order-center.ts:143-176`.
 * Fail-closed: if `allowed_actions` is absent or does not include the action, the gate is disabled.
 */
export function evaluateNativeActionGates(
  order: NativeMedusaOrderDetail,
  orderCenterDetail: OrderCenterDetailWithFinance | null | undefined,
  locale: AdminLocale = 'zh-CN'
): NativeOrderActionGates {
  const allowedList = Array.isArray(orderCenterDetail?.allowed_actions)
    ? orderCenterDetail.allowed_actions
    : []
  const blockedMap =
    orderCenterDetail?.blocked_actions && typeof orderCenterDetail.blocked_actions === 'object'
      ? orderCenterDetail.blocked_actions
      : {}

  const makeGate = (action: 'fulfill' | 'ship' | 'cancel' | 'refund'): NativeActionGate => {
    if (!orderCenterDetail || orderCenterDetail.order_kind !== 'standard') {
      return {
        allowed: false,
        blockCode: 'FORBIDDEN',
        reason: translateOrderActionBlockReason(action, 'FORBIDDEN', orderCenterDetail, locale),
      }
    }
    if (allowedList.includes(action)) {
      return { allowed: true, blockCode: null, reason: null }
    }
    const blockCode = typeof blockedMap[action] === 'string' ? blockedMap[action] : null
    return {
      allowed: false,
      blockCode,
      reason: translateOrderActionBlockReason(action, blockCode, orderCenterDetail, locale),
    }
  }

  const cancelEligibility = evaluateNativeOrderCancelEligibility(order, orderCenterDetail, locale)
  const cancelCenterGate = makeGate('cancel')

  return {
    fulfill: makeGate('fulfill'),
    ship: makeGate('ship'),
    refund: makeGate('refund'),
    cancel:
      cancelEligibility.allowed && cancelCenterGate.allowed
        ? { allowed: true, blockCode: null, reason: null }
        : {
            allowed: false,
            blockCode: cancelCenterGate.blockCode ?? cancelEligibility.reasonCode,
            reason: !cancelEligibility.allowed
              ? cancelEligibility.reason
              : cancelCenterGate.reason,
          },
  }
}

export function evaluateNativeOrderCancelEligibility(
  order: NativeMedusaOrderDetail,
  orderCenterDetail?: OrderCenterDetailWithFinance | null,
  locale: AdminLocale = 'zh-CN'
): NativeCancelEligibility {
  const isEn = locale === 'en'
  if (isNativeOrderCanceled(order, orderCenterDetail)) {
    return {
      allowed: false,
      reasonCode: 'already_canceled',
      reason: isEn ? 'Order is already cancelled.' : '订单已取消，不可重复取消。',
    }
  }

  const statusLower = (order.status || '').toLowerCase()
  const centerStatusLower = (orderCenterDetail?.order_status || '').toLowerCase()
  if (statusLower === 'completed' || centerStatusLower === 'completed') {
    return {
      allowed: false,
      reasonCode: 'already_completed',
      reason: isEn ? 'Completed orders cannot be cancelled.' : '已完成订单不可取消。',
    }
  }

  const classification = classifyFulfillmentState(order, orderCenterDetail)
  const fulfillStatusLower = (
    order.fulfillment_status ||
    orderCenterDetail?.fulfillment_status ||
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

  if (orderCenterDetail) {
    const allowedList = Array.isArray(orderCenterDetail.allowed_actions)
      ? orderCenterDetail.allowed_actions
      : []
    if (!allowedList.includes('cancel')) {
      const blockCode = orderCenterDetail.blocked_actions?.cancel ?? null
      return {
        allowed: false,
        reasonCode: 'blocked_by_order_center',
        reason: translateOrderActionBlockReason('cancel', blockCode, orderCenterDetail, locale),
      }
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
  if (normalized === 'paypal_pay_in_4') return 'PayPal Pay in 4'
  if (normalized.includes('paypal') || normalized === 'ppcp-gateway') return 'PayPal'
  if (normalized.includes('stripe')) return 'Stripe'
  if (
    normalized.includes('applepay') ||
    normalized.includes('apple pay') ||
    normalized.includes('apple_pay')
  ) {
    return 'Apple Pay'
  }
  if (normalized.includes('klarna') || normalized.includes('klarana')) return 'Klarna'
  if (normalized.includes('afterpay')) return 'Afterpay'
  if (normalized.includes('affirm')) return 'Affirm'
  if (normalized === 'ocean_card') return isEn ? 'Card' : '银行卡'
  if (normalized === 'bank_wire') return isEn ? 'Bank Transfer' : '银行转账'
  if (normalized === 'manual_recorded') return isEn ? 'Offline Payment' : '线下付款'
  if (
    normalized.includes('oceanpayment') ||
    normalized.includes('ocean') ||
    normalized === 'credit card'
  ) {
    return isEn ? 'Oceanpayment Card' : 'Oceanpayment 银行卡'
  }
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

/**
 * Strictly extracts payments and refundable headroom aligned with
 * `apps/backend/src/adapters/order-center-native.ts:requireCapture` and
 * `apps/backend/src/lib/native-order-boundary.ts:143-149`:
 * - Requires `captured_at != null` and `canceled_at == null`
 * - Requires a unique confirmed capture (`captures.length === 1`)
 * - Requires explicit `refunds` array (never assumes missing `refunds` means 0 refunded!)
 * - Caps by order-center `finance.allocations` (deducting `reserved_minor`) and `finance.refundable_minor`
 * - Blocks Oceanpayment native automatic refunds (`oceanpayment/service.ts:82`)
 */
export function extractRefundablePayments(
  order: NativeMedusaOrderDetail,
  orderCenterDetail?: OrderCenterDetailWithFinance | null,
  locale: AdminLocale = 'zh-CN'
): RefundableNativePayment[] {
  const isEn = locale === 'en'
  const collections = Array.isArray(order.payment_collections) ? order.payment_collections : []
  const explicitMinorDigits = orderCenterDetail?.minor_digits ?? null
  const finance = orderCenterDetail?.finance ?? null
  const allocationById = new Map<string, OrderCenterFinanceAllocation>()
  if (finance && Array.isArray(finance.allocations)) {
    for (const alloc of finance.allocations) {
      if (alloc?.allocation_id) {
        allocationById.set(alloc.allocation_id, alloc)
      }
    }
  }
  const orderRefundAllowed =
    !orderCenterDetail ||
    (Array.isArray(orderCenterDetail.allowed_actions) &&
      orderCenterDetail.allowed_actions.includes('refund'))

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
      const hasCapturesArray = Array.isArray(payment.captures)
      const hasRefundsArray = Array.isArray(payment.refunds)
      const hasUniqueCapture =
        Boolean(payment.captured_at) && hasCapturesArray && payment.captures!.length === 1

      const capturedMinor = hasCapturesArray
        ? payment.captures!.reduce(
            (sum, c) => sum + majorToMinorSafe(c.raw_amount ?? c.amount, minorDigits),
            0
          )
        : 0

      const refundsList = hasRefundsArray
        ? payment.refunds!.map(r => ({
            id: r.id,
            amountMinor: majorToMinorSafe(r.raw_amount ?? r.amount, minorDigits),
            note: r.note ?? null,
            createdAt: r.created_at ?? null,
          }))
        : []

      const refundedMinor = refundsList.reduce((sum, r) => sum + r.amountMinor, 0)

      let hasCompleteEvidence = true
      let evidenceBlockReason: string | null = null

      if (!payment.captured_at) {
        hasCompleteEvidence = false
        evidenceBlockReason = isEn
          ? 'Payment is not captured yet.'
          : '支付单尚未入账，不可退款。'
      } else if (!hasCapturesArray || payment.captures!.length !== 1) {
        hasCompleteEvidence = false
        evidenceBlockReason = isEn
          ? 'Unique confirmed payment capture is required before refunding.'
          : '缺少唯一确认的收款记录，无法发起退款。'
      } else if (!hasRefundsArray) {
        hasCompleteEvidence = false
        evidenceBlockReason = isEn
          ? 'Refund ledger details missing; reload before refunding.'
          : '缺少完整退款明细，禁止估算余额。'
      }

      let reservedMinor = 0
      let refundableMinor = hasCompleteEvidence ? Math.max(0, capturedMinor - refundedMinor) : 0

      // P1-2: Fail-closed when authoritative order-center finance / allocations evidence is missing
      if (!finance || !Array.isArray(finance.allocations)) {
        hasCompleteEvidence = false
        refundableMinor = 0
        evidenceBlockReason =
          evidenceBlockReason ||
          (isEn
            ? 'Authoritative payment allocation ledger (finance.allocations) is missing; native refund disabled.'
            : '订单中心缺少权威支付分配数据（finance.allocations），禁止估算可退余额。')
      } else {
        const alloc = allocationById.get(payment.id)
        if (alloc) {
          reservedMinor = Math.max(0, Math.trunc(Number(alloc.reserved_minor || 0)))
          const allocHeadroom = Math.max(
            0,
            Math.trunc(Number(alloc.captured_minor || 0)) -
              Math.trunc(Number(alloc.refunded_minor || 0)) -
              reservedMinor
          )
          const explicitAllocRefundable = Number.isSafeInteger(alloc.refundable_minor)
            ? Math.max(0, alloc.refundable_minor)
            : allocHeadroom
          refundableMinor = Math.min(refundableMinor, allocHeadroom, explicitAllocRefundable)
        } else {
          hasCompleteEvidence = false
          refundableMinor = 0
          evidenceBlockReason =
            evidenceBlockReason ||
            (isEn
              ? 'Payment allocation not found in authoritative order ledger.'
              : '账本未匹配到该支付分配记录，暂不可退款。')
        }
        if (Number.isSafeInteger(finance.refundable_minor)) {
          refundableMinor = Math.min(refundableMinor, Math.max(0, finance.refundable_minor))
        }
      }

      const unsupportedOcean = isOceanpaymentProvider(payment.provider_id)
      const unsupportedRefundReason = unsupportedOcean
        ? isEn
          ? 'Oceanpayment does not support automated native refunds; refund in merchant portal and reconcile.'
          : 'Oceanpayment 暂未开通原路自动退款，请前往商户后台处理并对账。'
        : null

      const canNativeRefund =
        hasCompleteEvidence &&
        !unsupportedOcean &&
        orderRefundAllowed &&
        refundableMinor > 0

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
        reservedMinor,
        refundableMinor,
        capturedAt: payment.captured_at ?? null,
        createdAt: payment.created_at ?? null,
        hasUniqueCapture,
        hasCompleteEvidence,
        evidenceBlockReason,
        isUnsupportedNativeRefund: unsupportedOcean,
        unsupportedRefundReason,
        canNativeRefund,
        refunds: refundsList,
      })
    }
  }

  return out
}

export function validateFulfillItemsSelection(
  unfulfilledItems: readonly UnfulfilledOrderItem[],
  quantitiesByItemId: Readonly<Record<string, number | string>>,
  locale: AdminLocale = 'zh-CN'
):
  | { ok: true; items: Array<{ id: string; quantity: number }> }
  | { ok: false; error: string } {
  const isEn = locale === 'en'
  const selected: Array<{ id: string; quantity: number }> = []

  for (const item of unfulfilledItems) {
    const raw = quantitiesByItemId[item.id]
    if (raw === undefined || raw === null || raw === '') continue
    const num = typeof raw === 'number' ? raw : Number(String(raw).trim())
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) {
      return {
        ok: false,
        error: isEn
          ? `Quantity for "${item.title}" must be a non-negative integer.`
          : `商品「${item.title}」的发货数量必须为非负整数。`,
      }
    }
    if (num > item.quantity) {
      return {
        ok: false,
        error: isEn
          ? `Quantity for "${item.title}" cannot exceed remaining (${item.quantity}).`
          : `商品「${item.title}」的发货数量不能超过剩余未发数量（${item.quantity}）。`,
      }
    }
    if (num > 0) {
      selected.push({ id: item.id, quantity: num })
    }
  }

  if (selected.length === 0) {
    return {
      ok: false,
      error: isEn
        ? 'Select at least 1 unit to fulfill.'
        : '请至少选择 1 件待发商品。',
    }
  }

  return { ok: true, items: selected }
}

export function validateShipmentInput(params: {
  carrier?: string
  trackingNumber: string
  trackingUrl?: string
  locationId?: string
  requireLocationId?: boolean
  locale?: AdminLocale
}):
  | {
      ok: true
      carrier: string
      trackingNumber: string
      trackingUrl: string
      locationId: string
    }
  | { ok: false; error: string } {
  const isEn = params.locale === 'en'
  const carrier = (params.carrier || '').trim()
  const trackingNumber = (params.trackingNumber || '').trim()
  const trackingUrl = (params.trackingUrl || '').trim()
  const locationId = (params.locationId || '').trim()

  if (params.requireLocationId && !locationId) {
    return {
      ok: false,
      error: isEn
        ? 'Stock location is required to create a fulfillment.'
        : '新建发货单必须选择有效的出库仓库（location_id）。',
    }
  }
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
  return { ok: true, carrier, trackingNumber, trackingUrl, locationId }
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
  if (payment.isUnsupportedNativeRefund) {
    return {
      ok: false,
      error:
        payment.unsupportedRefundReason ||
        (isEn
          ? 'This payment provider does not support native automatic refunds.'
          : '该支付通道不支持原路自动退款。'),
    }
  }
  if (!payment.hasCompleteEvidence) {
    return {
      ok: false,
      error:
        payment.evidenceBlockReason ||
        (isEn
          ? 'Payment refund evidence is incomplete; reload before refunding.'
          : '支付退款凭据不完整，请刷新后再试。'),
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

  const rawNote = params.note ?? ''
  if (NATIVE_REFUND_NOTE_CONTROL_CHAR_RE.test(rawNote)) {
    return {
      ok: false,
      error: isEn
        ? 'Refund note cannot contain line breaks or control characters.'
        : '退款备注不支持换行或控制字符。',
    }
  }
  const note = rawNote.trim()
  if (note.length > MAX_NATIVE_REFUND_NOTE_LENGTH) {
    return {
      ok: false,
      error: isEn
        ? `Refund note must be ${MAX_NATIVE_REFUND_NOTE_LENGTH} characters or fewer.`
        : `退款备注不能超过 ${MAX_NATIVE_REFUND_NOTE_LENGTH} 个字符。`,
    }
  }

  return {
    ok: true,
    amountMinor: parsedMinor,
    amountMajor: minorToMajorNumber(parsedMinor, payment.minorDigits),
    note,
  }
}

// ============================================================================
// Persistent Idempotency Store for Pending / Uncertain Native Refunds (P0-2)
// ============================================================================

export type MinimalStorage = Pick<Storage, 'getItem' | 'setItem'>

function getDefaultStorage(): MinimalStorage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

export function buildStableRefundAttemptSignature(
  orderId: string,
  paymentId: string,
  amountMajor: number,
  note: string
): string {
  return `${orderId.trim()}::${paymentId.trim()}::${String(amountMajor)}::${note.trim()}`
}

export function readPendingNativeRefundIntents(
  storage: MinimalStorage | null = getDefaultStorage()
): Record<string, PersistedNativeRefundIntent> {
  if (!storage) return {}
  try {
    const raw = storage.getItem(NATIVE_REFUND_INTENTS_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Record<string, PersistedNativeRefundIntent>
  } catch {
    return {}
  }
}

function writePendingNativeRefundIntentsStrict(
  map: Record<string, PersistedNativeRefundIntent>,
  storage: MinimalStorage | null = getDefaultStorage()
): void {
  if (!storage) {
    throw new NativeRefundStorageError(
      'STORAGE_UNAVAILABLE',
      'sessionStorage is unavailable; cannot persist refund idempotency key.'
    )
  }
  const serialized = JSON.stringify(map)
  try {
    storage.setItem(NATIVE_REFUND_INTENTS_STORAGE_KEY, serialized)
    const verify = storage.getItem(NATIVE_REFUND_INTENTS_STORAGE_KEY)
    if (verify !== serialized) {
      throw new NativeRefundStorageError(
        'STORAGE_WRITE_FAILED',
        'sessionStorage write verification failed.'
      )
    }
  } catch (err) {
    if (err instanceof NativeRefundStorageError) throw err
    throw new NativeRefundStorageError(
      'STORAGE_WRITE_FAILED',
      err instanceof Error ? err.message : 'Failed to persist refund idempotency key.'
    )
  }
}

function writePendingNativeRefundIntentsBestEffort(
  map: Record<string, PersistedNativeRefundIntent>,
  storage: MinimalStorage | null = getDefaultStorage()
): void {
  if (!storage) return
  try {
    storage.setItem(NATIVE_REFUND_INTENTS_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // Post-request status update/cleanup must not mask API response
  }
}

export function findPendingNativeRefundIntent(
  signature: string,
  storage: MinimalStorage | null = getDefaultStorage()
): PersistedNativeRefundIntent | null {
  const map = readPendingNativeRefundIntents(storage)
  return map[signature] ?? null
}

export function listPendingNativeRefundIntentsForOrder(
  orderId: string,
  storage: MinimalStorage | null = getDefaultStorage()
): PersistedNativeRefundIntent[] {
  const map = readPendingNativeRefundIntents(storage)
  return Object.values(map).filter(intent => intent.orderId === orderId)
}

/**
 * P0-2: Persists a stable refund idempotency key BEFORE any refund POST is sent.
 * Throws `NativeRefundStorageError` if sessionStorage is unavailable or throws (e.g. QuotaExceededError),
 * hard-blocking submission so a refund is NEVER sent without a durably persisted idempotency key!
 */
export function getOrCreatePendingNativeRefundIntent(
  params: {
    orderId: string
    paymentId: string
    amountMinor: number
    amountMajor: number
    currencyCode: string
    note: string
  },
  storage: MinimalStorage | null = getDefaultStorage()
): PersistedNativeRefundIntent {
  if (!storage) {
    throw new NativeRefundStorageError(
      'STORAGE_UNAVAILABLE',
      'sessionStorage is unavailable; cannot persist refund idempotency key.'
    )
  }
  const signature = buildStableRefundAttemptSignature(
    params.orderId,
    params.paymentId,
    params.amountMajor,
    params.note
  )
  const map = readPendingNativeRefundIntents(storage)
  const existing = map[signature]
  if (existing && existing.idempotencyKey) {
    return existing
  }
  const created: PersistedNativeRefundIntent = {
    signature,
    orderId: params.orderId,
    paymentId: params.paymentId,
    amountMinor: params.amountMinor,
    amountMajor: params.amountMajor,
    currencyCode: params.currencyCode,
    note: params.note.trim(),
    idempotencyKey: generateIdempotencyKey('natref'),
    status: 'uncertain',
    updatedAt: new Date().toISOString(),
  }
  map[signature] = created
  writePendingNativeRefundIntentsStrict(map, storage)
  return created
}

export function markPendingNativeRefundIntentStatus(
  signature: string,
  status: 'uncertain' | 'pending_confirmation',
  storage: MinimalStorage | null = getDefaultStorage()
): void {
  const map = readPendingNativeRefundIntents(storage)
  const existing = map[signature]
  if (!existing) return
  map[signature] = {
    ...existing,
    status,
    updatedAt: new Date().toISOString(),
  }
  writePendingNativeRefundIntentsBestEffort(map, storage)
}

export function clearPendingNativeRefundIntent(
  signature: string,
  storage: MinimalStorage | null = getDefaultStorage()
): void {
  const map = readPendingNativeRefundIntents(storage)
  if (!(signature in map)) return
  delete map[signature]
  writePendingNativeRefundIntentsBestEffort(map, storage)
}

/**
 * P0-2: Only clear a persisted refund idempotency key on confirmed HTTP 200 completion
 * or explicit parameter validation rejection (HTTP 400 / 422).
 * NEVER clear on HTTP 409 (may be in-flight ORDER_ACTION_CONFLICT while original refund succeeds!),
 * 202 Accepted, 403/404, 5xx, or network/timeout errors.
 */
export function isTerminalRefundRejectionStatus(status: number): boolean {
  return status === 400 || status === 422
}

/**
 * R4 P1-1: Binds the shipment tracking draft (trackingNumber / trackingUrl) to a specific
 * target fulfillment ID (or CREATE_NEW_SHIP_TARGET_ID). Whenever the active target changes,
 * the previous target was shipped/canceled, or a post-mutation verification reload finishes,
 * clears the draft so tracking details from one package (e.g. DHL) can NEVER be written into
 * another package (e.g. UPS).
 */
export function resolveShipmentDraftTargetTransition(params: {
  previousDraftTargetId: string
  nextActiveTargetId: string
  hasDraftInput: boolean
  shippedOrCanceledIds: ReadonlySet<string>
}): ShipmentDraftTargetTransitionResult {
  const prev = params.previousDraftTargetId.trim()
  const next = params.nextActiveTargetId.trim()

  if (!prev) {
    return { nextDraftTargetId: next, shouldClearDraft: false, reason: 'none' }
  }

  if (prev === next) {
    if (params.shippedOrCanceledIds.has(prev)) {
      return {
        nextDraftTargetId: next,
        shouldClearDraft: params.hasDraftInput,
        reason: params.hasDraftInput ? 'target_shipped_or_removed' : 'none',
      }
    }
    return { nextDraftTargetId: next, shouldClearDraft: false, reason: 'none' }
  }

  if (!params.hasDraftInput) {
    return { nextDraftTargetId: next, shouldClearDraft: false, reason: 'none' }
  }

  if (prev === POST_MUTATION_VERIFY_TARGET_ID) {
    return { nextDraftTargetId: next, shouldClearDraft: true, reason: 'post_mutation_verify' }
  }

  if (params.shippedOrCanceledIds.has(prev)) {
    return {
      nextDraftTargetId: next,
      shouldClearDraft: true,
      reason: 'target_shipped_or_removed',
    }
  }

  return { nextDraftTargetId: next, shouldClearDraft: true, reason: 'target_changed' }
}

/**
 * R4 P1-2: Classifies whether a fulfillment or shipment mutation error leaves server state
 * uncertain (network drop / `Failed to fetch` / timeout / 5xx / 409 conflict / 429).
 * Definite 400/401/403/404/422 validation/auth rejections return false.
 */
export function isUncertainFulfillmentMutationError(err: unknown): boolean {
  if (err instanceof NativeOrderPartialFulfillError) return true
  if (err instanceof AdminApiError) {
    if (err.code === 'UNPAID_SHIPPING_BILL_WARNING') return false
    return err.status >= 500 || err.status === 408 || err.status === 409 || err.status === 429
  }
  return true
}

const memoryPendingFulfillmentIntents = new Map<string, PersistedNativeFulfillmentIntent>()

export function buildFulfillmentItemsFingerprint(
  items: ReadonlyArray<{ id: string; quantity: number }>
): string {
  return [...items]
    .map(i => `${i.id.trim()}:${Math.trunc(i.quantity)}`)
    .sort()
    .join(',')
}

export function buildStableFulfillmentAttemptSignature(
  orderId: string,
  locationId: string,
  items: ReadonlyArray<{ id: string; quantity: number }>
): string {
  return `${orderId.trim()}::${locationId.trim()}::${buildFulfillmentItemsFingerprint(items)}`
}

export function readPendingNativeFulfillmentIntents(
  storage: MinimalStorage | null = getDefaultStorage()
): Record<string, PersistedNativeFulfillmentIntent> {
  const merged: Record<string, PersistedNativeFulfillmentIntent> = {}
  for (const [k, v] of memoryPendingFulfillmentIntents.entries()) {
    merged[k] = v
  }
  if (!storage) return merged
  try {
    const raw = storage.getItem(NATIVE_FULFILL_INTENTS_STORAGE_KEY)
    if (!raw) return merged
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return merged
    for (const [k, v] of Object.entries(parsed as Record<string, PersistedNativeFulfillmentIntent>)) {
      if (v && typeof v.clientRef === 'string' && v.clientRef) {
        merged[k] = v
        memoryPendingFulfillmentIntents.set(k, v)
      }
    }
  } catch {
    // Fall back to in-memory map if sessionStorage read fails
  }
  return merged
}

function writePendingNativeFulfillmentIntents(
  map: Record<string, PersistedNativeFulfillmentIntent>,
  storage: MinimalStorage | null = getDefaultStorage()
): void {
  memoryPendingFulfillmentIntents.clear()
  for (const [k, v] of Object.entries(map)) {
    memoryPendingFulfillmentIntents.set(k, v)
  }
  if (!storage) return
  try {
    storage.setItem(NATIVE_FULFILL_INTENTS_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // In-memory map still retains clientRef across in-session reloads
  }
}

/**
 * R4 P1-2: Retains a stable `client_fulfillment_ref` for identical `(orderId, locationId, items)`
 * attempts across uncertain network/5xx errors until server state confirms creation or a
 * definite 4xx rejection occurs.
 */
export function getOrCreatePendingFulfillmentIntent(
  params: {
    orderId: string
    locationId: string
    items: ReadonlyArray<{ id: string; quantity: number }>
    carrier?: string
  },
  storage: MinimalStorage | null = getDefaultStorage()
): PersistedNativeFulfillmentIntent {
  const itemsFingerprint = buildFulfillmentItemsFingerprint(params.items)
  const signature = buildStableFulfillmentAttemptSignature(
    params.orderId,
    params.locationId,
    params.items
  )
  const map = readPendingNativeFulfillmentIntents(storage)
  const existing = map[signature]
  if (existing && existing.clientRef) {
    return existing
  }
  const created: PersistedNativeFulfillmentIntent = {
    signature,
    orderId: params.orderId.trim(),
    locationId: params.locationId.trim(),
    carrier: (params.carrier || '').trim(),
    itemsFingerprint,
    clientRef: generateIdempotencyKey('fulref'),
    updatedAt: new Date().toISOString(),
  }
  map[signature] = created
  writePendingNativeFulfillmentIntents(map, storage)
  return created
}

export function clearPendingFulfillmentIntent(
  signature: string,
  storage: MinimalStorage | null = getDefaultStorage()
): void {
  const map = readPendingNativeFulfillmentIntents(storage)
  if (!(signature in map)) return
  delete map[signature]
  writePendingNativeFulfillmentIntents(map, storage)
}

/**
 * Clears any stored pending fulfillment intent whose `client_fulfillment_ref` is already
 * present on the freshly reloaded order snapshot (meaning the server DID persist that package).
 */
export function reconcilePendingFulfillmentIntentsForOrder(
  order: NativeMedusaOrderDetail,
  storage: MinimalStorage | null = getDefaultStorage()
): string[] {
  const map = readPendingNativeFulfillmentIntents(storage)
  const knownRefs = new Set<string>()
  for (const f of order.fulfillments || []) {
    if (typeof f.metadata?.client_fulfillment_ref === 'string' && f.metadata.client_fulfillment_ref) {
      knownRefs.add(f.metadata.client_fulfillment_ref)
    }
  }
  const cleared: string[] = []
  let changed = false
  for (const [sig, intent] of Object.entries(map)) {
    if (intent.orderId === order.id && knownRefs.has(intent.clientRef)) {
      delete map[sig]
      cleared.push(intent.clientRef)
      changed = true
    }
  }
  if (changed) {
    writePendingNativeFulfillmentIntents(map, storage)
  }
  return cleared
}

export function resetPendingFulfillmentIntentsForTest(
  storage: MinimalStorage | null = getDefaultStorage()
): void {
  memoryPendingFulfillmentIntents.clear()
  if (storage) {
    try {
      storage.setItem(NATIVE_FULFILL_INTENTS_STORAGE_KEY, '{}')
    } catch {
      // Ignore in tests
    }
  }
}

/**
 * R3 P1-2: Strictly resolves the newly created fulfillment by searching ALL fulfillments
 * (including already-shipped and canceled packages — NEVER pre-filtering out shipped ones!)
 * for an EXACT unique `metadata.client_fulfillment_ref === clientRef` match.
 * - NEVER falls back to guessing an unlabeled unshipped package (e.g. another operator's UPS package).
 * - If the uniquely matched package is already shipped or canceled, stops immediately.
 * - Returns `{ ok: false, reason: 'missing' | 'ambiguous' | 'already_shipped' | 'canceled' }` on any anomaly.
 */
export function resolveCreatedFulfillmentStrict(
  afterFulfill: NativeMedusaOrderDetail,
  beforeIds: ReadonlySet<string>,
  clientRef: string
):
  | { ok: true; fulfillment: NativeOrderFulfillment }
  | { ok: false; reason: 'missing' | 'ambiguous' | 'already_shipped' | 'canceled' } {
  const allFulfillments = Array.isArray(afterFulfill.fulfillments) ? afterFulfill.fulfillments : []
  const newFulfillments = allFulfillments.filter(f => !beforeIds.has(f.id))

  // Search ALL fulfillments (including shipped & canceled!) for exact client_fulfillment_ref
  const refMatches = allFulfillments.filter(
    f =>
      typeof f.metadata?.client_fulfillment_ref === 'string' &&
      f.metadata.client_fulfillment_ref === clientRef
  )

  if (refMatches.length > 1) {
    return { ok: false, reason: 'ambiguous' }
  }

  if (refMatches.length === 1) {
    const target = refMatches[0]
    if (target.shipped_at) {
      return { ok: false, reason: 'already_shipped' }
    }
    if (target.canceled_at) {
      return { ok: false, reason: 'canceled' }
    }
    return { ok: true, fulfillment: target }
  }

  // Zero matches for client_fulfillment_ref:
  // If response returned zero new fulfillments at all, treat as 'missing' (allows one follow-up GET).
  // If response returned unlabeled new fulfillment(s), treat as 'ambiguous' — NEVER guess!
  if (newFulfillments.length === 0) {
    return { ok: false, reason: 'missing' }
  }
  return { ok: false, reason: 'ambiguous' }
}

export function formatPhase4OrderError(err: unknown, locale: AdminLocale = 'zh-CN'): string {
  const isEn = locale === 'en'
  if (err instanceof NativeRefundStorageError) {
    return isEn
      ? 'Browser sessionStorage is unavailable or full; cannot save duplicate-refund protection. Refund submission blocked.'
      : '浏览器本地会话存储不可用或空间已满，无法保存防重复退款记录，已阻止本次退款提交。'
  }
  if (err instanceof NativeOrderPartialFulfillError) {
    if (err.reason === 'create_uncertain') {
      return isEn
        ? 'Fulfillment creation outcome is uncertain (network drop or server error). Writes are locked while reloading order details to verify whether the package was created.'
        : '发货单创建结果未确认（网络中断或服务异常），已锁定写入并正在重新加载订单详情以核实是否已建单。'
    }
    if (err.reason === 'shipment_uncertain') {
      return isEn
        ? 'Shipment confirmation outcome is uncertain (conflict, network drop, or server error). Writes are locked while reloading order details to verify package status.'
        : '发货确认结果未确认（状态冲突、网络中断或服务异常），已锁定写入并正在重新加载订单详情以核实包裹状态。'
    }
    if (err.reason === 'already_shipped_fulfillment') {
      return isEn
        ? 'The newly created fulfillment was already marked shipped by another operation. Writes are locked; reload to verify tracking records.'
        : '本次新建的发货单已被其他操作标记发货，已停止写入运单并锁定操作，请重新加载核对。'
    }
    if (err.reason === 'canceled_fulfillment') {
      return isEn
        ? 'The newly created fulfillment was canceled before attaching tracking. Writes are locked; reload to inspect packages.'
        : '本次新建的发货单已被作废，已停止写入运单并锁定操作，请重新加载核对。'
    }
    if (err.reason === 'ambiguous_fulfillment') {
      return isEn
        ? 'Fulfillment created, but target package identity could not be uniquely verified. Writes are locked; reload to select the exact package.'
        : '发货单已创建，但无法凭唯一标识确认本次包裹归属（防止错绑他人包裹）。已锁定写入，请重新加载后手动选择目标包裹。'
    }
    if (err.reason === 'refetch_failed' || err.reason === 'missing_fulfillment') {
      return isEn
        ? 'Fulfillment was created, but follow-up order lookup failed. Reload order details before retrying to avoid duplicate packages.'
        : '发货单已创建，但补查订单详情失败。已锁定全部写入以防重复建单，请重新加载后核对包裹。'
    }
  }
  if (err instanceof AdminApiError) {
    if (err.status === 503 || err.code === 'UPSTREAM_UNAVAILABLE' || err.code === 'ORDER_SOURCE_UNAVAILABLE') {
      return isEn
        ? 'Backend service is temporarily unavailable (503). Please retry.'
        : '后端服务暂不可用（503），请稍后重试。'
    }
    if (
      err.status === 403 ||
      err.code === 'FORBIDDEN' ||
      err.code === 'PROXY_PREFIX_FORBIDDEN' ||
      err.code === 'ORDER_ACCESS_DENIED'
    ) {
      return isEn
        ? 'You do not have permission for this order action (Super Admin required).'
        : '当前账号无权执行该订单操作（仅限超级管理员）。'
    }
    if (err.status === 401 || err.code === 'UNAUTHORIZED') {
      return isEn ? 'Session expired. Please sign in again.' : '登录会话已过期，请重新登录。'
    }
    if (err.code === 'ORDER_ACTION_CONFLICT') {
      return isEn
        ? 'Order state conflict (409). Reload order details before retrying.'
        : '订单状态或库存/金额校验冲突（409），请刷新详情后核对。'
    }
    if (err.status === 404 || err.code === 'ORDER_NOT_FOUND' || err.code === 'NOT_FOUND') {
      return isEn ? 'Order record not found.' : '未找到对应订单记录。'
    }
    if (err.code === 'INVALID_ORDER_QUERY') {
      return isEn
        ? 'Invalid order query parameters. Please check your filters.'
        : '订单查询参数无效，请检查筛选条件。'
    }
    if (err.status >= 500) {
      return isEn
        ? 'Order service encountered a temporary error. Please try again shortly.'
        : '订单服务暂时异常，请稍后重试。'
    }
    return isEn
      ? 'Order request could not be completed. Please refresh and try again.'
      : '订单请求失败，请刷新后重试。'
  }
  return isEn ? 'Network request failed.' : '网络请求失败，请检查服务连接。'
}

async function phase4RequestWithStatus<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
    body?: Record<string, unknown>
    headers?: Record<string, string>
    signal?: AbortSignal
  } = {}
): Promise<{ status: number; data: T; headers: Headers }> {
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
    throw new AdminApiError(res.status, rawMsg, code, undefined, parsed)
  }
  return { status: res.status, data: parsed as T, headers: res.headers }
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
  const { data } = await phase4RequestWithStatus<T>(url, options)
  return data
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

  async listFulfillmentLocations(signal?: AbortSignal): Promise<{
    locations: StockLocationSummary[]
    defaultLocationId: string | null
    error: unknown
  }> {
    const [locRes, storeRes] = await Promise.allSettled([
      phase4Request<{ stock_locations?: Array<{ id?: string; name?: string | null }> }>(
        '/api/admin/stock-locations?limit=50',
        { signal }
      ),
      phase4Request<{ stores?: Array<{ id?: string; default_location_id?: string | null }> }>(
        '/api/admin/stores?limit=10',
        { signal }
      ),
    ])

    const locations: StockLocationSummary[] = []
    const seen = new Set<string>()
    if (locRes.status === 'fulfilled' && Array.isArray(locRes.value.stock_locations)) {
      for (const raw of locRes.value.stock_locations) {
        const id = typeof raw?.id === 'string' ? raw.id.trim() : ''
        if (!id || seen.has(id)) continue
        seen.add(id)
        const name = typeof raw?.name === 'string' && raw.name.trim() ? raw.name.trim() : id
        locations.push({ id, name })
      }
    }

    let defaultLocationId: string | null = null
    if (storeRes.status === 'fulfilled' && Array.isArray(storeRes.value.stores)) {
      for (const st of storeRes.value.stores) {
        if (typeof st?.default_location_id === 'string' && st.default_location_id.trim()) {
          defaultLocationId = st.default_location_id.trim()
          if (!seen.has(defaultLocationId)) {
            seen.add(defaultLocationId)
            locations.unshift({ id: defaultLocationId, name: defaultLocationId })
          }
          break
        }
      }
    }

    const error =
      locations.length === 0
        ? locRes.status === 'rejected'
          ? locRes.reason
          : storeRes.status === 'rejected'
            ? storeRes.reason
            : null
        : null

    return { locations, defaultLocationId, error }
  },

  async createOrderFulfillment(
    orderId: string,
    body: {
      items: Array<{ id: string; quantity: number }>
      location_id: string
      no_notification?: boolean
      metadata?: Record<string, unknown>
      force_ship_with_unpaid_shipping_bill?: boolean
      force_ship_reason?: string
    },
    signal?: AbortSignal
  ): Promise<NativeMedusaOrderDetail> {
    if (!body.location_id || !body.location_id.trim()) {
      throw new AdminApiError(400, 'location_id is required', 'LOCATION_REQUIRED')
    }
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
      force_ship_with_unpaid_shipping_bill?: boolean
      force_ship_reason?: string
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
   * - If `existingFulfillment` is present (already packed, unshipped), directly attaches tracking labels
   *   and marks shipped WITHOUT sending fake `metadata.carrier` (Medusa shipment workflow ignores it).
   * - Otherwise requires a valid `locationId` (enforced by `native-order-boundary.ts:151`) and explicit
   *   `selectedItems` (supporting partial fulfillment), creates the fulfillment with `location_id` and
   *   `metadata: { carrier }`, resolves the new fulfillment ID, and then creates the shipment.
   */
  async fulfillAndShipNativeOrder(params: {
    order: NativeMedusaOrderDetail
    existingFulfillment?: NativeOrderFulfillment | null
    selectedItems?: Array<{ id: string; quantity: number }>
    explicitShipmentItems?: Array<{ id: string; quantity: number }>
    explicitLabels?: Array<{ tracking_number: string; tracking_url: string; label_url: string }>
    carrier?: string
    trackingNumber: string
    trackingUrl?: string
    locationId?: string | null
    noNotification?: boolean
    forceFulfillWithUnpaidShippingBill?: boolean
    forceFulfillReason?: string
    forceShipWithUnpaidShippingBill?: boolean
    forceShipReason?: string
    signal?: AbortSignal
  }): Promise<{
    order: NativeMedusaOrderDetail
    fulfillmentId: string
    createdNewFulfillment: boolean
  }> {
    const {
      order,
      existingFulfillment,
      selectedItems,
      explicitShipmentItems,
      explicitLabels,
      carrier = '',
      trackingNumber,
      trackingUrl = '',
      locationId,
      noNotification,
      forceFulfillWithUnpaidShippingBill,
      forceFulfillReason,
      forceShipWithUnpaidShippingBill,
      forceShipReason,
      signal,
    } = params

    // P1-2: Separate step-1 (fulfillment) and step-2 (shipment) override fields so step-1 override
    // is NEVER blindly forwarded onto step-2 unless step-2 itself triggered a 409 warning!
    const fulfillOverrideFields =
      forceFulfillWithUnpaidShippingBill && forceFulfillReason?.trim()
        ? {
            force_ship_with_unpaid_shipping_bill: true as const,
            force_ship_reason: forceFulfillReason.trim(),
          }
        : {}
    const shipOverrideFields =
      forceShipWithUnpaidShippingBill && forceShipReason?.trim()
        ? {
            force_ship_with_unpaid_shipping_bill: true as const,
            force_ship_reason: forceShipReason.trim(),
          }
        : {}

    const labels =
      explicitLabels && explicitLabels.length > 0
        ? explicitLabels.map(l => ({ ...l }))
        : [
            {
              tracking_number: trackingNumber.trim(),
              tracking_url: trackingUrl.trim(),
              label_url: '',
            },
          ]

    if (existingFulfillment) {
      // R3 P1-3: Require complete, valid fulfillment.items on EVERY existing-fulfillment shipment (normal AND override).
      // NEVER fall back to whole-order quantities when items are missing or contain null line_item_id / invalid qty!
      const exactCheck = validateExactFulfillmentItems(existingFulfillment)
      if (!exactCheck.ok) {
        throw new AdminApiError(
          422,
          'Fulfillment package item details are missing or incomplete; please reload and verify the package before shipping.',
          'INCOMPLETE_FULFILLMENT_ITEMS'
        )
      }
      if (
        explicitShipmentItems &&
        explicitShipmentItems.length > 0 &&
        !areShipmentItemSnapshotsEqual(exactCheck.items, explicitShipmentItems)
      ) {
        throw new AdminApiError(
          409,
          'Fulfillment package item details changed since the original shipment request; please reload and verify.',
          'FULFILLMENT_ITEMS_DIVERGED'
        )
      }
      const shipmentItems =
        explicitShipmentItems && explicitShipmentItems.length > 0
          ? explicitShipmentItems.map(i => ({ id: i.id, quantity: Math.trunc(i.quantity) }))
          : exactCheck.items
      const shipmentSnapshot: NativeShipmentRequestSnapshot = {
        fulfillmentId: existingFulfillment.id,
        items: shipmentItems.map(i => ({ id: i.id, quantity: Math.trunc(i.quantity) })),
        labels: labels.map(l => ({ ...l })),
        noNotification,
      }
      try {
        const updated = await phase4OrdersApi.createOrderShipment(
          order.id,
          existingFulfillment.id,
          {
            items: shipmentItems,
            labels,
            ...(noNotification !== undefined ? { no_notification: noNotification } : {}),
            ...shipOverrideFields,
          },
          signal
        )
        return {
          order: updated,
          fulfillmentId: existingFulfillment.id,
          createdNewFulfillment: false,
        }
      } catch (err) {
        const warning = extractUnpaidShippingBillWarning(err)
        if (warning) {
          throw new NativeOrderPartialFulfillError(
            409,
            warning.message,
            'UNPAID_SHIPPING_BILL_WARNING',
            existingFulfillment.id,
            null,
            {
              requiresHardWriteLock: false,
              reason: 'shipment_unpaid_bill_warning',
              unpaidShippingBillWarning: warning,
              shipmentRequestSnapshot: shipmentSnapshot,
              createdNewFulfillment: false,
              data: err instanceof AdminApiError ? err.data : undefined,
            }
          )
        }
        if (isUncertainFulfillmentMutationError(err)) {
          const status = err instanceof AdminApiError ? err.status : 503
          const code = err instanceof AdminApiError ? err.code : 'SHIPMENT_OUTCOME_UNCERTAIN'
          const msg = err instanceof Error ? err.message : 'Shipment request outcome is uncertain'
          throw new NativeOrderPartialFulfillError(
            status,
            msg,
            code,
            existingFulfillment.id,
            null,
            { requiresHardWriteLock: false, reason: 'shipment_uncertain', createdNewFulfillment: false }
          )
        }
        throw err
      }
    }

    const cleanLocationId = (locationId || '').trim()
    if (!cleanLocationId) {
      throw new AdminApiError(
        400,
        'Stock location (location_id) is required to create a fulfillment',
        'LOCATION_REQUIRED'
      )
    }

    const fulfillItems =
      selectedItems && selectedItems.length > 0
        ? selectedItems
        : computeUnfulfilledItems(order).map(i => ({ id: i.id, quantity: i.quantity }))

    if (fulfillItems.length === 0) {
      throw new AdminApiError(400, 'No unfulfilled items available to ship', 'NO_UNFULFILLED_ITEMS')
    }

    const pendingIntent = getOrCreatePendingFulfillmentIntent({
      orderId: order.id,
      locationId: cleanLocationId,
      items: fulfillItems,
      carrier,
    })
    const clientRef = pendingIntent.clientRef
    const metadata: Record<string, unknown> = {
      ...(carrier.trim() ? { carrier: carrier.trim() } : {}),
      client_fulfillment_ref: clientRef,
    }
    const beforeIds = new Set((order.fulfillments || []).map(f => f.id))

    let afterFulfill: NativeMedusaOrderDetail
    try {
      afterFulfill = await phase4OrdersApi.createOrderFulfillment(
        order.id,
        {
          items: fulfillItems,
          location_id: cleanLocationId,
          ...(noNotification !== undefined ? { no_notification: noNotification } : {}),
          metadata,
          ...fulfillOverrideFields,
        },
        signal
      )
    } catch (err) {
      if (extractUnpaidShippingBillWarning(err)) {
        // P1-1: Preserve pendingIntent so step-1 override retry reuses the EXACT client_fulfillment_ref!
        throw err
      }
      if (isUncertainFulfillmentMutationError(err)) {
        // R4 P1-2: Keep clientRef & force lock + dual-GET reload to verify whether server created the fulfillment!
        const status = err instanceof AdminApiError ? err.status : 503
        const code = err instanceof AdminApiError ? err.code : 'FULFILLMENT_CREATE_UNCERTAIN'
        const msg =
          err instanceof Error ? err.message : 'Fulfillment creation outcome is uncertain'
        throw new NativeOrderPartialFulfillError(status, msg, code, null, null, {
          requiresHardWriteLock: false,
          reason: 'create_uncertain',
        })
      }
      clearPendingFulfillmentIntent(pendingIntent.signature)
      throw err
    }

    // R3 P1-2: Strictly resolve the created fulfillment across ALL fulfillments (including shipped!)
    // using exact unique `client_fulfillment_ref`. NEVER guess unlabeled packages!
    const throwResolutionFailure = (
      failureReason: 'missing' | 'ambiguous' | 'already_shipped' | 'canceled',
      snapshot: NativeMedusaOrderDetail | null
    ): never => {
      if (failureReason === 'already_shipped' || failureReason === 'canceled') {
        clearPendingFulfillmentIntent(pendingIntent.signature)
      }
      if (failureReason === 'already_shipped') {
        throw new NativeOrderPartialFulfillError(
          409,
          'Created fulfillment was already shipped by another operation; reload to verify.',
          'FULFILLMENT_ALREADY_SHIPPED',
          null,
          snapshot,
          { requiresHardWriteLock: true, reason: 'already_shipped_fulfillment' }
        )
      }
      if (failureReason === 'canceled') {
        throw new NativeOrderPartialFulfillError(
          409,
          'Created fulfillment was canceled before attaching tracking; reload to inspect.',
          'FULFILLMENT_CANCELED',
          null,
          snapshot,
          { requiresHardWriteLock: true, reason: 'canceled_fulfillment' }
        )
      }
      if (failureReason === 'ambiguous') {
        throw new NativeOrderPartialFulfillError(
          409,
          'Could not uniquely verify created fulfillment identity; reload to select the exact package.',
          'AMBIGUOUS_FULFILLMENT_ID',
          null,
          snapshot,
          { requiresHardWriteLock: true, reason: 'ambiguous_fulfillment' }
        )
      }
      throw new NativeOrderPartialFulfillError(
        502,
        'Fulfillment was created but could not be uniquely identified; reload to inspect packages.',
        'FULFILLMENT_ID_MISSING',
        null,
        snapshot,
        { requiresHardWriteLock: true, reason: 'missing_fulfillment' }
      )
    }

    let resolved = resolveCreatedFulfillmentStrict(afterFulfill, beforeIds, clientRef)

    if (!resolved.ok && resolved.reason !== 'missing') {
      throwResolutionFailure(resolved.reason, afterFulfill)
    }

    if (!resolved.ok && resolved.reason === 'missing') {
      try {
        afterFulfill = await phase4OrdersApi.getNativeOrderDetail(order.id, signal)
      } catch (refetchErr) {
        const status = refetchErr instanceof AdminApiError ? refetchErr.status : 503
        const code = refetchErr instanceof AdminApiError ? refetchErr.code : 'UPSTREAM_UNAVAILABLE'
        const msg =
          refetchErr instanceof Error
            ? refetchErr.message
            : 'Follow-up order refresh failed after fulfillment creation'
        throw new NativeOrderPartialFulfillError(status, msg, code, null, null, {
          requiresHardWriteLock: true,
          reason: 'refetch_failed',
        })
      }

      resolved = resolveCreatedFulfillmentStrict(afterFulfill, beforeIds, clientRef)
      if (!resolved.ok) {
        throwResolutionFailure(resolved.reason, afterFulfill)
      }
    }

    if (!resolved.ok) {
      throw throwResolutionFailure(resolved.reason, afterFulfill)
    }

    clearPendingFulfillmentIntent(pendingIntent.signature)
    const createdFulfillment = resolved.fulfillment
    let shipmentItems: Array<{ id: string; quantity: number }>
    if (Array.isArray(createdFulfillment.items) && createdFulfillment.items.length > 0) {
      const createdCheck = validateExactFulfillmentItems(createdFulfillment)
      if (!createdCheck.ok) {
        throw new NativeOrderPartialFulfillError(
          502,
          'Created fulfillment contains incomplete item details; reload to inspect before shipping.',
          'INCOMPLETE_FULFILLMENT_ITEMS',
          createdFulfillment.id,
          afterFulfill,
          { requiresHardWriteLock: true, reason: 'missing_fulfillment', createdNewFulfillment: true }
        )
      }
      shipmentItems = createdCheck.items
    } else {
      shipmentItems = fulfillItems
    }
    const shipmentSnapshot: NativeShipmentRequestSnapshot = {
      fulfillmentId: createdFulfillment.id,
      items: shipmentItems.map(i => ({ id: i.id, quantity: Math.trunc(i.quantity) })),
      labels: labels.map(l => ({ ...l })),
      noNotification,
    }
    try {
      const shipped = await phase4OrdersApi.createOrderShipment(
        order.id,
        createdFulfillment.id,
        {
          items: shipmentItems,
          labels,
          ...(noNotification !== undefined ? { no_notification: noNotification } : {}),
          ...shipOverrideFields,
        },
        signal
      )
      return {
        order: shipped,
        fulfillmentId: createdFulfillment.id,
        createdNewFulfillment: true,
      }
    } catch (err) {
      const warning = extractUnpaidShippingBillWarning(err)
      if (warning) {
        // P1-2: Preserve created fulfillment ID, exact step-2 shipment request snapshot, AND unpaid_shipping_bills!
        throw new NativeOrderPartialFulfillError(
          409,
          warning.message,
          'UNPAID_SHIPPING_BILL_WARNING',
          createdFulfillment.id,
          afterFulfill,
          {
            requiresHardWriteLock: false,
            reason: 'shipment_unpaid_bill_warning',
            unpaidShippingBillWarning: warning,
            shipmentRequestSnapshot: shipmentSnapshot,
            createdNewFulfillment: true,
            data: err instanceof AdminApiError ? err.data : undefined,
          }
        )
      }
      const status = err instanceof AdminApiError ? err.status : 500
      const code = err instanceof AdminApiError ? err.code : undefined
      const msg = err instanceof Error ? err.message : 'Shipment creation failed'
      throw new NativeOrderPartialFulfillError(
        status,
        msg,
        code,
        createdFulfillment.id,
        afterFulfill,
        {
          requiresHardWriteLock: false,
          reason: isUncertainFulfillmentMutationError(err) ? 'shipment_uncertain' : 'shipment_failed',
        }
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
   * `amount` (MAJOR units, positive number), optional `note` (<= 256 chars, no control chars),
   * optional `refund_reason_id`, and `idempotency_key`.
   * Recognizes HTTP 202 Accepted (`native-order-boundary.ts:197`) as `status: 'pending'`
   * rather than misreporting as completed!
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
  ): Promise<NativeRefundResponse> {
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

    const { status, data, headers } = await phase4RequestWithStatus<{
      payment?: NativeOrderPayment
    }>(`/api/admin/payments/${encodeURIComponent(paymentId)}/refund`, {
      method: 'POST',
      body: strictPayload,
      headers: {
        'Idempotency-Key': body.idempotency_key,
      },
      signal,
    })
    if (!data?.payment || data.payment.id !== paymentId) {
      throw new AdminApiError(502, 'Payment refund response mismatch', 'INVALID_REFUND_RESPONSE')
    }
    const isPending = status === 202
    const echoedKey = headers.get('idempotency-key')?.trim() || body.idempotency_key
    return {
      payment: data.payment,
      status: isPending ? 'pending' : 'completed',
      httpStatus: isPending ? 202 : 200,
      idempotencyKey: echoedKey,
    }
  },
}

import { MAX_ORDER_CENTS } from '../../shared/contracts/money'
import { getIntlLocale, translateAdmin } from './admin-i18n'

export const ORDER_FILTER_VALUES = {
  order_kind: ['standard', 'custom', 'invoice'],
  source: ['storefront', 'admin_workbench', 'crm_inbox', 'customization', 'manual_invoice'],
  order_status: ['active', 'cancelled', 'completed', 'review'],
  payment_status: ['unpaid', 'partial', 'settled', 'overpaid', 'review'],
  refund_status: ['none', 'pending', 'partial', 'full', 'review'],
  fulfillment_status: [
    'unfulfilled',
    'partially_fulfilled',
    'fulfilled',
    'partially_shipped',
    'shipped',
    'partially_delivered',
    'delivered',
    'design',
    'production',
    'ready_to_ship',
    'manual',
    'review',
  ],
  risk_status: ['clear', 'review'],
} as const

export type OrderKind = (typeof ORDER_FILTER_VALUES.order_kind)[number]
export type OrderSource = (typeof ORDER_FILTER_VALUES.source)[number]
export type OrderStatus = (typeof ORDER_FILTER_VALUES.order_status)[number]
export type PaymentStatus = (typeof ORDER_FILTER_VALUES.payment_status)[number]
export type RefundStatus = (typeof ORDER_FILTER_VALUES.refund_status)[number]
export type FulfillmentStatus = (typeof ORDER_FILTER_VALUES.fulfillment_status)[number]
export type RiskStatus = (typeof ORDER_FILTER_VALUES.risk_status)[number]

export type SemanticBadgeColor = 'green' | 'orange' | 'red' | 'blue' | 'purple' | 'grey'

export interface OrderAmounts {
  total_minor: number
  captured_minor: number
  refunded_minor: number
  net_minor: number
  due_minor: number
  overpaid_minor: number
}

export type OrderAction =
  | 'propose_quote'
  | 'confirm_quote'
  | 'void_quote'
  | 'pay'
  | 'record_payment'
  | 'refund'
  | 'review_artifact'
  | 'cancel'
  | 'set_address'
  | 'verify_address'
  | 'fulfill'
  | 'ship'
  | 'complete'

export type StaffOrderAction = Exclude<OrderAction, 'pay'>

export type OrderBlock =
  | 'FORBIDDEN'
  | 'REVIEW_REQUIRED'
  | 'CLOSED'
  | 'NO_BALANCE'
  | 'NO_PENDING_REVIEW'
  | 'REFUND_LIMIT'
  | 'FINAL_PAYMENT_REQUIRED'
  | 'FULFILLMENT_REQUIRED'
  | 'ADDRESS_UNVERIFIED'
  | 'NATIVE_WORKFLOW'

export interface OrderActions {
  allowed_actions: OrderAction[]
  blocked_actions: Partial<Record<OrderAction, OrderBlock>>
}

export interface OrderAlias {
  source: 'medusa' | 'custom_id' | 'custom_number' | 'invoice' | 'cd_no'
  value: string
}

export interface OrderSummary extends OrderActions {
  order_id: string
  order_no: string
  order_kind: OrderKind
  source: OrderSource
  order_status: OrderStatus
  payment_status: PaymentStatus
  refund_status: RefundStatus
  fulfillment_status: FulfillmentStatus
  risk_status: RiskStatus
  currency_code: string
  minor_digits: number | null
  amounts: OrderAmounts | null
  custom_stage: 0 | 1 | 2 | 3 | 4 | null
  version: string
  created_at: string
  updated_at: string
}

export interface OrderCustomArtifactSummary {
  id: string
  stage: 1 | 2 | 3 | 4
  kind: string
  review_status: 'pending_review' | 'approved' | 'revision_requested'
}

export interface OrderCustomDetail {
  custom_order_id: string
  version: number
  quote_revision: number
  pending_quote?: {
    revision: number
    product_minor: number
    shipping_minor: number
  }
  product_minor: number
  shipping_minor: number
  stages: Array<{
    stage: 1 | 2 | 3 | 4
    threshold_minor: number
    previous_approved: boolean
  }>
  artifacts: OrderCustomArtifactSummary[]
}

export interface OrderFinanceAllocation {
  basis: 'payment' | 'custom_tranche'
  capture_refundable_minor: null
  allocation_id: string
  captured_minor: number
  refunded_minor: number
  reserved_minor: number
  refundable_minor: number
}

export interface OrderFinance {
  approved_difference_minor?: number
  reserved_minor: number
  refundable_minor: number
  allocations: OrderFinanceAllocation[]
}

export interface StaffOrderDetail extends OrderSummary {
  custom: OrderCustomDetail | null
  aliases: OrderAlias[]
  review_reasons: string[]
  finance?: OrderFinance
}

export interface OrderTotalBucket extends OrderAmounts {
  currency_code: string
  minor_digits: number
  count: number
}

export interface OrderPage {
  orders: OrderSummary[]
  count: number
  limit: number
  offset: number
  totals: OrderTotalBucket[]
  unpriced_count: number
}

export interface OrderListQueryParams {
  order_kind?: OrderKind | ''
  source?: OrderSource | ''
  order_status?: OrderStatus | ''
  payment_status?: PaymentStatus | ''
  refund_status?: RefundStatus | ''
  fulfillment_status?: FulfillmentStatus | ''
  risk_status?: RiskStatus | ''
  currency_code?: string
  q?: string
  limit?: number
  offset?: number
}

export interface DeliveryAddress {
  first_name: string
  last_name: string
  address_1: string
  address_2?: string
  city: string
  province?: string
  country_code: string
  postal_code: string
  phone: string
}

export type OrderCommandBody =
  | { action: 'propose_quote'; product_minor: number; shipping_minor: number; reason: string }
  | { action: 'confirm_quote'; revision: number; evidence: string }
  | { action: 'void_quote'; revision: number; reason: string }
  | {
      action: 'record_payment'
      amount_minor: number
      currency_code: string
      reference: string
      reason: string
    }
  | {
      action: 'refund'
      allocation_id: string
      amount_minor: number
      currency_code: string
      reason: string
      offline_reference?: string
    }
  | {
      action: 'review_artifact'
      artifact_id: string
      decision: 'approved' | 'revision_requested'
      evidence: string
    }
  | { action: 'cancel'; reason: string }
  | { action: 'set_address'; address: DeliveryAddress }
  | { action: 'verify_address' }
  | {
      action: 'fulfill'
      package_id: string
      location_id: string
      items: Array<{ id: string; quantity: number }>
    }
  | {
      action: 'ship'
      carrier: string
      tracking_number: string
      fulfillment_id?: string
    }
  | { action: 'complete'; fulfillment_id?: string }

export type OrderCommandPayload = OrderCommandBody & {
  version: string
  idempotency_key: string
}

export type OrderCommandInput = OrderCommandBody & {
  version: string
  idempotency_key?: string
}

export interface OrderCommandReceipt {
  action_id: string
  order_id: string
  action: OrderAction
  status: 'applied' | 'pending'
  resource_id?: string
  previous_version: string
  checkout?: unknown
}

export interface OrderActionExecutionResult {
  receipt: OrderCommandReceipt
  httpStatus: number
  idempotencyKey: string
}

export type OrderEventEnvironment = 'test' | 'production'
export type OrderEventTarget = 'webhook' | 'amqp'

export interface OrderEventReplayRequest {
  environment: OrderEventEnvironment
  event_id: string
  target: OrderEventTarget
  from: string
  to: string
  reason: string
}

export interface OrderEventReplayReceipt {
  replay_id: string
  event_id: string
  target: OrderEventTarget
}

export type ValidationResult<T> =
  | { ok: true; payload: T }
  | { ok: false; error: string }

export const MAX_REPLAY_WINDOW_MS = 86_400_000 // 24 hours exact backend ceiling
export const MAX_ORDER_OFFSET = 2_147_483_647
export { MAX_ORDER_CENTS }

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const VERSION_HEX_RE = /^[a-f0-9]{64}$/
const IDEMPOTENCY_KEY_RE = /^[a-zA-Z0-9_.:-]{1,128}$/
const ORDER_ID_INVALID_RE = /[\s\x00-\x1f\x7f/\\]/

export class OrderCenterApiError extends Error {
  readonly status: number
  readonly code: string
  readonly isVersionConflict: boolean
  readonly isActionPending: boolean
  readonly isActionConflict: boolean

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'OrderCenterApiError'
    this.status = status
    this.code = code
    this.isVersionConflict = status === 409 && code === 'ORDER_VERSION_CONFLICT'
    this.isActionPending = status === 409 && code === 'ORDER_ACTION_PENDING'
    this.isActionConflict = status === 409 && code === 'ORDER_ACTION_CONFLICT'
  }
}

export function isVersionConflictError(err: unknown): err is OrderCenterApiError {
  return err instanceof OrderCenterApiError && err.isVersionConflict
}

export function isOrderAccessError(err: unknown): boolean {
  return err instanceof OrderCenterApiError && [401, 403, 404].includes(err.status)
}

export function mapOrderCenterErrorMessage(
  err: unknown,
  fallback?: string,
  locale?: string | null
): string {
  const effectiveFallback = fallback ?? translateAdmin('d4u.orderCenter.errors.default', undefined, locale)
  if (err instanceof OrderCenterApiError) {
    if (err.status === 401) return translateAdmin('d4u.orderCenter.errors.http401', undefined, locale)
    if (err.status === 403) return translateAdmin('d4u.orderCenter.errors.http403', undefined, locale)
    if (err.status === 404) return translateAdmin('d4u.orderCenter.errors.http404', undefined, locale)
    switch (err.code) {
      case 'ORDER_VERSION_CONFLICT':
        return translateAdmin('d4u.orderCenter.errors.versionConflict', undefined, locale)
      case 'ORDER_ACTION_PENDING':
        return translateAdmin('d4u.orderCenter.errors.actionPending', undefined, locale)
      case 'ORDER_ACTION_CONFLICT':
        return translateAdmin('d4u.orderCenter.errors.actionConflict', undefined, locale)
      case 'INVALID_ORDER_QUERY':
        return translateAdmin('d4u.orderCenter.errors.invalidQuery', undefined, locale)
      case 'INVALID_ORDER_ACTION':
        return translateAdmin('d4u.orderCenter.errors.invalidAction', undefined, locale)
      case 'ORDER_SOURCE_UNAVAILABLE':
        return translateAdmin('d4u.orderCenter.errors.sourceUnavailable', undefined, locale)
      default:
        return err.message || effectiveFallback
    }
  }
  if (err instanceof Error && err.message) return err.message
  return effectiveFallback
}

export function generateOrderCenterIdempotencyKey(): string {
  const webCrypto = globalThis.crypto
  if (webCrypto && typeof webCrypto.randomUUID === 'function') {
    return webCrypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    webCrypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function orderSearchError(q: string, locale?: string | null): string | null {
  if (q.length > 128) return translateAdmin('d4u.orderCenter.errors.searchTooLong', undefined, locale)
  if (CONTROL_CHAR_RE.test(q)) return translateAdmin('d4u.orderCenter.errors.searchControlChars', undefined, locale)
  return null
}

export function buildOrderCenterListQuery(params: OrderListQueryParams = {}, locale?: string | null): string {
  const qs = new URLSearchParams()
  const filterKeys: Array<keyof typeof ORDER_FILTER_VALUES> = [
    'order_kind',
    'source',
    'order_status',
    'payment_status',
    'refund_status',
    'fulfillment_status',
    'risk_status',
  ]
  for (const key of filterKeys) {
    const raw = params[key]
    if (typeof raw === 'string' && raw.trim()) {
      const value = raw.trim()
      if ((ORDER_FILTER_VALUES[key] as readonly string[]).includes(value)) {
        qs.set(key, value)
      }
    }
  }
  if (typeof params.q === 'string') {
    const error = orderSearchError(params.q, locale)
    if (error) throw new OrderCenterApiError(400, 'INVALID_ORDER_QUERY', error)
    if (params.q.trim()) qs.set('q', params.q.trim())
  }
  if (typeof params.currency_code === 'string' && /^[a-z]{3}$/i.test(params.currency_code.trim())) {
    qs.set('currency_code', params.currency_code.trim().toLowerCase())
  }
  if (typeof params.limit === 'number' && Number.isSafeInteger(params.limit) && params.limit >= 1) {
    qs.set('limit', String(Math.min(100, params.limit)))
  }
  if (params.offset !== undefined) {
    if (!Number.isSafeInteger(params.offset) || params.offset < 0 || params.offset > MAX_ORDER_OFFSET) {
      throw new OrderCenterApiError(
        400,
        'INVALID_ORDER_QUERY',
        translateAdmin('d4u.orderCenter.errors.invalidOffset', undefined, locale)
      )
    }
    qs.set('offset', String(params.offset))
  }
  return qs.toString()
}

export function validateOrderIdParam(orderId: string, locale?: string | null): string {
  if (typeof orderId !== 'string' || !orderId || orderId.length > 128 || ORDER_ID_INVALID_RE.test(orderId)) {
    throw new OrderCenterApiError(
      400,
      'INVALID_ORDER_QUERY',
      translateAdmin('d4u.orderCenter.errors.invalidOrderId', undefined, locale)
    )
  }
  return orderId
}

/**
 * Formats an exact integer minor-unit amount without IEEE-754 floating-point drift.
 * Never treats null/undefined/invalid values as 0 — returns the unpriced fallback label instead.
 */
export function formatMinorAmount(
  minor: number | null | undefined,
  currencyCode: string,
  minorDigits: number | null | undefined,
  fallback?: string,
  locale?: string | null
): string {
  const effectiveFallback = fallback ?? translateAdmin('d4u.orderCenter.unpriced', undefined, locale)
  if (
    minor === null ||
    minor === undefined ||
    !Number.isSafeInteger(minor) ||
    minorDigits === null ||
    minorDigits === undefined ||
    !Number.isSafeInteger(minorDigits) ||
    minorDigits < 0 ||
    minorDigits > 6
  ) {
    return effectiveFallback
  }
  const code = (currencyCode || 'USD').trim().toUpperCase()
  const negative = minor < 0
  const abs = Math.abs(minor)
  if (minorDigits === 0) {
    const grouped = abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    return `${negative ? '-' : ''}${code} ${grouped}`
  }
  const scale = 10 ** minorDigits
  const major = Math.floor(abs / scale)
  const frac = (abs % scale).toString().padStart(minorDigits, '0')
  const groupedMajor = major.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}${code} ${groupedMajor}.${frac}`
}

export function formatMinorInputDefault(minor: number, minorDigits: number): string {
  if (!Number.isSafeInteger(minor) || minor < 0 || !Number.isSafeInteger(minorDigits) || minorDigits < 0 || minorDigits > 6) {
    return ''
  }
  if (minorDigits === 0) return String(minor)
  const scale = 10 ** minorDigits
  const major = Math.floor(minor / scale)
  const frac = (minor % scale).toString().padStart(minorDigits, '0')
  return `${major}.${frac}`
}

const CURRENCY_SYMBOLS: Record<string, string> = { '$': 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY' }

function currencyPrefix(value: string) {
  const text = value.match(/^(?:[a-z]{3}|[$€£¥])/i)?.[0]
  return text ? { text, code: CURRENCY_SYMBOLS[text] ?? text.toUpperCase() } : null
}

/** Parse exact minor units without floating-point multiplication or currency conversion. */
export function parseMajorToMinor(
  raw: string,
  minorDigits: number,
  currencyCode: string,
  options?: { allowZero?: boolean; maxMinor?: number }
): number | null {
  if (!Number.isSafeInteger(minorDigits) || minorDigits < 0 || minorDigits > 6) return null
  if (typeof raw !== 'string' || !/^[a-z]{3}$/i.test(currencyCode)) return null
  const value = raw.trim()
  const prefix = currencyPrefix(value)
  if (prefix && prefix.code !== currencyCode.toUpperCase()) return null
  const cleaned = prefix ? value.slice(prefix.text.length).trim() : value
  if (!cleaned || cleaned.startsWith('-')) return null

  const parts = cleaned.split('.')
  if (parts.length > 2) return null
  const [intPartRaw, fracPartRaw = ''] = parts
  if (minorDigits === 0 && parts.length > 1 && fracPartRaw.length > 0) return null
  if (fracPartRaw.length > minorDigits) return null
  if (fracPartRaw && !/^\d+$/.test(fracPartRaw)) return null

  if (!intPartRaw) return null
  let intDigits: string
  if (intPartRaw.includes(',')) {
    if (!/^[1-9]\d{0,2}(?:,\d{3})+$/.test(intPartRaw)) return null
    intDigits = intPartRaw.replace(/,/g, '')
  } else {
    if (!/^\d+$/.test(intPartRaw)) return null
    intDigits = intPartRaw
  }

  const paddedFrac = minorDigits > 0 ? fracPartRaw.padEnd(minorDigits, '0') : ''
  const combined = BigInt(intDigits + paddedFrac)
  const maxAllowed = BigInt(options?.maxMinor ?? Number.MAX_SAFE_INTEGER)
  if (combined > maxAllowed) return null
  const numeric = Number(combined)
  if (!Number.isSafeInteger(numeric)) return null
  if (numeric === 0 && !options?.allowZero) return null
  return numeric
}

export interface FormattedOrderAmounts {
  priced: boolean
  total: string
  captured: string
  refunded: string
  net: string
  due: string
  overpaid: string
}

/**
 * Formats an OrderAmounts object safely. When `amounts` is null (unpriced order),
 * every field explicitly displays the localized unpriced label and NEVER substitutes 0.
 */
export function formatOrderAmountsSummary(
  amounts: OrderAmounts | null,
  currencyCode: string,
  minorDigits: number | null,
  locale?: string | null
): FormattedOrderAmounts {
  const unpriced = translateAdmin('d4u.orderCenter.unpriced', undefined, locale)
  if (!amounts || minorDigits === null || !Number.isSafeInteger(minorDigits)) {
    return {
      priced: false,
      total: unpriced,
      captured: unpriced,
      refunded: unpriced,
      net: unpriced,
      due: unpriced,
      overpaid: unpriced,
    }
  }
  return {
    priced: true,
    total: formatMinorAmount(amounts.total_minor, currencyCode, minorDigits, unpriced, locale),
    captured: formatMinorAmount(amounts.captured_minor, currencyCode, minorDigits, unpriced, locale),
    refunded: formatMinorAmount(amounts.refunded_minor, currencyCode, minorDigits, unpriced, locale),
    net: formatMinorAmount(amounts.net_minor, currencyCode, minorDigits, unpriced, locale),
    due: formatMinorAmount(amounts.due_minor, currencyCode, minorDigits, unpriced, locale),
    overpaid: formatMinorAmount(amounts.overpaid_minor, currencyCode, minorDigits, unpriced, locale),
  }
}

export function sanitizeSingleLineText(raw: string): string {
  return raw.replace(/[\r\n\t]+/g, ' ').trim()
}

function validateContractString(
  raw: unknown,
  label: string,
  maxLength = 256,
  locale?: string | null
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: translateAdmin('d4u.orderCenter.errors.stringRequiredType', { label }, locale) }
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: false, error: translateAdmin('d4u.orderCenter.errors.stringRequiredEmpty', { label }, locale) }
  }
  if (trimmed.length > maxLength) {
    return {
      ok: false,
      error: translateAdmin('d4u.orderCenter.errors.stringTooLong', { label, max: maxLength }, locale),
    }
  }
  if (CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false, error: translateAdmin('d4u.orderCenter.errors.stringControlChars', { label }, locale) }
  }
  return { ok: true, value: trimmed }
}

export function getEffectiveRefundCapMinor(
  order: Pick<StaffOrderDetail, 'order_kind' | 'finance'>,
  allocationId?: string
): number | null {
  if (!order.finance) return null
  let cap = order.finance.refundable_minor
  if (
    order.order_kind === 'custom' &&
    typeof order.finance.approved_difference_minor === 'number' &&
    Number.isSafeInteger(order.finance.approved_difference_minor)
  ) {
    cap = Math.min(cap, order.finance.approved_difference_minor)
  }
  if (allocationId) {
    const alloc = order.finance.allocations.find(item => item.allocation_id === allocationId)
    if (alloc) {
      cap = Math.min(cap, alloc.refundable_minor)
    }
  }
  return Math.max(0, cap)
}

export type OrderCommandDraft =
  | { action: 'verify_address' }
  | {
      action: 'set_address'
      address: {
        first_name: string
        last_name: string
        address_1: string
        address_2?: string
        city: string
        province?: string
        country_code: string
        postal_code: string
        phone: string
      }
    }
  | { action: 'propose_quote'; product_major: string; shipping_major: string; reason: string }
  | { action: 'confirm_quote'; revision: string | number; evidence: string }
  | { action: 'void_quote'; revision: string | number; reason: string }
  | { action: 'record_payment'; amount_major: string; reference: string; reason: string }
  | {
      action: 'refund'
      allocation_id: string
      amount_major: string
      reason: string
      refund_mode?: 'gateway' | 'offline'
      offline_reference?: string
    }
  | {
      action: 'review_artifact'
      artifact_id: string
      decision: 'approved' | 'revision_requested'
      evidence?: string
    }
  | { action: 'cancel'; reason: string }
  | {
      action: 'fulfill'
      package_id: string
      location_id: string
      items: Array<{ id: string; quantity: string | number }>
    }
  | { action: 'ship'; carrier: string; tracking_number: string; fulfillment_id?: string }
  | { action: 'complete'; fulfillment_id?: string }

export type OrderCommandOrderContext = Pick<
  StaffOrderDetail,
  'version' | 'currency_code' | 'minor_digits' | 'order_kind' | 'amounts' | 'finance' | 'custom'
>

/**
 * Pure validator & payload constructor matching `packages/contracts/src/order-commands.ts`
 * and backend staff constraints before sending `POST /admin/order-center/orders/:id/actions`.
 */
export function buildOrderCommandPayload(
  order: OrderCommandOrderContext,
  draft: OrderCommandDraft,
  locale?: string | null
): ValidationResult<OrderCommandBody & { version: string }> {
  const tr = (key: string, params?: Record<string, string | number | null | undefined>) =>
    translateAdmin(key, params, locale)

  if (!VERSION_HEX_RE.test(order.version)) {
    return { ok: false, error: tr('d4u.orderCenter.errors.invalidSnapshotVersion') }
  }
  const version = order.version
  const currencyCode = order.currency_code.trim().toLowerCase()
  const minorDigits = order.minor_digits
  const amountError = (raw: string, label: string, zeroAllowed = false) => {
    const prefix = currencyPrefix(raw.trim())
    const code = currencyCode.toUpperCase()
    return prefix && prefix.code !== code
      ? tr('d4u.orderCenter.errors.currencyPrefixMismatch', { label, prefix: prefix.text, code })
      : tr('d4u.orderCenter.errors.invalidAmount', {
          label,
          code,
          constraint: zeroAllowed ? tr('d4u.orderCenter.errors.nonNegative') : tr('d4u.orderCenter.errors.greaterThanZero'),
        })
  }

  if ((draft.action === 'record_payment' || draft.action === 'refund') && (!order.amounts || !order.finance)) {
    return { ok: false, error: tr('d4u.orderCenter.errors.missingFinancialSnapshot') }
  }

  switch (draft.action) {
    case 'verify_address':
      return { ok: true, payload: { action: 'verify_address', version } }

    case 'set_address': {
      const a = draft.address
      const requiredFields: Array<['first_name' | 'last_name' | 'address_1' | 'city' | 'postal_code' | 'phone', string]> = [
        ['first_name', tr('d4u.orderCenter.fieldLabels.first_name')],
        ['last_name', tr('d4u.orderCenter.fieldLabels.last_name')],
        ['address_1', tr('d4u.orderCenter.fieldLabels.address_1')],
        ['city', tr('d4u.orderCenter.fieldLabels.city')],
        ['postal_code', tr('d4u.orderCenter.fieldLabels.postal_code')],
        ['phone', tr('d4u.orderCenter.fieldLabels.phone')],
      ]
      const cleaned: Record<string, string> = {}
      for (const [key, label] of requiredFields) {
        const res = validateContractString(a[key], label, 256, locale)
        if (!res.ok) return res
        cleaned[key] = res.value
      }
      const countryRaw = a.country_code.trim().toLowerCase()
      if (!/^[a-z]{2}$/.test(countryRaw)) {
        return { ok: false, error: tr('d4u.orderCenter.fieldLabels.country_code') }
      }
      cleaned.country_code = countryRaw

      if (a.address_2 && a.address_2.trim()) {
        const res = validateContractString(a.address_2, tr('d4u.orderCenter.fieldLabels.address_2'), 256, locale)
        if (!res.ok) return res
        cleaned.address_2 = res.value
      }
      if (a.province && a.province.trim()) {
        const res = validateContractString(a.province, tr('d4u.orderCenter.fieldLabels.province'), 256, locale)
        if (!res.ok) return res
        cleaned.province = res.value
      }
      return {
        ok: true,
        payload: {
          action: 'set_address',
          version,
          address: cleaned as unknown as DeliveryAddress,
        },
      }
    }

    case 'propose_quote': {
      if (minorDigits === null || !Number.isSafeInteger(minorDigits)) {
        return { ok: false, error: tr('d4u.orderCenter.errors.missingCurrencyPrecision') }
      }
      const productMinor = parseMajorToMinor(draft.product_major, minorDigits, currencyCode)
      if (productMinor === null || productMinor < 1) {
        return { ok: false, error: amountError(draft.product_major, tr('d4u.orderCenter.fieldLabels.productPrice')) }
      }
      const shippingMinor = parseMajorToMinor(draft.shipping_major, minorDigits, currencyCode, { allowZero: true })
      if (shippingMinor === null || shippingMinor < 0) {
        return { ok: false, error: amountError(draft.shipping_major, tr('d4u.orderCenter.fieldLabels.shippingFee'), true) }
      }
      if (productMinor > MAX_ORDER_CENTS || shippingMinor > MAX_ORDER_CENTS || productMinor + shippingMinor > MAX_ORDER_CENTS) {
        return {
          ok: false,
          error: tr('d4u.orderCenter.errors.quoteExceedsMax', {
            max: formatMinorAmount(MAX_ORDER_CENTS, currencyCode, minorDigits, undefined, locale),
          }),
        }
      }
      const reason = validateContractString(draft.reason, tr('d4u.orderCenter.fieldLabels.quoteReason'), 256, locale)
      if (!reason.ok) return reason
      return {
        ok: true,
        payload: {
          action: 'propose_quote',
          version,
          product_minor: productMinor,
          shipping_minor: shippingMinor,
          reason: reason.value,
        },
      }
    }

    case 'confirm_quote': {
      const revision = Number(draft.revision)
      if (!Number.isSafeInteger(revision) || revision < 1) {
        return { ok: false, error: tr('d4u.orderCenter.errors.invalidRevision') }
      }
      // Staff proxy confirmation strictly requires customer confirmation evidence.
      const evidence = validateContractString(draft.evidence, tr('d4u.orderCenter.fieldLabels.quoteEvidence'), 256, locale)
      if (!evidence.ok) return evidence
      return {
        ok: true,
        payload: {
          action: 'confirm_quote',
          version,
          revision,
          evidence: evidence.value,
        },
      }
    }

    case 'void_quote': {
      const revision = Number(draft.revision)
      if (!Number.isSafeInteger(revision) || revision < 1) {
        return { ok: false, error: tr('d4u.orderCenter.errors.invalidRevision') }
      }
      const reason = validateContractString(draft.reason, tr('d4u.orderCenter.fieldLabels.voidReason'), 256, locale)
      if (!reason.ok) return reason
      return {
        ok: true,
        payload: {
          action: 'void_quote',
          version,
          revision,
          reason: reason.value,
        },
      }
    }

    case 'record_payment': {
      if (minorDigits === null || !Number.isSafeInteger(minorDigits) || !/^[a-z]{3}$/.test(currencyCode)) {
        return { ok: false, error: tr('d4u.orderCenter.errors.invalidCurrencyOrPrecision') }
      }
      const amountMinor = parseMajorToMinor(draft.amount_major, minorDigits, currencyCode)
      if (amountMinor === null || amountMinor < 1) {
        return { ok: false, error: amountError(draft.amount_major, tr('d4u.orderCenter.fieldLabels.paymentAmount')) }
      }
      if (order.amounts && amountMinor > order.amounts.due_minor) {
        return {
          ok: false,
          error: tr('d4u.orderCenter.errors.paymentExceedsDue', {
            max: formatMinorAmount(order.amounts.due_minor, currencyCode, minorDigits, undefined, locale),
          }),
        }
      }
      const reference = validateContractString(draft.reference, tr('d4u.orderCenter.fieldLabels.paymentReference'), 256, locale)
      if (!reference.ok) return reference
      const reason = validateContractString(draft.reason, tr('d4u.orderCenter.fieldLabels.paymentReason'), 256, locale)
      if (!reason.ok) return reason
      return {
        ok: true,
        payload: {
          action: 'record_payment',
          version,
          amount_minor: amountMinor,
          currency_code: currencyCode,
          reference: reference.value,
          reason: reason.value,
        },
      }
    }

    case 'refund': {
      if (minorDigits === null || !Number.isSafeInteger(minorDigits) || !/^[a-z]{3}$/.test(currencyCode)) {
        return { ok: false, error: tr('d4u.orderCenter.errors.refundPrecisionInvalid') }
      }
      const allocationId = validateContractString(draft.allocation_id, tr('d4u.orderCenter.fieldLabels.allocationId'), 256, locale)
      if (!allocationId.ok) return allocationId
      const amountMinor = parseMajorToMinor(draft.amount_major, minorDigits, currencyCode)
      if (amountMinor === null || amountMinor < 1) {
        return { ok: false, error: amountError(draft.amount_major, tr('d4u.orderCenter.fieldLabels.refundAmount')) }
      }
      const alloc = order.finance?.allocations.find(item => item.allocation_id === allocationId.value)
      if (!alloc) {
        return { ok: false, error: tr('d4u.orderCenter.errors.allocationNotFound') }
      }
      const cap = getEffectiveRefundCapMinor(order, alloc.allocation_id)
      if (cap === null || amountMinor > cap) {
        return {
          ok: false,
          error: tr('d4u.orderCenter.errors.refundExceedsCap', {
            max: formatMinorAmount(cap, currencyCode, minorDigits, undefined, locale),
          }),
        }
      }
      const reason = validateContractString(draft.reason, tr('d4u.orderCenter.fieldLabels.refundReason'), 256, locale)
      if (!reason.ok) return reason
      const custom = order.order_kind === 'custom' && alloc.basis === 'custom_tranche'
      if (custom && draft.refund_mode !== 'gateway' && draft.refund_mode !== 'offline') {
        return { ok: false, error: tr('d4u.orderCenter.errors.chooseRefundMode') }
      }
      let offlineRef: string | undefined
      if (custom && draft.refund_mode === 'offline') {
        const res = validateContractString(draft.offline_reference ?? '', tr('d4u.orderCenter.fieldLabels.offlineReference'), 256, locale)
        if (!res.ok) return res
        offlineRef = res.value
      } else if (draft.refund_mode === 'offline' || draft.offline_reference?.trim()) {
        return { ok: false, error: tr('d4u.orderCenter.errors.nativeNoOfflineRef') }
      }
      return {
        ok: true,
        payload: {
          action: 'refund',
          version,
          allocation_id: allocationId.value,
          amount_minor: amountMinor,
          currency_code: currencyCode,
          reason: reason.value,
          ...(offlineRef ? { offline_reference: offlineRef } : {}),
        },
      }
    }

    case 'review_artifact': {
      const artifactId = validateContractString(draft.artifact_id, tr('d4u.orderCenter.fieldLabels.artifactId'), 256, locale)
      if (!artifactId.ok) return artifactId
      if (draft.decision !== 'approved' && draft.decision !== 'revision_requested') {
        return { ok: false, error: tr('d4u.orderCenter.errors.invalidReviewDecision') }
      }
      if (!order.custom?.artifacts.some(a => a.id === artifactId.value && a.review_status === 'pending_review')) {
        return { ok: false, error: tr('d4u.orderCenter.errors.artifactNotPending') }
      }
      const evidence = validateContractString(draft.evidence ?? '', tr('d4u.orderCenter.fieldLabels.reviewEvidence'), 256, locale)
      if (!evidence.ok) return evidence
      return {
        ok: true,
        payload: {
          action: 'review_artifact',
          version,
          artifact_id: artifactId.value,
          decision: draft.decision,
          evidence: evidence.value,
        },
      }
    }

    case 'cancel': {
      const reason = validateContractString(draft.reason, tr('d4u.orderCenter.fieldLabels.cancelReason'), 256, locale)
      if (!reason.ok) return reason
      return {
        ok: true,
        payload: {
          action: 'cancel',
          version,
          reason: reason.value,
        },
      }
    }

    case 'fulfill': {
      const packageId = validateContractString(draft.package_id, tr('d4u.orderCenter.fieldLabels.packageId'), 256, locale)
      if (!packageId.ok) return packageId
      const locationId = validateContractString(draft.location_id, tr('d4u.orderCenter.fieldLabels.locationId'), 256, locale)
      if (!locationId.ok) return locationId
      if (!Array.isArray(draft.items) || draft.items.length === 0 || draft.items.length > 100) {
        return { ok: false, error: tr('d4u.orderCenter.errors.fulfillItemsRequired') }
      }
      const seen = new Set<string>()
      const items: Array<{ id: string; quantity: number }> = []
      for (const entry of draft.items) {
        const lineId = validateContractString(entry.id, tr('d4u.orderCenter.fieldLabels.lineItemId'), 256, locale)
        if (!lineId.ok) return lineId
        if (seen.has(lineId.value)) {
          return { ok: false, error: tr('d4u.orderCenter.errors.duplicateLineItem', { id: lineId.value }) }
        }
        seen.add(lineId.value)
        const qty = Number(entry.quantity)
        if (!Number.isSafeInteger(qty) || qty < 1) {
          return { ok: false, error: tr('d4u.orderCenter.errors.invalidLineQty', { id: lineId.value }) }
        }
        items.push({ id: lineId.value, quantity: qty })
      }
      return {
        ok: true,
        payload: {
          action: 'fulfill',
          version,
          package_id: packageId.value,
          location_id: locationId.value,
          items,
        },
      }
    }

    case 'ship': {
      const custom = order.order_kind === 'custom'
      const carrier = validateContractString(draft.carrier, tr('d4u.orderCenter.fieldLabels.carrier'), custom ? 80 : 256, locale)
      if (!carrier.ok) return carrier
      const tracking = validateContractString(draft.tracking_number, tr('d4u.orderCenter.fieldLabels.trackingNumber'), custom ? 120 : 256, locale)
      if (!tracking.ok) return tracking
      const rawFulfillmentId = draft.fulfillment_id?.trim() ?? ''
      if (order.order_kind === 'custom') {
        if (rawFulfillmentId) {
          return { ok: false, error: tr('d4u.orderCenter.errors.customNoFulfillmentIdShip') }
        }
        return {
          ok: true,
          payload: {
            action: 'ship',
            version,
            carrier: carrier.value,
            tracking_number: tracking.value,
          },
        }
      }
      const fulfillmentId = validateContractString(rawFulfillmentId, tr('d4u.orderCenter.fieldLabels.fulfillmentId'), 256, locale)
      if (!fulfillmentId.ok) return fulfillmentId
      return {
        ok: true,
        payload: {
          action: 'ship',
          version,
          carrier: carrier.value,
          tracking_number: tracking.value,
          fulfillment_id: fulfillmentId.value,
        },
      }
    }

    case 'complete': {
      const rawFulfillmentId = draft.fulfillment_id?.trim() ?? ''
      if (order.order_kind === 'custom') {
        if (rawFulfillmentId) {
          return { ok: false, error: tr('d4u.orderCenter.errors.customNoFulfillmentIdComplete') }
        }
        return { ok: true, payload: { action: 'complete', version } }
      }
      const fulfillmentId = validateContractString(rawFulfillmentId, tr('d4u.orderCenter.fieldLabels.fulfillmentId'), 256, locale)
      if (!fulfillmentId.ok) return fulfillmentId
      return {
        ok: true,
        payload: {
          action: 'complete',
          version,
          fulfillment_id: fulfillmentId.value,
        },
      }
    }
  }
}

export interface ReplayFormDraft {
  environment: string
  event_id: string
  target: string
  from: string
  to: string
  reason: string
}

/**
 * Validates super-admin bounded single-event replay inputs, enforcing exact <= 24h window.
 */
export function validateReplayRequest(
  draft: ReplayFormDraft,
  locale?: string | null
): ValidationResult<OrderEventReplayRequest> {
  const tr = (key: string, params?: Record<string, string | number | null | undefined>) =>
    translateAdmin(key, params, locale)

  if (draft.environment !== 'test' && draft.environment !== 'production') {
    return { ok: false, error: tr('d4u.orderCenter.errors.invalidReplayEnv') }
  }
  if (draft.target !== 'webhook' && draft.target !== 'amqp') {
    return { ok: false, error: tr('d4u.orderCenter.errors.invalidReplayTarget') }
  }
  if (typeof draft.event_id !== 'string' || !draft.event_id || /\s/.test(draft.event_id) || CONTROL_CHAR_RE.test(draft.event_id)) {
    return { ok: false, error: tr('d4u.orderCenter.errors.invalidReplayEventId') }
  }
  const reason = validateContractString(draft.reason, tr('d4u.orderCenter.fieldLabels.replayReason'), 500, locale)
  if (!reason.ok) return reason

  if (typeof draft.from !== 'string' || !draft.from.trim() || typeof draft.to !== 'string' || !draft.to.trim()) {
    return { ok: false, error: tr('d4u.orderCenter.errors.missingReplayWindow') }
  }
  const start = Date.parse(draft.from.trim())
  const end = Date.parse(draft.to.trim())
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return { ok: false, error: tr('d4u.orderCenter.errors.invalidReplayWindow') }
  }
  if (end <= start) {
    return { ok: false, error: tr('d4u.orderCenter.errors.replayEndBeforeStart') }
  }
  if (end - start > MAX_REPLAY_WINDOW_MS) {
    return { ok: false, error: tr('d4u.orderCenter.errors.replayWindowTooLong') }
  }

  return {
    ok: true,
    payload: {
      environment: draft.environment,
      event_id: draft.event_id,
      target: draft.target,
      from: new Date(start).toISOString(),
      to: new Date(end).toISOString(),
      reason: reason.value,
    },
  }
}

async function parseErrorResponse(response: Response): Promise<OrderCenterApiError> {
  let code = `HTTP_${response.status}`
  let message = translateAdmin('d4u.orderCenter.errors.requestFailedHttp', { status: response.status })
  try {
    const body = (await response.json()) as { code?: unknown; message?: unknown }
    if (typeof body?.code === 'string' && body.code.trim()) {
      code = body.code.trim()
    }
    if (typeof body?.message === 'string' && body.message.trim()) {
      message = body.message.trim()
    }
  } catch {
    // Keep HTTP status fallback when response body is non-JSON.
  }
  return new OrderCenterApiError(response.status, code, message)
}

// Serialize once. Reconciliation must never mix a new snapshot or draft into an old key.
export function prepareOrderAction(orderId: string, input: OrderCommandInput) {
  const safeId = validateOrderIdParam(orderId)
  if (typeof input.version !== 'string' || !VERSION_HEX_RE.test(input.version)) {
    throw new OrderCenterApiError(400, 'INVALID_ORDER_ACTION', translateAdmin('d4u.orderCenter.errors.missingVersion'))
  }
  const idempotencyKey =
    typeof input.idempotency_key === 'string' && input.idempotency_key.trim()
      ? input.idempotency_key.trim()
      : generateOrderCenterIdempotencyKey()
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
    throw new OrderCenterApiError(400, 'INVALID_ORDER_ACTION', translateAdmin('d4u.orderCenter.errors.invalidIdempotencyKey'))
  }
  const payload: OrderCommandPayload = {
    ...input,
    idempotency_key: idempotencyKey,
  }
  const body = JSON.stringify(payload)
  async function execute(fetchFn: typeof fetch = globalThis.fetch): Promise<OrderActionExecutionResult> {
    const response = await fetchFn(
      `/admin/order-center/orders/${encodeURIComponent(safeId)}/actions`,
      {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body,
      }
    )
    if (!response.ok) throw await parseErrorResponse(response)
    const data = (await response.json()) as { receipt: OrderCommandReceipt }
    const receipt = data?.receipt
    if (
      !receipt || typeof receipt.action_id !== 'string' || !receipt.action_id.trim() ||
      receipt.order_id !== safeId || receipt.action !== payload.action || receipt.previous_version !== payload.version ||
      !((response.status === 200 && receipt.status === 'applied') ||
        (response.status === 202 && receipt.status === 'pending'))
    ) {
      throw new OrderCenterApiError(503, 'INVALID_ACTION_RECEIPT', translateAdmin('d4u.orderCenter.errors.invalidActionReceipt'))
    }
    return {
      receipt: data.receipt,
      httpStatus: response.status,
      idempotencyKey,
    }
  }
  return Object.freeze({ orderId: safeId, action: payload.action, version: payload.version, idempotencyKey, execute })
}

export type PreparedOrderAction = ReturnType<typeof prepareOrderAction>

export const orderCenterApi = {
  async listOrders(
    params: OrderListQueryParams = {},
    fetchFn: typeof fetch = globalThis.fetch
  ): Promise<OrderPage> {
    const query = buildOrderCenterListQuery(params)
    const url = query ? `/admin/order-center/orders?${query}` : '/admin/order-center/orders'
    const response = await fetchFn(url, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) throw await parseErrorResponse(response)
    return (await response.json()) as OrderPage
  },

  async getOrderDetail(
    orderId: string,
    fetchFn: typeof fetch = globalThis.fetch
  ): Promise<StaffOrderDetail> {
    const safeId = validateOrderIdParam(orderId)
    const response = await fetchFn(`/admin/order-center/orders/${encodeURIComponent(safeId)}`, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) throw await parseErrorResponse(response)
    const data = (await response.json()) as { order: StaffOrderDetail }
    if (data?.order?.order_id !== safeId) {
      throw new OrderCenterApiError(503, 'ORDER_SOURCE_UNAVAILABLE', translateAdmin('d4u.orderCenter.errors.missingDetailResponse'))
    }
    return data.order
  },

  async executeOrderAction(
    orderId: string,
    input: OrderCommandInput,
    fetchFn: typeof fetch = globalThis.fetch
  ): Promise<OrderActionExecutionResult> {
    return prepareOrderAction(orderId, input).execute(fetchFn)
  },

  async replayOrderEvent(
    request: OrderEventReplayRequest,
    fetchFn: typeof fetch = globalThis.fetch
  ): Promise<OrderEventReplayReceipt> {
    const validated = validateReplayRequest(request)
    if (!validated.ok) {
      throw new OrderCenterApiError(400, 'INVALID_ORDER_ACTION', validated.error)
    }
    const response = await fetchFn('/admin/order-center/events/replay', {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(validated.payload),
    })
    if (!response.ok) throw await parseErrorResponse(response)
    const receipt = await response.json().catch(() => null) as OrderEventReplayReceipt | null
    if (response.status !== 202 || typeof receipt?.replay_id !== 'string' || !receipt.replay_id.trim() ||
        receipt.event_id !== validated.payload.event_id || receipt.target !== validated.payload.target) {
      throw new OrderCenterApiError(response.status, 'INVALID_REPLAY_RECEIPT', translateAdmin('d4u.orderCenter.errors.invalidReplayReceipt'))
    }
    return receipt
  },
}

// --- Display metadata & server-driven UI label catalogs ---

export const ORDER_KIND_META: Record<OrderKind, { color: SemanticBadgeColor }> = {
  standard: { color: 'blue' },
  custom: { color: 'purple' },
  invoice: { color: 'orange' },
}

export const ORDER_STATUS_META: Record<OrderStatus, { color: SemanticBadgeColor }> = {
  active: { color: 'blue' },
  completed: { color: 'green' },
  cancelled: { color: 'grey' },
  review: { color: 'red' },
}

export const PAYMENT_STATUS_META: Record<PaymentStatus, { color: SemanticBadgeColor }> = {
  unpaid: { color: 'grey' },
  partial: { color: 'orange' },
  settled: { color: 'green' },
  overpaid: { color: 'purple' },
  review: { color: 'red' },
}

export const REFUND_STATUS_META: Record<RefundStatus, { color: SemanticBadgeColor }> = {
  none: { color: 'grey' },
  pending: { color: 'orange' },
  partial: { color: 'blue' },
  full: { color: 'purple' },
  review: { color: 'red' },
}

export const FULFILLMENT_STATUS_META: Record<
  FulfillmentStatus,
  { color: SemanticBadgeColor }
> = {
  unfulfilled: { color: 'grey' },
  partially_fulfilled: { color: 'blue' },
  fulfilled: { color: 'blue' },
  partially_shipped: { color: 'orange' },
  shipped: { color: 'purple' },
  partially_delivered: { color: 'blue' },
  delivered: { color: 'green' },
  design: { color: 'blue' },
  production: { color: 'orange' },
  ready_to_ship: { color: 'purple' },
  manual: { color: 'grey' },
  review: { color: 'red' },
}

export const RISK_STATUS_META: Record<RiskStatus, { color: SemanticBadgeColor }> = {
  clear: { color: 'green' },
  review: { color: 'red' },
}

export const ORDER_BLOCK_REASON_LABELS: Record<OrderBlock, string> = {
  FORBIDDEN: 'd4u.orderCenter.blockReasons.FORBIDDEN',
  REVIEW_REQUIRED: 'd4u.orderCenter.blockReasons.REVIEW_REQUIRED',
  CLOSED: 'd4u.orderCenter.blockReasons.CLOSED',
  NO_BALANCE: 'd4u.orderCenter.blockReasons.NO_BALANCE',
  NO_PENDING_REVIEW: 'd4u.orderCenter.blockReasons.NO_PENDING_REVIEW',
  REFUND_LIMIT: 'd4u.orderCenter.blockReasons.REFUND_LIMIT',
  FINAL_PAYMENT_REQUIRED: 'd4u.orderCenter.blockReasons.FINAL_PAYMENT_REQUIRED',
  FULFILLMENT_REQUIRED: 'd4u.orderCenter.blockReasons.FULFILLMENT_REQUIRED',
  ADDRESS_UNVERIFIED: 'd4u.orderCenter.blockReasons.ADDRESS_UNVERIFIED',
  NATIVE_WORKFLOW: 'd4u.orderCenter.blockReasons.NATIVE_WORKFLOW',
}

export const REVIEW_REASON_LABELS: Record<string, string> = {
  STATE_REVIEW: 'd4u.orderCenter.reviewReasons.STATE_REVIEW',
  CUSTOM_LINK: 'd4u.orderCenter.reviewReasons.CUSTOM_LINK',
  INVOICE_MANUAL: 'd4u.orderCenter.reviewReasons.INVOICE_MANUAL',
  INVOICE_MISMATCH: 'd4u.orderCenter.reviewReasons.INVOICE_MISMATCH',
  NATIVE_CONFLICT: 'd4u.orderCenter.reviewReasons.NATIVE_CONFLICT',
  QUOTE_REVIEW: 'd4u.orderCenter.reviewReasons.QUOTE_REVIEW',
  CUSTOM_LEDGER: 'd4u.orderCenter.reviewReasons.CUSTOM_LEDGER',
  PAYMENT_MISMATCH: 'd4u.orderCenter.reviewReasons.PAYMENT_MISMATCH',
  POLICY_REVIEW: 'd4u.orderCenter.reviewReasons.POLICY_REVIEW',
  NATIVE_LEDGER: 'd4u.orderCenter.reviewReasons.NATIVE_LEDGER',
  UNRESOLVED_CAPTURE: 'd4u.orderCenter.reviewReasons.UNRESOLVED_CAPTURE',
  REFUND_RESERVED: 'd4u.orderCenter.reviewReasons.REFUND_RESERVED',
  PRIOR_APPROVAL: 'd4u.orderCenter.reviewReasons.PRIOR_APPROVAL',
  CURRENCY_MISMATCH: 'd4u.orderCenter.reviewReasons.CURRENCY_MISMATCH',
  AMOUNT_UNAVAILABLE: 'd4u.orderCenter.reviewReasons.AMOUNT_UNAVAILABLE',
  OVERPAID: 'd4u.orderCenter.reviewReasons.OVERPAID',
  BALANCE_REVIEW: 'd4u.orderCenter.reviewReasons.BALANCE_REVIEW',
}

export function getOrderKindLabel(kind: OrderKind, locale?: string | null): string {
  return translateAdmin(`d4u.orderCenter.kinds.${kind}`, undefined, locale)
}

export function getOrderSourceLabel(source: OrderSource, locale?: string | null): string {
  return translateAdmin(`d4u.orderCenter.sources.${source}`, undefined, locale)
}

export function getOrderStatusLabel(status: OrderStatus, locale?: string | null): string {
  return translateAdmin(`d4u.orderCenter.orderStatuses.${status}`, undefined, locale)
}

export function getPaymentStatusLabel(status: PaymentStatus, locale?: string | null): string {
  return translateAdmin(`d4u.orderCenter.paymentStatuses.${status}`, undefined, locale)
}

export function getRefundStatusLabel(status: RefundStatus, locale?: string | null): string {
  return translateAdmin(`d4u.orderCenter.refundStatuses.${status}`, undefined, locale)
}

export function getFulfillmentStatusLabel(status: FulfillmentStatus, locale?: string | null): string {
  return translateAdmin(`d4u.orderCenter.fulfillmentStatuses.${status}`, undefined, locale)
}

export function getRiskStatusLabel(status: RiskStatus, locale?: string | null): string {
  return translateAdmin(`d4u.orderCenter.riskStatuses.${status}`, undefined, locale)
}

export function getOrderAliasSourceLabel(source: OrderAlias['source'], locale?: string | null): string {
  return translateAdmin(`d4u.orderCenter.aliasSources.${source}`, undefined, locale)
}

export function getReviewReasonLabel(code: string, locale?: string | null): string {
  if (Object.prototype.hasOwnProperty.call(REVIEW_REASON_LABELS, code)) {
    return translateAdmin(REVIEW_REASON_LABELS[code], undefined, locale)
  }
  return translateAdmin('d4u.orderCenter.reviewReasons.unknown', { code }, locale)
}

export function getBlockReasonLabel(code: OrderBlock | string, locale?: string | null): string {
  if (Object.prototype.hasOwnProperty.call(ORDER_BLOCK_REASON_LABELS, code)) {
    return translateAdmin(ORDER_BLOCK_REASON_LABELS[code as OrderBlock], undefined, locale)
  }
  return translateAdmin('d4u.orderCenter.blockReasons.unknown', { code }, locale)
}

export function getOrderActionLabel(action: StaffOrderAction, locale?: string | null): string {
  return translateAdmin(`d4u.orderCenter.actions.${action}.label`, undefined, locale)
}

export function getOrderActionDescription(action: StaffOrderAction, locale?: string | null): string {
  return translateAdmin(`d4u.orderCenter.actions.${action}.description`, undefined, locale)
}

export const STAFF_ACTION_ORDER: readonly StaffOrderAction[] = [
  'verify_address',
  'set_address',
  'propose_quote',
  'confirm_quote',
  'void_quote',
  'record_payment',
  'refund',
  'review_artifact',
  'fulfill',
  'ship',
  'complete',
  'cancel',
]

export const ORDER_ACTION_META: Record<
  StaffOrderAction,
  { destructive?: boolean }
> = {
  verify_address: {},
  set_address: {},
  propose_quote: {},
  confirm_quote: {},
  void_quote: { destructive: true },
  record_payment: {},
  refund: { destructive: true },
  review_artifact: {},
  fulfill: {},
  ship: {},
  complete: {},
  cancel: { destructive: true },
}

export function formatOrderDateTime(iso: string | null | undefined, locale?: string | null): string {
  if (!iso) return '—'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return iso
  return new Date(ts).toLocaleString(getIntlLocale(locale), {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

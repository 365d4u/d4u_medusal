import { MAX_ORDER_CENTS } from '../../shared/contracts/money'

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
  fallback = '订单中心请求失败，请稍后重试。'
): string {
  if (err instanceof OrderCenterApiError) {
    if (err.status === 401) return '登录会话已失效，请重新登录后台。'
    if (err.status === 403) return '当前账号缺少此订单域或操作的权限，无法执行。'
    if (err.status === 404) return '未找到该订单，或当前账号无权查看该订单。'
    switch (err.code) {
      case 'ORDER_VERSION_CONFLICT':
        return '订单版本已过期（409 版本冲突），期间订单状态或金额已变更，请先刷新获取最新权威快照后再操作。'
      case 'ORDER_ACTION_PENDING':
        return '原操作仍在处理中或结果待核对（409），系统已冻结重复提交，请刷新快照并核对结果。'
      case 'ORDER_ACTION_CONFLICT':
        return '当前动作与最新订单状态、金额上限或同键请求冲突（409），请刷新订单详情后重试。'
      case 'INVALID_ORDER_QUERY':
        return '筛选条件或分页参数格式无效，请检查后重试。'
      case 'INVALID_ORDER_ACTION':
        return '提交的操作参数不符合契约校验，请检查必填字段、金额与时间窗范围。'
      case 'ORDER_SOURCE_UNAVAILABLE':
        return '权威订单数据源暂不可用或需对账恢复（503），请稍后重试。'
      default:
        return err.message || fallback
    }
  }
  if (err instanceof Error && err.message) return err.message
  return fallback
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

export function orderSearchError(q: string): string | null {
  if (q.length > 128) return '精确搜索编号不能超过 128 个字符。'
  if (CONTROL_CHAR_RE.test(q)) return '精确搜索编号不能包含制表符、换行或其他控制字符。'
  return null
}

export function buildOrderCenterListQuery(params: OrderListQueryParams = {}): string {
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
    const error = orderSearchError(params.q)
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
      throw new OrderCenterApiError(400, 'INVALID_ORDER_QUERY', '分页偏移量必须是 0 至 2147483647 的整数。')
    }
    qs.set('offset', String(params.offset))
  }
  return qs.toString()
}

export function validateOrderIdParam(orderId: string): string {
  if (typeof orderId !== 'string' || !orderId || orderId.length > 128 || ORDER_ID_INVALID_RE.test(orderId)) {
    throw new OrderCenterApiError(400, 'INVALID_ORDER_QUERY', '无效的原生订单 ID')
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
  fallback = '金额待核'
): string {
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
    return fallback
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
 * every field explicitly displays `金额待核` and NEVER substitutes 0.
 */
export function formatOrderAmountsSummary(
  amounts: OrderAmounts | null,
  currencyCode: string,
  minorDigits: number | null
): FormattedOrderAmounts {
  if (!amounts || minorDigits === null || !Number.isSafeInteger(minorDigits)) {
    return {
      priced: false,
      total: '金额待核',
      captured: '金额待核',
      refunded: '金额待核',
      net: '金额待核',
      due: '金额待核',
      overpaid: '金额待核',
    }
  }
  return {
    priced: true,
    total: formatMinorAmount(amounts.total_minor, currencyCode, minorDigits),
    captured: formatMinorAmount(amounts.captured_minor, currencyCode, minorDigits),
    refunded: formatMinorAmount(amounts.refunded_minor, currencyCode, minorDigits),
    net: formatMinorAmount(amounts.net_minor, currencyCode, minorDigits),
    due: formatMinorAmount(amounts.due_minor, currencyCode, minorDigits),
    overpaid: formatMinorAmount(amounts.overpaid_minor, currencyCode, minorDigits),
  }
}

export function sanitizeSingleLineText(raw: string): string {
  return raw.replace(/[\r\n\t]+/g, ' ').trim()
}

function validateContractString(
  raw: unknown,
  label: string,
  maxLength = 256
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: `${label} 必须为文本` }
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, error: `请填写 ${label}` }
  if (trimmed.length > maxLength) return { ok: false, error: `${label} 长度不能超过 ${maxLength} 个字符` }
  if (CONTROL_CHAR_RE.test(trimmed)) return { ok: false, error: `${label} 不能包含换行或控制字符` }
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
  draft: OrderCommandDraft
): ValidationResult<OrderCommandBody & { version: string }> {
  if (!VERSION_HEX_RE.test(order.version)) {
    return { ok: false, error: '当前订单快照版本无效，请刷新页面后重试。' }
  }
  const version = order.version
  const currencyCode = order.currency_code.trim().toLowerCase()
  const minorDigits = order.minor_digits
  const amountError = (raw: string, label: string, zeroAllowed = false) => {
    const prefix = currencyPrefix(raw.trim())
    const code = currencyCode.toUpperCase()
    return prefix && prefix.code !== code
      ? `${label}的前缀 ${prefix.text} 与订单币种 ${code} 不匹配，请核对后重填。`
      : `${label}必须是${zeroAllowed ? '非负' : '大于 0 的'}有效 ${code} 金额，请检查格式和小数位数。`
  }

  if ((draft.action === 'record_payment' || draft.action === 'refund') && (!order.amounts || !order.finance)) {
    return { ok: false, error: '缺少权威金额或财务快照，无法收款或退款，请刷新或核对权限。' }
  }

  switch (draft.action) {
    case 'verify_address':
      return { ok: true, payload: { action: 'verify_address', version } }

    case 'set_address': {
      const a = draft.address
      const requiredFields: Array<['first_name' | 'last_name' | 'address_1' | 'city' | 'postal_code' | 'phone', string]> = [
        ['first_name', '收件人名 (first_name)'],
        ['last_name', '收件人姓 (last_name)'],
        ['address_1', '详细地址 (address_1)'],
        ['city', '城市 (city)'],
        ['postal_code', '邮编 (postal_code)'],
        ['phone', '联系电话 (phone)'],
      ]
      const cleaned: Record<string, string> = {}
      for (const [key, label] of requiredFields) {
        const res = validateContractString(a[key], label)
        if (!res.ok) return res
        cleaned[key] = res.value
      }
      const countryRaw = a.country_code.trim().toLowerCase()
      if (!/^[a-z]{2}$/.test(countryRaw)) {
        return { ok: false, error: '国家/地区代码必须为 2 位 ISO 字母（如 us、gb、ca）' }
      }
      cleaned.country_code = countryRaw

      if (a.address_2 && a.address_2.trim()) {
        const res = validateContractString(a.address_2, '地址补充 (address_2)')
        if (!res.ok) return res
        cleaned.address_2 = res.value
      }
      if (a.province && a.province.trim()) {
        const res = validateContractString(a.province, '省/州 (province)')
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
        return { ok: false, error: '当前订单缺少币种精度信息，无法构造报价。' }
      }
      const productMinor = parseMajorToMinor(draft.product_major, minorDigits, currencyCode)
      if (productMinor === null || productMinor < 1) {
        return { ok: false, error: amountError(draft.product_major, '商品金额') }
      }
      const shippingMinor = parseMajorToMinor(draft.shipping_major, minorDigits, currencyCode, { allowZero: true })
      if (shippingMinor === null || shippingMinor < 0) {
        return { ok: false, error: amountError(draft.shipping_major, '运费', true) }
      }
      if (productMinor > MAX_ORDER_CENTS || shippingMinor > MAX_ORDER_CENTS || productMinor + shippingMinor > MAX_ORDER_CENTS) {
        return { ok: false, error: `商品金额、运费及两者合计均不能超过 ${formatMinorAmount(MAX_ORDER_CENTS, currencyCode, minorDigits)}。` }
      }
      const reason = validateContractString(draft.reason, '改价原因')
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
        return { ok: false, error: '待确认的报价修订号 (revision) 必须为正整数' }
      }
      // Staff proxy confirmation strictly requires customer confirmation evidence.
      const evidence = validateContractString(draft.evidence, '客户确认凭据 (evidence)')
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
        return { ok: false, error: '作废的报价修订号 (revision) 必须为正整数' }
      }
      const reason = validateContractString(draft.reason, '作废原因')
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
        return { ok: false, error: '当前订单币种或精度异常，无法登记人工收款。' }
      }
      const amountMinor = parseMajorToMinor(draft.amount_major, minorDigits, currencyCode)
      if (amountMinor === null || amountMinor < 1) {
        return { ok: false, error: amountError(draft.amount_major, '收款金额') }
      }
      if (order.amounts && amountMinor > order.amounts.due_minor) {
        return {
          ok: false,
          error: `收款金额超过当前待收余额（上限 ${formatMinorAmount(order.amounts.due_minor, currencyCode, minorDigits)}）`,
        }
      }
      const reference = validateContractString(draft.reference, '收款凭据/流水号 (reference)')
      if (!reference.ok) return reference
      const reason = validateContractString(draft.reason, '收款说明 (reason)')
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
        return { ok: false, error: '当前订单金额待核或币种精度异常，无法发起退款。' }
      }
      const allocationId = validateContractString(draft.allocation_id, '退款分摊/支付记录 (allocation_id)')
      if (!allocationId.ok) return allocationId
      const amountMinor = parseMajorToMinor(draft.amount_major, minorDigits, currencyCode)
      if (amountMinor === null || amountMinor < 1) {
        return { ok: false, error: amountError(draft.amount_major, '退款金额') }
      }
      const alloc = order.finance?.allocations.find(item => item.allocation_id === allocationId.value)
      if (!alloc) {
        return { ok: false, error: '所选分摊记录不在当前财务可退清单中，请刷新后重试。' }
      }
      const cap = getEffectiveRefundCapMinor(order, alloc.allocation_id)
      if (cap === null || amountMinor > cap) {
        return {
          ok: false,
          error: `退款金额超过可退上限（当前上限 ${formatMinorAmount(cap, currencyCode, minorDigits)}）`,
        }
      }
      const reason = validateContractString(draft.reason, '退款原因')
      if (!reason.ok) return reason
      const custom = order.order_kind === 'custom' && alloc.basis === 'custom_tranche'
      if (custom && draft.refund_mode !== 'gateway' && draft.refund_mode !== 'offline') {
        return { ok: false, error: '请核对原收款渠道并选择退款方式。' }
      }
      let offlineRef: string | undefined
      if (custom && draft.refund_mode === 'offline') {
        const res = validateContractString(draft.offline_reference ?? '', '线下退款凭据 (offline_reference)')
        if (!res.ok) return res
        offlineRef = res.value
      } else if (draft.refund_mode === 'offline' || draft.offline_reference?.trim()) {
        return { ok: false, error: '原生支付或网关退款不能填写线下退款凭据。' }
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
      const artifactId = validateContractString(draft.artifact_id, '交付物 ID')
      if (!artifactId.ok) return artifactId
      if (draft.decision !== 'approved' && draft.decision !== 'revision_requested') {
        return { ok: false, error: '请选择评审结论（通过或要求修改）' }
      }
      if (!order.custom?.artifacts.some(a => a.id === artifactId.value && a.review_status === 'pending_review')) {
        return { ok: false, error: '所选交付物不在当前待审清单中，请刷新后重试。' }
      }
      const evidence = validateContractString(draft.evidence ?? '', '代审凭据 (evidence)')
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
      const reason = validateContractString(draft.reason, '取消原因')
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
      const packageId = validateContractString(draft.package_id, '包裹编号 (package_id)')
      if (!packageId.ok) return packageId
      const locationId = validateContractString(draft.location_id, '发货仓/库存点 ID (location_id)')
      if (!locationId.ok) return locationId
      if (!Array.isArray(draft.items) || draft.items.length === 0 || draft.items.length > 100) {
        return { ok: false, error: '请至少填写 1 条履约商品行（最多 100 条）' }
      }
      const seen = new Set<string>()
      const items: Array<{ id: string; quantity: number }> = []
      for (const entry of draft.items) {
        const lineId = validateContractString(entry.id, '订单行 ID (item.id)')
        if (!lineId.ok) return lineId
        if (seen.has(lineId.value)) {
          return { ok: false, error: `订单行 ID 重复：${lineId.value}` }
        }
        seen.add(lineId.value)
        const qty = Number(entry.quantity)
        if (!Number.isSafeInteger(qty) || qty < 1) {
          return { ok: false, error: `订单行 ${lineId.value} 的数量必须为正整数` }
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
      const carrier = validateContractString(draft.carrier, '承运商 (carrier)', custom ? 80 : undefined)
      if (!carrier.ok) return carrier
      const tracking = validateContractString(draft.tracking_number, '运单号 (tracking_number)', custom ? 120 : undefined)
      if (!tracking.ok) return tracking
      const rawFulfillmentId = draft.fulfillment_id?.trim() ?? ''
      if (order.order_kind === 'custom') {
        if (rawFulfillmentId) {
          return { ok: false, error: '定制单为单包裹履约，不能指定原生 fulfillment_id' }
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
      const fulfillmentId = validateContractString(rawFulfillmentId, '原生履约包裹 ID (fulfillment_id)')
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
          return { ok: false, error: '定制单无原生履约包裹，不能指定 fulfillment_id' }
        }
        return { ok: true, payload: { action: 'complete', version } }
      }
      const fulfillmentId = validateContractString(rawFulfillmentId, '原生履约包裹 ID (fulfillment_id)')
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
  draft: ReplayFormDraft
): ValidationResult<OrderEventReplayRequest> {
  if (draft.environment !== 'test' && draft.environment !== 'production') {
    return { ok: false, error: '环境仅支持 test 或 production' }
  }
  if (draft.target !== 'webhook' && draft.target !== 'amqp') {
    return { ok: false, error: '目标通道仅支持 webhook 或 amqp' }
  }
  if (typeof draft.event_id !== 'string' || !draft.event_id || /\s/.test(draft.event_id) || CONTROL_CHAR_RE.test(draft.event_id)) {
    return { ok: false, error: '请填写单一事件 ID，不能包含空白或控制字符。' }
  }
  const reason = validateContractString(draft.reason, '审计重放原因 (reason)', 500)
  if (!reason.ok) return reason

  if (typeof draft.from !== 'string' || !draft.from.trim() || typeof draft.to !== 'string' || !draft.to.trim()) {
    return { ok: false, error: '请填写完整的起止时间窗 (from / to)' }
  }
  const start = Date.parse(draft.from.trim())
  const end = Date.parse(draft.to.trim())
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return { ok: false, error: '时间窗格式无效，请输入有效的日期时间' }
  }
  if (end <= start) {
    return { ok: false, error: '结束时间 (to) 必须严格晚于开始时间 (from)' }
  }
  if (end - start > MAX_REPLAY_WINDOW_MS) {
    return { ok: false, error: '受控重放时间窗不能超过 24 小时（≤ 24h）' }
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
  let message = `请求失败 (${response.status})`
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
    throw new OrderCenterApiError(400, 'INVALID_ORDER_ACTION', '缺少有效的订单快照版本 (version)')
  }
  const idempotencyKey =
    typeof input.idempotency_key === 'string' && input.idempotency_key.trim()
      ? input.idempotency_key.trim()
      : generateOrderCenterIdempotencyKey()
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
    throw new OrderCenterApiError(400, 'INVALID_ORDER_ACTION', '幂等键 (idempotency_key) 格式非法')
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
      throw new OrderCenterApiError(503, 'INVALID_ACTION_RECEIPT', '动作回执异常，请按原幂等键核对。')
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
      throw new OrderCenterApiError(503, 'ORDER_SOURCE_UNAVAILABLE', '订单详情响应缺失')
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
      throw new OrderCenterApiError(response.status, 'INVALID_REPLAY_RECEIPT', '重放响应异常，结果待核对。')
    }
    return receipt
  },
}

// --- Display metadata & server-driven UI label catalogs ---

export const ORDER_KIND_META: Record<OrderKind, { label: string; color: SemanticBadgeColor }> = {
  standard: { label: '标品单', color: 'blue' },
  custom: { label: '定制单', color: 'purple' },
  invoice: { label: '人工账单', color: 'orange' },
}

export const ORDER_SOURCE_LABELS: Record<OrderSource, string> = {
  storefront: '官网商城',
  admin_workbench: '后台工作台',
  crm_inbox: 'CRM 会话',
  customization: '定制模块',
  manual_invoice: '人工开单',
}

export const ORDER_STATUS_META: Record<OrderStatus, { label: string; color: SemanticBadgeColor }> = {
  active: { label: '进行中', color: 'blue' },
  completed: { label: '已完成', color: 'green' },
  cancelled: { label: '已取消', color: 'grey' },
  review: { label: '状态待核', color: 'red' },
}

export const PAYMENT_STATUS_META: Record<PaymentStatus, { label: string; color: SemanticBadgeColor }> = {
  unpaid: { label: '未收款', color: 'grey' },
  partial: { label: '部分收款', color: 'orange' },
  settled: { label: '已结清', color: 'green' },
  overpaid: { label: '超收待退', color: 'purple' },
  review: { label: '账务待核', color: 'red' },
}

export const REFUND_STATUS_META: Record<RefundStatus, { label: string; color: SemanticBadgeColor }> = {
  none: { label: '无退款', color: 'grey' },
  pending: { label: '退款处理中', color: 'orange' },
  partial: { label: '部分退款', color: 'blue' },
  full: { label: '已全额退款', color: 'purple' },
  review: { label: '退款待核', color: 'red' },
}

export const FULFILLMENT_STATUS_META: Record<
  FulfillmentStatus,
  { label: string; color: SemanticBadgeColor }
> = {
  unfulfilled: { label: '未履约', color: 'grey' },
  partially_fulfilled: { label: '部分配货', color: 'blue' },
  fulfilled: { label: '已配货', color: 'blue' },
  partially_shipped: { label: '部分发货', color: 'orange' },
  shipped: { label: '已发货', color: 'purple' },
  partially_delivered: { label: '部分签收', color: 'blue' },
  delivered: { label: '已签收', color: 'green' },
  design: { label: '设计阶段', color: 'blue' },
  production: { label: '生产阶段', color: 'orange' },
  ready_to_ship: { label: '待发货', color: 'purple' },
  manual: { label: '人工履约', color: 'grey' },
  review: { label: '履约待核', color: 'red' },
}

export const RISK_STATUS_META: Record<RiskStatus, { label: string; color: SemanticBadgeColor }> = {
  clear: { label: '正常', color: 'green' },
  review: { label: '待核风险', color: 'red' },
}

export const ORDER_ALIAS_SOURCE_LABELS: Record<OrderAlias['source'], string> = {
  medusa: '原生展示号',
  custom_id: '定制单 ID',
  custom_number: '定制单号',
  invoice: 'Invoice 号',
  cd_no: 'CD 编号',
}

export const ORDER_BLOCK_REASON_LABELS: Record<OrderBlock, string> = {
  FORBIDDEN: '当前账号角色或授权域无权执行该动作',
  REVIEW_REQUIRED: '存在未消除的待核风险、在途操作或金额异常，需先核对',
  CLOSED: '订单已关闭或已进入发货/终态，禁止此操作',
  NO_BALANCE: '当前无待收余额',
  NO_PENDING_REVIEW: '当前没有待评审的交付物',
  REFUND_LIMIT: '无可退余额或未达到批准退款条件',
  FINAL_PAYMENT_REQUIRED: '需先结清含运费在内的全部应收款项',
  FULFILLMENT_REQUIRED: '当前履约阶段或可发货/可签收包裹条件未满足',
  ADDRESS_UNVERIFIED: '收货地址尚未通过有效审核（或改址后未重新核验）',
  NATIVE_WORKFLOW: '该订单类型不走此路径，请使用对应原生/专有流程',
}

export const REVIEW_REASON_LABELS: Record<string, string> = {
  STATE_REVIEW: '存在结果待核的操作记录，或订单/履约状态异常',
  CUSTOM_LINK: '定制单与原生订单绑定归属或标记不一致',
  INVOICE_MANUAL: '人工过渡账单，资料与收款状态需人工复核',
  INVOICE_MISMATCH: '账单金额、收款集合或贷项核对不一致',
  NATIVE_CONFLICT: '原生订单状态或履约记录与定制单状态存在冲突',
  QUOTE_REVIEW: '存在待确认报价修订，或报价快照与当前有效价不一致',
  CUSTOM_LEDGER: '定制账本已收/已退汇总与分摊明细不一致，或存在原生双记账',
  PAYMENT_MISMATCH: '收款/退款明细、组合支付卡或分摊关联异常',
  POLICY_REVIEW: '定制履约门槛策略快照缺失或无效',
  NATIVE_LEDGER: '原生 payment collection 捕获合计与明细对不上',
  UNRESOLVED_CAPTURE: '存在未落账或待核对的收款会话/网关证据',
  REFUND_RESERVED: '存在在途或已保留额度的待核退款',
  PRIOR_APPROVAL: '定制前置阶段交付物未获得客户确认批准',
  CURRENCY_MISMATCH: '跨币种冲突或币种最小单位精度不符',
  AMOUNT_UNAVAILABLE: '权威金额无法核验（amounts=null，不计入汇总）',
  OVERPAID: '净实收大于当前有效应收，存在超收需核对退差',
  BALANCE_REVIEW: '订单状态、退款或发货后仍存在未结清差额需复核',
}

export function getReviewReasonLabel(code: string): string {
  return REVIEW_REASON_LABELS[code] ?? `未知待核原因 (${code})`
}

export function getBlockReasonLabel(code: OrderBlock | string): string {
  return (ORDER_BLOCK_REASON_LABELS as Record<string, string>)[code] ?? `受阻原因 (${code})`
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
  { label: string; description: string; destructive?: boolean }
> = {
  verify_address: {
    label: '核验地址',
    description: '对当前收货地址摘要记录员工审核通过（改址后须重新审核）',
  },
  set_address: {
    label: '修改收货地址',
    description: '通过原生订单服务更新收货地址（修改后需重新核验地址）',
  },
  propose_quote: {
    label: '发起改价提案',
    description: '提交新的商品价、运费与改价原因（待确认前不改变有效报价）',
  },
  confirm_quote: {
    label: '代确认报价',
    description: '员工代客户确认当前待审报价修订（必须填写客户确认凭据）',
  },
  void_quote: {
    label: '作废待审报价',
    description: '撤销当前待确认的报价修订并记录作废原因',
    destructive: true,
  },
  record_payment: {
    label: '登记人工收款',
    description: '定制财务按金额、凭据与原因补录已发生的线下/人工收款',
  },
  refund: {
    label: '执行退款',
    description: '按服务端授权上限与原分摊/支付记录发起退款',
    destructive: true,
  },
  review_artifact: {
    label: '代审交付物',
    description: '对当前待审交付物作出批准或要求修改决定',
  },
  fulfill: {
    label: '创建履约包裹',
    description: '标品管理员按包裹号、库存点与订单行数量创建原生履约包裹',
  },
  ship: {
    label: '登记发货',
    description: '填写承运商与运单号发出包裹（标品需指定原生 fulfillment_id）',
  },
  complete: {
    label: '确认签收完成',
    description: '确认订单或原生履约包裹已完成交付签收',
  },
  cancel: {
    label: '取消订单',
    description: '按服务端取消规则与留存策略终止订单',
    destructive: true,
  },
}

export function formatOrderDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return iso
  return new Date(ts).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

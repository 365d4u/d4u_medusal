import {
  PAYMENT_BILL_PDF_LIMIT,
  PAYMENT_BILL_SOURCES,
  SELF_SERVE_PDF_ERROR,
  type PaymentBillAddress,
  type PaymentBillAuditValue,
  type PaymentBillDetail,
  type PaymentBillListItem,
  type PaymentBillOrigin,
  type PaymentBillReceiptEvent,
  type PaymentBillRef,
  type PaymentBillSource,
  type PaymentBillStatus,
  type PaymentBillTimeBasis,
} from '@d4u/contracts'
import { formatMajorMoney, formatMoney } from './format'
import type { AdminLocale } from './i18n'
import type { OrderCenterDetail } from './admin-types'

export type StatusPillTone = 'amber' | 'blue' | 'emerald' | 'zinc' | 'red'

export function formatBillNumber(source: PaymentBillSource, value: string | number): string {
  if (source === 'woo_legacy' || source === 'standard_checkout') return `#${value}`
  const match = /^(?:INV-)?(\d+)$/.exec(String(value))
  return match ? `INV-${match[1]}` : '—'
}

/**
 * Formats an ISO 8601 timestamp strictly in Asia/Shanghai (UTC+8).
 * Returns `fallback` when empty/invalid — NEVER substitutes `created_at` for `paid_at`.
 */
export function formatShanghaiDateTime(
  iso: string | null | undefined,
  locale: AdminLocale = 'zh-CN',
  options?: { withSeconds?: boolean; fallback?: string }
): string {
  const fallback = options?.fallback ?? '—'
  if (!iso) return fallback
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(iso.trim())
    ? `${iso.trim().replace(' ', 'T')}Z`
    : iso
  const ts = Date.parse(normalized)
  if (!Number.isFinite(ts)) return iso
  return new Intl.DateTimeFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    ...(options?.withSeconds ? { second: '2-digit' } : {}),
    hour12: false,
  }).format(new Date(ts))
}

/**
 * Formats the Today's Paid KPI date + timezone badge label.
 * Clarifies that the daily paid stats are aggregated in Beijing Time (UTC+8).
 */
export function formatTodayPaidDateTzLabel(
  shanghaiDate: string,
  locale: AdminLocale = 'zh-CN'
): string {
  return locale === 'en'
    ? `${shanghaiDate} · Beijing Time (UTC+8)`
    : `${shanghaiDate} · 北京时间 (UTC+8)`
}

export function translateBillSource(
  source: PaymentBillSource | string,
  locale: AdminLocale = 'zh-CN'
): string {
  if (source === 'medusa_invoice') {
    return locale === 'en' ? 'Manual Bills' : '人工账单'
  }
  if (source === 'woo_legacy' || source === 'woo_receipt') {
    return locale === 'en' ? 'Woo Bills' : 'Woo 账单'
  }
  if (source === 'self_serve_deposit') {
    return locale === 'en' ? 'Self-Serve Deposit' : '高定自助定金'
  }
  if (source === 'standard_checkout') {
    return locale === 'en' ? 'Standard Checkout' : '标品结账'
  }
  return locale === 'en' ? 'Other Bill' : '其他账单'
}

export function translateBillOrigin(
  origin: PaymentBillOrigin | string,
  locale: AdminLocale = 'zh-CN'
): string {
  const zh: Record<string, string> = {
    manual: '人工账单',
    crm: '客服账单',
    woo_migrated: 'Woo 转入',
    woo_legacy: 'Woo 账单',
    woo_mobile: 'Woo App',
    self_serve_deposit: '高定自助定金',
    standard_checkout: '标品结账',
  }
  const en: Record<string, string> = {
    manual: 'Manual',
    crm: 'CRM',
    woo_migrated: 'Imported from Woo',
    woo_legacy: 'Woo Bill',
    woo_mobile: 'Woo App',
    self_serve_deposit: 'Self-Serve Deposit',
    standard_checkout: 'Standard Checkout',
  }
  return (locale === 'en' ? en[origin] : zh[origin]) ?? (locale === 'en' ? 'Other' : '其他')
}

export function translateBillStatus(
  status: PaymentBillStatus | string,
  locale: AdminLocale = 'zh-CN'
): string {
  const zh: Record<string, string> = {
    paid: '已实付',
    approved: '支付已批准，待入账',
    unpaid: '待支付',
    partially_refunded: '部分退款',
    refunded: '已全额退款',
    failed: '支付失败',
    on_hold: '付款审核中',
    canceled: '已作废',
    pending_review: '待核实',
  }
  const en: Record<string, string> = {
    paid: 'Paid',
    approved: 'Payment Approved',
    unpaid: 'Unpaid',
    partially_refunded: 'Partially Refunded',
    refunded: 'Refunded',
    failed: 'Failed',
    on_hold: 'On Hold',
    canceled: 'Canceled',
    pending_review: 'Pending Review',
  }
  return (locale === 'en' ? en[status] : zh[status]) ?? status
}

export function billStatusTone(status: PaymentBillStatus | string): StatusPillTone {
  switch (status) {
    case 'paid':
    case 'approved':
      return 'emerald'
    case 'partially_refunded':
    case 'on_hold':
      return 'blue'
    case 'failed':
      return 'red'
    case 'refunded':
    case 'canceled':
      return 'zinc'
    case 'unpaid':
    case 'pending_review':
    default:
      return 'amber'
  }
}

export function translateBillTimeBasis(
  basis: PaymentBillTimeBasis | string,
  locale: AdminLocale = 'zh-CN'
): string {
  const zh: Record<string, string> = {
    capture_settled_at: '收款入账',
    payment_captured_at: '收款入账',
    receipt_received_at: '支付回调',
    legacy_payment_date: 'Woo 付款时间',
    missing_review: '时间待复核',
    unpaid: '尚未实付',
  }
  const en: Record<string, string> = {
    capture_settled_at: 'Settled',
    payment_captured_at: 'Captured',
    receipt_received_at: 'Payment callback',
    legacy_payment_date: 'Woo payment time',
    missing_review: 'Time missing',
    unpaid: 'Unpaid',
  }
  return (locale === 'en' ? en[basis] : zh[basis]) ?? basis
}

export function billListTimeHint(basis: PaymentBillTimeBasis, locale: AdminLocale = 'zh-CN') {
  return basis === 'missing_review' || basis === 'unpaid' ? translateBillTimeBasis(basis, locale) : null
}

export function billSearchSubmission(input: string) {
  const q = input.trim()
  return { q, dates: q ? { preset: 'all' as const, from: '', to: '' } : null }
}

export function translateBillRiskReason(reason: string, locale: AdminLocale = 'zh-CN'): string {
  const zh: Record<string, string> = {
    INVOICE_MISMATCH: '账单金额或状态不一致',
    UNALLOCATED_EXTRA_CAPTURE: '存在多余扣款待处理',
    UNRESOLVED_CAPTURE: '存在未入账扣款',
    CONTACT_CONFLICT: '收件与付款人不一致',
    LEGACY_RECEIPT_REVIEW: 'Woo 收款记录待复核',
    MISSING_PAID_AT: '缺少实付时间',
    DUAL_PATH_CAPTURE: '存在重复扣款风险',
  }
  const en: Record<string, string> = {
    INVOICE_MISMATCH: 'Invoice mismatch',
    UNALLOCATED_EXTRA_CAPTURE: 'Unallocated extra capture',
    UNRESOLVED_CAPTURE: 'Unresolved capture',
    CONTACT_CONFLICT: 'Contact conflict',
    LEGACY_RECEIPT_REVIEW: 'Woo payment needs review',
    MISSING_PAID_AT: 'Missing paid timestamp',
    DUAL_PATH_CAPTURE: 'Dual-path capture',
  }
  return (locale === 'en' ? en[reason] : zh[reason]) ?? (locale === 'en' ? 'Other risk requiring review' : '其他风险待复核')
}

const PAYPAL_GATEWAYS = new Set([
  'pp_paypal_paypal',
  'ppcp-gateway',
  'paypal',
  'paypal_ppcp',
])

const OCEANPAYMENT_CARD_GATEWAYS = new Set([
  'pp_oceanpayment_oceanpayment',
  'oceancreditcard',
  'oceancreditcardonepage',
  'oceanpayment',
  'credit card',
])

const APPLE_PAY_GATEWAYS = new Set([
  'pp_oceanpayment-applepay_oceanpayment',
  'oceanapplepay',
  'ocean_applepay',
  'oceanpayment_applepay',
  'applepay',
  'apple pay',
])

const KLARNA_GATEWAYS = new Set([
  'klarna',
  'pp_oceanpayment-klarna_oceanpayment',
  'oceanpayment_klarana',
  'oceanpayment_klarna',
  'oceanklarna',
])

const AFTERPAY_GATEWAYS = new Set([
  'afterpay',
  'pp_oceanpayment-afterpay_oceanpayment',
  'oceanpayment_afterpay',
  'oceanafterpay',
  'cash app afterpay',
])

export function translateBillGateway(
  gateway: string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  if (!gateway) return '—'
  const key = gateway.trim().toLowerCase()
  if (!key) return '—'
  if (PAYPAL_GATEWAYS.has(key)) {
    return 'PayPal'
  }
  if (key === 'paypal_pay_in_4') {
    return 'PayPal Pay in 4'
  }
  if (OCEANPAYMENT_CARD_GATEWAYS.has(key)) {
    return locale === 'en' ? 'Oceanpayment Card' : 'Oceanpayment 银行卡'
  }
  if (key === 'ocean_card') {
    return locale === 'en' ? 'Card' : '银行卡'
  }
  if (APPLE_PAY_GATEWAYS.has(key)) {
    return 'Apple Pay'
  }
  if (KLARNA_GATEWAYS.has(key)) {
    return 'Klarna'
  }
  if (AFTERPAY_GATEWAYS.has(key)) {
    return 'Afterpay'
  }
  if (key === 'affirm') {
    return 'Affirm'
  }
  if (key === 'bank_wire') {
    return locale === 'en' ? 'Bank Transfer' : '银行转账'
  }
  if (key === 'manual_recorded') {
    return locale === 'en' ? 'Offline Payment' : '线下付款'
  }
  return locale === 'en' ? 'Other Payment Method' : '其他付款方式'
}

const DEPOSIT_PAYMENT_LABEL_EN: Record<string, string> = {
  银行卡: 'Card',
  银行转账: 'Bank Transfer',
  线下付款: 'Offline Payment',
  其他付款方式: 'Other Payment Method',
}

export function getBillPaymentMethodLabel(
  row: Pick<PaymentBillListItem, 'gateway' | 'self_serve_deposit'>,
  locale: AdminLocale = 'zh-CN'
): string {
  const customLabel = row.self_serve_deposit?.payment_method_label?.trim()
  if (customLabel) {
    return locale === 'en' ? (DEPOSIT_PAYMENT_LABEL_EN[customLabel] ?? customLabel) : customLabel
  }
  return translateBillGateway(row.gateway, locale)
}

export function getBillGatewayOrderRef(
  row: Pick<PaymentBillListItem, 'gateway_order_no' | 'intent_no'>
): string | null {
  const primary = row.gateway_order_no?.trim()
  if (primary) return primary
  const legacy = row.intent_no?.trim()
  return legacy || null
}

export function translateReceiptEventState(
  state: PaymentBillReceiptEvent['state'] | string,
  locale: AdminLocale = 'zh-CN'
): string {
  const zh: Record<string, string> = {
    captured: '已入账',
    pending: '处理中',
    declined: '已拒绝',
    refunded: '已退款',
  }
  const en: Record<string, string> = {
    captured: 'Captured',
    pending: 'Pending',
    declined: 'Declined',
    refunded: 'Refunded',
  }
  return (locale === 'en' ? en[state] : zh[state]) ?? state
}

export function receiptEventTone(state: PaymentBillReceiptEvent['state'] | string): StatusPillTone {
  switch (state) {
    case 'captured':
      return 'emerald'
    case 'pending':
      return 'amber'
    case 'declined':
      return 'red'
    case 'refunded':
    default:
      return 'zinc'
  }
}

export function truncateId(value: string | null | undefined, head = 8, tail = 6): string {
  if (!value) return '—'
  const trimmed = value.trim()
  if (trimmed.length <= head + tail + 3) return trimmed
  return `${trimmed.slice(0, head)}…${trimmed.slice(-tail)}`
}

export function encodeBillQueryParam(source: PaymentBillSource, ref: string): string {
  return `${source}:${ref}`
}

export function parseBillQueryParam(raw: string | null | undefined): PaymentBillRef | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  const idx = trimmed.indexOf(':')
  if (idx <= 0) return null
  const rawSource = trimmed.slice(0, idx)
  const source = rawSource === 'woo_receipt' ? 'woo_legacy' : rawSource
  const ref = trimmed.slice(idx + 1).trim()
  if (!(PAYMENT_BILL_SOURCES as readonly string[]).includes(source) || !ref) {
    return null
  }
  return { source: source as PaymentBillSource, ref }
}

export function parseBillSourceQueryParam(
  raw: string | null | undefined,
  allowedSources: readonly PaymentBillSource[]
): 'all' | PaymentBillSource {
  if (!raw || typeof raw !== 'string') return 'all'
  const trimmed = raw.trim()
  const normalized = trimmed === 'woo_receipt' ? 'woo_legacy' : trimmed
  if (
    (PAYMENT_BILL_SOURCES as readonly string[]).includes(normalized) &&
    allowedSources.includes(normalized as PaymentBillSource)
  ) {
    return normalized as PaymentBillSource
  }
  return 'all'
}

export function isBillPdfExportable(
  row: Pick<PaymentBillListItem, 'source' | 'pdf_available' | 'capabilities'>
): boolean {
  return (
    row.source !== 'self_serve_deposit' &&
    row.pdf_available !== false &&
    row.capabilities?.can_export_pdf === true
  )
}

/**
 * Toggles a bill in a cross-page selection map (keyed by `bill_key`),
 * strictly enforcing `PAYMENT_BILL_PDF_LIMIT` (20) and excluding self-serve deposits.
 */
export function toggleBillSelection(
  current: ReadonlyMap<string, PaymentBillRef>,
  billKey: string,
  ref: PaymentBillRef,
  maxLimit: number = PAYMENT_BILL_PDF_LIMIT
): { next: Map<string, PaymentBillRef>; limitReached: boolean } {
  const next = new Map(current)
  if (next.has(billKey)) {
    next.delete(billKey)
    return { next, limitReached: false }
  }
  if (ref.source === 'self_serve_deposit') {
    return { next, limitReached: false }
  }
  if (next.size >= maxLimit) {
    return { next, limitReached: true }
  }
  next.set(billKey, { source: ref.source, ref: ref.ref })
  return { next, limitReached: false }
}

/**
 * Selects or deselects all PDF-exportable bills on the current page, automatically
 * skipping rows where `pdf_available === false` (such as self-serve deposits).
 */
export function selectPageExportableBills(
  current: ReadonlyMap<string, PaymentBillRef>,
  rows: ReadonlyArray<Pick<PaymentBillListItem, 'bill_key' | 'source' | 'ref' | 'pdf_available' | 'capabilities'>>,
  checked: boolean,
  maxLimit: number = PAYMENT_BILL_PDF_LIMIT
): { next: Map<string, PaymentBillRef>; limitReached: boolean; skippedCount: number } {
  const next = new Map(current)
  if (!checked) {
    for (const row of rows) next.delete(row.bill_key)
    return { next, limitReached: false, skippedCount: 0 }
  }
  let limitReached = false
  let skippedCount = 0
  for (const row of rows) {
    if (!isBillPdfExportable(row)) {
      skippedCount += 1
      continue
    }
    if (next.has(row.bill_key)) continue
    if (next.size >= maxLimit) {
      limitReached = true
      break
    }
    next.set(row.bill_key, { source: row.source, ref: row.ref })
  }
  return { next, limitReached, skippedCount }
}

export function getSafeReferenceImageUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString()
    }
    return null
  } catch {
    return null
  }
}

export function displayOrUnfilled(
  value: string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim()
  }
  return locale === 'en' ? 'Not provided' : '未填写'
}

export function formatPaymentBillPdfError(
  err: unknown,
  locale: AdminLocale = 'zh-CN'
): string {
  return formatPaymentBillsError(err, locale, {
    zh: 'PDF 导出失败，请稍后重试',
    en: 'PDF export failed. Please try again.',
  })
}

const TECHNICAL_JARGON_RE =
  /\b(?:Medusa|BFF|Cloudflare\s*R2|R2|tranche|Outbox|woo_legacy|self_serve_deposit|openId|custom_order_id|PostgreSQL|SQLSTATE|TypeError|SyntaxError|ECONNREFUSED|stack)\b/i

export function formatPaymentBillsError(
  err: unknown,
  locale: AdminLocale = 'zh-CN',
  fallback: { zh: string; en: string } = {
    zh: '账单请求失败，请稍后重试',
    en: 'Request failed. Please try again.',
  }
): string {
  const isEn = locale === 'en'
  const status =
    err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : undefined
  const code =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : undefined

  if (code === SELF_SERVE_PDF_ERROR) {
    return isEn
      ? 'PDF export is unavailable.'
      : '暂不支持导出 PDF'
  }
  if (code === 'PROGRESS_PAYMENT_DISABLED') {
    return isEn
      ? 'Progress link payment collection is currently turned off. Only progress confirmation notices can be sent.'
      : '当前已关闭推进链接收款，仅支持发送纯进度确认通知，请刷新后重试。'
  }
  if (code === 'TRANSITION_MANAGED_BY_FLOW') {
    return isEn
      ? 'Custom order edits and bill linking are currently managed in the external order system.'
      : '当前暂不支持关联或修改定制订单，请前往原订单管理系统处理；常规无目标账单创建与查看不受影响。'
  }
  if (code === 'UNAUTHORIZED' || status === 401) {
    return isEn ? 'Session expired. Please sign in again.' : '登录会话已过期，请重新登录。'
  }
  if (code === 'FORBIDDEN' || status === 403) {
    return isEn
      ? 'You do not have permission to access this payment bill.'
      : '当前账号无权访问该支付账单。'
  }
  if (code === 'NOT_FOUND' || status === 404) {
    return isEn ? 'Payment bill not found.' : '未找到对应支付账单记录。'
  }
  if (code === 'CSRF_FORBIDDEN') {
    return isEn ? 'Security check failed. Please refresh and try again.' : '安全校验未通过，请刷新页面后重试。'
  }
  if (code === 'INVALID_DATE_RANGE') {
    return isEn
      ? 'Invalid paid date range. Please check the selected dates.'
      : '所选实付日期范围无效，请重新选择。'
  }
  if (code === 'NETWORK_ERROR') {
    return isEn ? 'Network error. Please check your connection and retry.' : '网络连接异常，请稍后重试。'
  }
  if (code === 'RATE_LIMITED' || status === 429) {
    return isEn ? 'Too many requests. Please try again shortly.' : '请求过于频繁，请稍后再试。'
  }
  if (
    code === 'UPSTREAM_UNAVAILABLE' ||
    status === 502 ||
    status === 503 ||
    status === 504
  ) {
    return isEn
      ? 'Billing service is temporarily unavailable. Please try again shortly.'
      : '账单服务暂时繁忙，请稍后重试。'
  }
  if (status !== undefined && status >= 500) {
    return isEn ? fallback.en : fallback.zh
  }

  // Never forward raw error messages containing internal/technical jargon or unknown server strings
  const raw = err instanceof Error ? err.message.trim() : ''
  if (raw && !TECHNICAL_JARGON_RE.test(raw) && status !== undefined && status >= 400 && status < 500) {
    return raw
  }
  return isEn ? fallback.en : fallback.zh
}

// A deposit's displayed INV number and its immutable custom order number are distinct.
export function customOrderIdentity(
  order: Pick<OrderCenterDetail, 'order_id' | 'order_no' | 'aliases'>,
  customOrderId: string
) {
  return {
    orderId: order.order_id,
    customOrderId,
    orderNo: order.aliases?.find(alias => alias.source === 'custom_number')?.value || order.order_no,
  }
}

/**
 * Verifies a fetched self-serve deposit bill strictly belongs to the active order
 * (prevents mismatched payloads from rendering another customer's brief).
 */
export function isMatchingDepositBillForOrder(
  bill: PaymentBillDetail | null | undefined,
  expected: { orderId: string; customOrderId: string; orderNo?: string | null }
): bill is PaymentBillDetail {
  if (!bill) return false
  if (bill.source !== 'self_serve_deposit') return false
  if (bill.ref !== expected.customOrderId) return false
  if (bill.medusa_order_id && bill.medusa_order_id !== expected.orderId) return false
  if (
    bill.self_serve_deposit?.custom_order_id &&
    bill.self_serve_deposit.custom_order_id !== expected.customOrderId
  ) {
    return false
  }
  if (
    expected.orderNo &&
    bill.self_serve_deposit?.custom_order_no &&
    bill.self_serve_deposit.custom_order_no !== expected.orderNo
  ) {
    return false
  }
  return true
}

/**
 * Verifies a fetched custom-order detail strictly matches the active order center record.
 */
export function isMatchingCustomDetailForOrder(
  detail:
    | { order?: { id?: string; medusa_order_id?: string | null; order_no?: string | null } }
    | null
    | undefined,
  expected: { orderId: string; customOrderId: string; orderNo?: string | null }
): boolean {
  if (!detail?.order) return false
  if (detail.order.id !== expected.customOrderId) return false
  if (detail.order.medusa_order_id && detail.order.medusa_order_id !== expected.orderId) {
    return false
  }
  if (expected.orderNo && detail.order.order_no && detail.order.order_no !== expected.orderNo) {
    return false
  }
  return true
}

/**
 * Filters a bill selection map down to only sources still authorized by the server intersection
 * and eligible for PDF export (excluding self-serve deposits).
 */
export function pruneSelectedBillsBySources(
  current: ReadonlyMap<string, PaymentBillRef>,
  allowedSources: readonly PaymentBillSource[]
): Map<string, PaymentBillRef> {
  const allowed = new Set(allowedSources)
  let changed = false
  for (const [, ref] of current) {
    if (!allowed.has(ref.source) || ref.source === 'self_serve_deposit') {
      changed = true
      break
    }
  }
  if (!changed) return current instanceof Map ? current : new Map(current)
  const next = new Map<string, PaymentBillRef>()
  for (const [key, ref] of current) {
    if (allowed.has(ref.source) && ref.source !== 'self_serve_deposit') {
      next.set(key, ref)
    }
  }
  return next
}

export function hasAddressContent(addr: PaymentBillAddress | null | undefined): boolean {
  if (!addr) return false
  return Object.values(addr).some(v => typeof v === 'string' && v.trim().length > 0)
}

export function formatAddressLines(addr: PaymentBillAddress | null | undefined): string[] {
  if (!addr) return []
  const lines: string[] = []
  const fullName = [addr.first_name, addr.last_name].filter(Boolean).join(' ').trim()
  if (fullName) lines.push(fullName)
  if (addr.company?.trim()) lines.push(addr.company.trim())
  if (addr.address_1?.trim()) lines.push(addr.address_1.trim())
  if (addr.address_2?.trim()) lines.push(addr.address_2.trim())
  const cityLine = [addr.city, addr.province, addr.postal_code].filter(Boolean).join(', ').trim()
  if (cityLine) lines.push(cityLine)
  if (addr.country_code?.trim()) lines.push(addr.country_code.trim().toUpperCase())
  if (addr.phone?.trim()) lines.push(addr.phone.trim())
  if (addr.email?.trim()) lines.push(addr.email.trim())
  return lines
}

// ============================================================================
// Audit History Presentation (ported from legacy invoice-builder.js, bilingual)
// Note: Audit snapshot `amount` / `unit_price` retain the invoice's major currency units.
// ============================================================================

const AUDIT_SOURCES_ZH: Record<string, string> = {
  order: '订单',
  order_address: '地址',
  order_line_item: '商品明细',
  order_item: '明细数量',
  payment_session: '支付尝试',
  payment: '支付记录',
  capture: '收款入账',
  refund: '退款记录',
  payment_collection: '支付汇总',
  ocean_receipt: 'Ocean 回执',
  invoice_email: '账单邮件',
  payment_notification: '支付通知',
  d4u_content_record: '账单记录',
  invoice_activity: '付款请求',
  staff_activity: '员工操作',
  order_change: '订单变更',
}

const AUDIT_SOURCES_EN: Record<string, string> = {
  order: 'Order',
  order_address: 'Address',
  order_line_item: 'Item',
  order_item: 'Item quantity',
  payment_session: 'Payment attempt',
  payment: 'Payment',
  capture: 'Capture',
  refund: 'Refund',
  payment_collection: 'Payment totals',
  ocean_receipt: 'Gateway response',
  invoice_email: 'Invoice email',
  payment_notification: 'Payment notification',
  d4u_content_record: 'Invoice',
  invoice_activity: 'Payment request',
  staff_activity: 'Staff action',
  order_change: 'Order change',
}

const AUDIT_FIELD_LABELS_ZH: Record<string, string> = {
  provider_id: '支付方式',
  payment_provider: '已选支付方式',
  status: '状态',
  order_status: '订单状态',
  payment_status: '网关状态',
  payment_status_internal: '支付状态',
  state: '投递状态',
  amount: '金额',
  captured_amount: '已收金额',
  refunded_amount: '已退金额',
  authorized_amount: '已授权金额',
  unit_price: '单价',
  quantity: '数量',
  currency_code: '币种',
  email: '付款邮箱',
  invoice_email: '收件邮箱',
  note: '备注',
  customer_note: '客户备注',
  contact_version: '联系信息版本',
  payment_version: '支付方式版本',
  no_ocean_limit: 'Oceanpayment 限额豁免',
  channel: '通道',
  recipient: '收件人',
  capture_id: '入账 ID',
  ocean_payment_id: 'Ocean 交易号',
  paypal_order_id: 'PayPal 订单号',
  transaction_id: '流水号',
  result: '结果',
  error_reason: '原因',
  error_code: '错误码',
  payment_details: '网关详情',
  payment_risk: '风控结果',
  items: '商品明细',
}

const AUDIT_FIELD_LABELS_EN: Record<string, string> = {
  provider_id: 'Payment method',
  payment_provider: 'Selected method',
  status: 'Status',
  order_status: 'Order status',
  payment_status: 'Gateway status',
  payment_status_internal: 'Payment status',
  state: 'Delivery state',
  amount: 'Amount',
  captured_amount: 'Captured amount',
  refunded_amount: 'Refunded amount',
  authorized_amount: 'Authorized amount',
  unit_price: 'Unit price',
  quantity: 'Quantity',
  currency_code: 'Currency',
  email: 'Payer email',
  invoice_email: 'Invoice email',
  note: 'Note',
  customer_note: 'Customer note',
  contact_version: 'Contact version',
  payment_version: 'Payment version',
  no_ocean_limit: 'Oceanpayment limit exemption',
  channel: 'Channel',
  recipient: 'Recipient',
  capture_id: 'Capture ID',
  ocean_payment_id: 'Oceanpayment ID',
  paypal_order_id: 'PayPal order ID',
  transaction_id: 'Transaction ID',
  result: 'Result',
  error_reason: 'Reason',
  error_code: 'Error code',
  payment_details: 'Gateway result',
  payment_risk: 'Risk result',
  items: 'Items',
}

export function translateAuditSource(source: string, locale: AdminLocale = 'zh-CN'): string {
  return (locale === 'en' ? AUDIT_SOURCES_EN[source] : AUDIT_SOURCES_ZH[source]) ?? source
}

export function translateAuditFieldLabel(key: string, locale: AdminLocale = 'zh-CN'): string {
  return (
    (locale === 'en' ? AUDIT_FIELD_LABELS_EN[key] : AUDIT_FIELD_LABELS_ZH[key]) ??
    key.replaceAll('_', ' ')
  )
}

export function formatAuditEventTitle(
  event: PaymentBillDetail['audit_history'][number],
  locale: AdminLocale = 'zh-CN'
): string {
  const isEn = locale === 'en'
  const a = (event.after_value || {}) as Record<string, unknown>
  const b = (event.before_value || {}) as Record<string, unknown>
  const sourceLabel = translateAuditSource(event.source, locale)

  if (event.operation === 'BASELINE') {
    return isEn ? 'Detailed tracking enabled' : '开启详细审计记录'
  }
  if (event.source === 'capture' && (event.operation === 'INSERT' || event.operation === 'CAPTURED')) {
    return isEn ? 'Payment captured' : '收款入账'
  }
  if (event.source === 'refund' && (event.operation === 'INSERT' || event.operation === 'REFUNDED')) {
    return isEn ? 'Refund recorded' : '登记退款'
  }
  if (event.source === 'd4u_content_record') {
    if (event.operation === 'INSERT' || event.operation === 'CREATED') {
      return isEn ? 'Bill created' : '创建支付账单'
    }
    if (a.contact_version !== undefined && a.contact_version !== b.contact_version) {
      return isEn ? 'Email / note updated' : '更新邮箱与备注'
    }
    if (a.no_ocean_limit !== undefined && a.no_ocean_limit !== b.no_ocean_limit) {
      return a.no_ocean_limit
        ? isEn
          ? 'Oceanpayment limit exempted'
          : '豁免 Oceanpayment 限额'
        : isEn
          ? 'Oceanpayment limit restored'
          : '恢复 Oceanpayment 限额'
    }
    if (a.payment_version !== undefined && a.payment_version !== b.payment_version) {
      return isEn ? 'Payment method changed' : '切换支付方式'
    }
  }
  if (
    event.source === 'payment_collection' &&
    Number(a.captured_amount) >= Number(a.amount) &&
    Number(a.amount) > 0 &&
    Number(b.captured_amount || 0) < Number(a.amount)
  ) {
    return isEn ? 'Bill fully paid' : '账单全额结清'
  }
  if (event.source === 'staff_activity') {
    const action = typeof a.action === 'string' ? a.action : 'update'
    const mapZh: Record<string, string> = {
      cancel: '作废账单',
      complete: '标记完成',
      capture: '员工确认入账',
      refund: '员工发起退款',
      update: '员工更新账单',
    }
    const mapEn: Record<string, string> = {
      cancel: 'Order canceled',
      complete: 'Order completed',
      capture: 'Payment captured by staff',
      refund: 'Refund processed by staff',
      update: 'Order updated by staff',
    }
    return (isEn ? mapEn[action] : mapZh[action]) ?? `${sourceLabel} · ${action}`
  }
  return `${sourceLabel} · ${event.operation}`
}

export function formatAuditFieldValue(
  key: string,
  val: PaymentBillAuditValue[string] | undefined,
  locale: AdminLocale = 'zh-CN',
  currencyCode = 'usd'
): string {
  if (val === null || val === undefined || val === '') return '—'
  if (key === 'provider_id' || key === 'payment_provider') {
    return translateBillGateway(String(val), locale)
  }
  if (key === 'payment_status') {
    const map: Record<string, string> =
      locale === 'en'
        ? { '1': 'Successful', '0': 'Failed', '-1': 'Pending' }
        : { '1': '成功', '0': '失败', '-1': '处理中' }
    return map[String(val)] ?? String(val)
  }
  if (key.endsWith('_at') && typeof val === 'string') {
    return formatShanghaiDateTime(val, locale, { withSeconds: true })
  }
  if (
    ['amount', 'order_amount', 'unit_price', 'captured_amount', 'refunded_amount', 'authorized_amount'].includes(
      key
    ) &&
    (typeof val === 'number' || typeof val === 'string')
  ) {
    return formatMajorMoney(val, currencyCode)
  }
  if (typeof val === 'boolean') {
    return val ? (locale === 'en' ? 'Yes' : '是') : locale === 'en' ? 'No' : '否'
  }
  if (Array.isArray(val)) {
    return val
      .map(item => `${item.title} ×${item.quantity} (${formatMajorMoney(item.unit_price, currencyCode)})`)
      .join('; ')
  }
  return String(val)
}

export function extractAuditDiffEntries(
  before: PaymentBillAuditValue | null,
  after: PaymentBillAuditValue | null
): Array<{
  key: string
  before: PaymentBillAuditValue[string] | undefined
  after: PaymentBillAuditValue[string] | undefined
}> {
  const b = before || {}
  const a = after || {}
  const keys = Array.from(new Set([...Object.keys(b), ...Object.keys(a)]))
  return keys
    .filter(k => JSON.stringify(b[k]) !== JSON.stringify(a[k]))
    .map(k => ({ key: k, before: b[k], after: a[k] }))
}

export function formatBillMoneyOrDash(
  cents: number | null | undefined,
  currencyCode = 'usd'
): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '—'
  return formatMoney(cents, currencyCode)
}

export function triggerPdfDownload(blob: Blob, filename = '365d4u-payment-bills.pdf'): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * Resolves the payment bill sources authorized for a staff member's page grants,
 * strictly aligned with backend `staff-access.ts` & `payment-bills-query.ts`:
 * - `super_admin` -> `medusa_invoice`, `woo_legacy`, `self_serve_deposit`, `standard_checkout`
 * - `invoices` page -> `medusa_invoice`, `self_serve_deposit`
 * - `orders` page -> `woo_legacy`, `standard_checkout`
 * - `custom-orders` page -> `self_serve_deposit`
 */
export function getAuthorizedBillSources(perms: {
  isSuperAdmin: boolean
  canAccessManualInvoices: boolean
  canAccessNativeOrders: boolean
  canAccessCustomOrders?: boolean
}): PaymentBillSource[] {
  if (perms.isSuperAdmin) {
    return ['medusa_invoice', 'woo_legacy', 'self_serve_deposit', 'standard_checkout']
  }
  const sources: PaymentBillSource[] = []
  if (perms.canAccessManualInvoices) sources.push('medusa_invoice')
  if (perms.canAccessNativeOrders) {
    sources.push('woo_legacy')
    sources.push('standard_checkout')
  }
  if (perms.canAccessManualInvoices || perms.canAccessCustomOrders) {
    sources.push('self_serve_deposit')
  }
  return sources
}

export interface LinkedBillOrderRef {
  order_id: string
  order_no: string
}

/**
 * Extracts unique linked product orders (`target_kind === 'order'`) from a payment bill's links.
 */
export function getLinkedOrderRefsFromBill(
  bill: Pick<PaymentBillListItem, 'payment_links'>
): LinkedBillOrderRef[] {
  const seen = new Set<string>()
  const result: LinkedBillOrderRef[] = []
  for (const link of bill.payment_links || []) {
    if (link.target_kind !== 'order' || !link.order_id) continue
    if (seen.has(link.order_id)) continue
    seen.add(link.order_id)
    result.push({
      order_id: link.order_id,
      order_no: link.order_no || link.order_id,
    })
  }
  return result
}

/**
 * Intersects client-authorized sources with backend `visible_sources` when loaded,
 * strictly respecting server `visible_sources` as the upper bound so unauthorized
 * sources never appear as fake `0 · $0` subtotals or dropdown options.
 */
export function resolveEffectiveVisibleSources(
  authorized: readonly PaymentBillSource[],
  serverVisible: readonly PaymentBillSource[] | null | undefined
): PaymentBillSource[] {
  if (serverVisible === null || serverVisible === undefined) {
    return [...authorized]
  }
  const authSet = new Set(authorized)
  return serverVisible.filter(s => authSet.has(s))
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export interface CustomDateRangeValidation {
  ready: boolean
  error: string | null
  needsInput: boolean
}

/**
 * Validates custom Shanghai paid date range before issuing `date_preset=custom` queries.
 * Backend rejects `date_preset=custom` with neither `paid_from` nor `paid_to`, or with `paid_from > paid_to`.
 */
export function validateCustomDateRange(
  paidFrom: string,
  paidTo: string,
  locale: AdminLocale = 'zh-CN'
): CustomDateRangeValidation {
  const from = paidFrom.trim()
  const to = paidTo.trim()
  if (!from && !to) {
    return { ready: false, error: null, needsInput: true }
  }
  if ((from && !ISO_DATE_RE.test(from)) || (to && !ISO_DATE_RE.test(to))) {
    return {
      ready: false,
      error: locale === 'en' ? 'Enter a valid YYYY-MM-DD date.' : '请输入有效的 YYYY-MM-DD 日期格式。',
      needsInput: false,
    }
  }
  if (from && to && from > to) {
    return {
      ready: false,
      error:
        locale === 'en'
          ? 'Start date cannot be later than end date.'
          : '开始日期不能晚于结束日期。',
      needsInput: false,
    }
  }
  return { ready: true, error: null, needsInput: false }
}

const STATUS_CONFLICT_CODES = new Set([
  'INVOICE_ON_HOLD',
  'INVOICE_APPROVED',
  'INVOICE_PAID',
  'INVOICE_REFUNDED',
  'INVOICE_CANCELED',
])

export function isInvoiceStatusChangeConflict(code: string | undefined): boolean {
  return typeof code === 'string' && STATUS_CONFLICT_CODES.has(code)
}

import { AdminApiError } from './api-client'
import type {
  AdminPaymentCard,
  CreateShippingFeeBillInput,
  ManualInvoiceItem,
  ShippingFeeBillSourceOrderType,
  ShippingFeeBillStatus,
  UnpaidShippingBillSummary,
  UnpaidShippingBillWarning,
} from './admin-types'
import { parseMajorToCents } from './format'
import type { AdminLocale } from './i18n'

export const SHIPPING_BILL_REFUND_KEYS_STORAGE = 'd4u_admin_shipping_bill_refund_keys_v1'
export const MAX_MANUAL_INVOICE_TOTAL_CENTS = 100_000_000 // USD 1,000,000.00
export const MAX_MANUAL_INVOICE_ITEMS = 30
export const MAX_MANUAL_INVOICE_NOTE_LENGTH = 2000
export const MAX_FORCE_SHIP_REASON_LENGTH = 500
export const MAX_SHIPPING_BILL_REASON_LENGTH = 1000

export class ShippingBillRefundStorageError extends Error {
  readonly code: 'STORAGE_UNAVAILABLE' | 'STORAGE_CORRUPTED' | 'STORAGE_WRITE_FAILED'

  constructor(
    code: 'STORAGE_UNAVAILABLE' | 'STORAGE_CORRUPTED' | 'STORAGE_WRITE_FAILED',
    message?: string
  ) {
    super(message || code)
    this.name = 'ShippingBillRefundStorageError'
    this.code = code
  }
}

/**
 * Parses a positive USD dollar input into exact positive safe integer cents
 * matching `packages/contracts/src/shipping-fee-bill.ts` (no artificial $1M cap).
 */
export function parseShippingBillUsdToCents(raw: string): number | null {
  return parseMajorToCents(raw, { allowZero: false, maxCents: Number.MAX_SAFE_INTEGER })
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const LOWERCASE_UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const HTTPS_URL_RE = /^https:\/\/[^\s]+$/

export function isSimpleEmail(value: string): boolean {
  const clean = value.trim().toLowerCase()
  return clean.length > 0 && clean.length <= 320 && SIMPLE_EMAIL_RE.test(clean)
}

/**
 * Generates a strict 36-char lowercase UUID v4 string required by
 * `POST /admin/invoices` and `POST /admin/invoices/:number/resend`.
 */
export function generateLowercaseUuid(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    const uuid = globalThis.crypto.randomUUID().toLowerCase()
    if (LOWERCASE_UUID_RE.test(uuid)) return uuid
  }
  const bytes = new Uint8Array(16)
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export function isLowercaseUuid(value: string): boolean {
  return LOWERCASE_UUID_RE.test(value)
}

export function getTodayBeijingDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

/**
 * Contract rule: For `shipping_fee_bill` items in `POST /admin/payment-cards`,
 * send `{ shipping_fee_bill_id, allow_customer_deselect }` and OMIT `amount_cents` / `suggested_amount_cents`
 * because the server locks the bill's exact amount.
 */
export function buildShippingBillPaymentCardItem(
  shippingFeeBillId: string,
  allowCustomerDeselect: boolean
): { shipping_fee_bill_id: string; allow_customer_deselect: boolean } {
  return {
    shipping_fee_bill_id: shippingFeeBillId.trim(),
    allow_customer_deselect: allowCustomerDeselect,
  }
}

export function buildPaymentCardShareTarget(
  card: Pick<AdminPaymentCard, 'payment_url' | 'share_path' | 'access_token'>,
  storefrontOrigin?: string | null,
  publicStorefrontUrl?: string | null
): { url: string; isRelative: boolean } | null {
  if (card.payment_url) return { url: card.payment_url, isRelative: false }
  const path =
    card.share_path ||
    (card.access_token ? `/pay/${encodeURIComponent(card.access_token)}` : null)
  if (!path) return null
  const origin = (storefrontOrigin || publicStorefrontUrl || '').trim().replace(/\/+$/, '')
  if (origin && path.startsWith('/')) {
    return { url: `${origin}${path}`, isRelative: false }
  }
  return { url: path, isRelative: true }
}

/**
 * Extracts structured HTTP 409 `UNPAID_SHIPPING_BILL_WARNING` payload from AdminApiError.
 */
export function extractUnpaidShippingBillWarning(err: unknown): UnpaidShippingBillWarning | null {
  if (!(err instanceof AdminApiError)) return null
  if (err.status !== 409 || err.code !== 'UNPAID_SHIPPING_BILL_WARNING') return null
  const rawBills = err.data?.unpaid_shipping_bills
  if (!Array.isArray(rawBills) || rawBills.length === 0) return null
  const bills: UnpaidShippingBillSummary[] = []
  for (const item of rawBills) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    if (typeof r.id !== 'string' || typeof r.bill_no !== 'string') continue
    bills.push({
      id: r.id,
      bill_no: r.bill_no,
      status: typeof r.status === 'string' ? (r.status as UnpaidShippingBillSummary['status']) : 'unpaid',
      amount_cents: typeof r.amount_cents === 'number' ? r.amount_cents : 0,
      currency_code: typeof r.currency_code === 'string' ? r.currency_code : 'usd',
      source_order_type: (r.source_order_type as ShippingFeeBillSourceOrderType) || 'native_order',
      source_order_id: typeof r.source_order_id === 'string' ? r.source_order_id : null,
      source_order_no: typeof r.source_order_no === 'string' ? r.source_order_no : '',
      original_shipping_method:
        typeof r.original_shipping_method === 'string' ? r.original_shipping_method : null,
      requested_shipping_method:
        typeof r.requested_shipping_method === 'string' ? r.requested_shipping_method : '',
    })
  }
  if (bills.length === 0) return null
  return {
    code: 'UNPAID_SHIPPING_BILL_WARNING',
    message: typeof err.data?.message === 'string' ? err.data.message : err.message,
    unpaid_shipping_bills: bills,
  }
}

export function isInvoiceVersionConflictError(err: unknown): boolean {
  if (!(err instanceof AdminApiError) || (err.status !== 400 && err.status !== 409)) return false
  return /changed in another page|contact_version|version (conflict|mismatch)/i.test(err.message) ||
    err.code === 'INVOICE_VERSION_CONFLICT'
}

export function invoiceContactConflictMessage(err: unknown, locale: AdminLocale): string | null {
  if (!(err instanceof AdminApiError)) return null
  const en = locale === 'en'
  if (err.status === 409) {
    switch (err.code) {
      case 'INVOICE_APPROVED':
        return en ? 'The provider approved this payment. Editing is locked.' : '支付渠道已批准付款，账单暂时无法修改。'
      case 'INVOICE_ON_HOLD':
        return en ? 'Payment is pending. Please wait for confirmation before editing.' : '付款审核中，请等待确认后再修改账单。'
      case 'INVOICE_PAID':
        return en ? 'This invoice has already been paid and cannot be edited.' : '账单已支付，无法修改。'
      case 'INVOICE_REFUNDED':
        return en ? 'This invoice has been refunded and cannot be edited.' : '账单已退款，无法修改。'
      case 'INVOICE_CANCELED':
        return en ? 'This invoice has been canceled and cannot be edited.' : '账单已作废，无法修改。'
    }
  }
  if (isInvoiceVersionConflictError(err)) {
    return en ? 'Invoice was updated elsewhere. Check the latest details before saving.' : '账单信息已被其他页面修改，请核对最新数据后再保存。'
  }
  if (err.status === 409) return en ? 'Changes could not be saved. Check the latest invoice details.' : '修改未保存，请核对最新账单信息。'
  return null
}

export function normalizeNativeSourceOrderNo(
  displayId?: number | string | null,
  orderNoFallback?: string | null
): string {
  if (displayId !== undefined && displayId !== null && String(displayId).trim() !== '') {
    return String(displayId).trim().replace(/^#/, '')
  }
  return (orderNoFallback || '').trim().replace(/^#/, '')
}

export function validateCreateShippingBillDraft(
  draft: {
    source_order_type: ShippingFeeBillSourceOrderType
    source_order_id: string
    source_order_no: string
    customer_email: string
    customer_id?: string | null
    original_shipping_method: string
    requested_shipping_method: string
    amount_usd: string
    note: string
  },
  locale: AdminLocale = 'zh-CN'
): { ok: true; payload: CreateShippingFeeBillInput } | { ok: false; error: string } {
  const isEn = locale === 'en'
  const sourceOrderId = draft.source_order_id.trim()
  const sourceOrderNo = draft.source_order_no.trim()
  const email = draft.customer_email.trim().toLowerCase()
  const originalMethod = draft.original_shipping_method.trim()
  const requestedMethod = draft.requested_shipping_method.trim()
  const note = draft.note.trim()

  if (draft.source_order_type !== 'legacy_order' && !sourceOrderId) {
    return {
      ok: false,
      error: isEn ? 'Select a valid source order first.' : '请先选择有效的来源订单。',
    }
  }
  if (!sourceOrderNo || sourceOrderNo.length > 64) {
    return {
      ok: false,
      error: isEn
        ? 'Source order number is required (1–64 characters).'
        : '请填写来源订单号（1–64 个字符）。',
    }
  }
  if (!isSimpleEmail(email)) {
    return {
      ok: false,
      error: isEn ? 'Enter a valid customer email.' : '请输入有效的客户邮箱。',
    }
  }
  if (originalMethod.length > 120) {
    return {
      ok: false,
      error: isEn
        ? 'Original shipping method must be 120 characters or fewer.'
        : '原物流方式不能超过 120 个字符。',
    }
  }
  if (!requestedMethod || requestedMethod.length > 120) {
    return {
      ok: false,
      error: isEn
        ? 'Requested shipping method is required (1–120 characters).'
        : '请填写升级/目标物流方式（1–120 个字符）。',
    }
  }
  const amountCents = parseShippingBillUsdToCents(draft.amount_usd)
  if (amountCents === null) {
    return {
      ok: false,
      error: isEn ? 'Enter a valid USD amount (max 2 decimals).' : '请输入有效的美元金额（最多两位小数）。',
    }
  }
  if (note.length > 1000) {
    return {
      ok: false,
      error: isEn ? 'Note must be 1,000 characters or fewer.' : '备注不能超过 1,000 个字符。',
    }
  }

  const payload: CreateShippingFeeBillInput = {
    source_order_type: draft.source_order_type,
    source_order_no: sourceOrderNo,
    customer_email: email,
    currency_code: 'usd',
    requested_shipping_method: requestedMethod,
    amount_cents: amountCents,
    ...(sourceOrderId ? { source_order_id: sourceOrderId } : {}),
    ...(draft.customer_id?.trim() ? { customer_id: draft.customer_id.trim() } : {}),
    ...(originalMethod ? { original_shipping_method: originalMethod } : {}),
    ...(note ? { note } : {}),
  }
  return { ok: true, payload }
}

export interface ManualInvoiceDraftItem {
  title: string
  unit_price: string
  quantity: string
  thumbnail: string
}

export function validateManualInvoiceDraft(
  draft: {
    items: ManualInvoiceDraftItem[]
    email: string
    note: string
    target_order_id?: string | null
  },
  locale: AdminLocale = 'zh-CN',
  options: { allowTargetOrder?: boolean } = {}
):
  | {
      ok: true
      payload: {
        items: ManualInvoiceItem[]
        email?: string
        note?: string
        currency_code: 'usd'
        target_order_id?: string | null
      }
      totalCents: number
    }
  | { ok: false; error: string } {
  const isEn = locale === 'en'
  if (!Array.isArray(draft.items) || draft.items.length < 1 || draft.items.length > MAX_MANUAL_INVOICE_ITEMS) {
    return {
      ok: false,
      error: isEn ? 'Add between 1 and 30 invoice items.' : '请添加 1–30 条账单明细项。',
    }
  }

  const builtItems: ManualInvoiceItem[] = []
  let totalCents = 0

  for (let i = 0; i < draft.items.length; i += 1) {
    const raw = draft.items[i]
    const title = raw.title.trim()
    if (!title || title.length > 200) {
      return {
        ok: false,
        error: isEn
          ? `Item #${i + 1}: title is required (max 200 characters).`
          : `第 ${i + 1} 项：请填写商品/项目标题（最多 200 字）。`,
      }
    }
    const unitCents = parseMajorToCents(raw.unit_price, { maxCents: MAX_MANUAL_INVOICE_TOTAL_CENTS })
    if (unitCents === null) {
      return {
        ok: false,
        error: isEn
          ? `Item #${i + 1}: enter a valid positive USD unit price (max 2 decimals).`
          : `第 ${i + 1} 项：请输入有效的正数美元单价（最多两位小数）。`,
      }
    }
    const qtyNum = Number(raw.quantity.trim())
    if (!/^\d+$/.test(raw.quantity.trim()) || !Number.isInteger(qtyNum) || qtyNum < 1 || qtyNum > 1000) {
      return {
        ok: false,
        error: isEn
          ? `Item #${i + 1}: quantity must be an integer between 1 and 1000.`
          : `第 ${i + 1} 项：数量必须为 1–1000 的整数。`,
      }
    }
    const thumbnail = raw.thumbnail.trim()
    if (thumbnail && !HTTPS_URL_RE.test(thumbnail)) {
      return {
        ok: false,
        error: isEn
          ? `Item #${i + 1}: thumbnail URL must start with https://`
          : `第 ${i + 1} 项：缩略图链接必须以 https:// 开头。`,
      }
    }
    totalCents += unitCents * qtyNum
    if (!Number.isSafeInteger(totalCents) || totalCents > MAX_MANUAL_INVOICE_TOTAL_CENTS) {
      return {
        ok: false,
        error: isEn
          ? 'Invoice total must not exceed USD 1,000,000.00.'
          : '账单总额不能超过 $1,000,000.00。',
      }
    }
    builtItems.push({
      title,
      unit_price: Number((unitCents / 100).toFixed(2)),
      quantity: qtyNum,
      ...(thumbnail ? { thumbnail } : {}),
    })
  }

  const email = draft.email.trim().toLowerCase()
  if (email && !isSimpleEmail(email)) {
    return {
      ok: false,
      error: isEn ? 'Enter a valid recipient email or leave empty.' : '请输入有效的收件邮箱，或留空。',
    }
  }
  const note = draft.note.trim()
  if (note.length > MAX_MANUAL_INVOICE_NOTE_LENGTH) {
    return {
      ok: false,
      error: isEn ? 'Note must be 2,000 characters or fewer.' : '备注不能超过 2,000 个字符。',
    }
  }

  const targetOrderId = typeof draft.target_order_id === 'string' ? draft.target_order_id.trim() : ''
  if (options.allowTargetOrder === false && targetOrderId) {
    return {
      ok: false,
      error: isEn
        ? 'Linking a payment bill to a product order is currently unavailable. Please start a fresh bill without a linked order.'
        : '当前暂不支持关联产品订单创建账单，请放弃原草稿并重新创建常规账单。',
    }
  }

  return {
    ok: true,
    totalCents,
    payload: {
      items: builtItems,
      ...(email ? { email } : {}),
      ...(note ? { note } : {}),
      currency_code: 'usd',
      ...(targetOrderId && options.allowTargetOrder !== false
        ? { target_order_id: targetOrderId }
        : {}),
    },
  }
}

// ============================================================================
// Strict sessionStorage Idempotency Key Store for Shipping Fee Bill Refunds
// NEVER swallows storage read/parse/write failures; requires read-back verification.
// ============================================================================

interface MinimalStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function getSessionStorageStrict(): MinimalStorage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage
    }
  } catch {
    return null
  }
  return null
}

const SHIPPING_BILL_REFUND_KEY_REGEX = /^shpref_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/

export function isValidShippingBillRefundSignature(sig: string): boolean {
  if (typeof sig !== 'string' || sig.length === 0 || sig !== sig.trim()) return false
  const firstSep = sig.indexOf('::')
  if (firstSep <= 0) return false
  const billId = sig.slice(0, firstSep)
  if (!billId || billId !== billId.trim() || /\s/.test(billId)) return false
  const secondSep = sig.indexOf('::', firstSep + 2)
  if (secondSep <= firstSep + 2) return false
  const amountStr = sig.slice(firstSep + 2, secondSep)
  if (!/^[1-9]\d*$/.test(amountStr)) return false
  const amountNum = Number(amountStr)
  if (!Number.isSafeInteger(amountNum) || amountNum <= 0) return false
  const reason = sig.slice(secondSep + 2)
  if (!reason || reason !== reason.trim() || reason.length > MAX_SHIPPING_BILL_REASON_LENGTH) {
    return false
  }
  return true
}

function readRefundKeyMapStrict(storage: MinimalStorage): Record<string, string> {
  let raw: string | null
  try {
    raw = storage.getItem(SHIPPING_BILL_REFUND_KEYS_STORAGE)
  } catch {
    throw new ShippingBillRefundStorageError(
      'STORAGE_UNAVAILABLE',
      'Unable to read refund idempotency storage.'
    )
  }
  // Only treat an absent key (null) as an empty store; empty/whitespace strings are corrupted!
  if (raw === null) return {}
  if (raw.trim().length === 0) {
    throw new ShippingBillRefundStorageError(
      'STORAGE_CORRUPTED',
      'Refund idempotency storage is empty or corrupted; please verify existing refunds before retrying.'
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new ShippingBillRefundStorageError(
      'STORAGE_CORRUPTED',
      'Refund idempotency storage is corrupted; please verify existing refunds before retrying.'
    )
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ShippingBillRefundStorageError(
      'STORAGE_CORRUPTED',
      'Refund idempotency storage has invalid format; please verify existing refunds before retrying.'
    )
  }
  const map: Record<string, string> = {}
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (!isValidShippingBillRefundSignature(k)) {
      throw new ShippingBillRefundStorageError(
        'STORAGE_CORRUPTED',
        'Refund idempotency storage contains a corrupted signature key; please verify existing refunds before retrying.'
      )
    }
    if (typeof v !== 'string' || !SHIPPING_BILL_REFUND_KEY_REGEX.test(v)) {
      throw new ShippingBillRefundStorageError(
        'STORAGE_CORRUPTED',
        'Existing refund idempotency entry is corrupted; please verify existing refunds before retrying.'
      )
    }
    map[k] = v
  }
  return map
}

export function buildShippingBillRefundSignature(
  billId: string,
  amountCents: number,
  reason: string
): string {
  return `${billId.trim()}::${Math.trunc(amountCents)}::${reason.trim()}`
}

export function getOrCreateShippingBillRefundKey(
  billId: string,
  amountCents: number,
  reason: string,
  storage: MinimalStorage | null = getSessionStorageStrict()
): string {
  if (!storage) {
    throw new ShippingBillRefundStorageError(
      'STORAGE_UNAVAILABLE',
      'Browser sessionStorage is unavailable; refund submission blocked.'
    )
  }
  const sig = buildShippingBillRefundSignature(billId, amountCents, reason)
  const map = readRefundKeyMapStrict(storage)
  if (map[sig]) return map[sig]

  const key = `shpref_${generateLowercaseUuid()}`
  const nextMap = { ...map, [sig]: key }
  try {
    storage.setItem(SHIPPING_BILL_REFUND_KEYS_STORAGE, JSON.stringify(nextMap))
  } catch {
    throw new ShippingBillRefundStorageError(
      'STORAGE_WRITE_FAILED',
      'Failed to persist refund idempotency key to sessionStorage (quota exceeded or blocked).'
    )
  }

  // Strict read-back verification before allowing network POST
  const verified = readRefundKeyMapStrict(storage)
  if (verified[sig] !== key) {
    throw new ShippingBillRefundStorageError(
      'STORAGE_WRITE_FAILED',
      'Refund idempotency key read-back verification failed.'
    )
  }
  return key
}

export function clearShippingBillRefundKey(
  billId: string,
  amountCents: number,
  reason: string,
  storage: MinimalStorage | null = getSessionStorageStrict()
): void {
  if (!storage) return
  const sig = buildShippingBillRefundSignature(billId, amountCents, reason)
  try {
    const raw = storage.getItem(SHIPPING_BILL_REFUND_KEYS_STORAGE)
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, string>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !(sig in parsed)) return
    delete parsed[sig]
    storage.setItem(SHIPPING_BILL_REFUND_KEYS_STORAGE, JSON.stringify(parsed))
  } catch {
    // Best-effort cleanup after confirmed completion
  }
}

export function translateShippingBillStatus(
  status: ShippingFeeBillStatus | string,
  locale: AdminLocale = 'zh-CN'
): string {
  const zh: Record<string, string> = {
    unpaid: '待支付',
    paid: '已支付',
    cancelled: '已作废',
    refunded: '已退款',
  }
  const en: Record<string, string> = {
    unpaid: 'Unpaid',
    paid: 'Paid',
    cancelled: 'Cancelled',
    refunded: 'Refunded',
  }
  return (locale === 'en' ? en[status] : zh[status]) ?? status
}

export function translateSourceOrderType(
  type: ShippingFeeBillSourceOrderType | string,
  locale: AdminLocale = 'zh-CN'
): string {
  const zh: Record<string, string> = {
    native_order: '现货标品单',
    custom_order: '定制单',
    legacy_order: '老系统历史单',
  }
  const en: Record<string, string> = {
    native_order: 'Standard Order',
    custom_order: 'Custom Order',
    legacy_order: 'Legacy Order',
  }
  return (locale === 'en' ? en[type] : zh[type]) ?? type
}

export function canChangeManualInvoice(status: string): boolean {
  return status === 'unpaid' || status === 'failed'
}

export function translateManualInvoiceStatus(
  status: string,
  locale: AdminLocale = 'zh-CN',
  reason?: string
): string {
  const zh: Record<string, string> = {
    unpaid: '待支付',
    failed: '支付失败',
    on_hold: reason === 'echeck' ? 'PayPal 电子支票待清算' : '付款审核中',
    approved: '支付已批准，待入账',
    refunded: '已退款',
    paid: '已支付',
    canceled: '已作废',
    cancelled: '已作废',
  }
  const en: Record<string, string> = {
    unpaid: 'Unpaid',
    failed: 'Payment Failed',
    on_hold: reason === 'echeck' ? 'PayPal eCheck Pending' : 'Payment Pending',
    approved: 'Payment Approved',
    refunded: 'Refunded',
    paid: 'Paid',
    canceled: 'Canceled',
    cancelled: 'Canceled',
  }
  return (locale === 'en' ? en[status] : zh[status]) ?? (locale === 'en' ? 'Unknown' : '状态未知')
}

const PLACEHOLDER_RE = /^[-—–]+$/
const NUMERIC_ORDER_RE = /^(?:#|INV-)?([1-9]\d*)$/i
const FORMAL_SHIPPING_BILL_RE = /^SHP-(?:\d+|\d{8}-[0-9A-F]{12})$/i
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEX_RANDOM_RE = /^[0-9a-f]{24,}$/i
const INTERNAL_PREFIX_RE =
  /^(?:cc|co|ord|order|cart|payses|paycol|pi|pay|shp|opi|opl|upi|d4u_pi|d4u_ci|cus|evt|delivery)_[A-Za-z0-9_-]+$/i
const INTERNAL_HYPHEN_ID_RE = /^(?:cc|co)-[0-9a-f-]{16,}$/i
const OPAQUE_RANDOM_TOKEN_RE = /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9_-]{24,}$/

function rawRefString(value?: string | number | null): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Mirrors apps/web `isInternalPaymentRef` and additionally blocks Medusa / gateway
 * native IDs (ord_, cart_, payses_, pi_, pay_, bare UUIDs, long opaque random tokens)
 * so customer-facing emails never expose internal identifiers.
 */
export function isInternalCustomerOrderRef(value?: string | number | null): boolean {
  const trimmed = rawRefString(value)
  if (!trimmed || PLACEHOLDER_RE.test(trimmed)) return true
  const candidate = trimmed.replace(/^#/, '')
  if (!candidate || PLACEHOLDER_RE.test(candidate)) return true
  if (FORMAL_SHIPPING_BILL_RE.test(candidate)) return false
  return (
    UUID_RE.test(candidate) ||
    HEX_RANDOM_RE.test(candidate) ||
    INTERNAL_PREFIX_RE.test(candidate) ||
    INTERNAL_HYPHEN_ID_RE.test(candidate) ||
    OPAQUE_RANDOM_TOKEN_RE.test(candidate)
  )
}

/**
 * Formats a customer-visible order reference (excluding shipping bill codes):
 * - pure digits, `#200125`, or `INV-200125` -> `#200125`
 * - formal business order numbers like `CD26DEC1649` -> `CD26DEC1649`
 * - internal/native IDs or empty values -> `null`
 */
export function formatCustomerOrderNo(value?: string | number | null): string | null {
  if (isInternalCustomerOrderRef(value)) return null
  const trimmed = rawRefString(value)
  const numeric = trimmed.match(NUMERIC_ORDER_RE)
  if (numeric) return '#' + numeric[1]
  const normalized = trimmed.replace(/^#/, '')
  if (!normalized || FORMAL_SHIPPING_BILL_RE.test(normalized)) return null
  return normalized
}

/** Formats a customer-visible order label (`Order #200125` or `Order CD26DEC1649`), or `null` if internal. */
export function formatCustomerOrderLabel(value?: string | number | null): string | null {
  const formatted = formatCustomerOrderNo(value)
  return formatted ? `Order ${formatted}` : null
}

/**
 * Formats a customer-visible shipping fee bill number aligned with storefront `/pay`:
 * formal `SHP-YYYYMMDD-HEX` (and `SHP-<digits>`) remain visible; internal `shp_...` / UUIDs return `null`.
 */
export function formatCustomerShippingBillNo(value?: string | number | null): string | null {
  if (isInternalCustomerOrderRef(value)) return null
  const normalized = rawRefString(value).replace(/^#/, '')
  return normalized || null
}

/**
 * Returns the sanitized value for customer email template variable `{{ORDER_ID}}`
 * (`200125` for `INV-200125`/`#200125`/`200125`, `CD26DEC1649`, `SHP-...`, or `''` when internal/absent).
 */
export function formatCustomerTemplateOrderId(value?: string | number | null): string {
  if (isInternalCustomerOrderRef(value)) return ''
  const trimmed = rawRefString(value)
  const numeric = trimmed.match(NUMERIC_ORDER_RE)
  if (numeric) return numeric[1]
  return trimmed.replace(/^#/, '')
}

/** Drops item labels that are empty or accidentally contain a raw internal ID (e.g. `CO_<uuid>`). */
export function sanitizeCustomerItemLabel(value?: string | null): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed || isInternalCustomerOrderRef(trimmed)) return null
  return trimmed
}

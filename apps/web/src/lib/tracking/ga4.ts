import {
  isSensitiveTrackingValue,
  scrubFreeTextPrivacy,
} from './attribution.ts'
import {
  GA4_ONLY_EVENTS, CONTACT_PLACEMENTS, getRuntimeTrackingConfig, isGaClientId, isGaSessionId,
  CHAT_HISTORY_BLOCKED_PATH, resolveChatHistoryClick, isContactWidgetMetadata,
  metaProductContentId, resolveRuntimeChannelState,
  sanitizeCustomDepositPlacement,
  sanitizePaymentAttemptBucket,
  sanitizePaymentAuthState,
  sanitizePaymentCardViewState,
  sanitizePaymentFailureCode,
  sanitizePaymentFailureStage,
  sanitizePaymentOrderSource,
  sanitizePaymentType,
  type DispatchedWebEvent,
  type Ga4AdapterConfig,
  type WebTrackingAdapter,
} from './types.ts'

export const GA4_SCRIPT_ORIGIN = 'https://www.googletagmanager.com'

/**
 * Intentionally narrowed, least-privilege incremental CSP origins for direct
 * Google Analytics 4 (`gtag.js`) delivery.
 *
 * NOTE (P2-A8): This is an APPLICATION INCREMENTAL allowlist only — merge it
 * into the edge (Nginx / Cloudflare) full base CSP alongside `'self'`, R2 CDN,
 * Google Sign-In, PayPal, and Oceanpayment. Broad `*.google.com` (listed in
 * Google's general CSP guide for regional endpoints / Google Signals) is
 * intentionally omitted here by least-privilege; if Google Signals or specific
 * regional probing is enabled in production, add only the verified origin(s) in
 * the edge base CSP and validate the merged policy in staging.
 */
export const GA4_CSP_ALLOWLIST = {
  scriptSrc: ['https://www.googletagmanager.com'],
  connectSrc: [
    'https://www.google-analytics.com',
    'https://*.google-analytics.com',
    'https://*.analytics.google.com',
    'https://www.googletagmanager.com',
  ],
  imgSrc: [
    'https://www.google-analytics.com',
    'https://*.google-analytics.com',
    'https://www.googletagmanager.com',
  ],
} as const

export const GA4_REDACTED_PAY_PATH = '/pay/[redacted]'
export const GA4_REDACTED_PAYIT_PATH = '/payit/[redacted]'
export const GA4_REDACTED_ORDER_PAY_PATH = '/checkout/order-pay/[redacted]'
export const GA4_REDACTED_CUSTOM_ORDER_PATH = '/account/custom-orders/[redacted]'
export const GA4_REDACTED_ACCOUNT_ORDER_PATH = '/account/orders/[redacted]'
export const GA4_REDACTED_SHARE_COLLECTION_PATH = '/share-collection'

/**
 * Strict GA4 Measurement ID format: `G-` followed by 4–20 ASCII alphanumerics.
 * Leading and trailing ASCII whitespace is trimmed before validation; interior
 * whitespace, hyphens (`G---`), underscores, and placeholder strings are rejected.
 */
const GA4_MEASUREMENT_ID_PATTERN = /^G-[A-Z0-9]{4,20}$/i
const GA4_SCRIPT_ATTR = 'data-d4u-ga4'
const GA4_INIT_SYMBOL = Symbol.for('d4u.web.tracking.ga4.initialized')
const GA4_NAV_STATE_SYMBOL = Symbol.for('d4u.web.tracking.ga4.navState')

const SECRET_LIKE_PATTERN =
  /(?:sk|rk)_(?:live|test)_|(?:api[_-]?key|password|secret|token)\s*[:=]|\bbearer\s+[A-Za-z0-9._-]{12,}/i
const EMBEDDED_SENSITIVE_KV_PATTERN =
  /(?:^|[?&#\s])(?:token|key|code|email|mail|phone|tel|secret|password|passwd|pwd|auth|session|next|redirect|returnTo)\s*=/i
const EMBEDDED_PRIVATE_PATH_PATTERN =
  /(?:^|[\s?&=#]|https?:\/\/[^/\s]+)\/(?:pay|payit|account|checkout|share-collection|invoices|payment-cards|auth|reset-password)(?:\/|$|[?#])/i
const PRIVATE_SEGMENT_SET = new Set([
  'pay',
  'payit',
  'account',
  'checkout',
  'share-collection',
  'invoices',
  'payment-cards',
  'auth',
  'reset-password',
])

/**
 * Strict allowlist of public marketing / catalog query parameters permitted in
 * GA4 `page_location`. All other query keys (including `next`, `redirect`,
 * `returnTo`, `q`, `token`, `key`, `code`, `email`, `phone`, and unknown params)
 * are dropped unconditionally.
 */
export const GA4_ALLOWED_QUERY_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_adset',
  'utm_term',
  'page',
  'sort',
  'category',
])

const PAY_TOKEN_PATH_PATTERN = /^\/pay\/.+/i
const PAY_ROOT_PATH_PATTERN = /^\/pay\/?$/i
const PAYIT_TOKEN_PATH_PATTERN = /^\/payit\/.+/i
const PAYIT_ROOT_PATH_PATTERN = /^\/payit\/?$/i
const ORDER_PAY_PATH_PATTERN = /^\/checkout\/order-pay\/.+/i
const ACCOUNT_CUSTOM_ORDER_DETAIL_PATTERN = /^\/account\/custom-orders\/.+/i
const ACCOUNT_ORDER_DETAIL_PATTERN = /^\/account\/orders\/.+/i
const SHARE_COLLECTION_PATH_PATTERN = /^\/share-collection(?:\/.*)?$/i
const PRIVATE_ROUTE_PREFIX_PATTERN =
  /^\/(?:pay|payit|account|preview\/landing|preview\/category|checkout|share-collection|invoices|payment-cards|auth|reset-password)(?:\/|$)/i
const SEARCH_PATH_PATTERN = /^\/search(?:\/|$)/i

const ALLOWED_GA4_EVENTS = new Set<DispatchedWebEvent['event_name']>([
  ...GA4_ONLY_EVENTS,
  'contact', 'open_contact_widget', 'add_payment_info',
  'page_view',
  'view_item',
  'search',
  'add_to_wishlist',
  'lead',
  'add_to_cart',
  'begin_checkout',
  'payment_card_viewed',
])

/**
 * Strict allowlist of storefront `page_type` enum values permitted in GA4 events.
 */
export const ALLOWED_GA4_PAGE_TYPES = new Set([
  'home',
  'pdp',
  'pdp_standard',
  'pdp_custom',
  'category',
  'tag',
  'brand',
  'shop',
  'search',
  'search_results',
  'header_search',
  'cart',
  'checkout',
  'payment_card',
  'payment_card_custom',
  'payment_card_invoice',
  'contact',
  'product', ...CONTACT_PLACEMENTS,
  'contact_channel',
  'custom_inquiry',
  'newsletter',
  'product_question',
  'timeline',
  'account',
  'share_collection',
  'content',
])

const FORBIDDEN_PAYMENT_REF_PREFIX_PATTERN =
  /^(?:rt|pc|inv|tok|token|sec|secret|key|sess|auth|pay|bearer)_/i
const SAFE_PUBLIC_PAYMENT_CARD_NO_PATTERN = /^PC-\d{4}-\d{1,8}$/i
const SAFE_SHORT_PUBLIC_PAYMENT_REF_PATTERN = /^(?:card|ord|order)_[A-Za-z0-9_-]{1,20}$/i
const OPAQUE_SECRET_TOKEN_PATTERN = /^[A-Za-z0-9_-]{28,}$/

export type GtagFunction = (...args: unknown[]) => void

export async function readGaIds(measurement: string) {
  const gtag = typeof window === 'undefined' ? undefined : (window as Ga4BrowserWindow).gtag
  if (!gtag || !isValidGa4MeasurementId(measurement)) return {}
  function get(field: 'session_id' | 'client_id') {
    return new Promise<string | undefined>(resolve => {
      const timer = setTimeout(() => resolve(undefined), 1200)
      try {
        gtag!('get', measurement, field, (value: unknown) => {
          clearTimeout(timer)
          const raw = typeof value === 'number' ? String(value) : value
          resolve((field === 'session_id' ? isGaSessionId(raw) : isGaClientId(raw)) ? raw as string : undefined)
        })
      } catch {
        clearTimeout(timer)
        resolve(undefined)
      }
    })
  }
  const [gaClientId, gaSessionId] = await Promise.all([get('client_id'), get('session_id')])
  return { gaClientId, gaSessionId }
}

interface Ga4NavigationReferrerState {
  currentPageTemplate?: string
  currentNavReferrer?: string
}

interface Ga4BrowserWindow {
  dataLayer?: unknown[]
  gtag?: GtagFunction
  location?: {
    href?: string
    origin?: string
    pathname?: string
    search?: string
  }
  [GA4_INIT_SYMBOL]?: Set<string>
  [GA4_NAV_STATE_SYMBOL]?: Ga4NavigationReferrerState
}

export interface Ga4EcommerceItem {
  item_id: string
  quantity: number
  price?: number
  item_name?: string
  item_variant?: string
  item_category?: string
}

export interface Ga4MappedEvent {
  name: string
  params: Record<string, unknown>
}

export interface Ga4RuntimeOverrides {
  getWindow?: () => Ga4BrowserWindow | null
  getDocument?: () => Document | null
  readEnv?: (env?: Record<string, string | undefined>) => {
    ga4MeasurementId?: string
    ga4DebugMode?: string
  }
}

export function isValidGa4MeasurementId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return GA4_MEASUREMENT_ID_PATTERN.test(trimmed)
}

/**
 * Converts integer minor currency units (cents) into GA4 major decimal currency.
 * - Valid `$0.00` standard prices (`0`) are preserved as `0`.
 * - Missing/undefined prices (e.g. deposit-only custom products without an estimate)
 *   return `undefined` so `price` / `value` are omitted cleanly.
 */
export function centsToGa4Amount(cents: unknown): number | undefined {
  if (typeof cents !== 'number' || !Number.isSafeInteger(cents) || cents < 0) {
    return undefined
  }
  return Math.round(cents) / 100
}

/**
 * Strips PII (emails, phone numbers, secret patterns, private payment URLs)
 * before any string value is sent to GA4.
 */
export function sanitizeGa4Text(value: unknown, maxLength = 128): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (trimmed.includes('@') || SECRET_LIKE_PATTERN.test(trimmed)) {
    return undefined
  }
  const scrubbed = scrubFreeTextPrivacy(trimmed).slice(0, maxLength).trim()
  if (!scrubbed || scrubbed.includes('@') || SECRET_LIKE_PATTERN.test(scrubbed)) {
    return undefined
  }
  return scrubbed
}

function sanitizeGa4PageType(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const lower = value.trim().toLowerCase()
  return ALLOWED_GA4_PAGE_TYPES.has(lower) ? lower : undefined
}

function isSuspectedOpaqueToken(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return true
  if (FORBIDDEN_PAYMENT_REF_PREFIX_PATTERN.test(trimmed)) return true
  if (SECRET_LIKE_PATTERN.test(trimmed)) return true
  if (OPAQUE_SECRET_TOKEN_PATTERN.test(trimmed)) return true
  return false
}

/**
 * Validates a payment card / invoice reference for GA4 `payment_card_viewed`.
 * Rejects opaque high-entropy tokens (e.g. 43-char tokens) and secret prefixes
 * (`rt_`, `pc_`, `inv_`, `tok_`, `sec_`, etc.), accepting only known safe public
 * card numbers (`PC-YYYY-NNN`) or short non-secret public refs (`card_*` / `ord_*`).
 */
export function sanitizeSafePaymentCardRef(value: unknown): string | undefined {
  const clean = sanitizeGa4Text(value, 64)
  if (!clean) return undefined
  if (isSuspectedOpaqueToken(clean)) return undefined
  if (
    SAFE_PUBLIC_PAYMENT_CARD_NO_PATTERN.test(clean) ||
    SAFE_SHORT_PUBLIC_PAYMENT_REF_PATTERN.test(clean)
  ) {
    return clean
  }
  return undefined
}

function decodeQueryValueSafely(raw: string): string | null {
  let current = raw
  for (let pass = 0; pass < 2; pass += 1) {
    if (!current.includes('%')) break
    try {
      const next = decodeURIComponent(current)
      if (next === current) break
      current = next
    } catch {
      return null
    }
  }
  return current
}

function containsSensitiveQueryPayload(rawValue: string): boolean {
  if (isSensitiveTrackingValue(rawValue)) return true
  const decoded = decodeQueryValueSafely(rawValue)
  if (decoded === null) return true
  const collapsed = decoded
    .replace(/[\x00-\x1f\x7f-\x9f]/g, '')
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-')
    .replace(/[\u00A0\u1680\u2000-\u200B\u202F\u205F\u3000]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!collapsed) return true
  if (
    collapsed.includes('@') ||
    SECRET_LIKE_PATTERN.test(collapsed) ||
    EMBEDDED_SENSITIVE_KV_PATTERN.test(collapsed) ||
    EMBEDDED_PRIVATE_PATH_PATTERN.test(collapsed)
  ) {
    return true
  }
  return false
}

function sanitizeAllowedQueryParamValue(key: string, rawValue: string): string | undefined {
  const trimmed = rawValue.trim()
  if (!trimmed) return undefined
  if (containsSensitiveQueryPayload(trimmed)) return undefined

  if (key === 'page') {
    return /^[1-9]\d{0,4}$/.test(trimmed) ? trimmed : undefined
  }
  if (key === 'sort') {
    return /^[a-z0-9_-]{1,32}$/i.test(trimmed) ? trimmed : undefined
  }
  if (key === 'category') {
    // Strict category slug only: NEVER starts with `/`, NEVER contains private route segments.
    if (
      trimmed.startsWith('/') ||
      trimmed.includes('..') ||
      !/^[a-z0-9][a-z0-9_-]{0,63}(?:\/[a-z0-9][a-z0-9_-]{0,63}){0,3}$/i.test(trimmed)
    ) {
      return undefined
    }
    const segments = trimmed.toLowerCase().split('/')
    if (segments.some((seg) => PRIVATE_SEGMENT_SET.has(seg))) {
      return undefined
    }
    return trimmed
  }

  // utm_* values: disallow embedded URLs, leading path slashes, or query fragments.
  const decoded = decodeQueryValueSafely(trimmed)
  if (
    decoded === null ||
    decoded.startsWith('/') ||
    decoded.includes('?') ||
    decoded.includes('://')
  ) {
    return undefined
  }
  return trimmed.slice(0, 64)
}

function normalizeRouteTemplate(rawPath: string): {
  page_path: string
  isPayRoute: boolean
  isPrivateRoute: boolean
} {
  let normalized = rawPath || '/'
  if (!normalized.startsWith('/')) {
    normalized = `/${normalized}`
  }
  // Collapse duplicate slashes.
  normalized = normalized.replace(/\/{2,}/g, '/')

  if (PAY_TOKEN_PATH_PATTERN.test(normalized)) {
    return { page_path: GA4_REDACTED_PAY_PATH, isPayRoute: true, isPrivateRoute: true }
  }
  if (PAY_ROOT_PATH_PATTERN.test(normalized)) {
    return { page_path: '/pay', isPayRoute: true, isPrivateRoute: true }
  }
  if (PAYIT_TOKEN_PATH_PATTERN.test(normalized)) {
    return { page_path: GA4_REDACTED_PAYIT_PATH, isPayRoute: true, isPrivateRoute: true }
  }
  if (PAYIT_ROOT_PATH_PATTERN.test(normalized)) {
    return { page_path: '/payit', isPayRoute: true, isPrivateRoute: true }
  }
  if (ORDER_PAY_PATH_PATTERN.test(normalized)) {
    return {
      page_path: GA4_REDACTED_ORDER_PAY_PATH,
      isPayRoute: true,
      isPrivateRoute: true,
    }
  }
  if (/^\/account\/messages\/notice\//i.test(normalized)) {
    return { page_path: '/account/messages/notice/[redacted]', isPayRoute: false, isPrivateRoute: true }
  }
  if (ACCOUNT_CUSTOM_ORDER_DETAIL_PATTERN.test(normalized)) {
    return {
      page_path: GA4_REDACTED_CUSTOM_ORDER_PATH,
      isPayRoute: false,
      isPrivateRoute: true,
    }
  }
  if (ACCOUNT_ORDER_DETAIL_PATTERN.test(normalized)) {
    return {
      page_path: GA4_REDACTED_ACCOUNT_ORDER_PATH,
      isPayRoute: false,
      isPrivateRoute: true,
    }
  }
  if (SHARE_COLLECTION_PATH_PATTERN.test(normalized)) {
    return {
      page_path: GA4_REDACTED_SHARE_COLLECTION_PATH,
      isPayRoute: false,
      isPrivateRoute: true,
    }
  }

  const safeSegments = normalized.split('/').map((segment) => {
    if (!segment) return ''
    let decoded = segment
    try {
      decoded = decodeURIComponent(segment)
    } catch {
      decoded = segment
    }
    if (decoded.includes('@') || SECRET_LIKE_PATTERN.test(decoded)) {
      return '[redacted]'
    }
    return segment
  })
  const pagePath = safeSegments.join('/') || '/'
  const isPrivateRoute = PRIVATE_ROUTE_PREFIX_PATTERN.test(pagePath)
  return { page_path: pagePath, isPayRoute: false, isPrivateRoute }
}

/**
 * Sanitizes any path or full URL for GA4 `page_path` and `page_location`:
 * - Replaces all private dynamic segments with route templates:
 *   `/pay/[redacted]`, `/payit/[redacted]`, `/checkout/order-pay/[redacted]`,
 *   `/account/custom-orders/[redacted]`, `/account/orders/[redacted]`,
 *   `/share-collection`.
 * - Strips ALL query parameters on private/sensitive routes.
 * - On public routes, applies a strict allowlist (`utm_*`, `page`, `sort`, `category`)
 *   with deduplication and per-key validation; drops `next`, `redirect`, `q`, tokens,
 *   emails, and all unknown parameters.
 */
export function sanitizeGa4PageLocation(
  rawUrlOrPath: string | null | undefined,
  fallbackOrigin?: string
): {
  page_path: string
  page_location: string
  isPayRoute: boolean
  isPrivateRoute: boolean
  hasSearchQuery: boolean
} {
  const safeFallbackOrigin =
    fallbackOrigin && /^https?:\/\/[^/\s]+$/i.test(fallbackOrigin)
      ? fallbackOrigin.replace(/\/+$/, '')
      : ''
  const parseBase = safeFallbackOrigin || 'https://d4u.invalid'

  let parsed: URL
  try {
    const raw = (rawUrlOrPath || '/').trim() || '/'
    parsed = new URL(raw, parseBase)
  } catch {
    const pagePath = '/'
    return {
      page_path: pagePath,
      page_location: safeFallbackOrigin ? `${safeFallbackOrigin}${pagePath}` : pagePath,
      isPayRoute: false,
      isPrivateRoute: false,
      hasSearchQuery: false,
    }
  }

  const resolvedOrigin =
    parsed.origin && parsed.origin !== 'https://d4u.invalid' && parsed.origin !== 'null'
      ? parsed.origin
      : safeFallbackOrigin

  const hasSearchQuery = Boolean((parsed.searchParams.get('q') ?? '').trim())
  const { page_path: pagePath, isPayRoute, isPrivateRoute } = normalizeRouteTemplate(
    parsed.pathname || '/'
  )

  if (isPrivateRoute) {
    return {
      page_path: pagePath,
      page_location: resolvedOrigin ? `${resolvedOrigin}${pagePath}` : pagePath,
      isPayRoute,
      isPrivateRoute,
      hasSearchQuery,
    }
  }

  const safeParams = new URLSearchParams()
  const seenKeys = new Set<string>()
  for (const [rawKey, rawValue] of parsed.searchParams.entries()) {
    const key = rawKey.trim().toLowerCase()
    if (!GA4_ALLOWED_QUERY_PARAMS.has(key) || seenKeys.has(key)) continue
    const cleanVal = sanitizeAllowedQueryParamValue(key, rawValue)
    if (!cleanVal) continue
    seenKeys.add(key)
    safeParams.append(key, cleanVal)
  }

  const safeQuery = safeParams.toString()
  const locationPath = safeQuery ? `${pagePath}?${safeQuery}` : pagePath
  return {
    page_path: pagePath,
    page_location: resolvedOrigin ? `${resolvedOrigin}${locationPath}` : locationPath,
    isPayRoute,
    isPrivateRoute,
    hasSearchQuery,
  }
}

/**
 * Produces an explicit, privacy-safe `page_referrer` string (never `undefined`,
 * so GA4 never falls back to reading raw `document.referrer`):
 * - Returns `""` on isolated payment/private destinations or private/unknown referrers.
 * - Same-origin referrers keep ONLY the sanitized route template (zero query/token/code).
 * - Cross-origin HTTPS/HTTP referrers keep ONLY the trusted `origin` (no path/query/hash).
 */
export function sanitizeGa4Referrer(
  rawReferrer: string | null | undefined,
  options: {
    currentOrigin?: string
    destinationIsPrivate?: boolean
    previousSanitizedPath?: string
  } = {}
): string {
  if (options.destinationIsPrivate) {
    return ''
  }

  const cleanOrigin =
    options.currentOrigin && /^https?:\/\/[^/\s]+$/i.test(options.currentOrigin)
      ? options.currentOrigin.replace(/\/+$/, '')
      : ''

  if (options.previousSanitizedPath) {
    const prev = normalizeRouteTemplate(options.previousSanitizedPath)
    if (prev.isPrivateRoute) return ''
    return cleanOrigin ? `${cleanOrigin}${prev.page_path}` : prev.page_path
  }

  if (typeof rawReferrer !== 'string' || !rawReferrer.trim()) {
    return ''
  }

  let parsed: URL
  try {
    parsed = new URL(rawReferrer.trim())
  } catch {
    return ''
  }

  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.username ||
    parsed.password ||
    !parsed.hostname
  ) {
    return ''
  }

  if (cleanOrigin && parsed.origin.toLowerCase() === cleanOrigin.toLowerCase()) {
    const sameOrigin = normalizeRouteTemplate(parsed.pathname || '/')
    if (sameOrigin.isPrivateRoute) return ''
    return `${parsed.origin}${sameOrigin.page_path}`
  }

  // External referrer: keep origin ONLY (strip path, query, hash).
  return parsed.origin
}

/**
 * Produces an explicit, privacy-safe `page_title` string (never `undefined`,
 * so GA4 never falls back to reading raw `document.title` containing search queries/emails):
 * - Sensitive routes (`/pay*`, `/payit*`, `/account*`, `/checkout*`, `/share-collection*`)
 *   and search views (`/search`, `/shop?q=...`) ALWAYS receive fixed safe titles.
 * - Other public routes sanitize `document.title` and fall back to `"365D4U Store"`.
 */
export function resolveSafeGa4PageTitle(
  pagePath: string,
  rawTitle: string | null | undefined,
  options: { hasSearchQuery?: boolean } = {}
): string {
  const clean = (pagePath || '/').split(/[?#]/, 1)[0] || '/'
  if (
    PAY_TOKEN_PATH_PATTERN.test(clean) ||
    PAY_ROOT_PATH_PATTERN.test(clean) ||
    PAYIT_TOKEN_PATH_PATTERN.test(clean) ||
    PAYIT_ROOT_PATH_PATTERN.test(clean) ||
    ORDER_PAY_PATH_PATTERN.test(clean)
  ) {
    return 'Payment'
  }
  if (/^\/checkout(?:\/|$)/i.test(clean)) {
    return 'Checkout'
  }
  if (/^\/account(?:\/|$)/i.test(clean)) {
    return 'Account'
  }
  if (SHARE_COLLECTION_PATH_PATTERN.test(clean)) {
    return 'Shared Collection'
  }
  if (SEARCH_PATH_PATTERN.test(clean) || (clean === '/shop' && options.hasSearchQuery)) {
    return 'Search'
  }

  if (typeof rawTitle === 'string') {
    const trimmed = rawTitle.trim().replace(/\s+/g, ' ')
    if (trimmed) {
      const sanitized = sanitizeGa4Text(trimmed, 120)
      // Reject titles that were altered by PII scrubbing (e.g. contained phone/email/pay URL).
      if (sanitized && sanitized === trimmed.slice(0, 120).trim()) {
        return sanitized
      }
    }
  }
  return '365D4U Store'
}

// Checkout confirms free options only. Never relay arbitrary method text, which
// could include a destination or recipient even after email/phone scrubbing.
const SHIPPING_TIERS = [
  'Free shipping', 'Free shipping (orders $300+)', 'Free Insured Express Delivery',
  'Free Express', 'Standard Insured Delivery', 'Standard Delivery', 'Express Delivery',
  'Standard', 'Express',
]

export function safeShippingTier(name: unknown): string {
  const label = typeof name === 'string' ? name.trim().toLowerCase() : ''
  return SHIPPING_TIERS.find(tier => tier.toLowerCase() === label) ?? 'Free shipping'
}

function mapItemsToGa4(
  event: DispatchedWebEvent,
  options: { rejectOpaqueIds?: boolean; omitVariant?: boolean; includeItemNames?: boolean } = {}
): { items: Ga4EcommerceItem[]; allItemsHavePrice: boolean; itemsTotalCents: number } {
  if (!Array.isArray(event.items) || event.items.length === 0) {
    return { items: [], allItemsHavePrice: false, itemsTotalCents: 0 }
  }
  const singleTitle =
    event.items.length === 1 ? sanitizeGa4Text(event.properties.title, 128) : undefined
  const category =
    typeof event.properties.is_custom === 'boolean'
      ? event.properties.is_custom
        ? 'custom_quote'
        : 'standard'
      : undefined

  const out: Ga4EcommerceItem[] = []
  let allItemsHavePrice = true
  let itemsTotalCents = 0

  for (const raw of event.items.slice(0, 100)) {
    const itemId = sanitizeGa4Text(raw.item_id, 128)
    if (!itemId) continue
    if (options.rejectOpaqueIds && isSuspectedOpaqueToken(itemId)) {
      continue
    }
    const quantity =
      typeof raw.quantity === 'number' && Number.isSafeInteger(raw.quantity) && raw.quantity >= 1
        ? raw.quantity
        : 1
    const price = centsToGa4Amount(raw.price_cents)
    if (
      typeof raw.price_cents === 'number' &&
      Number.isSafeInteger(raw.price_cents) &&
      raw.price_cents >= 0
    ) {
      itemsTotalCents += raw.price_cents * quantity
    } else {
      allItemsHavePrice = false
    }
    let variant = options.omitVariant ? undefined : sanitizeGa4Text(raw.sku, 128)
    if (variant && options.rejectOpaqueIds && isSuspectedOpaqueToken(variant)) {
      variant = undefined
    }

    const title = options.includeItemNames ? sanitizeGa4Text(raw.item_name, 128) : singleTitle
    out.push({
      item_id: itemId,
      quantity,
      ...(title ? { item_name: title } : {}),
      ...(variant ? { item_variant: variant } : {}),
      ...(category ? { item_category: category } : {}),
      ...(price !== undefined ? { price } : {}),
    })
  }
  return {
    items: out,
    allItemsHavePrice: out.length > 0 && allItemsHavePrice,
    itemsTotalCents,
  }
}

function resolveEventLocation(
  event: DispatchedWebEvent,
  context?: { href?: string; origin?: string }
): {
  page_path: string
  page_location: string
  isPayRoute: boolean
  isPrivateRoute: boolean
  hasSearchQuery: boolean
} {
  const isPaymentCardEvent =
    event.event_name === 'payment_card_viewed' ||
    (typeof event.metadata.page_type === 'string' &&
      event.metadata.page_type.startsWith('payment_card'))

  if (isPaymentCardEvent) {
    return sanitizeGa4PageLocation(GA4_REDACTED_PAY_PATH, context?.origin)
  }

  const propPath =
    typeof event.properties.path_group === 'string'
      ? event.properties.path_group
      : typeof event.properties.path === 'string'
        ? event.properties.path
        : undefined

  if (propPath) {
    const fromProp = sanitizeGa4PageLocation(propPath, context?.origin)
    if (context?.href && !fromProp.isPrivateRoute) {
      const fromHref = sanitizeGa4PageLocation(context.href, context.origin)
      if (fromHref.page_path === fromProp.page_path) {
        return fromHref
      }
    }
    return fromProp
  }

  return sanitizeGa4PageLocation(context?.href ?? '/', context?.origin)
}

/**
 * Maps a unified first-party `DispatchedWebEvent` into a GA4 Recommended
 * Ecommerce / Analytics event payload with strict PII, query allowlist,
 * explicit `page_referrer`, explicit `page_title`, and `/pay/*` redaction.
 */
export function mapWebEventToGa4(
  event: DispatchedWebEvent,
  context?: {
    href?: string
    origin?: string
    title?: string
    referrer?: string
    previousSanitizedPath?: string
    resolvedPageReferrer?: string
  }
): Ga4MappedEvent | null {
  if (!ALLOWED_GA4_EVENTS.has(event.event_name)) {
    return null
  }

  const loc = resolveEventLocation(event, context)
  const pageType = sanitizeGa4PageType(event.metadata.page_type)
  const currency =
    typeof event.currency === 'string' && /^[A-Za-z]{3}$/.test(event.currency.trim())
      ? event.currency.trim().toUpperCase()
      : 'USD'
  const eventValue = centsToGa4Amount(event.value_cents)
  const pageTitle = resolveSafeGa4PageTitle(loc.page_path, context?.title, {
    hasSearchQuery: loc.hasSearchQuery || event.event_name === 'search',
  })
  const pageReferrer = loc.isPrivateRoute
    ? ''
    : context?.resolvedPageReferrer !== undefined
      ? context.resolvedPageReferrer
      : sanitizeGa4Referrer(context?.referrer, {
          currentOrigin: context?.origin,
          destinationIsPrivate: loc.isPrivateRoute,
          previousSanitizedPath: context?.previousSanitizedPath,
        })

  const baseParams: Record<string, unknown> = {
    page_path: loc.page_path,
    page_location: loc.page_location,
    page_title: pageTitle,
    page_referrer: pageReferrer,
    ...(pageType ? { page_type: pageType } : {}),
  }

  const productParams = () => {
    const item_id = metaProductContentId(event.metadata.product_id)
    const item_name = sanitizeGa4Text(event.properties.item_name, 100)
    const { pricing_mode } = event.metadata
    return { ...(item_id && { item_id }), ...(item_name && { item_name }),
      ...(pricing_mode && { pricing_mode }) }
  }
  switch (event.event_name) {
    case 'page_view': {
      return {
        name: 'page_view',
        params: baseParams,
      }
    }

    case 'view_item': {
      const { items } = mapItemsToGa4(event)
      const pricingMode =
        event.properties.is_custom === true ? 'custom_quote' : 'standard'
      return {
        name: 'view_item',
        params: {
          ...baseParams,
          currency,
          ...(eventValue !== undefined ? { value: eventValue } : {}),
          items,
          pricing_mode: pricingMode,
        },
      }
    }

    case 'search': {
      const rawTerm =
        typeof event.metadata.search_term === 'string'
          ? event.metadata.search_term
          : typeof event.properties.search_term === 'string'
            ? event.properties.search_term
            : undefined
      // P1-A3: Screen search_term with the same shared sensitive-value detector
      // used by Clarity and GA4 query allowlists (private paths, nonce/challenge/code/token,
      // emails, phones). Retain 1 `search` event with `search_term_redacted: true` when sensitive.
      const searchTerm =
        rawTerm && !isSensitiveTrackingValue(rawTerm)
          ? sanitizeGa4Text(rawTerm, 120)
          : undefined
      return {
        name: 'search',
        params: {
          ...baseParams,
          page_title: 'Search',
          ...(searchTerm
            ? { search_term: searchTerm }
            : { search_term_redacted: true }),
        },
      }
    }

    case 'add_to_wishlist': {
      const { items } = mapItemsToGa4(event)
      const pricingMode =
        typeof event.properties.is_custom === 'boolean'
          ? event.properties.is_custom
            ? 'custom_quote'
            : 'standard'
          : undefined
      return {
        name: 'add_to_wishlist',
        params: {
          ...baseParams,
          currency,
          ...(eventValue !== undefined ? { value: eventValue } : {}),
          items,
          ...(pricingMode ? { pricing_mode: pricingMode } : {}),
        },
      }
    }

    case 'newsletter_signup':
      return { name: 'newsletter_signup', params: baseParams }
    case 'custom_comment': {
      const productId = metaProductContentId(event.metadata.product_id)
      const { rating, has_media } = event.properties
      const reviewPage = pageType === 'pdp_standard' || pageType === 'pdp_custom' ? pageType : 'pdp'
      return {
        name: 'custom_comment',
        params: {
          ...baseParams,
          page_type: reviewPage,
          ...(productId && { item_id: productId }),
          ...(reviewPage === 'pdp_standard' && { pricing_mode: 'standard' }),
          ...(reviewPage === 'pdp_custom' && { pricing_mode: 'custom_quote' }),
          ...(typeof rating === 'number' && Number.isInteger(rating) && rating >= 1 && rating <= 5
            ? { rating } : {}),
          ...(typeof has_media === 'boolean' && { has_media }),
        },
      }
    }
    case 'add_payment_info': {
      const orderSource = sanitizePaymentOrderSource(event.properties.order_source)
      const paymentType = sanitizePaymentType(event.properties.payment_type)
      const attemptBucket = sanitizePaymentAttemptBucket(event.properties.attempt_bucket)
      const authState = sanitizePaymentAuthState(event.properties.auth_state)
      return {
        name: 'add_payment_info',
        params: {
          ...baseParams,
          currency,
          ...(eventValue !== undefined && { value: eventValue }),
          ...(orderSource && { order_source: orderSource }),
          ...(paymentType && { payment_type: paymentType }),
          ...(attemptBucket && { attempt_bucket: attemptBucket }),
          ...(authState && { auth_state: authState }),
        },
      }
    }
    case 'custom_deposit_start': {
      const { items } = mapItemsToGa4(event, { includeItemNames: true })
      const placement = sanitizeCustomDepositPlacement(event.properties.placement)
      const authState = sanitizePaymentAuthState(event.properties.auth_state)
      const pricingMode =
        event.properties.pricing_mode === 'standard' ||
        event.properties.pricing_mode === 'custom_quote'
          ? event.properties.pricing_mode
          : 'custom_quote'
      return {
        name: 'custom_deposit_start',
        params: {
          ...baseParams,
          order_source: 'custom_deposit',
          ...(placement ? { placement } : {}),
          pricing_mode: pricingMode,
          currency,
          ...(eventValue !== undefined ? { value: eventValue } : {}),
          ...(items.length > 0 ? { items } : {}),
          ...(authState ? { auth_state: authState } : {}),
        },
      }
    }
    case 'payment_method_selected': {
      const orderSource = sanitizePaymentOrderSource(event.properties.order_source)
      const paymentType = sanitizePaymentType(event.properties.payment_type)
      const previousPaymentType = sanitizePaymentType(event.properties.previous_payment_type)
      if (!paymentType) return null
      return {
        name: 'payment_method_selected',
        params: {
          ...baseParams,
          ...(orderSource ? { order_source: orderSource } : {}),
          payment_type: paymentType,
          ...(previousPaymentType ? { previous_payment_type: previousPaymentType } : {}),
        },
      }
    }
    case 'payment_attempt_failed': {
      const orderSource = sanitizePaymentOrderSource(event.properties.order_source)
      const paymentType = sanitizePaymentType(event.properties.payment_type)
      const failureStage = sanitizePaymentFailureStage(event.properties.failure_stage)
      const failureCode = sanitizePaymentFailureCode(event.properties.failure_code)
      const attemptBucket = sanitizePaymentAttemptBucket(event.properties.attempt_bucket)
      const authState = sanitizePaymentAuthState(event.properties.auth_state)
      if (!failureStage || !failureCode) return null
      return {
        name: 'payment_attempt_failed',
        params: {
          ...baseParams,
          ...(orderSource ? { order_source: orderSource } : {}),
          ...(paymentType ? { payment_type: paymentType } : {}),
          failure_stage: failureStage,
          failure_code: failureCode,
          ...(attemptBucket ? { attempt_bucket: attemptBucket } : {}),
          ...(authState ? { auth_state: authState } : {}),
          ...(eventValue !== undefined ? { currency, value: eventValue } : {}),
        },
      }
    }
    case 'get_price_click':
    case 'watch_video_click':
    case 'pdp_tab_switch':
    case 'pdp_gallery_interact':
      return { name: event.event_name, params: {
        ...baseParams, ...productParams(),
        ...(event.metadata.placement && { placement: event.metadata.placement }),
        ...(event.properties.action && { action: event.properties.action }),
      } }
    case 'chat_history_auth_click': {
      if (loc.isPrivateRoute || CHAT_HISTORY_BLOCKED_PATH.test(loc.page_path)) return null
      const properties = resolveChatHistoryClick(event.properties)
      if (!properties) return null
      const { placement, action, method } = properties
      return { name: 'chat_history_auth_click', params: { ...baseParams, ...productParams(), placement, action, method } }
    }
    case 'open_contact_widget': {
      if (!isContactWidgetMetadata(event.metadata)) return null
      const { placement, action } = event.metadata
      return { name: 'open_contact_widget', params: { ...baseParams, ...productParams(), event_id: event.event_id, placement, action } }
    }
    case 'contact': {
      const { channel, placement } = event.metadata
      return { name: 'contact', params: {
        ...baseParams, ...productParams(), event_id: event.event_id, channel, placement,
      } }
    }
    case 'lead': {
      const leadType = sanitizeGa4Text(event.properties.lead_type, 64)
      const channel = sanitizeGa4Text(event.properties.channel, 64)
      const productId =
        sanitizeGa4Text(event.metadata.product_id, 128) ??
        sanitizeGa4Text(event.properties.product_id, 128)
      return {
        name: 'generate_lead',
        params: {
          ...baseParams,
          ...(leadType ? { lead_type: leadType } : {}),
          ...(channel ? { method: channel, channel } : {}),
          ...(productId ? { item_id: productId } : {}),
        },
      }
    }

    case 'add_to_cart': {
      const { items } = mapItemsToGa4(event)
      return {
        name: 'add_to_cart',
        params: {
          ...baseParams,
          currency,
          ...(eventValue !== undefined ? { value: eventValue } : {}),
          items,
        },
      }
    }

    case 'view_cart':
    case 'remove_from_cart':
    case 'add_shipping_info':
    case 'begin_checkout': {
      // P1-A6: Per GA4 begin_checkout spec, `value` MUST equal the sum of sent
      // item `price * quantity` (excluding shipping & tax). Omit when any item
      // lacks a reliable unit price instead of falling back to cart payable total.
      const cartEvent = event.event_name !== 'begin_checkout'
      const { items, allItemsHavePrice, itemsTotalCents } = mapItemsToGa4(event, { includeItemNames: cartEvent })
      if (cartEvent && !items.length) return null
      const itemsSubtotal = allItemsHavePrice
        ? centsToGa4Amount(itemsTotalCents)
        : undefined
      return {
        name: event.event_name,
        params: {
          ...baseParams,
          currency,
          ...(event.event_name === 'add_shipping_info'
            ? { shipping_tier: safeShippingTier(event.properties.shipping_tier) }
            : {}),
          ...(itemsSubtotal !== undefined ? { value: itemsSubtotal } : {}),
          items,
        },
      }
    }

    case 'payment_card_viewed': {
      const cardKind =
        event.properties.card_kind === 'custom' || event.properties.card_kind === 'invoice'
          ? event.properties.card_kind
          : undefined
      const orderSource = sanitizePaymentOrderSource(event.properties.order_source)
      const cardViewState = sanitizePaymentCardViewState(event.properties.card_view_state)
      const authState = sanitizePaymentAuthState(event.properties.auth_state)
      // P2-A10: Reject opaque/secret tokens and secret prefixes; omit item_variant (SKU)
      // on payment card views and screen item IDs for opaque tokens too.
      const safeCardRef = sanitizeSafePaymentCardRef(event.metadata.payment_card_id)
      const { items } = mapItemsToGa4(event, { rejectOpaqueIds: true, omitVariant: true })
      return {
        name: 'payment_card_viewed',
        params: {
          ...baseParams,
          page_path: GA4_REDACTED_PAY_PATH,
          page_location: loc.page_location,
          page_title: 'Payment',
          page_referrer: '',
          currency,
          ...(eventValue !== undefined ? { value: eventValue } : {}),
          ...(cardKind ? { card_kind: cardKind } : {}),
          ...(orderSource ? { order_source: orderSource } : {}),
          ...(cardViewState ? { card_view_state: cardViewState } : {}),
          ...(authState ? { auth_state: authState } : {}),
          ...(safeCardRef ? { payment_card_id: safeCardRef } : {}),
          ...(items.length > 0 ? { items } : {}),
        },
      }
    }
  }
}

function getDefaultWindow(): Ga4BrowserWindow | null {
  return typeof window !== 'undefined'
    ? (window as unknown as Ga4BrowserWindow)
    : null
}

function getDefaultDocument(): Document | null {
  return typeof document !== 'undefined' ? document : null
}

function getInitializedSet(win: Ga4BrowserWindow): Set<string> {
  if (!win[GA4_INIT_SYMBOL]) {
    win[GA4_INIT_SYMBOL] = new Set<string>()
  }
  return win[GA4_INIT_SYMBOL]!
}

function readStaticGa4Env(env?: Record<string, string | undefined>): {
  ga4MeasurementId?: string
  ga4DebugMode?: string
} {
  if (env) {
    return {
      ga4MeasurementId: env.NEXT_PUBLIC_GA4_MEASUREMENT_ID,
      ga4DebugMode: env.NEXT_PUBLIC_GA4_DEBUG_MODE,
    }
  }
  return {
    ga4MeasurementId:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID
        : undefined,
    ga4DebugMode:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_GA4_DEBUG_MODE
        : undefined,
  }
}

function ensureGa4Bootstrapped(
  win: Ga4BrowserWindow,
  doc: Document,
  measurementId: string,
  debugMode: boolean,
  initialMeta: {
    page_path: string
    page_location: string
    page_title: string
    page_referrer: string
  }
): GtagFunction | null {
  if (!Array.isArray(win.dataLayer)) {
    win.dataLayer = []
  }
  if (typeof win.gtag !== 'function') {
    const dataLayer = win.dataLayer
    win.gtag = function gtag() {
      // Official Google gtag.js contract requires pushing the `arguments` object.
      // eslint-disable-next-line prefer-rest-params
      dataLayer.push(arguments)
    }
  }

  const initialized = getInitializedSet(win)
  if (!initialized.has(measurementId)) {
    const scriptSelector = `script[${GA4_SCRIPT_ATTR}="${measurementId}"]`
    const existingScript =
      typeof doc.querySelector === 'function'
        ? doc.querySelector(scriptSelector)
        : null

    if (!existingScript && typeof doc.createElement === 'function') {
      const script = doc.createElement('script')
      script.async = true
      script.referrerPolicy = 'no-referrer'
      script.src = `${GA4_SCRIPT_ORIGIN}/gtag/js?id=${encodeURIComponent(measurementId)}`
      if (typeof script.setAttribute === 'function') {
        script.setAttribute(GA4_SCRIPT_ATTR, measurementId)
        script.setAttribute('referrerpolicy', 'no-referrer')
      }
      const mountTarget = doc.head ?? doc.documentElement
      if (mountTarget && typeof mountTarget.appendChild === 'function') {
        mountTarget.appendChild(script)
      }
    }

    win.gtag('js', new Date())
    win.gtag('config', measurementId, {
      send_page_view: false,
      anonymize_ip: true,
      page_path: initialMeta.page_path,
      page_location: initialMeta.page_location,
      page_title: initialMeta.page_title,
      page_referrer: initialMeta.page_referrer,
      ...(debugMode ? { debug_mode: true } : {}),
    })
    initialized.add(measurementId)
  }

  return win.gtag
}

function getNavState(win: Ga4BrowserWindow): Ga4NavigationReferrerState {
  if (!win[GA4_NAV_STATE_SYMBOL]) {
    win[GA4_NAV_STATE_SYMBOL] = {}
  }
  return win[GA4_NAV_STATE_SYMBOL]!
}

export function resetGa4RuntimeForTests(win?: Ga4BrowserWindow | null): void {
  const target = win ?? getDefaultWindow()
  if (target) {
    if (target[GA4_INIT_SYMBOL]) {
      target[GA4_INIT_SYMBOL]!.clear()
    }
    delete target[GA4_NAV_STATE_SYMBOL]
  }
}

/**
 * Direct Google Analytics 4 browser adapter (zero Zernio dependency).
 *
 * Production Rollout Checklist (P1-A4):
 * - In GA4 Admin -> Data Streams -> Enhanced Measurement, you MUST disable
 *   "Page changes based on browser history events" so SPA navigations are NOT
 *   double-counted alongside manual `track('page_view')` and raw browser URLs
 *   are never auto-captured. Also review/disable automatic site search & form
 *   interactions so `trackSearch` / `trackLead` remain the single sanitized sender.
 *
 * Guardrails:
 * - Strictly DISABLED by default when `NEXT_PUBLIC_GA4_MEASUREMENT_ID` is empty:
 *   0 `<script>` injections, 0 `gtag` calls, 0 external network requests.
 * - Uses `send_page_view: false` on `gtag('config', ...)` AND explicitly passes
 *   sanitized `page_location`, `page_path`, `page_title`, and `page_referrer` on
 *   `config` and every `event` so GA4 never falls back to raw browser values.
 * - Dynamic `<script>` enforces `referrerPolicy = 'no-referrer'`.
 * - Enforces strict query allowlist (`utm_*`, `page`, `sort`, `category`) and
 *   private route templating (`/pay/[redacted]`, `/payit/[redacted]`,
 *   `/account/custom-orders/[redacted]`, `/account/orders/[redacted]`,
 *   `/share-collection`).
 */
export function createGa4Adapter(
  config: Ga4AdapterConfig = {},
  runtime: Ga4RuntimeOverrides = {}
): WebTrackingAdapter {
  const resolveConfig = () => {
    const envSnap = (runtime.readEnv ?? readStaticGa4Env)(config.env)
    const debugMode =
      config.debugMode ?? envSnap.ga4DebugMode?.trim().toLowerCase() === 'true'

    if (
      config.measurementId !== undefined ||
      config.enabled !== undefined ||
      config.env !== undefined ||
      runtime.readEnv !== undefined
    ) {
      const rawId = (config.measurementId ?? envSnap.ga4MeasurementId ?? '').trim()
      const validId = isValidGa4MeasurementId(rawId) ? rawId : ''
      const enabled = config.enabled === false ? false : Boolean(validId)
      return {
        enabled,
        measurementId: validId,
        debugMode,
      }
    }

    const resolved = resolveRuntimeChannelState(
      getRuntimeTrackingConfig()?.channels.ga4,
      'measurement_id',
      envSnap.ga4MeasurementId,
      isValidGa4MeasurementId
    )
    return {
      enabled: resolved.enabled,
      measurementId: resolved.id,
      debugMode,
    }
  }

  return {
    name: 'ga4',
    isEnabled: () => resolveConfig().enabled,
    track(event: DispatchedWebEvent): void {
      try {
        const cfg = resolveConfig()
        if (!cfg.enabled || !cfg.measurementId) return

        const win = (runtime.getWindow ?? getDefaultWindow)()
        const doc = (runtime.getDocument ?? getDefaultDocument)()
        if (!win || !doc) return

        const href = win.location?.href ?? win.location?.pathname ?? '/'
        const origin = win.location?.origin
        const title = typeof doc.title === 'string' ? doc.title : undefined
        const docReferrer = typeof doc.referrer === 'string' ? doc.referrer : ''
        const navState = getNavState(win)
        const eventLoc = resolveEventLocation(event, { href, origin })

        // P2-R14: Separate `currentPageTemplate` from `currentNavReferrer`.
        // Only advance the referrer on a genuinely new `page_view` navigation;
        // subsequent same-page interaction events (`view_item`, `add_to_cart`, etc.)
        // reuse the current navigation's referrer rather than treating the current page as referrer.
        let resolvedNavReferrer: string
        if (event.event_name === 'page_view') {
          if (navState.currentPageTemplate === undefined) {
            resolvedNavReferrer = sanitizeGa4Referrer(docReferrer, {
              currentOrigin: origin,
              destinationIsPrivate: eventLoc.isPrivateRoute,
            })
            navState.currentPageTemplate = eventLoc.page_path
            navState.currentNavReferrer = resolvedNavReferrer
          } else if (eventLoc.page_path !== navState.currentPageTemplate) {
            resolvedNavReferrer = sanitizeGa4Referrer('', {
              currentOrigin: origin,
              destinationIsPrivate: eventLoc.isPrivateRoute,
              previousSanitizedPath: navState.currentPageTemplate,
            })
            navState.currentPageTemplate = eventLoc.page_path
            navState.currentNavReferrer = resolvedNavReferrer
          } else {
            resolvedNavReferrer = eventLoc.isPrivateRoute
              ? ''
              : (navState.currentNavReferrer ?? '')
          }
        } else {
          if (navState.currentNavReferrer === undefined) {
            resolvedNavReferrer = sanitizeGa4Referrer(docReferrer, {
              currentOrigin: origin,
              destinationIsPrivate: eventLoc.isPrivateRoute,
            })
            navState.currentPageTemplate = eventLoc.page_path
            navState.currentNavReferrer = resolvedNavReferrer
          } else {
            resolvedNavReferrer = eventLoc.isPrivateRoute ? '' : navState.currentNavReferrer
          }
        }

        const mapped = mapWebEventToGa4(event, {
          href,
          origin,
          title,
          referrer: docReferrer,
          resolvedPageReferrer: resolvedNavReferrer,
        })
        if (!mapped) return

        const initialLoc = sanitizeGa4PageLocation(href, origin)
        const initialMeta = {
          page_path: initialLoc.page_path,
          page_location: initialLoc.page_location,
          page_title: resolveSafeGa4PageTitle(initialLoc.page_path, title, {
            hasSearchQuery: initialLoc.hasSearchQuery,
          }),
          page_referrer: initialLoc.isPrivateRoute ? '' : resolvedNavReferrer,
        }

        const gtag = ensureGa4Bootstrapped(
          win,
          doc,
          cfg.measurementId,
          cfg.debugMode,
          initialMeta
        )
        if (!gtag) return

        gtag('event', mapped.name, mapped.params)
      } catch {
        // Strictly isolate GA4 runtime failures from shopper UX.
      }
    },
  }
}

export interface Ga4RuleEventInput {
  eventName: string
  eventId: string
  ruleId: string
  params?: Record<string, string | number | boolean>
  value?: number
  currency?: string
}

/**
 * Dispatches a declarative tracking rule event through the existing GA4 channel
 * without duplicating any built-in standard storefront event.
 */
export function dispatchGa4RuleEvent(
  input: Ga4RuleEventInput,
  config: Ga4AdapterConfig = {},
  runtime: Ga4RuntimeOverrides = {}
): boolean {
  try {
    const envSnap = (runtime.readEnv ?? readStaticGa4Env)(config.env)
    const debugMode =
      config.debugMode ?? envSnap.ga4DebugMode?.trim().toLowerCase() === 'true'
    const resolved =
      config.measurementId !== undefined ||
      config.enabled !== undefined ||
      config.env !== undefined ||
      runtime.readEnv !== undefined
        ? (() => {
            const rawId = (config.measurementId ?? envSnap.ga4MeasurementId ?? '').trim()
            const validId = isValidGa4MeasurementId(rawId) ? rawId : ''
            return {
              enabled: config.enabled === false ? false : Boolean(validId),
              id: validId,
            }
          })()
        : resolveRuntimeChannelState(
            getRuntimeTrackingConfig()?.channels.ga4,
            'measurement_id',
            envSnap.ga4MeasurementId,
            isValidGa4MeasurementId
          )

    if (!resolved.enabled || !resolved.id) return false

    const win = (runtime.getWindow ?? getDefaultWindow)()
    const doc = (runtime.getDocument ?? getDefaultDocument)()
    if (!win || !doc) return false

    const href = win.location?.href ?? win.location?.pathname ?? '/'
    const origin = win.location?.origin
    const title = typeof doc.title === 'string' ? doc.title : undefined
    const docReferrer = typeof doc.referrer === 'string' ? doc.referrer : ''
    const loc = sanitizeGa4PageLocation(href, origin)
    if (loc.isPrivateRoute) return false

    const pageTitle = resolveSafeGa4PageTitle(loc.page_path, title, {
      hasSearchQuery: loc.hasSearchQuery,
    })
    const pageReferrer = sanitizeGa4Referrer(docReferrer, {
      currentOrigin: origin,
      destinationIsPrivate: false,
    })

    const gtag = ensureGa4Bootstrapped(win, doc, resolved.id, debugMode, {
      page_path: loc.page_path,
      page_location: loc.page_location,
      page_title: pageTitle,
      page_referrer: pageReferrer,
    })
    if (!gtag) return false

    gtag('event', input.eventName, {
      ...(input.params ?? {}),
      event_id: input.eventId,
      rule_id: input.ruleId,
      page_location: loc.page_location,
      page_path: loc.page_path,
      page_title: pageTitle,
      ...(input.value !== undefined
        ? { value: input.value, currency: input.currency ?? 'USD' }
        : {}),
    })
    return true
  } catch {
    return false
  }
}

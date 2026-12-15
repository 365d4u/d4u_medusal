import { scrubFreeTextPrivacy } from './attribution.ts'
import {
  AD_IDENTIFIER_TOUCH_KEYS,
  type DispatchedWebEvent,
  type Ga4AdapterConfig,
  type StoreTrackingEventName,
  type WebTrackingAdapter,
} from './types.ts'

export const GA4_SCRIPT_ORIGIN = 'https://www.googletagmanager.com'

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
export const GA4_REDACTED_ORDER_PAY_PATH = '/checkout/order-pay/[redacted]'

const GA4_MEASUREMENT_ID_PATTERN = /^G-[A-Z0-9_-]{2,32}$/i
const GA4_SCRIPT_ATTR = 'data-d4u-ga4'
const GA4_INIT_SYMBOL = Symbol.for('d4u.web.tracking.ga4.initialized')

const SECRET_LIKE_PATTERN =
  /(?:sk|rk)_(?:live|test)_|(?:api[_-]?key|password|secret|token)\s*[:=]|\bbearer\s+[A-Za-z0-9._-]{12,}/i
const SENSITIVE_QUERY_KEY_PATTERN =
  /(?:token|key|email|mail|phone|tel|secret|pass|pwd|code|auth|session|sig|signature|nonce|challenge|card|cvv|ssn|name|address|zip|postal|receipt|order_ref)/i
const PAY_TOKEN_PATH_PATTERN = /^\/(?:pay|payit)\/.+/i
const PAY_ROOT_PATH_PATTERN = /^\/(?:pay|payit)\/?$/i
const ORDER_PAY_PATH_PATTERN = /^\/checkout\/order-pay\/.+/i
const STRIP_ALL_QUERY_PATH_PATTERN = /^\/(?:pay|payit|account|checkout)(?:\/|$)/i
const AD_CLICK_PARAM_SET = new Set<string>(AD_IDENTIFIER_TOUCH_KEYS)
const ALLOWED_GA4_STORE_EVENTS = new Set<StoreTrackingEventName>([
  'page_view',
  'view_item',
  'search',
  'add_to_wishlist',
  'lead',
  'add_to_cart',
  'begin_checkout',
  'payment_card_viewed',
])

export type GtagFunction = (...args: unknown[]) => void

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
  return typeof value === 'string' && GA4_MEASUREMENT_ID_PATTERN.test(value.trim())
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

function isSensitivePathForQueryStripping(pathname: string): boolean {
  return STRIP_ALL_QUERY_PATH_PATTERN.test(pathname)
}

/**
 * Sanitizes any path or full URL for GA4 `page_path` and `page_location`:
 * - Any `/pay/<token>`, `/pay/[token]`, or `/payit/<token>` path is redacted to
 *   `/pay/[redacted]` with ALL query parameters removed.
 * - Any `/checkout/order-pay/<token>` path is redacted to `/checkout/order-pay/[redacted]`
 *   with ALL query parameters removed.
 * - Sensitive routes (`/account/*`, `/checkout*`, `/pay`) drop all query parameters.
 * - Public routes drop sensitive query keys (`token`, `key`, `email`, `phone`, `code`, etc.)
 *   and any parameter value containing an email, phone number, secret, or private pay link.
 */
export function sanitizeGa4PageLocation(
  rawUrlOrPath: string | null | undefined,
  fallbackOrigin?: string
): {
  page_path: string
  page_location: string
  isPayRoute: boolean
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
    }
  }

  const resolvedOrigin =
    parsed.origin && parsed.origin !== 'https://d4u.invalid' && parsed.origin !== 'null'
      ? parsed.origin
      : safeFallbackOrigin

  let rawPath = parsed.pathname || '/'
  if (!rawPath.startsWith('/')) {
    rawPath = `/${rawPath}`
  }

  if (PAY_TOKEN_PATH_PATTERN.test(rawPath)) {
    return {
      page_path: GA4_REDACTED_PAY_PATH,
      page_location: resolvedOrigin
        ? `${resolvedOrigin}${GA4_REDACTED_PAY_PATH}`
        : GA4_REDACTED_PAY_PATH,
      isPayRoute: true,
    }
  }

  if (PAY_ROOT_PATH_PATTERN.test(rawPath)) {
    return {
      page_path: '/pay',
      page_location: resolvedOrigin ? `${resolvedOrigin}/pay` : '/pay',
      isPayRoute: true,
    }
  }

  if (ORDER_PAY_PATH_PATTERN.test(rawPath)) {
    return {
      page_path: GA4_REDACTED_ORDER_PAY_PATH,
      page_location: resolvedOrigin
        ? `${resolvedOrigin}${GA4_REDACTED_ORDER_PAY_PATH}`
        : GA4_REDACTED_ORDER_PAY_PATH,
      isPayRoute: true,
    }
  }

  // Redact any unexpected email-like or secret-like path segment on public paths.
  const safeSegments = rawPath.split('/').map((segment) => {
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

  if (isSensitivePathForQueryStripping(pagePath)) {
    return {
      page_path: pagePath,
      page_location: resolvedOrigin ? `${resolvedOrigin}${pagePath}` : pagePath,
      isPayRoute: false,
    }
  }

  const safeParams = new URLSearchParams()
  for (const [key, value] of parsed.searchParams.entries()) {
    if (!key || SENSITIVE_QUERY_KEY_PATTERN.test(key)) continue
    if (!value) continue
    if (value.includes('@') || SECRET_LIKE_PATTERN.test(value)) continue
    if (AD_CLICK_PARAM_SET.has(key.toLowerCase())) {
      if (/^[\w.:~+/=-]{1,256}$/.test(value)) {
        safeParams.append(key, value)
      }
      continue
    }
    const scrubbed = scrubFreeTextPrivacy(value)
    // If scrubbing removed PII (phone number or private pay link), drop the param entirely.
    if (!scrubbed || scrubbed !== value.trim().replace(/\s+/g, ' ')) continue
    safeParams.append(key, scrubbed.slice(0, 128))
  }

  const safeQuery = safeParams.toString()
  const locationPath = safeQuery ? `${pagePath}?${safeQuery}` : pagePath
  return {
    page_path: pagePath,
    page_location: resolvedOrigin ? `${resolvedOrigin}${locationPath}` : locationPath,
    isPayRoute: false,
  }
}

function mapItemsToGa4(event: DispatchedWebEvent): Ga4EcommerceItem[] {
  if (!Array.isArray(event.items) || event.items.length === 0) return []
  const singleTitle =
    event.items.length === 1 ? sanitizeGa4Text(event.properties.title, 128) : undefined
  const category =
    typeof event.properties.is_custom === 'boolean'
      ? event.properties.is_custom
        ? 'custom_quote'
        : 'standard'
      : undefined

  const out: Ga4EcommerceItem[] = []
  for (const raw of event.items.slice(0, 100)) {
    const itemId = sanitizeGa4Text(raw.item_id, 128)
    if (!itemId) continue
    const quantity =
      typeof raw.quantity === 'number' && Number.isSafeInteger(raw.quantity) && raw.quantity >= 1
        ? raw.quantity
        : 1
    const price = centsToGa4Amount(raw.price_cents)
    const variant = sanitizeGa4Text(raw.sku, 128)

    out.push({
      item_id: itemId,
      quantity,
      ...(singleTitle ? { item_name: singleTitle } : {}),
      ...(variant ? { item_variant: variant } : {}),
      ...(category ? { item_category: category } : {}),
      ...(price !== undefined ? { price } : {}),
    })
  }
  return out
}

function resolveEventLocation(
  event: DispatchedWebEvent,
  context?: { href?: string; origin?: string }
): { page_path: string; page_location: string; isPayRoute: boolean } {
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
    // If browser href matches the same non-pay pathname, preserve sanitized query params from href.
    if (context?.href && !PAY_TOKEN_PATH_PATTERN.test(propPath)) {
      const fromHref = sanitizeGa4PageLocation(context.href, context.origin)
      const fromProp = sanitizeGa4PageLocation(propPath, context.origin)
      if (fromHref.page_path === fromProp.page_path) {
        return fromHref
      }
      return fromProp
    }
    return sanitizeGa4PageLocation(propPath, context?.origin)
  }

  return sanitizeGa4PageLocation(context?.href ?? '/', context?.origin)
}

/**
 * Maps a unified first-party `DispatchedWebEvent` into a GA4 Recommended
 * Ecommerce / Analytics event payload with strict PII & `/pay/*` redaction.
 */
export function mapWebEventToGa4(
  event: DispatchedWebEvent,
  context?: { href?: string; origin?: string; title?: string }
): Ga4MappedEvent | null {
  if (!ALLOWED_GA4_STORE_EVENTS.has(event.event_name)) {
    return null
  }

  const loc = resolveEventLocation(event, context)
  const pageType = sanitizeGa4Text(event.metadata.page_type, 64)
  const currency =
    typeof event.currency === 'string' && /^[A-Za-z]{3}$/.test(event.currency.trim())
      ? event.currency.trim().toUpperCase()
      : 'USD'
  const value = centsToGa4Amount(event.value_cents)
  const items = mapItemsToGa4(event)

  const baseParams: Record<string, unknown> = {
    page_path: loc.page_path,
    page_location: loc.page_location,
    ...(pageType ? { page_type: pageType } : {}),
  }

  switch (event.event_name) {
    case 'page_view': {
      const safeTitle = loc.isPayRoute
        ? 'Secure Payment'
        : sanitizeGa4Text(context?.title, 128)
      return {
        name: 'page_view',
        params: {
          ...baseParams,
          ...(safeTitle ? { page_title: safeTitle } : {}),
        },
      }
    }

    case 'view_item': {
      const pricingMode =
        event.properties.is_custom === true ? 'custom_quote' : 'standard'
      return {
        name: 'view_item',
        params: {
          ...baseParams,
          currency,
          ...(value !== undefined ? { value } : {}),
          items,
          pricing_mode: pricingMode,
        },
      }
    }

    case 'search': {
      const searchTerm =
        sanitizeGa4Text(event.metadata.search_term, 120) ??
        sanitizeGa4Text(event.properties.search_term, 120)
      return {
        name: 'search',
        params: {
          ...baseParams,
          ...(searchTerm
            ? { search_term: searchTerm }
            : { search_term_redacted: true }),
        },
      }
    }

    case 'add_to_wishlist': {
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
          ...(value !== undefined ? { value } : {}),
          items,
          ...(pricingMode ? { pricing_mode: pricingMode } : {}),
        },
      }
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
      return {
        name: 'add_to_cart',
        params: {
          ...baseParams,
          currency,
          ...(value !== undefined ? { value } : {}),
          items,
        },
      }
    }

    case 'begin_checkout': {
      return {
        name: 'begin_checkout',
        params: {
          ...baseParams,
          currency,
          ...(value !== undefined ? { value } : {}),
          items,
        },
      }
    }

    case 'payment_card_viewed': {
      const cardKind =
        event.properties.card_kind === 'custom' || event.properties.card_kind === 'invoice'
          ? event.properties.card_kind
          : undefined
      const cardRef = sanitizeGa4Text(event.metadata.payment_card_id, 128)
      return {
        name: 'payment_card_viewed',
        params: {
          ...baseParams,
          page_path: GA4_REDACTED_PAY_PATH,
          page_location: loc.page_location,
          currency,
          ...(value !== undefined ? { value } : {}),
          ...(cardKind ? { card_kind: cardKind } : {}),
          ...(cardRef ? { payment_card_id: cardRef } : {}),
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
  initialLocation: { page_path: string; page_location: string }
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
      script.src = `${GA4_SCRIPT_ORIGIN}/gtag/js?id=${encodeURIComponent(measurementId)}`
      if (typeof script.setAttribute === 'function') {
        script.setAttribute(GA4_SCRIPT_ATTR, measurementId)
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
      page_path: initialLocation.page_path,
      page_location: initialLocation.page_location,
      ...(debugMode ? { debug_mode: true } : {}),
    })
    initialized.add(measurementId)
  }

  return win.gtag
}

export function resetGa4RuntimeForTests(win?: Ga4BrowserWindow | null): void {
  const target = win ?? getDefaultWindow()
  if (target && target[GA4_INIT_SYMBOL]) {
    target[GA4_INIT_SYMBOL]!.clear()
  }
}

/**
 * Direct Google Analytics 4 browser adapter (zero Zernio dependency).
 *
 * Guardrails:
 * - Strictly DISABLED by default when `NEXT_PUBLIC_GA4_MEASUREMENT_ID` is empty:
 *   0 `<script>` injections, 0 `gtag` calls, 0 external network requests.
 * - Uses `send_page_view: false` on `gtag('config', ...)` to prevent duplicate
 *   counts alongside SPA `track('page_view')` and to prevent unredacted `/pay/*` hits.
 * - Redacts `/pay/*` & `/payit/*` to `/pay/[redacted]` and strips sensitive query params.
 * - Never transmits customer email, phone, name, address, or secret payment tokens.
 */
export function createGa4Adapter(
  config: Ga4AdapterConfig = {},
  runtime: Ga4RuntimeOverrides = {}
): WebTrackingAdapter {
  const resolveConfig = () => {
    const envSnap = (runtime.readEnv ?? readStaticGa4Env)(config.env)
    const rawId = (config.measurementId ?? envSnap.ga4MeasurementId ?? '').trim()
    const validId = isValidGa4MeasurementId(rawId) ? rawId : ''
    const enabled = config.enabled === false ? false : Boolean(validId)
    const debugMode =
      config.debugMode ?? envSnap.ga4DebugMode?.trim().toLowerCase() === 'true'
    return {
      enabled,
      measurementId: validId,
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

        const mapped = mapWebEventToGa4(event, { href, origin, title })
        if (!mapped) return

        const initialLoc = sanitizeGa4PageLocation(href, origin)
        const gtag = ensureGa4Bootstrapped(
          win,
          doc,
          cfg.measurementId,
          cfg.debugMode,
          initialLoc
        )
        if (!gtag) return

        gtag('event', mapped.name, mapped.params)
      } catch {
        // Strictly isolate GA4 runtime failures from shopper UX.
      }
    },
  }
}

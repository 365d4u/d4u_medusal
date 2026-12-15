import { scrubFreeTextPrivacy } from './attribution.ts'
import type {
  ClarityAdapterConfig,
  DispatchedWebEvent,
  WebTrackingAdapter,
} from './types.ts'

export const CLARITY_SCRIPT_ORIGIN = 'https://www.clarity.ms'

/**
 * Minimal official Microsoft Clarity CSP allowlist
 * (per https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-csp).
 * Excludes optional ad-sync domains (e.g. `c.bing.com`) and bare `*` wildcards.
 */
export const CLARITY_CSP_ALLOWLIST = {
  scriptSrc: ['https://www.clarity.ms', 'https://scripts.clarity.ms'],
  connectSrc: ['https://www.clarity.ms', 'https://*.clarity.ms'],
  imgSrc: ['https://c.clarity.ms'],
} as const

/**
 * Strict Microsoft Clarity Project ID format: 6–20 ASCII alphanumerics.
 * Leading and trailing ASCII whitespace is trimmed before validation; interior
 * whitespace, hyphens (`----`), underscores, and placeholder strings are rejected.
 */
const CLARITY_PROJECT_ID_PATTERN = /^[a-z0-9]{6,20}$/i
const CLARITY_SCRIPT_ATTR = 'data-d4u-clarity'
const CLARITY_INIT_SYMBOL = Symbol.for('d4u.web.tracking.clarity.initialized')
const CLARITY_STOPPED_SYMBOL = Symbol.for('d4u.web.tracking.clarity.stopped')

/**
 * Unified, non-overridable sensitive/private route pattern where Clarity MUST NOT
 * load or record (aligned with first-party attribution private routes):
 * - `/pay`, `/pay/*`, `/payit`, `/payit/*`
 * - `/account`, `/account/*`
 * - `/checkout`, `/checkout/*`
 * - `/share-collection`, `/share-collection/*`
 * - `/invoices/*`, `/payment-cards/*`, `/auth/*`, `/reset-password*`
 */
const SENSITIVE_PRIVACY_ROUTE_PATTERN =
  /^\/(?:pay|payit|account|checkout|share-collection|invoices|payment-cards|auth|reset-password)(?:\/|$)/i

const SENSITIVE_QUERY_KEY_PATTERN =
  /(?:token|key|code|email|mail|phone|tel|secret|password|passwd|pwd|auth|session|nonce|challenge)/i
const EMBEDDED_SENSITIVE_KV_PATTERN =
  /(?:^|[?&#\s])(?:token|key|code|email|mail|phone|tel|secret|password|passwd|pwd|auth|session|nonce|challenge)\s*=/i
const EMBEDDED_PRIVATE_PATH_PATTERN =
  /(?:^|[\s?&=#]|https?:\/\/[^/\s]+)\/(?:pay|payit|account|checkout|share-collection|invoices|payment-cards|auth|reset-password)(?:\/|$|[?#])/i
const EMAIL_LIKE_PATTERN = /[^\s@]+@[^\s@]+\.[^\s@]{2,}/
const SECRET_LIKE_PATTERN =
  /(?:sk|rk)_(?:live|test)_|\bbearer\s+[A-Za-z0-9._-]{12,}/i

const SENSITIVE_PAGE_TYPES = new Set([
  'payment_card',
  'payment_card_custom',
  'payment_card_invoice',
  'account',
  'checkout',
  'share_collection',
])
const SENSITIVE_EVENT_NAMES = new Set(['payment_card_viewed', 'begin_checkout'])

/**
 * Strict public storefront `page_type` enum allowed in Clarity tags.
 * Arbitrary or unknown dynamic values (e.g. `example-order-123`) are dropped.
 */
export const ALLOWED_PUBLIC_CLARITY_PAGE_TYPES = new Set([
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
  'contact',
  'contact_channel',
  'custom_inquiry',
  'newsletter',
  'product_question',
  'timeline',
  'content',
])

const ALLOWED_LEAD_TYPES = new Set([
  'custom_inquiry',
  'contact_channel',
  'newsletter',
  'product_question',
])

export type ClarityFunction = ((...args: unknown[]) => void) & {
  q?: unknown[]
}

export interface ClarityBrowserWindow {
  clarity?: ClarityFunction
  location?: {
    href?: string
    origin?: string
    pathname?: string
    search?: string
    assign?: (url: string) => void
    replace?: (url: string) => void
  }
  [CLARITY_INIT_SYMBOL]?: Set<string>
  [CLARITY_STOPPED_SYMBOL]?: boolean
}

export interface ClarityRuntimeOverrides {
  getWindow?: () => ClarityBrowserWindow | null
  getDocument?: () => Document | null
  readEnv?: (env?: Record<string, string | undefined>) => {
    clarityProjectId?: string
  }
}

export function isValidClarityProjectId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  return CLARITY_PROJECT_ID_PATTERN.test(value.trim())
}

/**
 * Returns true for sensitive privacy/payment/account/shared-collection routes where
 * Microsoft Clarity MUST NEVER load or record and DOM containers carry `data-clarity-mask="true"`.
 */
export function isSensitivePrivacyRoute(pathname: string | null | undefined): boolean {
  if (typeof pathname !== 'string') return false
  const cleanPath = pathname.split(/[?#]/, 1)[0]?.trim() || ''
  if (!cleanPath) return false
  const normalized = cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`
  return SENSITIVE_PRIVACY_ROUTE_PATTERN.test(normalized)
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

/**
 * Returns true if a query parameter value or path fragment contains:
 * - an email address or secret/token pattern,
 * - a bare or nested decoded private path (even without `?`, e.g. `/pay/review-placeholder`),
 * - an embedded sensitive `key=value` pair (e.g. `code=`, `token=`, `email=`),
 * - a North American / international phone number or private pay link (via `scrubFreeTextPrivacy`),
 * - or malformed percent-encoding (fail-closed).
 */
export function isSensitiveQueryValue(rawValue: string | null | undefined): boolean {
  if (typeof rawValue !== 'string') return false
  if (!rawValue.trim()) return false

  const decoded = decodeQueryValueSafely(rawValue)
  if (decoded === null) return true

  const normalized = decoded
    .replace(/[\x00-\x1f\x7f-\x9f]/g, '')
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-')
    .replace(/[\u00A0\u1680\u2000-\u200B\u202F\u205F\u3000]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized) return false

  if (
    normalized.includes('@') ||
    EMAIL_LIKE_PATTERN.test(normalized) ||
    SECRET_LIKE_PATTERN.test(normalized) ||
    EMBEDDED_SENSITIVE_KV_PATTERN.test(normalized) ||
    isSensitivePrivacyRoute(normalized) ||
    EMBEDDED_PRIVATE_PATH_PATTERN.test(normalized)
  ) {
    return true
  }

  // Detect phone numbers & private payment links using the shared first-party scrubber.
  const scrubbed = scrubFreeTextPrivacy(normalized)
  if (!scrubbed || scrubbed !== normalized) {
    return true
  }

  return false
}

/**
 * Returns true when a URL query string carries sensitive keys (`token`, `key`, `code`,
 * `email`, `phone`, `secret`, etc.) or sensitive values (emails, phone numbers,
 * bare or nested private paths, secrets, or unparseable encodings).
 */
export function hasSensitiveQueryParams(searchOrUrl: string | null | undefined): boolean {
  if (typeof searchOrUrl !== 'string' || !searchOrUrl.trim()) return false
  const raw = searchOrUrl.trim()
  const qIdx = raw.indexOf('?')
  const queryPart =
    qIdx >= 0
      ? raw.slice(qIdx + 1).split('#', 1)[0] ?? ''
      : raw.startsWith('?')
        ? raw.slice(1).split('#', 1)[0] ?? ''
        : raw.includes('=')
          ? raw.split('#', 1)[0] ?? ''
          : ''
  if (!queryPart) return false

  let params: URLSearchParams
  try {
    params = new URLSearchParams(queryPart)
  } catch {
    return true
  }

  for (const [key, value] of params.entries()) {
    if (SENSITIVE_QUERY_KEY_PATTERN.test(key)) return true
    if (isSensitiveQueryValue(value)) return true
  }
  return false
}

/**
 * Returns true when `document.referrer` points to a sensitive path or carries
 * sensitive query parameters, emails, phone numbers, or private paths.
 */
export function hasSensitiveReferrer(referrer: string | null | undefined): boolean {
  if (typeof referrer !== 'string' || !referrer.trim()) return false
  let parsed: URL
  try {
    parsed = new URL(referrer.trim())
  } catch {
    return true
  }
  if (parsed.username || parsed.password) return true
  if (isSensitivePrivacyRoute(parsed.pathname)) return true
  if (isSensitiveQueryValue(parsed.pathname)) return true
  if (hasSensitiveQueryParams(parsed.search)) return true
  return false
}

/**
 * Unified target URL sensitivity check shared by link clicks, programmatic
 * navigation (`router.push`), and route-commit/popstate boundary guards.
 * Fails closed (`true`) if the target URL cannot be reliably parsed.
 */
export function isSensitiveNavigationTarget(
  targetHref: string | null | undefined,
  currentOrigin?: string
): boolean {
  if (typeof targetHref !== 'string' || !targetHref.trim()) return false
  try {
    const base =
      currentOrigin && /^https?:\/\/[^/\s]+$/i.test(currentOrigin)
        ? currentOrigin
        : 'https://d4u.invalid'
    const resolved = new URL(targetHref.trim(), base)
    if (resolved.username || resolved.password) return true
    if (isSensitivePrivacyRoute(resolved.pathname)) return true
    if (isSensitiveQueryValue(resolved.pathname)) return true
    if (hasSensitiveQueryParams(resolved.search)) return true
    return false
  } catch {
    return true
  }
}

export function isClaritySensitiveContext(
  event: DispatchedWebEvent,
  context: {
    pathname?: string | null
    search?: string | null
    referrer?: string | null
  } = {}
): boolean {
  if (SENSITIVE_EVENT_NAMES.has(event.event_name)) {
    return true
  }
  const pageType = event.metadata.page_type
  if (
    typeof pageType === 'string' &&
    (SENSITIVE_PAGE_TYPES.has(pageType) || pageType.startsWith('payment_card'))
  ) {
    return true
  }
  if (isSensitivePrivacyRoute(context.pathname)) {
    return true
  }
  if (hasSensitiveQueryParams(context.search)) {
    return true
  }
  if (hasSensitiveReferrer(context.referrer)) {
    return true
  }
  if (
    typeof event.properties.path === 'string' &&
    (isSensitivePrivacyRoute(event.properties.path) ||
      hasSensitiveQueryParams(event.properties.path))
  ) {
    return true
  }
  if (
    typeof event.properties.path_group === 'string' &&
    isSensitivePrivacyRoute(event.properties.path_group)
  ) {
    return true
  }
  return false
}

/** Backward-compatible alias used by tests. */
export function isClaritySensitiveEvent(
  event: DispatchedWebEvent,
  currentPathname?: string | null
): boolean {
  return isClaritySensitiveContext(event, { pathname: currentPathname })
}

function sanitizePublicClarityPageType(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const lower = value.trim().toLowerCase()
  return ALLOWED_PUBLIC_CLARITY_PAGE_TYPES.has(lower) ? lower : undefined
}

export interface ClarityCommands {
  tags: Array<[string, string]>
  events: string[]
}

/**
 * Builds strictly non-PII Clarity tags & events for public storefront browsing.
 * Never includes customer email, phone, name, order/cart ID, payment token,
 * unknown `page_type` strings, or raw search text.
 */
export function buildClarityCommands(event: DispatchedWebEvent): ClarityCommands | null {
  const tags: Array<[string, string]> = []
  const events: string[] = []

  switch (event.event_name) {
    case 'page_view': {
      const pageType = sanitizePublicClarityPageType(event.metadata.page_type)
      if (pageType) {
        tags.push(['page_type', pageType])
      }
      return tags.length > 0 ? { tags, events } : null
    }

    case 'view_item': {
      const pricingMode =
        event.properties.is_custom === true ? 'custom_quote' : 'standard'
      const pageType =
        sanitizePublicClarityPageType(event.metadata.page_type) ??
        (pricingMode === 'custom_quote' ? 'pdp_custom' : 'pdp_standard')
      tags.push(['page_type', pageType])
      tags.push(['pricing_mode', pricingMode])
      events.push('view_item')
      return { tags, events }
    }

    case 'add_to_cart': {
      tags.push(['cart_activity', 'added_to_cart'])
      events.push('add_to_cart')
      return { tags, events }
    }

    case 'add_to_wishlist': {
      if (typeof event.properties.is_custom === 'boolean') {
        tags.push([
          'pricing_mode',
          event.properties.is_custom ? 'custom_quote' : 'standard',
        ])
      }
      tags.push(['wishlist_activity', 'saved'])
      events.push('add_to_wishlist')
      return { tags, events }
    }

    case 'lead': {
      const leadType =
        typeof event.properties.lead_type === 'string'
          ? event.properties.lead_type.trim().toLowerCase()
          : ''
      if (leadType && ALLOWED_LEAD_TYPES.has(leadType)) {
        tags.push(['lead_type', leadType])
      }
      events.push('lead')
      return { tags, events }
    }

    case 'search': {
      // Never forward raw search_term text to Clarity to eliminate accidental PII capture.
      tags.push(['used_search', 'true'])
      events.push('search')
      return { tags, events }
    }

    default:
      return null
  }
}

function getDefaultWindow(): ClarityBrowserWindow | null {
  return typeof window !== 'undefined'
    ? (window as unknown as ClarityBrowserWindow)
    : null
}

function getDefaultDocument(): Document | null {
  return typeof document !== 'undefined' ? document : null
}

function getInitializedSet(win: ClarityBrowserWindow): Set<string> {
  if (!win[CLARITY_INIT_SYMBOL]) {
    win[CLARITY_INIT_SYMBOL] = new Set<string>()
  }
  return win[CLARITY_INIT_SYMBOL]!
}

function readStaticClarityEnv(env?: Record<string, string | undefined>): {
  clarityProjectId?: string
} {
  if (env) {
    return {
      clarityProjectId: env.NEXT_PUBLIC_CLARITY_PROJECT_ID,
    }
  }
  return {
    clarityProjectId:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID
        : undefined,
  }
}

/**
 * Returns true if Clarity has been bootstrapped or its script tag is present
 * in the current browser document.
 */
export function isClarityActiveInDocument(
  win?: ClarityBrowserWindow | null,
  doc?: Document | null
): boolean {
  const targetWin = win ?? getDefaultWindow()
  const targetDoc = doc ?? getDefaultDocument()
  if (!targetWin) return false
  if (targetWin[CLARITY_INIT_SYMBOL] && targetWin[CLARITY_INIT_SYMBOL]!.size > 0) {
    return true
  }
  if (typeof targetWin.clarity === 'function') {
    return true
  }
  if (targetDoc && typeof targetDoc.querySelector === 'function') {
    if (targetDoc.querySelector(`script[${CLARITY_SCRIPT_ATTR}]`)) {
      return true
    }
  }
  return false
}

/**
 * Immediately terminates any active or queued Clarity recording in the current
 * document: invokes `clarity('stop')` and `clarity('consent', false)` (so even
 * a late-arriving async Clarity script halts immediately on replay of `clarity.q`),
 * removes injected Clarity `<script>` elements, and latches this document stopped.
 */
export function stopClaritySession(
  win?: ClarityBrowserWindow | null,
  doc?: Document | null
): boolean {
  const targetWin = win ?? getDefaultWindow()
  const targetDoc = doc ?? getDefaultDocument()
  if (!targetWin) return false

  const wasActive = isClarityActiveInDocument(targetWin, targetDoc)
  targetWin[CLARITY_STOPPED_SYMBOL] = true

  if (typeof targetWin.clarity === 'function') {
    try {
      targetWin.clarity('stop')
    } catch {
      // Ignore SDK errors during shutdown.
    }
    try {
      targetWin.clarity('consent', false)
    } catch {
      // Ignore SDK errors during consent revocation.
    }
  }

  if (targetDoc && typeof targetDoc.querySelectorAll === 'function') {
    try {
      const scripts = targetDoc.querySelectorAll(`script[${CLARITY_SCRIPT_ATTR}]`)
      for (const node of Array.from(scripts)) {
        if (typeof node.remove === 'function') {
          node.remove()
        } else if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
          node.parentNode.removeChild(node)
        }
      }
    } catch {
      // Ignore DOM removal errors.
    }
  }

  return wasActive
}

/**
 * Returns true if navigating to `targetHref` from the current document MUST
 * cross a hard full-page privacy boundary (because Clarity is currently active
 * in this document AND `targetHref` enters a sensitive route or carries sensitive
 * query parameters/values).
 */
export function willTriggerHardPrivacyNavigation(
  targetHref: string,
  runtime?: {
    win?: ClarityBrowserWindow | null
    doc?: Document | null
  }
): boolean {
  try {
    const win = runtime?.win ?? getDefaultWindow()
    const doc = runtime?.doc ?? getDefaultDocument()
    if (!win || !doc) return false
    if (!isClarityActiveInDocument(win, doc)) return false
    return isSensitiveNavigationTarget(targetHref, win.location?.origin)
  } catch {
    return false
  }
}

/**
 * Unified cross-boundary programmatic navigation helper (P0-A2).
 * Call BEFORE `router.push(...)` / `router.replace(...)`:
 * - When Clarity is active in the current public document and `targetHref` hits
 *   any sensitive route or sensitive query/value, IMMEDIATELY stops Clarity
 *   (`clarity('stop')` + `clarity('consent', false)` + removes `<script>`) and
 *   performs a hard full-page `window.location.assign(targetHref)` BEFORE any
 *   `history.pushState` / Next.js router state mutation occurs.
 * - Otherwise delegates directly to `spaNavigate(targetHref)`.
 */
export function navigateRespectingPrivacyBoundary(
  targetHref: string,
  spaNavigate: (href: string) => void,
  runtime?: {
    win?: ClarityBrowserWindow | null
    doc?: Document | null
  }
): 'hard' | 'spa' {
  const win = runtime?.win ?? getDefaultWindow()
  const doc = runtime?.doc ?? getDefaultDocument()
  if (
    win &&
    doc &&
    isClarityActiveInDocument(win, doc) &&
    isSensitiveNavigationTarget(targetHref, win.location?.origin)
  ) {
    stopClaritySession(win, doc)
    try {
      const resolved = new URL(
        targetHref,
        win.location?.href || win.location?.origin || 'https://d4u.invalid'
      )
      if (typeof win.location?.assign === 'function') {
        win.location.assign(resolved.href)
        return 'hard'
      }
    } catch {
      if (typeof win.location?.assign === 'function') {
        win.location.assign(targetHref)
        return 'hard'
      }
    }
  }
  spaNavigate(targetHref)
  return 'spa'
}

/**
 * Enforces a hard document boundary when navigating from a public Clarity-recorded
 * document into a sensitive route (or sensitive query string), e.g. via browser
 * Back/Forward (`popstate`). Stops Clarity immediately and replaces the document
 * via `location.replace` so the sensitive page runs in a fresh document with 0
 * Clarity script and 0 history listeners.
 *
 * Returns true if a hard navigation boundary transition was triggered.
 */
export function enforcePrivacyNavigationBoundary(
  pathname: string,
  search = '',
  runtime?: {
    win?: ClarityBrowserWindow | null
    doc?: Document | null
  }
): boolean {
  try {
    const win = runtime?.win ?? getDefaultWindow()
    const doc = runtime?.doc ?? getDefaultDocument()
    if (!win || !doc) return false

    const isSensitiveTarget =
      isSensitivePrivacyRoute(pathname) ||
      isSensitiveQueryValue(pathname) ||
      hasSensitiveQueryParams(search)
    if (!isSensitiveTarget) return false

    if (!isClarityActiveInDocument(win, doc)) {
      return false
    }

    stopClaritySession(win, doc)

    const targetHref = win.location?.href
    if (targetHref && typeof win.location?.replace === 'function') {
      win.location.replace(targetHref)
      return true
    }
    return false
  } catch {
    return false
  }
}

/**
 * Installs a capture-phase document click guard so clicking an internal link to
 * `/pay*`, `/payit*`, `/account*`, `/checkout*`, or `/share-collection*` (or a URL
 * with sensitive query params) while Clarity is active in the current public document
 * stops Clarity immediately and performs a hard full-page navigation (`location.assign`)
 * instead of a Next.js SPA transition.
 *
 * When Clarity is NOT active (default disabled state), this listener is a complete no-op.
 */
export function installPrivacyNavigationBoundaryGuard(
  runtime?: {
    win?: ClarityBrowserWindow | null
    doc?: Document | null
  }
): () => void {
  const win = runtime?.win ?? getDefaultWindow()
  const doc = runtime?.doc ?? getDefaultDocument()
  if (!win || !doc || typeof doc.addEventListener !== 'function') {
    return () => {}
  }

  const onCaptureClick = (rawEvent: Event) => {
    try {
      const event = rawEvent as MouseEvent
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return
      }
      if (!isClarityActiveInDocument(win, doc)) {
        return
      }

      const target = event.target as Element | null
      const anchor =
        target && typeof target.closest === 'function'
          ? (target.closest('a[href]') as HTMLAnchorElement | null)
          : null
      if (!anchor) return

      const targetAttr = anchor.getAttribute?.('target')
      if (targetAttr && targetAttr !== '_self') return
      if (anchor.hasAttribute?.('download')) return

      const rawHref = anchor.getAttribute?.('href')
      if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:')) {
        return
      }

      const currentOrigin = win.location?.origin
      if (!currentOrigin) return

      const resolved = new URL(rawHref, win.location?.href || currentOrigin)
      if (resolved.origin !== currentOrigin) return

      if (!isSensitiveNavigationTarget(resolved.href, currentOrigin)) {
        return
      }

      stopClaritySession(win, doc)
      event.preventDefault()
      event.stopPropagation()
      if (typeof win.location?.assign === 'function') {
        win.location.assign(resolved.href)
      }
    } catch {
      // Never block link navigation on guard error.
    }
  }

  doc.addEventListener('click', onCaptureClick, true)
  return () => {
    try {
      doc.removeEventListener('click', onCaptureClick, true)
    } catch {
      // Ignore cleanup errors.
    }
  }
}

function ensureClarityBootstrapped(
  win: ClarityBrowserWindow,
  doc: Document,
  projectId: string
): ClarityFunction | null {
  if (win[CLARITY_STOPPED_SYMBOL]) {
    return null
  }

  if (typeof win.clarity !== 'function') {
    const stub: ClarityFunction = function clarityStub() {
      // Official Microsoft Clarity queue stub contract.
      // eslint-disable-next-line prefer-rest-params
      ;(stub.q = stub.q || []).push(arguments)
    }
    win.clarity = stub
  }

  const initialized = getInitializedSet(win)
  if (!initialized.has(projectId)) {
    const scriptSelector = `script[${CLARITY_SCRIPT_ATTR}="${projectId}"]`
    const existingScript =
      typeof doc.querySelector === 'function'
        ? doc.querySelector(scriptSelector)
        : null

    if (!existingScript && typeof doc.createElement === 'function') {
      const script = doc.createElement('script')
      script.async = true
      script.referrerPolicy = 'no-referrer'
      script.src = `${CLARITY_SCRIPT_ORIGIN}/tag/${encodeURIComponent(projectId)}`
      if (typeof script.setAttribute === 'function') {
        script.setAttribute(CLARITY_SCRIPT_ATTR, projectId)
        script.setAttribute('referrerpolicy', 'no-referrer')
      }
      const mountTarget = doc.head ?? doc.documentElement
      if (mountTarget && typeof mountTarget.appendChild === 'function') {
        mountTarget.appendChild(script)
      }
    }
    initialized.add(projectId)
  }

  return win.clarity
}

export function resetClarityRuntimeForTests(win?: ClarityBrowserWindow | null): void {
  const target = win ?? getDefaultWindow()
  if (target) {
    if (target[CLARITY_INIT_SYMBOL]) {
      target[CLARITY_INIT_SYMBOL]!.clear()
    }
    delete target[CLARITY_STOPPED_SYMBOL]
  }
}

/**
 * Direct Microsoft Clarity heatmap & session replay adapter (zero Zernio dependency).
 *
 * Non-overridable privacy & safety guardrails:
 * - Strictly DISABLED by default when `NEXT_PUBLIC_CLARITY_PROJECT_ID` is empty:
 *   0 `<script>` injections, 0 `window.clarity` calls, 0 external network requests.
 * - Unconditionally excludes `/pay`, `/pay/*`, `/payit/*`, `/account`, `/account/*`,
 *   `/checkout`, `/checkout/*`, `/share-collection`, `/share-collection/*`, and any
 *   URL/referrer containing sensitive query parameters or emails (no override switch).
 * - If Clarity was already active on a public page and a sensitive context is entered,
 *   immediately calls `clarity('stop')` and `clarity('consent', false)` and latches
 *   recording stopped (paired with hard document navigation across the boundary).
 * - Dynamic `<script>` enforces `referrerPolicy = 'no-referrer'`.
 * - Never calls `clarity('identify', ...)`, restricts `page_type` to a fixed public
 *   enum, and never passes email, phone, name, order ID, card token, or search text.
 */
export function createClarityAdapter(
  config: ClarityAdapterConfig = {},
  runtime: ClarityRuntimeOverrides = {}
): WebTrackingAdapter {
  const resolveConfig = () => {
    const envSnap = (runtime.readEnv ?? readStaticClarityEnv)(config.env)
    const rawId = (config.projectId ?? envSnap.clarityProjectId ?? '').trim()
    const validId = isValidClarityProjectId(rawId) ? rawId : ''
    const enabled = config.enabled === false ? false : Boolean(validId)
    return {
      enabled,
      projectId: validId,
    }
  }

  return {
    name: 'clarity',
    isEnabled: () => resolveConfig().enabled,
    track(event: DispatchedWebEvent): void {
      try {
        const cfg = resolveConfig()
        if (!cfg.enabled || !cfg.projectId) return

        const win = (runtime.getWindow ?? getDefaultWindow)()
        const doc = (runtime.getDocument ?? getDefaultDocument)()
        if (!win || !doc) return

        const currentPath = win.location?.pathname ?? '/'
        const currentSearch = win.location?.search ?? ''
        const docReferrer = typeof doc.referrer === 'string' ? doc.referrer : ''

        const isSensitive = isClaritySensitiveContext(event, {
          pathname: currentPath,
          search: currentSearch,
          referrer: docReferrer,
        })
        if (isSensitive) {
          if (isClarityActiveInDocument(win, doc)) {
            stopClaritySession(win, doc)
          }
          return
        }

        if (win[CLARITY_STOPPED_SYMBOL]) {
          return
        }

        const clarity = ensureClarityBootstrapped(win, doc, cfg.projectId)
        if (!clarity) return

        const commands = buildClarityCommands(event)
        if (!commands) return

        for (const [key, value] of commands.tags) {
          clarity('set', key, value)
        }
        for (const eventName of commands.events) {
          clarity('event', eventName)
        }
      } catch {
        // Strictly isolate Clarity runtime failures from shopper UX.
      }
    },
  }
}

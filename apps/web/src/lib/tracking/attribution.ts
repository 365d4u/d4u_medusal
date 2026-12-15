import {
  TOUCH_LIMITS,
  type AttributionTouch,
  type StoreAttributionSnapshot,
  type StoreTrackingAttributionRequest,
  type StoreTrackingAttributionResponse,
} from './types.ts'

export const AID_COOKIE_NAME = '_d4u_aid'
export const ATTR_COOKIE_NAME = '_d4u_attr'

export const AID_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60 // 400 days
export const ATTR_COOKIE_MAX_AGE_SECONDS = 90 * 24 * 60 * 60 // 90 days

const MAX_ATTR_COOKIE_ENCODED_BYTES = 3200
const SAFE_ANONYMOUS_ID_PATTERN = /^[\w.:-]{8,128}$/
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f-\x9f]/g
const SECRET_OR_EMAIL_PATTERN =
  /@|(?:sk|rk)_(?:live|test)_|(?:api[_-]?key|bearer|password|secret|token)\s*[:= ]/i
const CARD_DIGIT_CANDIDATE_PATTERN = /(?:^|[^\d])(?:\d[ -]?){13,19}(?!\d)/
const PRIVATE_PAGE_PATTERN =
  /\/(?:pay|payit|account|checkout|share-collection|invoices|payment-cards|auth|reset-password)(?:\/|$)/i

export const ATTRIBUTION_QUERY_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'ttclid',
  'ad_id',
  'adset_id',
  'campaign_id',
] as const

export type AttributionQueryParamKey = (typeof ATTRIBUTION_QUERY_PARAMS)[number]

const BROWSER_CLICK_COOKIES = [
  { cookie: '_fbp', field: 'fbp' },
  { cookie: '_fbc', field: 'fbc' },
  { cookie: '_ttp', field: 'ttp' },
] as const

export interface CookieStoreAdapter {
  readCookieHeader(): string
  writeCookie(cookieString: string): void
  isSecureContext(): boolean
}

export interface AttributionCaptureInput {
  pathname: string
  search: string
  referrer?: string
  origin?: string
  nowIso?: string
  cookies?: CookieStoreAdapter
}

export interface AttributionCaptureResult {
  snapshot: StoreAttributionSnapshot
  changed: boolean
  hasCampaignSignal: boolean
  isPrivateRoute: boolean
}

export interface SyncAttributionOptions {
  cartId?: string | null
  customerId?: string | null
  snapshot?: StoreAttributionSnapshot
  force?: boolean
  fetchImpl?: typeof fetch
  cookies?: CookieStoreAdapter
  endpoint?: string
  authenticatedEndpoint?: string
}

interface PersistedAttrPayload {
  first_touch?: AttributionTouch
  last_touch?: AttributionTouch
}

const SYNC_CACHE_SESSION_KEY = 'd4u_tracking_sync_v1'
const syncedFingerprints = new Map<string, string>()

function looksLikeCardNumber(value: string): boolean {
  return (value.match(/(?:\d[ -]?){13,19}/g) ?? []).some((match) => {
    const digits = match.replace(/\D/g, '').split('').reverse()
    const checksum = digits.reduce((sum, ch, index) => {
      const digit = Number(ch) * (index % 2 ? 2 : 1)
      return sum + (digit > 9 ? digit - 9 : digit)
    }, 0)
    return checksum % 10 === 0
  })
}

/**
 * Mirrors Wave 1 `trackingText` safety checks while trimming and truncating
 * overlong query/cookie values so noisy campaign parameters never trigger 400s.
 */
export function sanitizeTrackingTextValue(
  raw: unknown,
  limit: number
): string | undefined {
  if (typeof raw !== 'string') return undefined
  const stripped = raw.replace(CONTROL_CHAR_PATTERN, '').trim()
  if (!stripped) return undefined
  const truncated = stripped.slice(0, limit).trim()
  if (!truncated) return undefined
  if (SECRET_OR_EMAIL_PATTERN.test(truncated)) return undefined
  if (CARD_DIGIT_CANDIDATE_PATTERN.test(truncated) && looksLikeCardNumber(truncated)) {
    return undefined
  }
  return truncated
}

export function isPrivateTrackingPage(rawPathOrUrl: string): boolean {
  if (typeof rawPathOrUrl !== 'string') return true
  const withoutQuery = rawPathOrUrl.split(/[?#]/, 1)[0] ?? ''
  if (!withoutQuery) return true
  try {
    const relative = /^\/(?!\/)/.test(withoutQuery)
    const parsed = relative
      ? new URL(withoutQuery, 'https://store.invalid')
      : new URL(withoutQuery)
    const decoded = decodeURIComponent(parsed.pathname)
    return PRIVATE_PAGE_PATTERN.test(decoded)
  } catch {
    return true
  }
}

/**
 * Normalizes a public storefront landing path or external referrer URL.
 * Mirrors Wave 1 `packages/contracts/src/tracking.ts#publicPage`:
 * - Strips query string & hash fragment
 * - Rejects private routes (`/pay`, `/payit`, `/account`, `/checkout`, etc.)
 * - Rejects credentials, `@`, control characters, backslashes, or residual `%`
 */
export function sanitizePublicPageUrl(
  raw: unknown,
  options: { allowOrigin: boolean; currentOrigin?: string }
): string | undefined {
  if (typeof raw !== 'string') return undefined
  const cleaned = raw.replace(CONTROL_CHAR_PATTERN, '').trim()
  if (!cleaned) return undefined

  const isRelative = /^\/(?!\/)/.test(cleaned)
  if (!options.allowOrigin && !isRelative) {
    // Allow extracting pathname from same-origin absolute URL for landing_page
    if (!/^https?:\/\//i.test(cleaned)) return undefined
  } else if (options.allowOrigin && !/^https?:\/\//i.test(cleaned)) {
    return undefined
  }

  let parsed: URL
  try {
    parsed = isRelative ? new URL(cleaned, 'https://store.invalid') : new URL(cleaned)
  } catch {
    return undefined
  }

  if (parsed.username || parsed.password) return undefined
  if (options.allowOrigin && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return undefined
  }

  if (options.allowOrigin && options.currentOrigin) {
    try {
      const current = new URL(options.currentOrigin)
      if (current.origin.toLowerCase() === parsed.origin.toLowerCase()) {
        return undefined
      }
    } catch {
      // Ignore malformed currentOrigin.
    }
  }

  let decodedPath: string
  try {
    decodedPath = decodeURIComponent(parsed.pathname)
  } catch {
    return options.allowOrigin ? `${parsed.origin}/` : undefined
  }

  if (/[%?#\\\x00-\x1f@]/.test(decodedPath) || PRIVATE_PAGE_PATTERN.test(decodedPath)) {
    // Preserve external referrer origin (e.g. tiktok.com/@handle, youtube.com/@channel)
    // while keeping full Wave 1 `publicPage` & `trackingText` compliance.
    if (options.allowOrigin && !SECRET_OR_EMAIL_PATTERN.test(parsed.origin)) {
      const originOnly = `${parsed.origin}/`
      return originOnly.length <= TOUCH_LIMITS.referrer ? originOnly : undefined
    }
    return undefined
  }

  const normalized = (options.allowOrigin ? parsed.origin : '') + parsed.pathname
  if (!normalized || normalized.length > TOUCH_LIMITS.landing_page) {
    return undefined
  }
  if (SECRET_OR_EMAIL_PATTERN.test(normalized)) return undefined
  return normalized
}

export function sanitizeIsoTimestamp(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const cleaned = raw.trim()
  if (!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(cleaned)) return undefined
  const parsedMs = Date.parse(cleaned)
  if (!Number.isFinite(parsedMs) || parsedMs < 0) return undefined
  return new Date(parsedMs).toISOString()
}

export function sanitizeAttributionTouch(raw: unknown): AttributionTouch {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const source = raw as Record<string, unknown>
  const out: AttributionTouch = {}

  for (const key of Object.keys(TOUCH_LIMITS) as (keyof typeof TOUCH_LIMITS)[]) {
    const val = source[key]
    if (val == null) continue
    if (key === 'captured_at') {
      const iso = sanitizeIsoTimestamp(val)
      if (iso) out.captured_at = iso
      continue
    }
    if (key === 'landing_page') {
      const page = sanitizePublicPageUrl(val, { allowOrigin: false })
      if (page) out.landing_page = page
      continue
    }
    if (key === 'referrer') {
      const ref = sanitizePublicPageUrl(val, { allowOrigin: true })
      if (ref) out.referrer = ref
      continue
    }
    const clean = sanitizeTrackingTextValue(val, TOUCH_LIMITS[key])
    if (clean) {
      out[key] = clean
    }
  }

  return out
}

export function generateAnonymousId(): string {
  const cryptoObj =
    typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID()
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    cryptoObj.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
  }
  // Last-resort fallback for exotic test environments without Web Crypto.
  const rand = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0')
  return `${rand()}-${rand().slice(0, 4)}-4${rand().slice(1, 4)}-a${rand().slice(1, 4)}-${rand()}${rand().slice(0, 4)}`
}

export function isValidAnonymousId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    SAFE_ANONYMOUS_ID_PATTERN.test(value) &&
    !SECRET_OR_EMAIL_PATTERN.test(value)
  )
}

export function parseDocumentCookies(cookieHeader: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!cookieHeader) return out
  for (const segment of cookieHeader.split(';')) {
    const idx = segment.indexOf('=')
    if (idx <= 0) continue
    const key = segment.slice(0, idx).trim()
    const rawVal = segment.slice(idx + 1).trim()
    if (!key) continue
    try {
      out[key] = decodeURIComponent(rawVal)
    } catch {
      out[key] = rawVal
    }
  }
  return out
}

export function serializeFirstPartyCookie(
  name: string,
  value: string,
  options: { maxAgeSeconds: number; secure: boolean }
): string {
  const maxAge = Math.max(0, Math.floor(options.maxAgeSeconds))
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'SameSite=Lax',
  ]
  if (options.secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

function createBrowserCookieAdapter(): CookieStoreAdapter | null {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return null
  }
  return {
    readCookieHeader: () => document.cookie || '',
    writeCookie: (cookieString: string) => {
      document.cookie = cookieString
    },
    isSecureContext: () => window.location.protocol === 'https:',
  }
}

function readBrowserClickCookies(
  cookiesMap: Record<string, string>
): Partial<Pick<AttributionTouch, 'fbp' | 'fbc' | 'ttp'>> {
  const result: Partial<Pick<AttributionTouch, 'fbp' | 'fbc' | 'ttp'>> = {}
  for (const { cookie, field } of BROWSER_CLICK_COOKIES) {
    const raw = cookiesMap[cookie]
    if (!raw) continue
    const clean = sanitizeTrackingTextValue(raw, TOUCH_LIMITS[field])
    if (clean) {
      result[field] = clean
    }
  }
  return result
}

function parsePersistedAttrCookie(raw: string | undefined): PersistedAttrPayload {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const record = parsed as Record<string, unknown>
    const firstTouch = sanitizeAttributionTouch(record.first_touch)
    const lastTouch = sanitizeAttributionTouch(record.last_touch)
    return {
      ...(Object.keys(firstTouch).length > 0 ? { first_touch: firstTouch } : {}),
      ...(Object.keys(lastTouch).length > 0 ? { last_touch: lastTouch } : {}),
    }
  } catch {
    return {}
  }
}

function encodeAttrCookiePayload(payload: PersistedAttrPayload): string {
  const attempt = (candidate: PersistedAttrPayload) => JSON.stringify(candidate)
  let raw = attempt(payload)
  if (encodeURIComponent(raw).length <= MAX_ATTR_COOKIE_ENCODED_BYTES) {
    return raw
  }

  // Progressively trim long URL fields while keeping ad/click/UTM identifiers intact.
  const trimmed: PersistedAttrPayload = {
    ...(payload.first_touch ? { first_touch: { ...payload.first_touch } } : {}),
    ...(payload.last_touch ? { last_touch: { ...payload.last_touch } } : {}),
  }
  for (const field of ['referrer', 'landing_page', 'utm_term', 'utm_content'] as const) {
    if (trimmed.first_touch) delete trimmed.first_touch[field]
    if (trimmed.last_touch) delete trimmed.last_touch[field]
    raw = attempt(trimmed)
    if (encodeURIComponent(raw).length <= MAX_ATTR_COOKIE_ENCODED_BYTES) {
      return raw
    }
  }

  // Last resort: keep first_touch immutable + compact last_touch identifiers.
  return attempt({
    ...(trimmed.first_touch ? { first_touch: trimmed.first_touch } : {}),
    ...(trimmed.last_touch ? { last_touch: trimmed.last_touch } : {}),
  })
}

export function extractIncomingTouch(input: {
  pathname: string
  search: string
  referrer?: string
  origin?: string
  cookiesMap?: Record<string, string>
  nowIso?: string
}): {
  touch: AttributionTouch
  hasCampaignSignal: boolean
  isPrivateRoute: boolean
} {
  const isPrivateRoute = isPrivateTrackingPage(input.pathname)
  if (isPrivateRoute) {
    return { touch: {}, hasCampaignSignal: false, isPrivateRoute: true }
  }

  const params = new URLSearchParams(
    input.search.startsWith('?') ? input.search.slice(1) : input.search
  )

  const touch: AttributionTouch = {}
  let hasCampaignSignal = false

  for (const key of ATTRIBUTION_QUERY_PARAMS) {
    const raw = params.get(key)
    if (raw == null) continue
    const clean = sanitizeTrackingTextValue(raw, TOUCH_LIMITS[key])
    if (clean) {
      touch[key] = clean
      hasCampaignSignal = true
    }
  }

  const clickCookies = readBrowserClickCookies(input.cookiesMap ?? {})
  if (clickCookies.fbp) touch.fbp = clickCookies.fbp
  if (clickCookies.fbc) touch.fbc = clickCookies.fbc
  if (clickCookies.ttp) touch.ttp = clickCookies.ttp

  const landingPage = sanitizePublicPageUrl(input.pathname, { allowOrigin: false })
  if (landingPage) {
    touch.landing_page = landingPage
  }

  const externalReferrer = sanitizePublicPageUrl(input.referrer, {
    allowOrigin: true,
    currentOrigin: input.origin,
  })
  if (externalReferrer) {
    touch.referrer = externalReferrer
    hasCampaignSignal = true
  }

  const nowIso = sanitizeIsoTimestamp(input.nowIso) ?? new Date().toISOString()
  if (Object.keys(touch).length > 0) {
    touch.captured_at = nowIso
  }

  return { touch, hasCampaignSignal, isPrivateRoute: false }
}

/**
 * Pure first-touch + last-touch attribution merge rule:
 * - Private routes never mutate `first_touch` or `last_touch`.
 * - First visit with no `first_touch` sets both `first_touch` and `last_touch`.
 * - Subsequent visits with any new attribution signal (UTM / Click ID / ad_id / external referrer)
 *   roll-update `last_touch` ONLY and NEVER overwrite `first_touch`.
 * - Subsequent visits without new signals preserve existing `first_touch` and `last_touch`.
 */
export function mergeFirstPartyAttribution(
  existing: PersistedAttrPayload | null | undefined,
  incoming: {
    touch: AttributionTouch
    hasCampaignSignal: boolean
    isPrivateRoute: boolean
  }
): { next: PersistedAttrPayload; changed: boolean } {
  const safeFirst = sanitizeAttributionTouch(existing?.first_touch)
  const safeLast = sanitizeAttributionTouch(existing?.last_touch)
  const hasExistingFirst = Object.keys(safeFirst).length > 0
  const hasExistingLast = Object.keys(safeLast).length > 0

  const base: PersistedAttrPayload = {
    ...(hasExistingFirst ? { first_touch: safeFirst } : {}),
    ...(hasExistingLast ? { last_touch: safeLast } : {}),
  }

  if (incoming.isPrivateRoute || Object.keys(incoming.touch).length === 0) {
    return { next: base, changed: false }
  }

  if (!hasExistingFirst) {
    return {
      next: {
        first_touch: incoming.touch,
        last_touch: incoming.touch,
      },
      changed: true,
    }
  }

  if (incoming.hasCampaignSignal) {
    return {
      next: {
        first_touch: safeFirst,
        last_touch: incoming.touch,
      },
      changed: true,
    }
  }

  return { next: base, changed: false }
}

export function ensureAnonymousId(cookies?: CookieStoreAdapter): string | null {
  const adapter = cookies ?? createBrowserCookieAdapter()
  if (!adapter) return null

  const parsedCookies = parseDocumentCookies(adapter.readCookieHeader())
  const existing = parsedCookies[AID_COOKIE_NAME]
  if (isValidAnonymousId(existing)) {
    return existing
  }

  const fresh = generateAnonymousId()
  try {
    adapter.writeCookie(
      serializeFirstPartyCookie(AID_COOKIE_NAME, fresh, {
        maxAgeSeconds: AID_COOKIE_MAX_AGE_SECONDS,
        secure: adapter.isSecureContext(),
      })
    )
  } catch {
    // Ignore cookie write restrictions in constrained webviews.
  }
  return fresh
}

export function captureAttribution(
  input?: Partial<AttributionCaptureInput>
): AttributionCaptureResult {
  const adapter = input?.cookies ?? createBrowserCookieAdapter()
  if (!adapter) {
    return {
      snapshot: {},
      changed: false,
      hasCampaignSignal: false,
      isPrivateRoute: false,
    }
  }

  const pathname =
    input?.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/')
  const search =
    input?.search ?? (typeof window !== 'undefined' ? window.location.search : '')
  const referrer =
    input?.referrer ?? (typeof document !== 'undefined' ? document.referrer : '')
  const origin =
    input?.origin ?? (typeof window !== 'undefined' ? window.location.origin : '')

  const parsedCookies = parseDocumentCookies(adapter.readCookieHeader())
  const isPrivateRoute = isPrivateTrackingPage(pathname)

  // Always preserve existing _d4u_aid; on private routes do NOT overwrite _d4u_attr
  // (especially /pay/[token] where backend CRM attribution may be source_locked).
  let anonymousId: string | undefined = isValidAnonymousId(parsedCookies[AID_COOKIE_NAME])
    ? parsedCookies[AID_COOKIE_NAME]
    : undefined

  if (!anonymousId && !isPrivateRoute) {
    anonymousId = ensureAnonymousId(adapter) ?? undefined
  }

  const existingAttr = parsePersistedAttrCookie(parsedCookies[ATTR_COOKIE_NAME])

  if (isPrivateRoute) {
    return {
      snapshot: {
        ...(anonymousId ? { anonymous_id: anonymousId } : {}),
        ...(existingAttr.first_touch ? { first_touch: existingAttr.first_touch } : {}),
        ...(existingAttr.last_touch ? { last_touch: existingAttr.last_touch } : {}),
      },
      changed: false,
      hasCampaignSignal: false,
      isPrivateRoute: true,
    }
  }

  const incoming = extractIncomingTouch({
    pathname,
    search,
    referrer,
    origin,
    cookiesMap: parsedCookies,
    nowIso: input?.nowIso,
  })

  const { next, changed } = mergeFirstPartyAttribution(existingAttr, incoming)

  if (changed) {
    try {
      const encodedPayload = encodeAttrCookiePayload(next)
      adapter.writeCookie(
        serializeFirstPartyCookie(ATTR_COOKIE_NAME, encodedPayload, {
          maxAgeSeconds: ATTR_COOKIE_MAX_AGE_SECONDS,
          secure: adapter.isSecureContext(),
        })
      )
    } catch {
      // Ignore cookie write failures silently.
    }
  }

  const snapshot: StoreAttributionSnapshot = {
    ...(anonymousId ? { anonymous_id: anonymousId } : {}),
    ...(next.first_touch ? { first_touch: next.first_touch } : {}),
    ...(next.last_touch ? { last_touch: next.last_touch } : {}),
  }

  return {
    snapshot,
    changed,
    hasCampaignSignal: incoming.hasCampaignSignal,
    isPrivateRoute: false,
  }
}

export function getAttributionSnapshot(
  cookies?: CookieStoreAdapter
): StoreAttributionSnapshot {
  const adapter = cookies ?? createBrowserCookieAdapter()
  if (!adapter) return {}

  const parsedCookies = parseDocumentCookies(adapter.readCookieHeader())
  const anonymousId = isValidAnonymousId(parsedCookies[AID_COOKIE_NAME])
    ? parsedCookies[AID_COOKIE_NAME]
    : undefined
  const persisted = parsePersistedAttrCookie(parsedCookies[ATTR_COOKIE_NAME])
  const clickCookies = readBrowserClickCookies(parsedCookies)

  let lastTouch = persisted.last_touch
  if (
    Object.keys(clickCookies).length > 0 &&
    lastTouch &&
    (!lastTouch.fbp && clickCookies.fbp ||
      !lastTouch.fbc && clickCookies.fbc ||
      !lastTouch.ttp && clickCookies.ttp)
  ) {
    lastTouch = {
      ...lastTouch,
      ...(clickCookies.fbp && !lastTouch.fbp ? { fbp: clickCookies.fbp } : {}),
      ...(clickCookies.fbc && !lastTouch.fbc ? { fbc: clickCookies.fbc } : {}),
      ...(clickCookies.ttp && !lastTouch.ttp ? { ttp: clickCookies.ttp } : {}),
    }
  }

  return {
    ...(anonymousId ? { anonymous_id: anonymousId } : {}),
    ...(persisted.first_touch ? { first_touch: persisted.first_touch } : {}),
    ...(lastTouch ? { last_touch: lastTouch } : {}),
  }
}

function readSyncedFingerprint(targetKey: string): string | null {
  const inMem = syncedFingerprints.get(targetKey)
  if (inMem) return inMem
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(SYNC_CACHE_SESSION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Record<string, string>
    return typeof parsed?.[targetKey] === 'string' ? parsed[targetKey] : null
  } catch {
    return null
  }
}

function writeSyncedFingerprint(targetKey: string, fingerprint: string): void {
  syncedFingerprints.set(targetKey, fingerprint)
  if (typeof window === 'undefined') return
  try {
    const raw = window.sessionStorage.getItem(SYNC_CACHE_SESSION_KEY)
    const parsed: Record<string, string> =
      raw && raw.startsWith('{') ? (JSON.parse(raw) as Record<string, string>) : {}
    parsed[targetKey] = fingerprint
    // Keep sessionStorage tiny (max 20 entries).
    const keys = Object.keys(parsed)
    if (keys.length > 20) {
      for (const oldKey of keys.slice(0, keys.length - 20)) {
        delete parsed[oldKey]
      }
    }
    window.sessionStorage.setItem(SYNC_CACHE_SESSION_KEY, JSON.stringify(parsed))
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function resetAttributionSyncCacheForTests(): void {
  syncedFingerprints.clear()
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.removeItem(SYNC_CACHE_SESSION_KEY)
    } catch {
      // Ignore.
    }
  }
}

function buildSyncRequestPayload(
  snapshot: StoreAttributionSnapshot,
  cartId?: string | null,
  customerId?: string | null
): { targetKey: string; payload: StoreTrackingAttributionRequest } | null {
  const cleanCartId =
    typeof cartId === 'string' && cartId.trim() ? cartId.trim() : undefined
  const cleanCustomerId =
    !cleanCartId && typeof customerId === 'string' && customerId.trim()
      ? customerId.trim()
      : undefined
  const cleanAnonId = isValidAnonymousId(snapshot.anonymous_id)
    ? snapshot.anonymous_id
    : undefined

  if (!cleanCartId && !cleanCustomerId && !cleanAnonId) {
    return null
  }

  const firstTouch = sanitizeAttributionTouch(snapshot.first_touch)
  const lastTouch = sanitizeAttributionTouch(snapshot.last_touch)

  const payload: StoreTrackingAttributionRequest = {
    ...(cleanCartId ? { cart_id: cleanCartId } : {}),
    ...(cleanCustomerId ? { customer_id: cleanCustomerId } : {}),
    ...(cleanAnonId ? { anonymous_id: cleanAnonId } : {}),
    ...(Object.keys(firstTouch).length > 0 ? { first_touch: firstTouch } : {}),
    ...(Object.keys(lastTouch).length > 0 ? { last_touch: lastTouch } : {}),
  }

  const targetKey = cleanCartId
    ? `cart:${cleanCartId}`
    : cleanCustomerId
      ? `customer:${cleanCustomerId}`
      : `session:${cleanAnonId}`

  return { targetKey, payload }
}

async function postAttributionOnce(
  url: string,
  payload: StoreTrackingAttributionRequest,
  fetchImpl: typeof fetch
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const response = await fetchImpl(url, {
    method: 'POST',
    credentials: 'same-origin',
    keepalive: true,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  })

  let body: Record<string, unknown> = {}
  try {
    const parsed = await response.json()
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>
    }
  } catch {
    body = {}
  }

  return { ok: response.ok, status: response.status, body }
}

/**
 * Asynchronously syncs the current first-party attribution snapshot to
 * Next.js BFF `/api/tracking/attribution` -> Medusa `POST /store/tracking/attribution`.
 *
 * - Deduplicates identical `(target, snapshot)` pairs within the browser session
 *   so repeated navigations never spam the backend.
 * - Fire-and-forget safe: swallows all errors and never throws or blocks UX.
 * - Falls back once to `/account/api/tracking/attribution` if a logged-in customer's
 *   account-scoped cart/customer target returns 401 on `/api/tracking/attribution`
 *   (because HttpOnly customer auth cookies are scoped to `Path=/account`).
 */
export async function syncAttributionToBackend(
  options: SyncAttributionOptions = {}
): Promise<StoreTrackingAttributionResponse | null> {
  try {
    const fetchImpl = options.fetchImpl ?? (typeof fetch === 'function' ? fetch : null)
    if (!fetchImpl) return null

    const baseSnapshot = options.snapshot ?? getAttributionSnapshot(options.cookies)
    const anonymousId =
      baseSnapshot.anonymous_id ??
      (options.cookies ? ensureAnonymousId(options.cookies) : ensureAnonymousId()) ??
      undefined

    const snapshot: StoreAttributionSnapshot = {
      ...baseSnapshot,
      ...(anonymousId ? { anonymous_id: anonymousId } : {}),
    }

    const built = buildSyncRequestPayload(snapshot, options.cartId, options.customerId)
    if (!built) return null

    const fingerprint = JSON.stringify(built.payload)
    if (!options.force && readSyncedFingerprint(built.targetKey) === fingerprint) {
      return null
    }

    const primaryUrl = options.endpoint ?? '/api/tracking/attribution'
    const authUrl = options.authenticatedEndpoint ?? '/account/api/tracking/attribution'

    let result = await postAttributionOnce(primaryUrl, built.payload, fetchImpl)

    if (
      !result.ok &&
      result.status === 401 &&
      authUrl !== primaryUrl &&
      (built.payload.cart_id || built.payload.customer_id) &&
      (result.body.code === 'CART_OWNERSHIP_CONFLICT' ||
        result.body.code === 'CUSTOMER_MISMATCH')
    ) {
      result = await postAttributionOnce(authUrl, built.payload, fetchImpl)
    }

    if (!result.ok) {
      return null
    }

    writeSyncedFingerprint(built.targetKey, fingerprint)

    if (
      typeof result.body.entity_type === 'string' &&
      typeof result.body.entity_id === 'string' &&
      typeof result.body.source_locked === 'boolean'
    ) {
      return result.body as unknown as StoreTrackingAttributionResponse
    }
    return null
  } catch {
    return null
  }
}

import {
  AD_IDENTIFIER_TOUCH_KEYS,
  boundMetaFbc,
  freshMetaFbc,
  getRuntimeTrackingConfig,
  isGaClientId,
  isGaSessionId,
  isMetaClickId,
  isMetaFbc,
  metaFbc,
  resolveRuntimeChannelState,
  TOUCH_LIMITS,
  parseAttributionTouch,
  trackingAdIdentifier,
  trackingId,
  trackingIsoTime,
  trackingText,
  type AttributionTouch,
  type StoreAttributionSnapshot,
  type StoreTrackingAttributionRequest,
  type StoreTrackingAttributionResponse,
} from './types.ts'

export const AID_COOKIE_NAME = '_d4u_aid'
export const ATTR_COOKIE_NAME = '_d4u_attr'
export const ATTR_ISO_COOKIE_NAME = '_d4u_attr_iso'
export const BIND_COOKIE_NAME = '_d4u_bind'
export const GA_COOKIE_NAME = '_ga'

const GA_COOKIE_CLIENT_ID_PATTERN = /^GA\d+\.\d+\.(\d{1,20}\.\d{1,20})$/
const GA4_MEASUREMENT_ID_PATTERN = /^G-[A-Z0-9]{4,20}$/i

export const AID_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60 // 400 days
export const ATTR_COOKIE_MAX_AGE_SECONDS = 90 * 24 * 60 * 60 // 90 days
export const ATTR_ISO_COOKIE_MAX_AGE_SECONDS = 90 * 24 * 60 * 60 // 90 days
export const BIND_COOKIE_MAX_AGE_SECONDS = 90 * 24 * 60 * 60 // 90 days (aligned with _d4u_attr)

export const MAX_ATTR_COOKIE_ENCODED_BYTES = 3200
const INITIAL_TOUCH_HEADROOM_TARGET_BYTES = 2400
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f-\x9f]/g
const UNICODE_DASH_PATTERN = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g
const UNICODE_SPACE_PATTERN = /[\u00A0\u1680\u2000-\u200B\u202F\u205F\u3000]/g
const PRIVATE_PAGE_PATTERN =
  /\/(?:pay|payit|track|account|preview\/landing|preview\/category|checkout|share-collection|invoices|payment-cards|auth|reset-password)(?:\/|$)/i
const SENSITIVE_RELATIVE_OR_ABSOLUTE_PATH_PATTERN =
  /(?:^|[\s?&=#]|https?:\/\/[^/\s]+)\/?(?:pay|payit|track|account|preview\/landing|preview\/category|checkout|share-collection|invoices|payment-cards|auth|reset-password)(?:\/|$|[?#])/i
const SENSITIVE_EMBEDDED_KV_PATTERN =
  /(?:^|[?&#\s/])(?:token|key|code|email|mail|phone|tel|secret|password|passwd|pwd|auth|session|nonce|challenge|next|redirect|returnTo)\s*[:=]/i
const SENSITIVE_EMAIL_PATTERN = /[^\s@]+@[^\s@]+\.[^\s@]{2,}/
const SENSITIVE_SECRET_PATTERN =
  /(?:sk|rk)_(?:live|test)_|\bbearer\s+[A-Za-z0-9._-]{12,}/i
const PRIVATE_PAY_LINK_PATTERN =
  /(?:https?:\/\/[^\s]*|\/)(?:pay|payit|checkout\/order-pay|payment-cards|invoices|share-collection)(?:\/[^\s]*)?/gi
const PRIVATE_PAY_LINK_TEST_PATTERN =
  /(?:https?:\/\/[^\s]*|\/)(?:pay|payit|checkout\/order-pay|payment-cards|invoices|share-collection)(?:\/[^\s]*)?/i

export const STANDARD_AD_QUERY_PARAM_KEYS: ReadonlySet<string> = new Set([
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'ttclid',
  'msclkid',
  'epik',
  'platform',
  'ad_account_id',
  'ad_id',
  'adset_id',
  'campaign_id',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_adset',
  'utm_term',
  'utm_id',
  '_gl',
  'gad_source',
  'gad_campaignid',
])

const AD_CLICK_TOKEN_PATTERN = /^[A-Za-z0-9_.-]{1,512}$/
const AD_SHORT_TOKEN_PATTERN = /^[A-Za-z0-9_.-]{1,32}$/
const AD_ID_TOKEN_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/
const AD_UTM_TOKEN_PATTERN = /^[A-Za-z0-9_.-]{1,256}$/
const AD_GL_TOKEN_PATTERN = /^[A-Za-z0-9_.*~-]{1,1024}$/
// Keep digit runs in opaque campaign IDs, but never a standalone phone,
// formatted number, bearer link, or explicitly labelled credential.
const AD_PHONE = /^(?:\+|00)?\d{10,15}$|(?:^|[^a-z0-9])(?:\d{1,3}[-.])?\d{2,4}[-.]\d{3,4}[-.]\d{3,4}(?:$|[^a-z0-9])|(?:^|[_.*-])(?:phone|tel|call|mobile)[_.*-]\d{7,15}(?:$|[_.*-])/i
const AD_SECRET = /^(?:(?:rt_)?[\w-]{43}|(?:inv_[a-z0-9]{1,11}|irt_[a-z0-9]{1,11}\.\d{10})\.[\w-]{24}|eyJ[\w-]+\.[\w-]+\.[\w-]+)$|(?:^|[.*_-])(?:token|secret|password|bearer|api[_-]?key)[.*_-]/i

export function sensitiveAdValue(key: string, value: string): boolean {
  const decoded = decodeTrackingValueSafely(value)
  if (decoded == null || /%[0-9a-f]{2}|\uFFFD/i.test(decoded) || AD_SECRET.test(decoded)) return true
  if (key === 'gad_campaignid' && /^\d{11,20}$/.test(decoded) && !/^1\d{10}$/.test(decoded)) return false
  return AD_PHONE.test(decoded) || (key === '_gl' && /(?:^|\*)\d{10,15}(?:\*|$)/.test(decoded))
}

export function uniqueAdParam(params: URLSearchParams, key: string): string | null {
  const values = [...params.keys()].filter(k => k.trim().toLowerCase() === key)
  return values.length === 1 ? params.get(key) : null
}

// Phone number patterns for free-text PII scrubbing (NEVER applied to structured ad identifiers).
// Evaluated AFTER normalizing Unicode dashes/spaces AND collapsing consecutive whitespace,
// and matching optional attached/separated extension suffixes (e.g. `x123`, `ext. 123`, `extension 45`).
const PHONE_EXT_SUFFIX_SRC = '(?:\\s*(?:(?:ext\\.?|extension|x)\\s*\\d{1,6}))?'
const PHONE_EXT_STRIP_RE = /\s*(?:ext\.?|extension|x)\s*\d{1,6}$/i
const INTL_PHONE_PATTERN = new RegExp(
  `(?<![A-Za-z0-9])(?:\\+|00)\\d{1,3}[\\s.-]?(?:\\(\\d{1,4}\\)|\\d{1,4})(?:[\\s.-]?\\d{2,7}){1,4}${PHONE_EXT_SUFFIX_SRC}(?![A-Za-z0-9])`,
  'gi'
)
const NANP_PAREN_PHONE_PATTERN = new RegExp(
  `(?<![A-Za-z0-9])(?:1[\\s.-]?)?\\(\\d{3}\\)[\\s.-]?\\d{3}[\\s.-]?\\d{4}${PHONE_EXT_SUFFIX_SRC}(?![A-Za-z0-9])`,
  'gi'
)
const NANP_SEP_PHONE_PATTERN = new RegExp(
  `(?<![A-Za-z0-9])(?:1[\\s.-]?)?[2-9]\\d{2}[\\s.-]\\d{3}[\\s.-]?\\d{4}${PHONE_EXT_SUFFIX_SRC}(?![A-Za-z0-9])`,
  'gi'
)
const GROUPED_PHONE_PATTERN = new RegExp(
  `(?<![A-Za-z0-9])\\d{3,4}[\\s.-]\\d{3,4}[\\s.-]\\d{3,4}${PHONE_EXT_SUFFIX_SRC}(?![A-Za-z0-9])`,
  'gi'
)
const NANP_PLAIN_PHONE_PATTERN = new RegExp(
  `(?<![A-Za-z0-9])(?:1)?[2-9]\\d{2}[2-9]\\d{6}${PHONE_EXT_SUFFIX_SRC}(?![A-Za-z0-9])`,
  'gi'
)
const GENERIC_PHONE_CANDIDATE_PATTERN = new RegExp(
  `(?<![A-Za-z0-9])(?:\\+|00)?(?:\\(\\d{2,4}\\)|\\d{2,4})(?:[\\s.-]?\\(?\\d{2,7}\\)?){1,4}${PHONE_EXT_SUFFIX_SRC}(?![A-Za-z0-9])`,
  'gi'
)

const AD_IDENTIFIER_KEY_SET = new Set<string>(AD_IDENTIFIER_TOUCH_KEYS)

export const ATTRIBUTION_QUERY_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_adset',
  'utm_term',
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'ttclid',
  'epik',
  'platform',
  'ad_account_id',
  'ad_id',
  'adset_id',
  'campaign_id',
] as const

export type AttributionQueryParamKey = (typeof ATTRIBUTION_QUERY_PARAMS)[number]

const BROWSER_CLICK_COOKIES = [
  { cookie: '_fbp', field: 'fbp' },
  { cookie: '_fbc', field: 'fbc' },
  { cookie: '_ttp', field: 'ttp' },
  { cookie: '_epik', field: 'epik' },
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
  /**
   * When true (e.g., browser Back/Forward `popstate` traversal), never overwrite
   * `last_touch` with an older history entry's campaign query parameters.
   */
  isHistoryTraversal?: boolean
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
  pathname?: string
  env?: Record<string, string | undefined>
  gaEnabled?: boolean
  analyticsConsent?: boolean
  gaSessionId?: string | null
  nowMs?: number
}

export interface BuildSyncRequestPayloadOptions {
  cookies?: CookieStoreAdapter
  pathname?: string
  env?: Record<string, string | undefined>
  gaEnabled?: boolean
  analyticsConsent?: boolean
  gaSessionId?: string | null
  nowMs?: number
}

export interface PersistedAttrPayload {
  first_touch?: AttributionTouch
  last_touch?: AttributionTouch
}

interface AdapterMemoryState {
  anonymousId: string | null
  attr: PersistedAttrPayload | null
  cookieBaseline: string | null
  lastCanonicalQuerySignalKey: string | null
}

interface CustomerSessionIsolationState {
  activeCustomerId: string | null
  consumedDeviceFingerprint: string | null
  isolatedFromPreviousCustomer: boolean
  postLogoutSnapshot: StoreAttributionSnapshot | null
}

const SYNC_CACHE_SESSION_KEY = 'd4u_tracking_sync_v1'
const CUSTOMER_ISOLATION_SESSION_KEY = 'd4u_tracking_cust_iso_v1'

const syncedFingerprints = new Map<string, string>()
const inFlightSyncs = new Map<string, Promise<StoreTrackingAttributionResponse | null>>()
const syncSeqByTarget = new Map<string, number>()

// Per-adapter & default-document memory fallback (P2-4): keeps anonymous_id stable
// and preserves newer in-memory last_touch when cookies throw, silently drop writes,
// or cannot fit a secondary touch within 3,200 bytes alongside an existing first_touch.
const adapterMemoryMap = new WeakMap<CookieStoreAdapter, AdapterMemoryState>()
const defaultDocMemoryState: AdapterMemoryState = {
  anonymousId: null,
  attr: null,
  cookieBaseline: null,
  lastCanonicalQuerySignalKey: null,
}

const customerSessionState: CustomerSessionIsolationState = {
  activeCustomerId: null,
  consumedDeviceFingerprint: null,
  isolatedFromPreviousCustomer: false,
  postLogoutSnapshot: null,
}

const BROWSER_COOKIE_ADAPTER: CookieStoreAdapter = {
  readCookieHeader: () => document.cookie || '',
  writeCookie: (cookieString: string) => {
    document.cookie = cookieString
  },
  isSecureContext: () => window.location.protocol === 'https:',
}

function getMemoryStateForAdapter(cookies?: CookieStoreAdapter): AdapterMemoryState {
  if (!cookies || cookies === BROWSER_COOKIE_ADAPTER) return defaultDocMemoryState
  let state = adapterMemoryMap.get(cookies)
  if (!state) {
    state = {
      anonymousId: null,
      attr: null,
      cookieBaseline: null,
      lastCanonicalQuerySignalKey: null,
    }
    adapterMemoryMap.set(cookies, state)
  }
  return state
}

function persistCustomerIsolationToSession(): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(
      CUSTOMER_ISOLATION_SESSION_KEY,
      JSON.stringify(customerSessionState)
    )
  } catch {
    // Ignore restricted sessionStorage.
  }
}

function hydrateCustomerIsolationFromSession(): void {
  if (typeof window === 'undefined') return
  if (
    customerSessionState.activeCustomerId !== null ||
    customerSessionState.isolatedFromPreviousCustomer ||
    customerSessionState.consumedDeviceFingerprint !== null ||
    customerSessionState.postLogoutSnapshot !== null
  ) {
    return
  }
  try {
    const raw = window.sessionStorage.getItem(CUSTOMER_ISOLATION_SESSION_KEY)
    if (!raw || !raw.startsWith('{')) return
    const parsed = JSON.parse(raw) as Partial<CustomerSessionIsolationState>
    if (typeof parsed.activeCustomerId === 'string') {
      customerSessionState.activeCustomerId = parsed.activeCustomerId
    }
    if (typeof parsed.consumedDeviceFingerprint === 'string') {
      customerSessionState.consumedDeviceFingerprint = parsed.consumedDeviceFingerprint
    }
    if (typeof parsed.isolatedFromPreviousCustomer === 'boolean') {
      customerSessionState.isolatedFromPreviousCustomer = parsed.isolatedFromPreviousCustomer
    }
    if (parsed.postLogoutSnapshot && typeof parsed.postLogoutSnapshot === 'object') {
      customerSessionState.postLogoutSnapshot = parsed.postLogoutSnapshot
    }
  } catch {
    // Ignore malformed storage.
  }
}

const textEncoder = new TextEncoder()

export function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).byteLength
}

export function cookieEntryEncodedByteLength(name: string, value: string): number {
  return utf8ByteLength(`${name}=${encodeURIComponent(value)}`)
}

function sliceByCodePoints(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  const chars = Array.from(value)
  return chars.slice(0, maxChars).join('')
}

function countCorePhoneDigits(match: string): number {
  return match.replace(PHONE_EXT_STRIP_RE, '').replace(/\D/g, '').length
}

function replacePhoneMatches(
  input: string,
  pattern: RegExp,
  minDigits = 7,
  maxDigits = 15
): string {
  return input.replace(pattern, (match) => {
    const digits = countCorePhoneDigits(match)
    if (digits >= minDigits && digits <= maxDigits) {
      return ' '
    }
    return match
  })
}

/**
 * Scrubs free-text fields (`search_term`, `utm_*`, client string properties, and
 * legacy cart attribution UTMs) of North American/international phone numbers
 * (including Unicode hyphens/NBSP and unseparated 7-digit subscriber blocks like
 * `(202) 5550142` or `202 5550142`) and private payment URLs before truncation,
 * persistence, or dispatch.
 *
 * NEVER applied to structured ad identifier fields (`ad_id`, `fbclid`, `fbp`, etc.).
 */
export function scrubFreeTextPrivacy(raw: string): string {
  let cleaned = raw
    .replace(CONTROL_CHAR_PATTERN, '')
    .replace(UNICODE_DASH_PATTERN, '-')
    .replace(UNICODE_SPACE_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return ''

  cleaned = cleaned.replace(PRIVATE_PAY_LINK_PATTERN, ' ')
  cleaned = replacePhoneMatches(cleaned, INTL_PHONE_PATTERN, 7, 15)
  cleaned = replacePhoneMatches(cleaned, NANP_PAREN_PHONE_PATTERN, 10, 11)
  cleaned = replacePhoneMatches(cleaned, NANP_SEP_PHONE_PATTERN, 10, 11)
  cleaned = replacePhoneMatches(cleaned, GROUPED_PHONE_PATTERN, 9, 15)
  cleaned = replacePhoneMatches(cleaned, NANP_PLAIN_PHONE_PATTERN, 10, 11)
  cleaned = cleaned.replace(GENERIC_PHONE_CANDIDATE_PATTERN, (match) => {
    const digits = countCorePhoneDigits(match)
    const hasIntlPrefix = /^\s*(?:\+|00)/.test(match)
    if (hasIntlPrefix && digits >= 7 && digits <= 15) return ' '
    if (digits >= 10 && digits <= 15) return ' '
    return match
  })

  return cleaned.replace(/\s+/g, ' ').trim()
}

function decodeTrackingValueSafely(raw: string): string | null {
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
 * Non-phone sensitive value screening (malformed percent-encoding, emails, secrets,
 * embedded sensitive key=value pairs, and private routes/payment links).
 */
export function isNonPhoneSensitiveTrackingValue(
  rawValue: string | null | undefined
): boolean {
  if (typeof rawValue !== 'string') return false
  if (!rawValue.trim()) return false

  const decoded = decodeTrackingValueSafely(rawValue)
  if (decoded === null) return true

  const normalized = decoded
    .replace(CONTROL_CHAR_PATTERN, '')
    .replace(UNICODE_DASH_PATTERN, '-')
    .replace(UNICODE_SPACE_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized) return false

  return (
    normalized.includes('@') ||
    SENSITIVE_EMAIL_PATTERN.test(normalized) ||
    SENSITIVE_SECRET_PATTERN.test(normalized) ||
    SENSITIVE_EMBEDDED_KV_PATTERN.test(normalized) ||
    SENSITIVE_RELATIVE_OR_ABSOLUTE_PATH_PATTERN.test(normalized) ||
    PRIVATE_PAY_LINK_TEST_PATTERN.test(normalized)
  )
}

/**
 * Returns true when `rawKey` is a standard ad/attribution query parameter AND `rawValue`
 * passes strict non-PII ad-param validation (no `@`, no whitespace, no secrets/private paths,
 * strict safe token alphabet, and `isMetaClickId` for `fbclid`).
 * Validated values bypass ONLY the free-text phone-number heuristic in `hasSensitiveQueryParams`.
 */
export function isValidatedStandardAdQueryParam(
  rawKey: string,
  rawValue: string
): boolean {
  const key = rawKey.trim().toLowerCase()
  if (!STANDARD_AD_QUERY_PARAM_KEYS.has(key)) return false
  if (typeof rawValue !== 'string' || !rawValue) return false
  const decoded = decodeTrackingValueSafely(rawValue)
  if (decoded === null || decoded !== rawValue) return false
  if (sensitiveAdValue(key, rawValue) || isNonPhoneSensitiveTrackingValue(rawValue)) return false

  switch (key) {
    case 'fbclid':
      return isMetaClickId(rawValue)
    case 'gclid':
    case 'gbraid':
    case 'wbraid':
    case 'ttclid':
    case 'msclkid':
    case 'epik':
      return AD_CLICK_TOKEN_PATTERN.test(rawValue)
    case '_gl':
      return AD_GL_TOKEN_PATTERN.test(rawValue)
    case 'gad_source':
    case 'platform':
      return AD_SHORT_TOKEN_PATTERN.test(rawValue)
    case 'gad_campaignid':
    case 'utm_id':
    case 'ad_account_id':
    case 'ad_id':
    case 'adset_id':
    case 'campaign_id':
      return AD_ID_TOKEN_PATTERN.test(rawValue)
    default:
      return AD_UTM_TOKEN_PATTERN.test(rawValue)
  }
}

/**
 * Shared sensitive-value detector reused by BOTH GA4 (whitelisted query params &
 * `search_term`) and Microsoft Clarity (URL query values, referrers, navigation targets).
 *
 * Detects (after iterative URL decoding, failing closed on malformed encoding):
 * - Private/sensitive paths with OR without a leading slash (e.g. `account/custom-orders/...`,
 *   `/account/login?code=synthetic`, `/pay/review-placeholder`, `share-collection`),
 * - Sensitive key/value fragments (`nonce=`, `challenge=`, `code=`, `token=`, `key=`,
 *   `email=`, `phone=`, `secret=`, `password=`, `auth=`, `session=`, `next=`, `redirect=`),
 * - Emails, API secrets/bearer tokens, and North American/international phone numbers.
 */
export function isSensitiveTrackingValue(rawValue: string | null | undefined): boolean {
  if (typeof rawValue !== 'string') return false
  if (!rawValue.trim()) return false
  if (isNonPhoneSensitiveTrackingValue(rawValue)) return true

  const decoded = decodeTrackingValueSafely(rawValue)
  if (decoded === null) return true

  const normalized = decoded
    .replace(CONTROL_CHAR_PATTERN, '')
    .replace(UNICODE_DASH_PATTERN, '-')
    .replace(UNICODE_SPACE_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized) return false

  const scrubbed = scrubFreeTextPrivacy(normalized)
  if (!scrubbed || scrubbed !== normalized) {
    return true
  }

  return false
}

/**
 * Sanitizes a free-text field using privacy scrubbing (phone numbers, private links)
 * and Wave 1 R2's shared `trackingText` validator.
 */
export function sanitizeFreeTextValue(
  raw: unknown,
  limit: number
): string | undefined {
  if (typeof raw !== 'string') return undefined
  const scrubbed = scrubFreeTextPrivacy(raw)
  if (!scrubbed) return undefined
  const truncated = sliceByCodePoints(scrubbed, limit).trim()
  if (!truncated) return undefined
  try {
    return trackingText(truncated, limit)
  } catch {
    return undefined
  }
}

/**
 * Sanitizes structured ad/click identifier fields using Wave 1 R2's shared
 * `trackingAdIdentifier` validator (exempt from Luhn and phone scrubbing so
 * 18-digit Meta `ad_id`s and real `_fbp`/`_fbc` cookies are never dropped).
 */
export function sanitizeAdIdentifierValue(
  raw: unknown,
  limit: number
): string | undefined {
  if (typeof raw !== 'string') return undefined
  if (raw.trim() !== raw) return undefined
  try {
    return trackingAdIdentifier(raw, limit)
  } catch {
    return undefined
  }
}

export function sanitizeTrackingTextValue(
  raw: unknown,
  limit: number
): string | undefined {
  return sanitizeFreeTextValue(raw, limit)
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

function validateUrlWithSharedContract(
  key: 'landing_page' | 'referrer',
  candidate: string
): string | undefined {
  try {
    const parsed = parseAttributionTouch({ [key]: candidate })
    const val = parsed[key]
    return typeof val === 'string' && val ? val : undefined
  } catch {
    return undefined
  }
}

export function sanitizePublicPageUrl(
  raw: unknown,
  options: { allowOrigin: boolean; currentOrigin?: string }
): string | undefined {
  if (typeof raw !== 'string') return undefined
  const stripped = raw.split(/[?#]/, 1)[0]?.replace(CONTROL_CHAR_PATTERN, '').trim() ?? ''
  if (!stripped) return undefined

  const isRelative = /^\/(?!\/)/.test(stripped)
  if (!options.allowOrigin) {
    if (isRelative) {
      return validateUrlWithSharedContract('landing_page', stripped)
    }
    if (!/^https?:\/\//i.test(stripped)) return undefined
    try {
      const parsed = new URL(stripped)
      return validateUrlWithSharedContract('landing_page', parsed.pathname)
    } catch {
      return undefined
    }
  }

  if (!/^https?:\/\//i.test(stripped)) return undefined

  let parsed: URL
  try {
    parsed = new URL(stripped)
  } catch {
    return undefined
  }

  if (parsed.username || parsed.password) return undefined
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined

  if (options.currentOrigin) {
    try {
      const current = new URL(options.currentOrigin)
      if (current.origin.toLowerCase() === parsed.origin.toLowerCase()) {
        return undefined
      }
    } catch {
      // Ignore malformed currentOrigin.
    }
  }

  const fullCandidate = `${parsed.origin}${parsed.pathname}`
  const directValid = validateUrlWithSharedContract('referrer', fullCandidate)
  if (directValid) return directValid

  return validateUrlWithSharedContract('referrer', `${parsed.origin}/`)
}

export function sanitizeIsoTimestamp(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  try {
    return trackingIsoTime(raw.trim())
  } catch {
    return undefined
  }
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
    if (key === 'ga_client_id') {
      if (isGaClientId(val)) out.ga_client_id = val
      continue
    }
    if (key === 'ga_session_id') {
      if (isGaSessionId(val)) out.ga_session_id = val
      continue
    }
    if (
      AD_IDENTIFIER_KEY_SET.has(key) ||
      (key === 'utm_content' && typeof val === 'string' && /^\d{1,128}$/.test(val))
    ) {
      if (key === 'fbclid' && !isMetaClickId(val)) continue
      if (key === 'fbc' && !isMetaFbc(val)) continue
      const id = sanitizeAdIdentifierValue(val, TOUCH_LIMITS[key])
      if (id) out[key] = id
      continue
    }
    const clean = sanitizeFreeTextValue(val, TOUCH_LIMITS[key])
    if (clean) {
      out[key] = clean
    }
  }

  if (!out.ad_id && out.utm_content && /^\d{1,128}$/.test(out.utm_content)) {
    out.ad_id = out.utm_content
  }

  return out
}

const BLOCKED_FALLBACK_ROUTE_PATTERN =
  /^\/(?:pay|payit|checkout\/(?:callback|return)|reset-password)(?:\/|$)/i

// Document-local UUIDv4 fallback for allowed non-revoked routes where no
// persistent `_d4u_aid` exists yet (e.g. private-page first entry or cookie-restricted
// browsers). Never persisted to cookies and never revives a revoked ID.
const fallbackDocumentIds = new WeakMap<Document, string>()
export function fallbackDocumentAnonymousId(): string | undefined {
  if (typeof document === 'undefined' || isAttributionRevokedOrIsolated()) return undefined
  if (typeof window !== 'undefined') {
    const pathname = window.location?.pathname ?? ''
    if (BLOCKED_FALLBACK_ROUTE_PATTERN.test(pathname)) return undefined
  }
  const existing = fallbackDocumentIds.get(document)
  if (existing) return existing
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = generateTrackingUuid()
    if (!isValidAnonymousId(id)) continue
    fallbackDocumentIds.set(document, id)
    return id
  }
  return undefined
}

export function generateAnonymousId(): string {
  const id = generateTrackingUuid()
  // A random UUID can accidentally match trackingId's payment-number check
  // across hyphens. For generated IDs only, separate the groups with underscores
  // so digit runs are at most 12 characters and all random bits are retained.
  return parseAnonymousId(id) ?? id.replaceAll('-', '_')
}

function generateTrackingUuid(): string {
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
  const rand = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0')
  return `${rand()}-${rand().slice(0, 4)}-4${rand().slice(1, 4)}-a${rand().slice(1, 4)}-${rand()}${rand().slice(0, 4)}`
}

/**
 * Unified anonymous_id parser aligned 1:1 with the shared contract `trackingId` (P2-A11).
 * Passes the raw value directly to `trackingId` without pre-trimming so raw length > 200
 * (e.g. 200 chars + space) and control characters (e.g. leading `\t`) are rejected identically
 * to Lane B's contract parser.
 */
export function parseAnonymousId(value: unknown): string | null {
  try {
    return trackingId(value)
  } catch {
    return null
  }
}

/**
 * Checks whether a persisted/normalized anonymous_id is already canonical (`parseAnonymousId(v) === v`).
 */
export function isValidAnonymousId(value: unknown): value is string {
  return typeof value === 'string' && parseAnonymousId(value) === value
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
  return BROWSER_COOKIE_ADAPTER
}

function safeReadCookieHeader(adapter: CookieStoreAdapter): { ok: boolean; header: string } {
  try {
    const header = adapter.readCookieHeader()
    return { ok: true, header: typeof header === 'string' ? header : '' }
  } catch {
    return { ok: false, header: '' }
  }
}

function safeWriteCookie(adapter: CookieStoreAdapter, cookieString: string): boolean {
  try {
    adapter.writeCookie(cookieString)
    return true
  } catch {
    return false
  }
}

function safeIsSecureContext(adapter: CookieStoreAdapter): boolean {
  try {
    return Boolean(adapter.isSecureContext())
  } catch {
    return true
  }
}

function fbcTimestampMs(fbc: string): number | null {
  if (!isMetaFbc(fbc)) return null
  const ms = Number(fbc.split('.')[2])
  return Number.isSafeInteger(ms) ? ms : null
}

function fbcClickId(fbc: string): string | null {
  if (!isMetaFbc(fbc)) return null
  return fbc.split('.').slice(3).join('.')
}

function stripMetaClick(touch: AttributionTouch): AttributionTouch {
  if (touch.fbclid === undefined && touch.fbc === undefined) return touch
  const { fbclid: _fbclid, fbc: _fbc, ...rest } = touch
  return rest
}

function touchHasMetaClick(touch: AttributionTouch | null | undefined): boolean {
  return touch?.fbclid != null || touch?.fbc != null
}

export function sanitizeTouchMetaFreshness(
  touch: AttributionTouch | null | undefined,
  nowMs: number = Date.now(),
  eventTimeMs: number = nowMs
): AttributionTouch | undefined {
  if (!touch) return undefined
  if (!touchHasMetaClick(touch)) return touch
  const validFbc = freshMetaFbc({ last_touch: touch }, nowMs, eventTimeMs)
  if (!validFbc) return stripMetaClick(touch)
  return touch.fbc === validFbc ? touch : { ...touch, fbc: validFbc }
}

// Resolve the *pair* before sanitizing individual touches. Removing just an
// invalid cookie could otherwise re-date its raw ID or expose an older click.
function malformedMeta(raw: unknown) {
  const touch = raw as AttributionTouch | undefined
  return (touch?.fbclid != null && !isMetaClickId(touch.fbclid)) ||
    (touch?.fbc != null && !isMetaFbc(touch.fbc))
}

export function sanitizedAttributionTouches(snapshot: StoreAttributionSnapshot, nowMs: number, eventTimeMs = nowMs) {
  const first = sanitizeAttributionTouch(snapshot.first_touch)
  const last = sanitizeAttributionTouch(snapshot.last_touch)
  const fbc = freshMetaFbc(snapshot, nowMs, eventTimeMs)
  if (!fbc || malformedMeta(snapshot.last_touch)) {
    return { firstTouch: stripMetaClick(first), lastTouch: stripMetaClick(last) }
  }
  const firstTouch = malformedMeta(snapshot.first_touch) ? stripMetaClick(first)
    : sanitizeTouchMetaFreshness(first, nowMs, eventTimeMs) ?? {}
  if (!touchHasMetaClick(last)) return { firstTouch, lastTouch: last }
  const original = metaFbc(first)
  if (original && fbcClickId(original) === fbcClickId(fbc) && fbcTimestampMs(original)! < fbcTimestampMs(fbc)!) {
    if (!freshMetaFbc({ first_touch: first }, nowMs, eventTimeMs))
      return { firstTouch: stripMetaClick(first), lastTouch: stripMetaClick(last) }
    return { firstTouch, lastTouch: { ...last, fbc: original } }
  }
  return { firstTouch, lastTouch: { ...last, fbc } }
}

function readBrowserClickCookies(
  cookiesMap: Record<string, string>,
  nowMs: number = Date.now()
): Partial<Pick<AttributionTouch, 'fbp' | 'fbc' | 'ttp' | 'epik'>> {
  const result: Partial<Pick<AttributionTouch, 'fbp' | 'fbc' | 'ttp' | 'epik'>> = {}
  for (const { cookie, field } of BROWSER_CLICK_COOKIES) {
    const raw = cookiesMap[cookie]
    if (!raw) continue
    const clean = sanitizeAdIdentifierValue(raw, TOUCH_LIMITS[field])
    if (!clean) continue
    if (field === 'fbc') {
      const fresh = freshMetaFbc({ last_touch: { fbc: clean } }, nowMs)
      if (fresh) result.fbc = fresh
      continue
    }
    result[field] = clean
  }
  return result
}

function touchesEqual(a: AttributionTouch | undefined, b: AttributionTouch | undefined): boolean {
  if (!a || !b) return a === b
  const aKeys = Object.keys(a) as (keyof AttributionTouch)[]
  const bKeys = Object.keys(b) as (keyof AttributionTouch)[]
  if (aKeys.length !== bKeys.length) return false
  return aKeys.every((k) => a[k] === b[k])
}

/**
 * Canonical key for query-string campaign parameters ONLY (excludes `referrer`
 * so once initial `document.referrer` is consumed, adding non-ad params like
 * `&sort=price` on the same ad URL does NOT look like a new campaign signal - P1-1).
 */
export function buildQueryCampaignSignalKey(touch: AttributionTouch | undefined): string {
  if (!touch) return ''
  const entries: Array<[string, string]> = []
  for (const key of ATTRIBUTION_QUERY_PARAMS) {
    const val = touch[key]
    if (typeof val === 'string' && val) {
      entries.push([key, val])
    }
  }
  return JSON.stringify(entries)
}

function parsePersistedAttrCookie(raw: string | undefined): PersistedAttrPayload {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const record = parsed as Record<string, unknown>

    const rawFirst = record.f !== undefined ? record.f : record.first_touch
    const rawLast =
      record.s === 1
        ? rawFirst
        : record.l !== undefined
          ? record.l
          : record.last_touch

    const badLast = malformedMeta(rawLast)
    const firstTouch = badLast || malformedMeta(rawFirst)
      ? stripMetaClick(sanitizeAttributionTouch(rawFirst)) : sanitizeAttributionTouch(rawFirst)
    const lastTouch = badLast ? stripMetaClick(sanitizeAttributionTouch(rawLast)) : sanitizeAttributionTouch(rawLast)
    return {
      ...(Object.keys(firstTouch).length > 0 ? { first_touch: firstTouch } : {}),
      ...(Object.keys(lastTouch).length > 0 ? { last_touch: lastTouch } : {}),
    }
  } catch {
    return {}
  }
}

function serializeCompactAttrPayload(payload: PersistedAttrPayload): string {
  const f =
    payload.first_touch && Object.keys(payload.first_touch).length > 0
      ? payload.first_touch
      : undefined
  const l =
    payload.last_touch && Object.keys(payload.last_touch).length > 0
      ? payload.last_touch
      : undefined

  if (f && (!l || touchesEqual(f, l))) {
    return JSON.stringify({ f, s: 1 })
  }
  return JSON.stringify({
    ...(f ? { f } : {}),
    ...(l ? { l } : {}),
  })
}

function trimTouchProgressively(
  touch: AttributionTouch,
  fits: (candidate: AttributionTouch) => boolean
): AttributionTouch {
  const working: AttributionTouch = { ...touch }
  if (fits(working)) return working

  const dropOrder: (keyof AttributionTouch)[] = [
    'utm_content',
    'utm_adset',
    'utm_term',
    'referrer',
    'landing_page',
    'utm_campaign',
    'utm_medium',
    'ttp',
    'wbraid',
    'gbraid',
    'fbp',
  ]
  for (const field of dropOrder) {
    if (working[field] !== undefined) {
      if (field === 'utm_campaign' && typeof working.utm_campaign === 'string') {
        for (const maxLen of [128, 64, 32]) {
          working.utm_campaign = sliceByCodePoints(working.utm_campaign, maxLen).trim()
          if (fits(working)) return working
        }
      }
      delete working[field]
      if (fits(working)) return working
    }
  }

  // Keep the timestamp-bearing cookie ahead of a redundant raw ID.
  for (const field of ['ttclid', 'gclid', 'fbclid', 'fbc', 'campaign_id', 'adset_id'] as const) {
    if (working[field] !== undefined) {
      delete working[field]
      if (fits(working)) return working
    }
  }

  if (typeof working.utm_source === 'string' && working.utm_source.length > 64) {
    working.utm_source = sliceByCodePoints(working.utm_source, 64).trim()
  }

  return working
}

/**
 * Encodes an attribution payload within the strict `MAX_ATTR_COOKIE_ENCODED_BYTES` (3,200)
 * URI-encoded UTF-8 byte budget while NEVER mutating an existing persisted `first_touch`.
 * On brand-new initial touches, reserves modest headroom (`INITIAL_TOUCH_HEADROOM_TARGET_BYTES`)
 * when optional long fields exceed it so a subsequent `last_touch` can usually fit in-cookie too.
 */
export function fitAttributionPayloadToCookieBudget(
  payload: PersistedAttrPayload,
  options: { preserveExistingFirstTouch: boolean }
): {
  encoded: string | null
  persistedPayload: PersistedAttrPayload
  exceededBudget: boolean
} {
  const initialEncoded = serializeCompactAttrPayload(payload)
  const initialBytes = cookieEntryEncodedByteLength(ATTR_COOKIE_NAME, initialEncoded)

  if (options.preserveExistingFirstTouch && initialBytes <= MAX_ATTR_COOKIE_ENCODED_BYTES) {
    return {
      encoded: initialEncoded,
      persistedPayload: payload,
      exceededBudget: false,
    }
  }

  // Case 1: Existing `first_touch` MUST remain untouched — trim ONLY `last_touch`.
  if (options.preserveExistingFirstTouch && payload.first_touch) {
    const immutableFirst = payload.first_touch
    if (payload.last_touch) {
      const trimmedLast = trimTouchProgressively(payload.last_touch, (candidateLast) => {
        const candidatePayload: PersistedAttrPayload = {
          first_touch: immutableFirst,
          last_touch: candidateLast,
        }
        const serialized = serializeCompactAttrPayload(candidatePayload)
        return (
          cookieEntryEncodedByteLength(ATTR_COOKIE_NAME, serialized) <=
          MAX_ATTR_COOKIE_ENCODED_BYTES
        )
      })
      const candidatePayload: PersistedAttrPayload = {
        first_touch: immutableFirst,
        last_touch: trimmedLast,
      }
      const serialized = serializeCompactAttrPayload(candidatePayload)
      if (
        cookieEntryEncodedByteLength(ATTR_COOKIE_NAME, serialized) <=
        MAX_ATTR_COOKIE_ENCODED_BYTES
      ) {
        return {
          encoded: serialized,
          persistedPayload: candidatePayload,
          exceededBudget: false,
        }
      }
    }

    return {
      encoded: null,
      persistedPayload: payload,
      exceededBudget: true,
    }
  }

  // Case 2: Brand-new initial touch (`first_touch === last_touch`).
  if (initialBytes <= INITIAL_TOUCH_HEADROOM_TARGET_BYTES) {
    return {
      encoded: initialEncoded,
      persistedPayload: payload,
      exceededBudget: false,
    }
  }

  const baseTouch = payload.first_touch ?? payload.last_touch
  if (!baseTouch) {
    return { encoded: null, persistedPayload: {}, exceededBudget: true }
  }

  const targetBudget =
    initialBytes <= MAX_ATTR_COOKIE_ENCODED_BYTES
      ? INITIAL_TOUCH_HEADROOM_TARGET_BYTES
      : MAX_ATTR_COOKIE_ENCODED_BYTES

  const trimmedFirst = trimTouchProgressively(baseTouch, (candidateFirst) => {
    const serialized = serializeCompactAttrPayload({
      first_touch: candidateFirst,
      last_touch: candidateFirst,
    })
    return cookieEntryEncodedByteLength(ATTR_COOKIE_NAME, serialized) <= targetBudget
  })
  const compactPayload: PersistedAttrPayload = {
    first_touch: trimmedFirst,
    last_touch: trimmedFirst,
  }
  const serialized = serializeCompactAttrPayload(compactPayload)
  if (
    cookieEntryEncodedByteLength(ATTR_COOKIE_NAME, serialized) <=
    MAX_ATTR_COOKIE_ENCODED_BYTES
  ) {
    return {
      encoded: serialized,
      persistedPayload: compactPayload,
      exceededBudget: false,
    }
  }

  return {
    encoded: null,
    persistedPayload: compactPayload,
    exceededBudget: true,
  }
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
    const queryKey = key === 'campaign_id' && !params.has(key) ? 'utm_id' : key
    const raw = uniqueAdParam(params, queryKey)
    if (raw == null || (key === 'fbclid' && !isMetaClickId(raw))) continue
    const isNumericUtmContent = key === 'utm_content' && /^\d{1,128}$/.test(raw)
    const clean =
      AD_IDENTIFIER_KEY_SET.has(key) || isNumericUtmContent
        ? sanitizeAdIdentifierValue(raw, TOUCH_LIMITS[key])
        : sanitizeFreeTextValue(raw, TOUCH_LIMITS[key])
    if (clean) {
      if (
        !isNumericUtmContent &&
        key !== 'ad_id' &&
        key !== 'ad_account_id' &&
        key !== 'adset_id' &&
        key !== 'campaign_id' &&
        STANDARD_AD_QUERY_PARAM_KEYS.has(queryKey) &&
        (sensitiveAdValue(queryKey, clean) || isNonPhoneSensitiveTrackingValue(clean))
      ) {
        continue
      }
      touch[key] = clean
      hasCampaignSignal = true
    }
  }

  if (!touch.ad_id && touch.utm_content && /^\d{1,128}$/.test(touch.utm_content)) {
    touch.ad_id = touch.utm_content
  }

  const nowIso = sanitizeIsoTimestamp(input.nowIso) ?? new Date().toISOString()
  const nowMs = Date.parse(nowIso)

  const clickCookies = readBrowserClickCookies(input.cookiesMap ?? {}, nowMs)
  if (clickCookies.fbp) touch.fbp = clickCookies.fbp
  if (clickCookies.ttp) touch.ttp = clickCookies.ttp
  if (!touch.epik && clickCookies.epik) touch.epik = clickCookies.epik
  if (touch.fbclid) {
    // Isolate a genuine new URL fbclid from unrelated stored cookies; reuse an
    // existing fresh _fbc only when its suffix matches the exact same click ID.
    const matchingCookieFbc =
      clickCookies.fbc && metaFbc({ fbclid: touch.fbclid, fbc: clickCookies.fbc })
    if (matchingCookieFbc) {
      touch.fbc = matchingCookieFbc
    } else if (metaFbc({ fbclid: touch.fbclid, fbc: input.cookiesMap?._fbc })) {
      // The same click was already observed outside the allowed time window.
      delete touch.fbclid
    }
  } else if (clickCookies.fbc) {
    touch.fbc = clickCookies.fbc
  }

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

  if (Object.keys(touch).length > 0) {
    touch.captured_at = nowIso
    if (touch.fbclid && !touch.fbc) {
      const fbc = metaFbc({ fbclid: touch.fbclid, captured_at: nowIso })
      if (fbc) touch.fbc = fbc
    }
  }

  return { touch, hasCampaignSignal, isPrivateRoute: false }
}

// Keep the first timestamp for one click. Never copy raw fbclid onto a later
// non-Meta campaign, never inject an older fbclid over a newer valid _fbc cookie,
// and drop expired (>= 90d) or inconsistent Meta click data cleanly without
// removing fbp, unrelated attribution, or the event.
function carryMetaClick(
  next: AttributionTouch,
  prior: AttributionTouch | undefined,
  first: AttributionTouch | undefined,
  nowMs: number
): AttributionTouch {
  const cleanNext = stripMetaClick(next)
  const { firstTouch, lastTouch } = sanitizedAttributionTouches({ first_touch: first, last_touch: prior }, nowMs)
  const saved = lastTouch.fbc ?? firstTouch.fbc
  if (!touchHasMetaClick(next)) return saved ? { ...cleanNext, fbc: saved } : cleanNext
  let observed = freshMetaFbc({ last_touch: next }, nowMs)
  if (!observed) return cleanNext

  // A replay of A after B (A -> B -> A) must compare B with the first
  // observation of A, even when the URL provided a fresh campaign timestamp.
  for (const previous of [first, prior]) {
    const original = previous && metaFbc(previous)
    if (!original || fbcClickId(original) !== fbcClickId(observed)) continue
    if (!freshMetaFbc({ last_touch: previous }, nowMs)) return cleanNext
    if (fbcTimestampMs(original)! < fbcTimestampMs(observed)!) observed = original
  }
  if (saved && fbcTimestampMs(saved)! > fbcTimestampMs(observed)!)
    return { ...cleanNext, fbc: saved }
  return { ...cleanNext, ...(next.fbclid && { fbclid: next.fbclid }), fbc: observed }
}

/**
 * Pure first-touch + last-touch attribution merge rule (P1-1):
 * - Private routes and browser Back/Forward traversals NEVER mutate `first_touch` or `last_touch`.
 * - First visit with no `first_touch` sets both `first_touch` and `last_touch`.
 * - Subsequent visits compare ONLY the campaign query parameters that actually appeared
 *   against `last_touch`, plus `incoming.touch.referrer` ONLY when non-empty.
 *   A consumed/empty `document.referrer` combined with the exact same ad params + new
 *   non-ad params (e.g. `&sort=price`) NEVER overwrites `last_touch`, `referrer`, or `captured_at`.
 */
export function mergeFirstPartyAttribution(
  existing: PersistedAttrPayload | null | undefined,
  incoming: {
    touch: AttributionTouch
    hasCampaignSignal: boolean
    isPrivateRoute: boolean
    isHistoryTraversal?: boolean
    nowMs?: number
    /**
     * Pre-trim canonical query campaign signal recorded earlier in the same document
     * (P2-3: prevents Cookie 2,400/3,200-byte trimming of long utm_content from making
     * a subsequent `&sort=price` look like a brand-new campaign touch).
     */
    previousQuerySignalKey?: string | null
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

  if (
    incoming.isPrivateRoute ||
    incoming.isHistoryTraversal ||
    Object.keys(incoming.touch).length === 0
  ) {
    return { next: base, changed: false }
  }

  const parsedTouchMs = incoming.touch.captured_at
    ? Date.parse(incoming.touch.captured_at)
    : NaN
  const nowMs =
    typeof incoming.nowMs === 'number' && Number.isSafeInteger(incoming.nowMs)
      ? incoming.nowMs
      : Number.isSafeInteger(parsedTouchMs)
        ? parsedTouchMs
        : Date.now()

  if (!hasExistingFirst) {
    const cleanIncoming = sanitizeTouchMetaFreshness(incoming.touch, nowMs) ?? incoming.touch
    return {
      next: {
        first_touch: cleanIncoming,
        last_touch: cleanIncoming,
      },
      changed: true,
    }
  }

  if (incoming.hasCampaignSignal) {
    const incomingQueryKey = buildQueryCampaignSignalKey(incoming.touch)
    const lastQueryKey = buildQueryCampaignSignalKey(safeLast)
    const hasIncomingQueryParams = incomingQueryKey !== '[]'
    const matchesPreviousCanonical =
      Boolean(incoming.previousQuerySignalKey) &&
      incomingQueryKey === incoming.previousQuerySignalKey
    const queryChanged =
      hasIncomingQueryParams &&
      incomingQueryKey !== lastQueryKey &&
      !matchesPreviousCanonical

    const incomingRef = incoming.touch.referrer
    const referrerChanged = Boolean(incomingRef && incomingRef !== safeLast.referrer)

    if (!queryChanged && !referrerChanged) {
      return { next: base, changed: false }
    }

    return {
      next: {
        first_touch: safeFirst,
        last_touch: carryMetaClick(incoming.touch, safeLast, safeFirst, nowMs),
      },
      changed: true,
    }
  }

  return { next: base, changed: false }
}

export function ensureAnonymousId(cookies?: CookieStoreAdapter): string | null {
  const adapter = cookies ?? createBrowserCookieAdapter()
  if (!adapter) return null

  const memState = getMemoryStateForAdapter(cookies)
  const read = safeReadCookieHeader(adapter)
  const parsedCookies = read.ok ? parseDocumentCookies(read.header) : {}
  const existing = parsedCookies[AID_COOKIE_NAME]
  if (isValidAnonymousId(existing)) {
    memState.anonymousId = existing
    return existing
  }

  // P2-4: Reuse stable in-memory anonymous_id within the same document/adapter even
  // when cookie reads or writes throw or are silently dropped.
  if (memState.anonymousId && isValidAnonymousId(memState.anonymousId)) {
    return memState.anonymousId
  }

  const fresh = generateAnonymousId()
  memState.anonymousId = fresh
  safeWriteCookie(
    adapter,
    serializeFirstPartyCookie(AID_COOKIE_NAME, fresh, {
      maxAgeSeconds: AID_COOKIE_MAX_AGE_SECONDS,
      secure: safeIsSecureContext(adapter),
    })
  )
  return fresh
}

function readActiveAttrPayload(
  cookieRead: { ok: boolean; header: string },
  parsedCookies: Record<string, string>,
  memState: AdapterMemoryState
): { payload: PersistedAttrPayload; rawCookieValue: string | null } {
  const rawCookieValue = cookieRead.ok ? (parsedCookies[ATTR_COOKIE_NAME] ?? null) : null
  const cookieAttr = rawCookieValue ? parsePersistedAttrCookie(rawCookieValue) : {}

  // P2-4: If memory fallback holds a newer snapshot for this exact cookie baseline
  // (e.g. cookie write exceeded 3,200 bytes or was silently rejected by browser),
  // prefer the newer in-memory snapshot so stale cookies never shadow last_touch.
  if (
    memState.attr &&
    (!cookieRead.ok || rawCookieValue === memState.cookieBaseline)
  ) {
    return { payload: memState.attr, rawCookieValue }
  }

  return { payload: cookieAttr, rawCookieValue }
}

export function captureAttribution(
  input?: Partial<AttributionCaptureInput>
): AttributionCaptureResult {
  const pathname =
    input?.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/')

  // Short-circuit private routes BEFORE touching document.cookie so restricted
  // or private payment contexts never touch cookies or throw (P1-06).
  if (isPrivateTrackingPage(pathname)) {
    return {
      snapshot: {},
      changed: false,
      hasCampaignSignal: false,
      isPrivateRoute: true,
    }
  }

  const adapter = input?.cookies ?? createBrowserCookieAdapter()
  if (!adapter) {
    return {
      snapshot: {},
      changed: false,
      hasCampaignSignal: false,
      isPrivateRoute: false,
    }
  }

  hydrateCustomerIsolationFromSession()

  const search =
    input?.search ?? (typeof window !== 'undefined' ? window.location.search : '')
  const referrer = input?.referrer ?? ''
  const origin =
    input?.origin ?? (typeof window !== 'undefined' ? window.location.origin : '')

  const memState = getMemoryStateForAdapter(input?.cookies)
  const cookieRead = safeReadCookieHeader(adapter)
  const parsedCookies = cookieRead.ok ? parseDocumentCookies(cookieRead.header) : {}

  // P1-A5 (R3): Distinguish brand-new first-time ID generation from a lingering 400-day
  // `_d4u_aid=X` whose 90-day `_d4u_bind` has expired or been revoked on logout.
  const preExistingCookieAid =
    cookieRead.ok && isValidAnonymousId(parsedCookies[AID_COOKIE_NAME])
      ? parsedCookies[AID_COOKIE_NAME]
      : undefined
  const preExistingBindAid =
    cookieRead.ok && isValidAnonymousId(parsedCookies[BIND_COOKIE_NAME])
      ? parsedCookies[BIND_COOKIE_NAME]
      : undefined
  const hasUnboundPreExistingAid = Boolean(preExistingCookieAid && preExistingCookieAid !== preExistingBindAid)

  // P2-6: Pass original `input?.cookies` (never a fresh temporary adapter object) so default
  // browser path consistently shares `defaultDocMemoryState` across calls.
  let anonymousId = ensureAnonymousId(input?.cookies) ?? undefined

  const { payload: existingAttr, rawCookieValue: prevRawAttrCookie } =
    readActiveAttrPayload(cookieRead, parsedCookies, memState)
  const hasExistingFirst = Boolean(
    existingAttr.first_touch && Object.keys(existingAttr.first_touch).length > 0
  )

  const captureNowIso = sanitizeIsoTimestamp(input?.nowIso) ?? new Date().toISOString()
  const captureNowMs = Date.parse(captureNowIso)

  const isolated = customerSessionState.isolatedFromPreviousCustomer || isCrossTabIsolatedByCookie(parsedCookies) ||
    hasUnboundPreExistingAid
  const incoming = extractIncomingTouch({
    pathname,
    search,
    referrer,
    origin,
    cookiesMap: isolated ? {} : parsedCookies,
    nowIso: captureNowIso,
  })

  const { next, changed: mergeChanged } = mergeFirstPartyAttribution(existingAttr, {
    ...incoming,
    isHistoryTraversal: input?.isHistoryTraversal,
    nowMs: captureNowMs,
    previousQuerySignalKey: memState.lastCanonicalQuerySignalKey,
  })

  const isCrossTabIsolated = parsedCookies[ATTR_ISO_COOKIE_NAME] === '1'
  const isPostLogoutNewCampaign =
    (customerSessionState.isolatedFromPreviousCustomer ||
      isCrossTabIsolated ||
      hasUnboundPreExistingAid) &&
    incoming.hasCampaignSignal &&
    !input?.isHistoryTraversal

  const changed = mergeChanged || isPostLogoutNewCampaign
  let effectiveAttr = next

  if (changed) {
    hydrateCustomerIsolationFromSession()
    // P2-3: Record pre-trim canonical query campaign signal in this document so Cookie
    // budget trimming of long utm_content never causes `&sort=price` to look like a new touch.
    const incomingQueryKey = buildQueryCampaignSignalKey(incoming.touch)
    if (incomingQueryKey !== '[]') {
      memState.lastCanonicalQuerySignalKey = incomingQueryKey
    }

    // P1-1 / P1-2 / P1-A5: If a previous customer logged out (in this tab OR another tab via
    // `_d4u_attr_iso=1` or revoked `_d4u_bind`) and a brand-new campaign signal C arrives,
    // rotate to a fresh anonymous_id, write fresh 90-day `_d4u_bind`, clear `_d4u_attr_iso`,
    // and record C/C as the active bindable session snapshot.
    if (isPostLogoutNewCampaign) {
      if (typeof document !== 'undefined') fallbackDocumentIds.delete(document)
      const freshAid = generateAnonymousId()
      anonymousId = freshAid
      memState.anonymousId = freshAid
      const isSecure = safeIsSecureContext(adapter)
      safeWriteCookie(
        adapter,
        serializeFirstPartyCookie(AID_COOKIE_NAME, freshAid, {
          maxAgeSeconds: AID_COOKIE_MAX_AGE_SECONDS,
          secure: isSecure,
        })
      )
      safeWriteCookie(
        adapter,
        serializeFirstPartyCookie(BIND_COOKIE_NAME, freshAid, {
          maxAgeSeconds: BIND_COOKIE_MAX_AGE_SECONDS,
          secure: isSecure,
        })
      )
      safeWriteCookie(
        adapter,
        serializeFirstPartyCookie(ATTR_ISO_COOKIE_NAME, '', {
          maxAgeSeconds: 0,
          secure: isSecure,
        })
      )
      parsedCookies[AID_COOKIE_NAME] = freshAid
      parsedCookies[BIND_COOKIE_NAME] = freshAid
      delete parsedCookies[ATTR_ISO_COOKIE_NAME]
      customerSessionState.postLogoutSnapshot = {
        anonymous_id: freshAid,
        first_touch: incoming.touch,
        last_touch: incoming.touch,
      }
      customerSessionState.isolatedFromPreviousCustomer = false
      customerSessionState.consumedDeviceFingerprint = null
      persistCustomerIsolationToSession()
    } else if (
      customerSessionState.postLogoutSnapshot &&
      incoming.hasCampaignSignal &&
      !input?.isHistoryTraversal
    ) {
      customerSessionState.postLogoutSnapshot = {
        ...customerSessionState.postLogoutSnapshot,
        last_touch: carryMetaClick(
          incoming.touch,
          customerSessionState.postLogoutSnapshot.last_touch ?? undefined,
          customerSessionState.postLogoutSnapshot.first_touch ?? undefined,
          captureNowMs
        ),
      }
      persistCustomerIsolationToSession()
    }

    const fitted = fitAttributionPayloadToCookieBudget(next, {
      preserveExistingFirstTouch: hasExistingFirst,
    })
    effectiveAttr = fitted.persistedPayload

    let persistedExactValue = false
    if (fitted.encoded !== null && !fitted.exceededBudget) {
      const wrote = safeWriteCookie(
        adapter,
        serializeFirstPartyCookie(ATTR_COOKIE_NAME, fitted.encoded, {
          maxAgeSeconds: ATTR_COOKIE_MAX_AGE_SECONDS,
          secure: safeIsSecureContext(adapter),
        })
      )
      if (wrote) {
        // P2-4: Verify exact written cookie value on read-back (detects silent drop/overwrite rejection).
        const verifyRead = safeReadCookieHeader(adapter)
        if (verifyRead.ok) {
          const verifiedCookies = parseDocumentCookies(verifyRead.header)
          if (verifiedCookies[ATTR_COOKIE_NAME] === fitted.encoded) {
            persistedExactValue = true
          }
        }
      }
    }

    if (persistedExactValue) {
      memState.attr = null
      memState.cookieBaseline = null
    } else {
      // Retain newer in-memory snapshot keyed to the unchanged cookie baseline.
      memState.attr = effectiveAttr
      memState.cookieBaseline = prevRawAttrCookie
    }
  }

  // Maintain 90-day positive bindable session cookie `_d4u_bind` ONLY when this visit
  // freshly minted a brand-new anonymous_id (never re-authorize a lingering unbound
  // 400-day `_d4u_aid=X` on a plain non-campaign page visit like `/shop`!).
  if (
    anonymousId &&
    !hasUnboundPreExistingAid &&
    !isCrossTabIsolated &&
    !(customerSessionState.isolatedFromPreviousCustomer && !customerSessionState.postLogoutSnapshot) &&
    parsedCookies[BIND_COOKIE_NAME] !== anonymousId
  ) {
    safeWriteCookie(
      adapter,
      serializeFirstPartyCookie(BIND_COOKIE_NAME, anonymousId, {
        maxAgeSeconds: BIND_COOKIE_MAX_AGE_SECONDS,
        secure: safeIsSecureContext(adapter),
      })
    )
    parsedCookies[BIND_COOKIE_NAME] = anonymousId
  }

  const snapshot = resolveActiveSessionSnapshot(
    anonymousId,
    effectiveAttr,
    parsedCookies,
    cookieRead.ok,
    captureNowMs
  )

  return {
    snapshot,
    changed,
    hasCampaignSignal: incoming.hasCampaignSignal,
    isPrivateRoute: false,
  }
}

function enrichLastTouchWithClickCookies(
  lastTouch: AttributionTouch | null | undefined,
  parsedCookies: Record<string, string>,
  nowMs: number = Date.now(),
  firstTouch?: AttributionTouch | null
): { touch: AttributionTouch | undefined; metaRejected: boolean } {
  if (!lastTouch) return { touch: undefined, metaRejected: false }
  const clickCookies = readBrowserClickCookies(parsedCookies, nowMs)
  const snapshot = { first_touch: firstTouch, last_touch: lastTouch }
  const { lastTouch: clean } = sanitizedAttributionTouches(snapshot, nowMs)
  const common = {
    ...stripMetaClick(clean),
    ...(clickCookies.fbp && { fbp: clickCookies.fbp }),
    ...(clickCookies.ttp && { ttp: clickCookies.ttp }),
  }
  const own = clean.fbc ?? (!touchHasMetaClick(lastTouch) ? freshMetaFbc(snapshot, nowMs) : undefined)
  const candidate = own ?? boundMetaFbc(snapshot)
  const cookie = clickCookies.fbc
  const rejected = touchHasMetaClick(lastTouch) && !own
  if (cookie) {
    const cookieMs = fbcTimestampMs(cookie)!
    const priorMs = candidate ? fbcTimestampMs(candidate)! : Date.parse(lastTouch.captured_at ?? '')
    const sameId = candidate && fbcClickId(candidate) === fbcClickId(cookie)
    // An SDK rewrite of the same ID never renews the original observation.
    if (!sameId && (!candidate && !rejected || cookieMs > priorMs))
      return { touch: { ...common, fbc: cookie }, metaRejected: false }
  }
  return { touch: { ...clean, ...common }, metaRejected: rejected }
}

function cleanFirstTouchMetaForSnapshot(
  firstTouch: AttributionTouch | null | undefined,
  nowMs: number,
  metaRejected: boolean
): AttributionTouch | undefined {
  if (!firstTouch) return undefined
  if (metaRejected) return stripMetaClick(firstTouch)
  if (!touchHasMetaClick(firstTouch)) return firstTouch
  return freshMetaFbc({ last_touch: firstTouch }, nowMs)
    ? firstTouch
    : stripMetaClick(firstTouch)
}

/**
 * Resolves the active bindable session snapshot (P1-1):
 * - While isolated after a previous customer's logout (with no fresh campaign C yet),
 *   returns `{}` so session sync, cart sync, customer bind, and business events NEVER
 *   carry the previous customer's consumed `anonymous_id` or `first_touch`/`last_touch`.
 * - Once a fresh post-logout campaign C arrives, returns the rotated `postLogoutSnapshot`
 *   (`freshAid` + `first_touch = C, last_touch = C`) across ALL callers while device
 *   history cookie `_d4u_attr` continues preserving immutable device `first_touch`.
 */
function isCrossTabIsolatedByCookie(parsedCookies: Record<string, string>): boolean {
  return parsedCookies[ATTR_ISO_COOKIE_NAME] === '1'
}

function hasRevokedAttributionBinding(
  parsedCookies: Record<string, string>,
  snapshotId?: string
): boolean {
  if (isCrossTabIsolatedByCookie(parsedCookies)) return true
  const aid = parsedCookies[AID_COOKIE_NAME]
  const bind = parsedCookies[BIND_COOKIE_NAME]
  // The device and Google cookies can outlive a revoked 90-day bind. A stale
  // snapshot may also predate a fresh campaign in another tab.
  return Boolean((aid && aid !== bind) || (bind && snapshotId && bind !== snapshotId))
}

function isSyncIsolated(cookies?: CookieStoreAdapter, snapshotId?: string): boolean {
  const adapter = cookies ?? createBrowserCookieAdapter()
  if (!adapter) return false
  const read = safeReadCookieHeader(adapter)
  if (!read.ok) return false
  return hasRevokedAttributionBinding(parseDocumentCookies(read.header), snapshotId)
}

/**
 * Returns true when the current browser/tab is in a revoked or post-logout
 * attribution isolation state (same-tab logout, cross-tab `_d4u_attr_iso=1`,
 * or an unbound lingering `_d4u_aid` whose 90-day `_d4u_bind` was revoked).
 */
export function isAttributionRevokedOrIsolated(
  cookies?: CookieStoreAdapter,
  snapshotId?: string
): boolean {
  hydrateCustomerIsolationFromSession()
  const activeId = customerSessionState.postLogoutSnapshot?.anonymous_id
  if (activeId && snapshotId && activeId !== snapshotId) return true
  if (
    customerSessionState.isolatedFromPreviousCustomer &&
    !customerSessionState.postLogoutSnapshot
  ) {
    return true
  }
  const adapter = cookies ?? createBrowserCookieAdapter()
  if (!adapter) return false
  const read = safeReadCookieHeader(adapter)
  if (!read.ok) return false
  const revoked = hasRevokedAttributionBinding(parseDocumentCookies(read.header), snapshotId)
  if (revoked && typeof document !== 'undefined') fallbackDocumentIds.delete(document)
  return revoked
}

function resolveActiveSessionSnapshot(
  anonymousId: string | undefined,
  persisted: PersistedAttrPayload,
  parsedCookies: Record<string, string>,
  cookieReadOk = true,
  nowMs: number = Date.now()
): StoreAttributionSnapshot {
  hydrateCustomerIsolationFromSession()
  // P1-A5: Cross-tab shared isolation cookie takes immediate precedence over any
  // stale in-memory/sessionStorage state in new or already-open second tabs.
  if (hasRevokedAttributionBinding(parsedCookies, anonymousId)) {
    customerSessionState.postLogoutSnapshot = null
    return {}
  }

  const sharedBindAid = isValidAnonymousId(parsedCookies[BIND_COOKIE_NAME])
    ? parsedCookies[BIND_COOKIE_NAME]
    : undefined

  if (cookieReadOk) {
    // If another tab rotated `_d4u_bind` to a newer ID (or revoked `_d4u_bind` on logout),
    // local `postLogoutSnapshot` is stale and MUST NEVER shadow the shared state.
    if (customerSessionState.postLogoutSnapshot) {
      const localPostAid = customerSessionState.postLogoutSnapshot.anonymous_id
      if (sharedBindAid && localPostAid && sharedBindAid !== localPostAid) {
        customerSessionState.postLogoutSnapshot = null
        persistCustomerIsolationToSession()
        return {}
      }
      if (!sharedBindAid && parsedCookies[AID_COOKIE_NAME]) {
        customerSessionState.postLogoutSnapshot = null
        persistCustomerIsolationToSession()
        return {}
      }
    }

    // 90-day `_d4u_bind` expired or was revoked while 400-day `_d4u_aid` remained:
    // NEVER revive old `_d4u_aid` as bindable even if `/shop` wrote a fresh landing_page.
    if (!sharedBindAid && parsedCookies[AID_COOKIE_NAME]) {
      customerSessionState.postLogoutSnapshot = null
      return {}
    }
  }

  if (
    customerSessionState.isolatedFromPreviousCustomer &&
    !customerSessionState.postLogoutSnapshot
  ) {
    return {}
  }

  if (customerSessionState.postLogoutSnapshot) {
    const postSnap = customerSessionState.postLogoutSnapshot
    const { touch: lastTouch, metaRejected } = enrichLastTouchWithClickCookies(
      postSnap.last_touch,
      {},
      nowMs,
      postSnap.first_touch
    )
    const firstTouch = cleanFirstTouchMetaForSnapshot(
      postSnap.first_touch,
      nowMs,
      metaRejected
    )
    return {
      ...(postSnap.anonymous_id ? { anonymous_id: postSnap.anonymous_id } : {}),
      ...(firstTouch ? { first_touch: firstTouch } : {}),
      ...(lastTouch ? { last_touch: lastTouch } : {}),
    }
  }

  const { touch: lastTouch, metaRejected } = enrichLastTouchWithClickCookies(
    persisted.last_touch,
    parsedCookies,
    nowMs,
    persisted.first_touch
  )
  const firstTouch = cleanFirstTouchMetaForSnapshot(
    persisted.first_touch,
    nowMs,
    metaRejected
  )
  return {
    ...(anonymousId ? { anonymous_id: anonymousId } : {}),
    ...(firstTouch ? { first_touch: firstTouch } : {}),
    ...(lastTouch ? { last_touch: lastTouch } : {}),
  }
}

export function getAttributionSnapshot(
  cookies?: CookieStoreAdapter,
  nowMs: number = Date.now()
): StoreAttributionSnapshot {
  const adapter = cookies ?? createBrowserCookieAdapter()
  if (!adapter) return {}

  const memState = getMemoryStateForAdapter(cookies)
  const read = safeReadCookieHeader(adapter)
  const parsedCookies = read.ok ? parseDocumentCookies(read.header) : {}

  const anonymousId = isValidAnonymousId(parsedCookies[AID_COOKIE_NAME])
    ? parsedCookies[AID_COOKIE_NAME]
    : isValidAnonymousId(memState.anonymousId)
      ? memState.anonymousId
      : undefined

  const { payload: persisted } = readActiveAttrPayload(read, parsedCookies, memState)
  return resolveActiveSessionSnapshot(anonymousId, persisted, parsedCookies, read.ok, nowMs)
}

/**
 * Strictly fail-closed resolver for optional `anonymous_id` passthrough on OTP &
 * Google login (P1-A5):
 * - Requires a readable shared cookie jar (`read.ok === true`); NEVER falls back to
 *   hot in-memory state when cookie reads throw.
 * - Requires `_d4u_attr_iso !== '1'` AND a live 90-day `_d4u_bind` authority cookie
 *   (so expired 90-day isolation/attribution cookies with a lingering 400-day `_d4u_aid`
 *   can NEVER revive a previous customer's identifier).
 * - Requires local tab snapshot (`postLogoutSnapshot` / `memState.anonymousId`) and
 *   shared `_d4u_aid` (when present) to match `_d4u_bind`; on any cross-tab rotation
 *   mismatch, invalidates stale local state and omits `anonymous_id` cleanly.
 */
export function getBindableAnonymousIdForAuth(
  cookies?: CookieStoreAdapter
): string | undefined {
  try {
    const adapter = cookies ?? createBrowserCookieAdapter()
    if (!adapter) return undefined

    const read = safeReadCookieHeader(adapter)
    if (!read.ok) {
      return undefined
    }

    const parsedCookies = parseDocumentCookies(read.header)
    hydrateCustomerIsolationFromSession()

    if (isCrossTabIsolatedByCookie(parsedCookies)) {
      customerSessionState.postLogoutSnapshot = null
      return undefined
    }

    if (
      customerSessionState.isolatedFromPreviousCustomer &&
      !customerSessionState.postLogoutSnapshot
    ) {
      return undefined
    }

    const bindAid = parsedCookies[BIND_COOKIE_NAME]
    if (!isValidAnonymousId(bindAid)) {
      customerSessionState.postLogoutSnapshot = null
      return undefined
    }

    const cookieAid = parsedCookies[AID_COOKIE_NAME]
    if (cookieAid && cookieAid !== bindAid) {
      return undefined
    }

    // Detect cross-tab rotation mismatch against local tab state (e.g. Tab A held X
    // while Tab B logged out and rotated shared `_d4u_bind` to Y).
    const memState = getMemoryStateForAdapter(cookies)
    if (
      customerSessionState.postLogoutSnapshot?.anonymous_id &&
      customerSessionState.postLogoutSnapshot.anonymous_id !== bindAid
    ) {
      customerSessionState.postLogoutSnapshot = null
      memState.anonymousId = null
      persistCustomerIsolationToSession()
      return undefined
    }

    if (memState.anonymousId && memState.anonymousId !== bindAid) {
      memState.anonymousId = null
      return undefined
    }

    return bindAid
  } catch {
    return undefined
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

function invalidateCustomerTargetCache(customerId: string): void {
  const targetKey = `customer:${customerId}`
  syncSeqByTarget.set(targetKey, (syncSeqByTarget.get(targetKey) ?? 0) + 1)
  syncedFingerprints.delete(targetKey)
  for (const key of [...inFlightSyncs.keys()]) {
    if (key.startsWith(`${targetKey}\0`)) {
      inFlightSyncs.delete(key)
    }
  }
  if (typeof window !== 'undefined') {
    try {
      const raw = window.sessionStorage.getItem(SYNC_CACHE_SESSION_KEY)
      if (raw && raw.startsWith('{')) {
        const parsed = JSON.parse(raw) as Record<string, string>
        if (targetKey in parsed) {
          delete parsed[targetKey]
          window.sessionStorage.setItem(SYNC_CACHE_SESSION_KEY, JSON.stringify(parsed))
        }
      }
    } catch {
      // Ignore.
    }
  }
}

/**
 * Marks the current customer session ended (logout).
 * Isolates the previous customer's consumed device snapshot across ALL tabs
 * (in-memory + sessionStorage + cross-tab first-party `_d4u_attr_iso=1` cookie)
 * while preserving immutable device `first_touch` in `_d4u_attr`, so a subsequent
 * customer logging in on the same device (even in a brand-new or existing second tab)
 * WITHOUT a fresh ad arrival will NEVER inherit the previous customer's `anonymous_id`
 * or ad attribution (P1-2 / P1-A5).
 */
export function markCustomerAttributionLoggedOut(
  cookies?: CookieStoreAdapter
): void {
  hydrateCustomerIsolationFromSession()
  if (customerSessionState.activeCustomerId) {
    invalidateCustomerTargetCache(customerSessionState.activeCustomerId)
  }
  customerSessionState.activeCustomerId = null
  customerSessionState.isolatedFromPreviousCustomer = true
  customerSessionState.postLogoutSnapshot = null
  defaultDocMemoryState.anonymousId = null
  if (typeof document !== 'undefined') fallbackDocumentIds.delete(document)
  persistCustomerIsolationToSession()

  const adapter = cookies ?? createBrowserCookieAdapter()
  if (adapter) {
    const isSecure = safeIsSecureContext(adapter)
    safeWriteCookie(
      adapter,
      serializeFirstPartyCookie(BIND_COOKIE_NAME, '', {
        maxAgeSeconds: 0,
        secure: isSecure,
      })
    )
    safeWriteCookie(
      adapter,
      serializeFirstPartyCookie(ATTR_ISO_COOKIE_NAME, '1', {
        maxAgeSeconds: ATTR_ISO_COOKIE_MAX_AGE_SECONDS,
        secure: isSecure,
      })
    )
  }
}

/**
 * Clears cached customer-scoped attribution sync state (alias preserving backward compatibility).
 */
export function clearCustomerAttributionSyncCache(): void {
  for (const key of [...syncedFingerprints.keys()]) {
    if (key.startsWith('customer:')) {
      syncedFingerprints.delete(key)
    }
  }
  for (const key of [...inFlightSyncs.keys()]) {
    if (key.startsWith('customer:')) {
      inFlightSyncs.delete(key)
    }
  }
  for (const key of [...syncSeqByTarget.keys()]) {
    if (key.startsWith('customer:')) {
      syncSeqByTarget.set(key, (syncSeqByTarget.get(key) ?? 0) + 1)
    }
  }
  if (typeof window !== 'undefined') {
    try {
      const raw = window.sessionStorage.getItem(SYNC_CACHE_SESSION_KEY)
      if (raw && raw.startsWith('{')) {
        const parsed = JSON.parse(raw) as Record<string, string>
        let mutated = false
        for (const key of Object.keys(parsed)) {
          if (key.startsWith('customer:')) {
            delete parsed[key]
            mutated = true
          }
        }
        if (mutated) {
          window.sessionStorage.setItem(SYNC_CACHE_SESSION_KEY, JSON.stringify(parsed))
        }
      }
    } catch {
      // Ignore.
    }
  }
}

/**
 * Binds device first-party attribution to an authenticated customer on login/registration (P1-2):
 * - Same customer re-authenticating (serial or concurrent) preserves in-flight & completed
 *   dedup state so the exact same snapshot is never re-sent.
 * - Switching to a different customer B after A isolates A's already-consumed device snapshot:
 *   if no fresh post-logout campaign C arrived, B does NOT inherit A's old ad (0 requests);
 *   if a fresh campaign C arrived, B binds cleanly to C with a fresh anonymous_id.
 */
export async function bindCustomerAttributionOnAuth(
  customerId: string,
  options: {
    fetchImpl?: typeof fetch
    cookies?: CookieStoreAdapter
    endpoint?: string
  } = {}
): Promise<StoreTrackingAttributionResponse | null> {
  const cleanId = typeof customerId === 'string' ? customerId.trim() : ''
  if (!cleanId) return null

  hydrateCustomerIsolationFromSession()

  const prevCustomer = customerSessionState.activeCustomerId
  const isDifferentCustomer = Boolean(prevCustomer && prevCustomer !== cleanId)
  if (isDifferentCustomer && prevCustomer) {
    invalidateCustomerTargetCache(prevCustomer)
    customerSessionState.postLogoutSnapshot = null
    customerSessionState.isolatedFromPreviousCustomer = true
  }

  // P1-A5: Verify live shared cookie state before customer attribution bind:
  // fail closed on cookie read error, active isolation, revoked/expired `_d4u_bind`,
  // or cross-tab rotation mismatch against local `postLogoutSnapshot`.
  const bindAdapter = options.cookies ?? createBrowserCookieAdapter()
  if (bindAdapter) {
    const bindCookieRead = safeReadCookieHeader(bindAdapter)
    if (!bindCookieRead.ok) {
      customerSessionState.activeCustomerId = cleanId
      persistCustomerIsolationToSession()
      return null
    }
    const parsedBindCookies = parseDocumentCookies(bindCookieRead.header)
    const sharedBindAid = isValidAnonymousId(parsedBindCookies[BIND_COOKIE_NAME])
      ? parsedBindCookies[BIND_COOKIE_NAME]
      : undefined
    if (isCrossTabIsolatedByCookie(parsedBindCookies)) {
      customerSessionState.postLogoutSnapshot = null
      customerSessionState.activeCustomerId = cleanId
      persistCustomerIsolationToSession()
      return null
    }
    if (
      customerSessionState.postLogoutSnapshot?.anonymous_id &&
      sharedBindAid &&
      customerSessionState.postLogoutSnapshot.anonymous_id !== sharedBindAid
    ) {
      customerSessionState.postLogoutSnapshot = null
      customerSessionState.activeCustomerId = cleanId
      persistCustomerIsolationToSession()
      return null
    }
    if (!sharedBindAid && parsedBindCookies[AID_COOKIE_NAME]) {
      customerSessionState.postLogoutSnapshot = null
      customerSessionState.activeCustomerId = cleanId
      persistCustomerIsolationToSession()
      return null
    }
  }

  // If isolated from a previous customer (in this tab or across tabs via `_d4u_attr_iso=1`)
  // and NO fresh campaign arrived since, do NOT re-bind old ad!
  if (
    isSyncIsolated(options.cookies) ||
    (customerSessionState.isolatedFromPreviousCustomer &&
      !customerSessionState.postLogoutSnapshot)
  ) {
    customerSessionState.activeCustomerId = cleanId
    persistCustomerIsolationToSession()
    return null
  }

  const candidateSnapshot =
    customerSessionState.postLogoutSnapshot ?? getAttributionSnapshot(options.cookies)

  if (
    !candidateSnapshot.anonymous_id &&
    !candidateSnapshot.first_touch &&
    !candidateSnapshot.last_touch
  ) {
    customerSessionState.activeCustomerId = cleanId
    persistCustomerIsolationToSession()
    return null
  }

  const snapshotFp = JSON.stringify(candidateSnapshot)
  if (
    isDifferentCustomer &&
    customerSessionState.consumedDeviceFingerprint === snapshotFp &&
    !customerSessionState.postLogoutSnapshot
  ) {
    customerSessionState.activeCustomerId = cleanId
    persistCustomerIsolationToSession()
    return null
  }

  customerSessionState.activeCustomerId = cleanId
  customerSessionState.consumedDeviceFingerprint = snapshotFp
  customerSessionState.isolatedFromPreviousCustomer = false
  persistCustomerIsolationToSession()

  const endpoint = options.endpoint ?? '/account/api/tracking/attribution'
  return syncAttributionToBackend({
    customerId: cleanId,
    snapshot: candidateSnapshot,
    endpoint,
    authenticatedEndpoint: endpoint,
    fetchImpl: options.fetchImpl,
    cookies: options.cookies,
  })
}

export function resetAttributionSyncCacheForTests(): void {
  gaCache = undefined
  syncedFingerprints.clear()
  inFlightSyncs.clear()
  syncSeqByTarget.clear()
  defaultDocMemoryState.anonymousId = null
  defaultDocMemoryState.attr = null
  defaultDocMemoryState.cookieBaseline = null
  defaultDocMemoryState.lastCanonicalQuerySignalKey = null
  customerSessionState.activeCustomerId = null
  customerSessionState.consumedDeviceFingerprint = null
  customerSessionState.isolatedFromPreviousCustomer = false
  customerSessionState.postLogoutSnapshot = null
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.removeItem(SYNC_CACHE_SESSION_KEY)
      window.sessionStorage.removeItem(CUSTOMER_ISOLATION_SESSION_KEY)
    } catch {
      // Ignore.
    }
  }
}

/**
 * Extracts and validates a GA4 `client_id` from a standard `_ga` cookie value
 * (e.g. `GA1.1.123456789.1767225600` -> `123456789.1767225600`).
 * Never derives or guesses `ga_session_id` from `_ga`.
 */
export function parseGaClientIdFromCookie(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const match = GA_COOKIE_CLIENT_ID_PATTERN.exec(raw.trim())
  if (!match) return undefined
  const candidate = match[1]
  return isGaClientId(candidate) ? candidate : undefined
}

export function parseGaSessionIdFromCookie(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return
  const gs1 = /^GS1\.\d+\.(\d+)(?:\.|$)/.exec(raw)
  const gs2 = /^GS2\.\d+\.([^.]+)/.exec(raw)
  const session = gs1?.[1] ?? gs2?.[1].split('$').find(field => /^s\d+$/.test(field))?.slice(1)
  return isGaSessionId(session) ? session : undefined
}

type GaIds = { gaClientId?: string; gaSessionId?: string }
let gaCache: (GaIds & { key: string; expires: number }) | undefined

export function resolveGaMeasurementIdForSync(
  env?: Record<string, string | undefined>
): string | undefined {
  if (env) {
    const rawId = env.NEXT_PUBLIC_GA4_MEASUREMENT_ID
    if (typeof rawId !== 'string') return undefined
    const trimmed = rawId.trim()
    return GA4_MEASUREMENT_ID_PATTERN.test(trimmed) ? trimmed : undefined
  }
  const runtimeChannel = getRuntimeTrackingConfig()?.channels.ga4
  const resolved = resolveRuntimeChannelState(
    runtimeChannel,
    'measurement_id',
    typeof process !== 'undefined'
      ? process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID
      : undefined,
    (v) => typeof v === 'string' && GA4_MEASUREMENT_ID_PATTERN.test(v.trim())
  )
  return resolved.enabled && resolved.id ? resolved.id : undefined
}

function isGaConsentAndEnabledForSync(
  options?: BuildSyncRequestPayloadOptions
): boolean {
  if (options?.analyticsConsent === false) return false
  if (options?.gaEnabled === false) return false
  const measurementId = resolveGaMeasurementIdForSync(options?.env)
  if (options?.gaEnabled === undefined && !measurementId) {
    return false
  }
  if (measurementId && typeof window !== 'undefined') {
    try {
      const win = window as unknown as Record<string, unknown>
      if (win[`ga-disable-${measurementId}`] === true) {
        return false
      }
    } catch {
      return false
    }
  }
  return true
}

function resolveCurrentPathnameForSync(explicitPathname?: string): string | null {
  if (typeof explicitPathname === 'string') {
    return explicitPathname
  }
  if (typeof window === 'undefined') {
    return '/'
  }
  try {
    return typeof window.location?.pathname === 'string'
      ? window.location.pathname
      : null
  } catch {
    return null
  }
}

function isEligibleStandardStorefrontGaRoute(
  pathname: string | null,
  entityType: 'cart' | 'customer' | 'session'
): boolean {
  if (!pathname) return false
  const cleanPath = pathname.split(/[?#]/, 1)[0] || '/'
  if (entityType === 'cart' && /^\/checkout\/?$/i.test(cleanPath)) {
    return true
  }
  return !isPrivateTrackingPage(cleanPath)
}

function readEligibleGaClientIdForSync(
  entityType: 'cart' | 'customer' | 'session',
  snapshotId: string | undefined,
  options?: BuildSyncRequestPayloadOptions
): GaIds & { eligible: boolean } {
  if (!isGaConsentAndEnabledForSync(options)) {
    return { eligible: false }
  }
  const pathname = resolveCurrentPathnameForSync(options?.pathname)
  if (!isEligibleStandardStorefrontGaRoute(pathname, entityType)) {
    return { eligible: false }
  }
  hydrateCustomerIsolationFromSession()
  if (
    customerSessionState.isolatedFromPreviousCustomer &&
    !customerSessionState.postLogoutSnapshot
  ) {
    return { eligible: false }
  }
  const adapter = options?.cookies ?? createBrowserCookieAdapter()
  if (!adapter) {
    return { eligible: true }
  }
  const read = safeReadCookieHeader(adapter)
  if (!read.ok) {
    return { eligible: false }
  }
  const parsedCookies = parseDocumentCookies(read.header)
  if (hasRevokedAttributionBinding(parsedCookies, snapshotId)) {
    return { eligible: false }
  }
  const measurement = resolveGaMeasurementIdForSync(options?.env)
  const bound = !!snapshotId && parsedCookies[BIND_COOKIE_NAME] === snapshotId
  if (entityType === 'customer' && !bound) return { eligible: false }
  const cached = bound && gaCache?.key === measurement + ':' + snapshotId && gaCache.expires > Date.now()
    ? gaCache : undefined
  const client = parseGaClientIdFromCookie(parsedCookies[GA_COOKIE_NAME])
  const session = measurement && parseGaSessionIdFromCookie(parsedCookies['_ga_' + measurement.slice(2)])
  return {
    eligible: true,
    gaClientId: client ?? cached?.gaClientId,
    gaSessionId: session ?? (!client || client === cached?.gaClientId ? cached?.gaSessionId : undefined),
  }
}

// Retry only the initial session snapshot. Recheck binding, consent, URL and
// campaign after each await, including when another tab logged the visitor out.
export async function completeFirstGaSync(options: SyncAttributionOptions, initial: Promise<unknown>,
  getIds: (measurement: string) => Promise<GaIds>) {
  const measurement = resolveGaMeasurementIdForSync(options.env)
  const id = options.snapshot?.anonymous_id
  if (!id || !measurement) return
  const read = () => {
    const livePath = resolveCurrentPathnameForSync()
    if (!livePath || isPrivateTrackingPage(livePath) ||
        getBindableAnonymousIdForAuth(options.cookies) !== id) return
    const snapshot = getAttributionSnapshot(options.cookies)
    if (snapshot.last_touch?.captured_at !== options.snapshot?.last_touch?.captured_at) return
    const ids = readEligibleGaClientIdForSync('session', id, options)
    return ids.eligible ? ids : undefined
  }
  const before = read()
  if (!before || (before.gaClientId && before.gaSessionId)) return
  await Promise.resolve() // Let page_view bootstrap gtag in this turn.
  if (!read()) return
  const asyncIds = await getIds(measurement)
  await initial
  for (const delay of [0, 150, 450, 1000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay))
    const live = read()
    if (!live) return
    const gaClientId = live.gaClientId ?? asyncIds.gaClientId
    const gaSessionId = live.gaSessionId ?? (asyncIds.gaClientId && asyncIds.gaClientId !== gaClientId
      ? undefined : asyncIds.gaSessionId)
    if ((!gaClientId || !gaSessionId) && delay !== 1000) continue
    if (gaClientId === before.gaClientId && gaSessionId === before.gaSessionId) return
    gaCache = { key: measurement + ':' + id, gaClientId, gaSessionId, expires: Date.now() + 60_000 }
    await syncAttributionToBackend(options)
    return
  }
}

export function buildSyncRequestPayload(
  snapshot: StoreAttributionSnapshot,
  cartId?: string | null,
  customerId?: string | null,
  options?: BuildSyncRequestPayloadOptions
): {
  targetKey: string
  expectedEntityType: 'cart' | 'customer' | 'session'
  expectedEntityId: string
  payload: StoreTrackingAttributionRequest
} | null {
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

  const expectedEntityType: 'cart' | 'customer' | 'session' = cleanCartId
    ? 'cart'
    : cleanCustomerId
      ? 'customer'
      : 'session'
  const expectedEntityId = (cleanCartId ?? cleanCustomerId ?? cleanAnonId)!
  const targetKey = `${expectedEntityType}:${expectedEntityId}`

  const syncNowMs =
    typeof options?.nowMs === 'number' && Number.isSafeInteger(options.nowMs)
      ? options.nowMs
      : Date.now()
  const { firstTouch, lastTouch } = sanitizedAttributionTouches(snapshot, syncNowMs)

  const gaResolution = readEligibleGaClientIdForSync(expectedEntityType, cleanAnonId, options)
  if (!gaResolution.eligible) {
    delete firstTouch.ga_client_id
    delete firstTouch.ga_session_id
    delete lastTouch.ga_client_id
    delete lastTouch.ga_session_id
  } else {
    if (gaResolution.gaClientId) {
      if (
        lastTouch.ga_client_id &&
        lastTouch.ga_client_id !== gaResolution.gaClientId &&
        options?.gaSessionId === undefined
      ) {
        delete lastTouch.ga_session_id
      }
      lastTouch.ga_client_id = gaResolution.gaClientId
    }
    const session = options?.gaSessionId ?? gaResolution.gaSessionId
    if (isGaSessionId(session)) lastTouch.ga_session_id = session
  }

  const payload: StoreTrackingAttributionRequest = {
    ...(cleanCartId ? { cart_id: cleanCartId } : {}),
    ...(cleanCustomerId ? { customer_id: cleanCustomerId } : {}),
    ...(cleanAnonId ? { anonymous_id: cleanAnonId } : {}),
    ...(Object.keys(firstTouch).length > 0 ? { first_touch: firstTouch } : {}),
    ...(Object.keys(lastTouch).length > 0 ? { last_touch: lastTouch } : {}),
  }

  return { targetKey, expectedEntityType, expectedEntityId, payload }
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

export async function syncAttributionToBackend(
  options: SyncAttributionOptions = {}
): Promise<StoreTrackingAttributionResponse | null> {
  try {
    const fetchImpl = options.fetchImpl ?? (typeof fetch === 'function' ? fetch : null)
    if (!fetchImpl) return null

    hydrateCustomerIsolationFromSession()
    // P1-1 / P1-A5: During post-logout account-switch isolation (same-tab or cross-tab cookie),
    // never sync the previous customer's consumed anonymous_id or A/A attribution to session,
    // customer, or cart targets.
    if (
      isSyncIsolated(options.cookies, options.snapshot?.anonymous_id ?? undefined) ||
      (customerSessionState.isolatedFromPreviousCustomer &&
        !customerSessionState.postLogoutSnapshot)
    ) {
      return null
    }

    const baseSnapshot = options.snapshot ?? getAttributionSnapshot(options.cookies)
    const anonymousId =
      baseSnapshot.anonymous_id ??
      (options.cookies ? ensureAnonymousId(options.cookies) : ensureAnonymousId()) ??
      undefined

    const snapshot: StoreAttributionSnapshot = {
      ...baseSnapshot,
      ...(anonymousId ? { anonymous_id: anonymousId } : {}),
    }

    const built = buildSyncRequestPayload(snapshot, options.cartId, options.customerId, {
      cookies: options.cookies,
      pathname: options.pathname,
      env: options.env,
      gaEnabled: options.gaEnabled,
      analyticsConsent: options.analyticsConsent,
      gaSessionId: options.gaSessionId,
      nowMs: options.nowMs,
    })
    if (!built) return null

    const fingerprint = JSON.stringify(built.payload)
    if (!options.force && readSyncedFingerprint(built.targetKey) === fingerprint) {
      return null
    }

    const inFlightKey = `${built.targetKey}\0${fingerprint}`
    const existingInFlight = inFlightSyncs.get(inFlightKey)
    if (existingInFlight) {
      return existingInFlight
    }

    const seq = (syncSeqByTarget.get(built.targetKey) ?? 0) + 1
    syncSeqByTarget.set(built.targetKey, seq)

    const defaultPrimaryUrl = built.payload.customer_id
      ? '/account/api/tracking/attribution'
      : '/api/tracking/attribution'
    const primaryUrl = options.endpoint ?? defaultPrimaryUrl
    const authUrl = options.authenticatedEndpoint ?? '/account/api/tracking/attribution'

    let run: Promise<StoreTrackingAttributionResponse | null> | null = null
    run = (async (): Promise<StoreTrackingAttributionResponse | null> => {
      try {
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

        if (
          result.body.entity_type !== built.expectedEntityType ||
          result.body.entity_id !== built.expectedEntityId ||
          typeof result.body.source_locked !== 'boolean'
        ) {
          return null
        }

        if (syncSeqByTarget.get(built.targetKey) === seq) {
          writeSyncedFingerprint(built.targetKey, fingerprint)
        }

        return {
          entity_type: built.expectedEntityType,
          entity_id: built.expectedEntityId,
          source_locked: result.body.source_locked,
        }
      } catch {
        return null
      } finally {
        if (run && inFlightSyncs.get(inFlightKey) === run) {
          inFlightSyncs.delete(inFlightKey)
        }
      }
    })()

    inFlightSyncs.set(inFlightKey, run)
    return run
  } catch {
    return null
  }
}

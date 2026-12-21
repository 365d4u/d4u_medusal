export const SMS_SEED_COOKIE_NAME = '_d4u_sms_seed'
export const SMS_PIN_COOKIE_NAME = '_d4u_sms_pin'
export const SMS_SEED_MAX_AGE_SECONDS = 2_592_000 // 30 days
export const SMS_SEED_MODULO = 1_000_000
export const SMS_DEFAULT_COOKIE_DAYS = 30
export const SMS_MIN_COOKIE_DAYS = 1
export const SMS_MAX_COOKIE_DAYS = 365
export const SMS_MAX_NUMBERS = 10
export const SMS_ROTATION_API_PATH = '/shop/api/sms-rotation'
export const SMS_ROTATION_SESSION_STORAGE_KEY = 'd4u.sms_rotation.v1'
export const SMS_ROTATION_CLIENT_TTL_MS = 60_000

const SMS_ID_RE = /^[a-z0-9_-]{1,32}$/
const SMS_SEED_RE = /^\d{1,7}$/
const CONTROL_OR_ANGLE_RE = /[<>\x00-\x1f\x7f]/
const ACTIVE_SCRIPT_RE =
  /<\s*(script|iframe|object|embed)\b|\bon\w+\s*=|javascript\s*:|data\s*:\s*text\/html/i
const STATIC_ASSET_EXT_RE =
  /\.(?:png|jpe?g|gif|webp|avif|svg|ico|css|js|mjs|map|woff2?|ttf|eot|mp4|webm|ogg|mp3|pdf|txt|xml|json)$/i

export interface PublicSmsRotationEntry {
  id: string
  phone: string
  display: string
}

export interface PublicSmsRotationConfig {
  enabled: boolean
  cookie_days: number
  numbers: PublicSmsRotationEntry[]
}

export interface SmsContactValue {
  id: string
  phone: string
  display: string
  href: string
}

export interface ResolvedSmsContact extends SmsContactValue {
  isRotated: boolean
  shouldUpdatePin: boolean
  cookieDays: number
}

export const DEFAULT_PRIMARY_SMS_CONTACT: Readonly<SmsContactValue> = Object.freeze({
  id: 'primary',
  phone: '+19298727151',
  display: '+1 (929) 872-7151',
  href: 'sms:+19298727151',
})

export const DEFAULT_FALLBACK_SMS_ROTATION_CONFIG: Readonly<PublicSmsRotationConfig> =
  Object.freeze({
    enabled: false,
    cookie_days: SMS_DEFAULT_COOKIE_DAYS,
    numbers: [
      {
        id: DEFAULT_PRIMARY_SMS_CONTACT.id,
        phone: DEFAULT_PRIMARY_SMS_CONTACT.phone,
        display: DEFAULT_PRIMARY_SMS_CONTACT.display,
      },
    ],
  })

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function clampSmsCookieDays(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return SMS_DEFAULT_COOKIE_DAYS
  }
  const intVal = Math.trunc(value)
  return Math.min(SMS_MAX_COOKIE_DAYS, Math.max(SMS_MIN_COOKIE_DAYS, intVal))
}

export function normalizeSmsPhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed.startsWith('+')) return null
  const rest = trimmed.slice(1)
  if (!/^[\d\s().-]+$/.test(rest)) return null
  const digits = rest.replace(/[\s().-]+/g, '')
  if (!/^[1-9]\d{6,14}$/.test(digits)) return null
  return `+${digits}`
}

export function formatSmsPhoneDisplay(e164: string): string {
  const usMatch = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164)
  if (usMatch) {
    return `+1 (${usMatch[1]}) ${usMatch[2]}-${usMatch[3]}`
  }
  return e164
}

export function isValidSmsSeed(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return false
  return SMS_SEED_RE.test(value.trim())
}

export function parseSmsSeed(value: string | null | undefined): number | null {
  if (!isValidSmsSeed(value)) return null
  const parsed = Number.parseInt(value!.trim(), 10)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
}

export function generateUniformSmsSeed(): number {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const buf = new Uint32Array(1)
    globalThis.crypto.getRandomValues(buf)
    return buf[0]! % SMS_SEED_MODULO
  }
  return Math.floor(Math.random() * SMS_SEED_MODULO)
}

/**
 * Parses and strictly sanitizes a public `sms_rotation` object.
 * Strips internal `label` fields, excludes disabled entries (`enabled === false`),
 * deduplicates IDs and normalized E.164 numbers, and fails closed if empty.
 */
export function parsePublicSmsRotationConfig(
  raw: unknown
): PublicSmsRotationConfig | null {
  if (!isPlainObject(raw)) return null
  const cookieDays = clampSmsCookieDays(raw.cookie_days)
  const rawNumbers = Array.isArray(raw.numbers) ? raw.numbers : []
  const seenIds = new Set<string>()
  const seenPhones = new Set<string>()
  const numbers: PublicSmsRotationEntry[] = []

  for (const item of rawNumbers) {
    if (numbers.length >= SMS_MAX_NUMBERS || !isPlainObject(item)) continue
    // If an entry explicitly carries enabled: false, never expose it publicly.
    if (item.enabled === false) continue
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const phone = normalizeSmsPhone(item.phone)
    if (!SMS_ID_RE.test(id) || !phone || seenIds.has(id) || seenPhones.has(phone)) {
      continue
    }
    seenIds.add(id)
    seenPhones.add(phone)

    const displayRaw = typeof item.display === 'string' ? item.display.trim() : ''
    const display =
      displayRaw &&
      displayRaw.length <= 40 &&
      !CONTROL_OR_ANGLE_RE.test(displayRaw) &&
      !ACTIVE_SCRIPT_RE.test(displayRaw)
        ? displayRaw
        : formatSmsPhoneDisplay(phone)

    numbers.push({ id, phone, display })
  }

  return {
    enabled: raw.enabled === true && numbers.length > 0,
    cookie_days: cookieDays,
    numbers,
  }
}

/**
 * Extracts `sms_rotation` from `GET /store/legacy?action=homepage_settings`.
 * - Enveloped payloads (`{ data: { ... } }`): reads ONLY `data.sms_rotation`.
 * - Flat legacy payloads (no `data` key): reads root `sms_rotation`.
 */
export function extractSmsRotationFromHomepageSettings(
  raw: unknown
): PublicSmsRotationConfig | null {
  if (!isPlainObject(raw)) return null
  if (Object.prototype.hasOwnProperty.call(raw, 'data')) {
    if (!isPlainObject(raw.data)) return null
    return parsePublicSmsRotationConfig(raw.data.sms_rotation)
  }
  return parsePublicSmsRotationConfig(raw.sms_rotation)
}

/**
 * Pure sticky-cookie SMS number resolver:
 * 1. If rotation is disabled or has 0 active numbers, returns the default primary fallback.
 * 2. If `pinCookie` matches an active entry ID, returns that exact pinned entry (`shouldUpdatePin: false`)
 *    even when operations adds new numbers or reorders the list.
 * 3. Otherwise (first visit or pinned entry was disabled/removed), picks deterministically via
 *    `seed % numbers.length` (or uniform random index if seed is absent/invalid) and requests pinning.
 */
export function resolveStickySmsNumber(input: {
  config: PublicSmsRotationConfig | null | undefined
  pinCookie?: string | null
  seedCookie?: string | null
  randomIndex?: (length: number) => number
}): ResolvedSmsContact {
  const { config, pinCookie, seedCookie, randomIndex } = input
  const cookieDays = clampSmsCookieDays(config?.cookie_days)

  if (
    !config ||
    config.enabled !== true ||
    !Array.isArray(config.numbers) ||
    config.numbers.length === 0
  ) {
    return {
      ...DEFAULT_PRIMARY_SMS_CONTACT,
      isRotated: false,
      shouldUpdatePin: false,
      cookieDays,
    }
  }

  const trimmedPin = typeof pinCookie === 'string' ? pinCookie.trim() : ''
  if (trimmedPin) {
    const pinned = config.numbers.find((entry) => entry.id === trimmedPin)
    if (pinned) {
      const normalizedPhone = normalizeSmsPhone(pinned.phone) ?? pinned.phone
      return {
        id: pinned.id,
        phone: normalizedPhone,
        display: pinned.display || formatSmsPhoneDisplay(normalizedPhone),
        href: `sms:${normalizedPhone}`,
        isRotated: true,
        shouldUpdatePin: false,
        cookieDays,
      }
    }
  }

  const seed = parseSmsSeed(seedCookie)
  const count = config.numbers.length
  const index =
    seed !== null
      ? seed % count
      : typeof randomIndex === 'function'
        ? Math.abs(Math.trunc(randomIndex(count))) % count
        : generateUniformSmsSeed() % count

  const chosen = config.numbers[index]!
  const normalizedPhone = normalizeSmsPhone(chosen.phone) ?? chosen.phone
  return {
    id: chosen.id,
    phone: normalizedPhone,
    display: chosen.display || formatSmsPhoneDisplay(normalizedPhone),
    href: `sms:${normalizedPhone}`,
    isRotated: true,
    shouldUpdatePin: true,
    cookieDays,
  }
}

export function readDocumentCookieValue(
  cookieString: string | null | undefined,
  name: string
): string | null {
  if (typeof cookieString !== 'string' || !cookieString) return null
  const prefix = `${name}=`
  const parts = cookieString.split(';')
  for (const part of parts) {
    const trimmed = part.trim()
    if (!trimmed.startsWith(prefix)) continue
    const rawValue = trimmed.slice(prefix.length)
    try {
      return decodeURIComponent(rawValue)
    } catch {
      return rawValue
    }
  }
  return null
}

export function buildSmsPinSetCookieHeader(
  entryId: string,
  cookieDays: number,
  isHttps: boolean
): string {
  const safeDays = clampSmsCookieDays(cookieDays)
  const maxAge = safeDays * 86_400
  return `${SMS_PIN_COOKIE_NAME}=${encodeURIComponent(entryId)}; Path=/; Max-Age=${maxAge}; SameSite=Lax${isHttps ? '; Secure' : ''}`
}

/**
 * Route guard for middleware zero-network `_d4u_sms_seed` issuance.
 * Only allows GET/HEAD storefront page requests; skips Next internals, APIs,
 * static assets, payment/callback/return paths, and tracking endpoints.
 */
export function shouldSetSmsSeedForRequest(
  pathname: string,
  method: string
): boolean {
  const upperMethod = method.toUpperCase()
  if (upperMethod !== 'GET' && upperMethod !== 'HEAD') return false
  if (!pathname || !pathname.startsWith('/')) return false

  const lower = pathname.toLowerCase()
  if (
    lower === '/_next' ||
    lower.startsWith('/_next/') ||
    lower === '/api' ||
    lower.startsWith('/api/') ||
    lower.startsWith('/shop/api/') ||
    lower.startsWith('/account/api/') ||
    lower.startsWith('/pay/api/') ||
    lower === '/pay' ||
    lower.startsWith('/pay/') ||
    lower === '/payit' ||
    lower.startsWith('/payit/') ||
    lower === '/checkout/callback' ||
    lower.startsWith('/checkout/callback/') ||
    lower === '/checkout/return' ||
    lower.startsWith('/checkout/return/') ||
    lower === '/tracking' ||
    lower.startsWith('/tracking/') ||
    lower === '/favicon.ico' ||
    lower === '/robots.txt' ||
    lower === '/sitemap.xml'
  ) {
    return false
  }

  if (STATIC_ASSET_EXT_RE.test(lower)) {
    return false
  }

  return true
}

/**
 * Client-side route exclusion check so bearer-token payment & gateway callback
 * pages never perform a `/shop/api/sms-rotation` background fetch.
 */
export function isSmsRotationClientExcludedRoute(
  pathname: string | null | undefined
): boolean {
  if (typeof pathname !== 'string' || !pathname) return false
  const lower = pathname.trim().toLowerCase()
  return (
    lower === '/pay' ||
    lower.startsWith('/pay/') ||
    lower === '/payit' ||
    lower.startsWith('/payit/') ||
    lower === '/checkout/callback' ||
    lower.startsWith('/checkout/callback/') ||
    lower === '/checkout/return' ||
    lower.startsWith('/checkout/return/')
  )
}

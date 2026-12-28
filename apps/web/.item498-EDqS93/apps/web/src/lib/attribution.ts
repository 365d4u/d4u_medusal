/**
 * Controlled marketing attribution (`d4u_attribution_v1`) and cart metadata safety guards.
 * Strictly mirrors `parseAttributionV1` in `packages/contracts/src/storefront.ts` byte-for-byte.
 */
import { isMetaClickId } from './tracking/types.ts'
import {
  sanitizeAdIdentifierValue,
  isNonPhoneSensitiveTrackingValue,
  sensitiveAdValue,
  uniqueAdParam,
  scrubFreeTextPrivacy,
} from './tracking/attribution.ts'

const FREE_TEXT_UTM_KEYS = new Set<string>([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_adset',
])

const STRUCTURED_ID_KEYS = new Set<string>([
  'utm_id',
  'fbclid',
  'gclid',
  'ttclid',
])

const INTERNATIONAL_CONTACT_ONLY_PATTERN = /^(?:\+|00)\d{7,15}$/

function sanitizeLegacyMarketingField(key: string, raw: string): string {
  // The legacy cart accepts numeric campaign IDs, including 12-digit IDs.
  if (!(STRUCTURED_ID_KEYS.has(key) && /^\d{12,}$/.test(raw)) && sensitiveAdValue(key, raw)) return ''
  if (FREE_TEXT_UTM_KEYS.has(key)) {
    return scrubFreeTextPrivacy(raw).slice(0, 256).trim()
  }
  if (STRUCTURED_ID_KEYS.has(key)) {
    if (isNonPhoneSensitiveTrackingValue(raw)) return ''
    if (key === 'fbclid' && !isMetaClickId(raw)) return ''
    const clean = sanitizeAdIdentifierValue(raw, key === 'fbclid' ? 512 : 256)
    if (!clean) return ''
    if (key === 'utm_id' && INTERNATIONAL_CONTACT_ONLY_PATTERN.test(clean)) {
      return ''
    }
    return clean
  }
  return raw.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim().slice(0, 256)
}

export const ATTRIBUTION_TOUCH_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_adset',
  'utm_id',
  'fbclid',
  'gclid',
  'ttclid',
  'landing_path',
  'captured_at',
] as const

export const MARKETING_PARAM_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_adset',
  'utm_id',
  'fbclid',
  'gclid',
  'ttclid',
] as const

export type AttributionTouchKey = (typeof ATTRIBUTION_TOUCH_KEYS)[number]
export type MarketingParamKey = (typeof MARKETING_PARAM_KEYS)[number]

export type AttributionTouch = Partial<Record<AttributionTouchKey, string>>

export interface AttributionV1 {
  first_touch?: AttributionTouch
  last_touch?: AttributionTouch
}

export class AttributionInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AttributionInputError'
  }
}

/**
 * Reserved internal cart/order metadata keys blocked from client injection.
 * Mirrors backend `protectCartMetadata` in `apps/backend/src/lib/storefront-cart-access.ts`.
 */
export const RESERVED_CART_METADATA_KEY_PATTERN =
  /^(?:d4u_ledger_authority|order_kind|custom_order_id|source|legacy_id|is_invoice|no_ocean_limit|woo_compat|source_type|is_crm_order|is_respond_order)$|^(?:d4u_custom_|invoice_)/i

export function isReservedCartMetadataKey(key: string): boolean {
  return RESERVED_CART_METADATA_KEY_PATTERN.test(key)
}

export function assertSafeCartMetadata(
  metadata: Record<string, unknown>
): Record<string, unknown> {
  if (
    !metadata ||
    typeof metadata !== 'object' ||
    Array.isArray(metadata) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(metadata))
  ) {
    throw new AttributionInputError('Invalid metadata')
  }
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(metadata)) {
    if (isReservedCartMetadataKey(key)) {
      throw new AttributionInputError(`Reserved metadata key: ${key}`)
    }
    if (key !== 'd4u_attribution_v1') {
      throw new AttributionInputError(`Unsupported metadata key: ${key}`)
    }
    out.d4u_attribution_v1 = parseAttributionV1(metadata.d4u_attribution_v1)
  }
  return out
}

function assertPlainRecord(
  value: unknown,
  allowedKeys: readonly string[]
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Object.keys(value).some((k) => !allowedKeys.includes(k))
  ) {
    throw new AttributionInputError('Invalid fields')
  }
  return value as Record<string, unknown>
}

const PRIVATE_ATTRIBUTION_PATH_PATTERN =
  /^\/(pay|payit|account|checkout|share-collection|invoices)(?:\/|$)/i

/**
 * Validates and normalizes a public storefront landing path, mirroring
 * `packages/contracts/src/storefront.ts#parseAttributionV1` byte-for-byte.
 * Rejects private route families (`/pay`, `/payit`, `/account`, `/checkout`,
 * `/share-collection`, `/invoices` case-insensitively after percent-decoding and
 * dot-segment normalization), queries, fragments, backslashes, double-leading
 * slashes, malformed escapes, and residual encoded percent signs.
 */
function normalizePublicLandingPath(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length > 1024) return null
  const clean = raw.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim()
  let decoded: string
  try {
    decoded = decodeURIComponent(clean)
  } catch {
    return null
  }
  if (!/^\/(?!\/)/.test(decoded) || /[%?#\\\x00-\x1f\x7f]/.test(decoded)) {
    return null
  }
  let normalizedPath: string
  try {
    normalizedPath = new URL(decoded, 'https://store.invalid').pathname
  } catch {
    return null
  }
  if (
    normalizedPath.startsWith('//') ||
    PRIVATE_ATTRIBUTION_PATH_PATTERN.test(normalizedPath)
  ) {
    return null
  }
  return normalizedPath
}

export function isPrivateAttributionPath(pathname: string): boolean {
  if (typeof pathname !== 'string') return true
  const withoutQueryOrHash = pathname.split(/[?#]/, 1)[0] ?? ''
  return normalizePublicLandingPath(withoutQueryOrHash) === null
}

/**
 * Validates and sanitizes `d4u_attribution_v1` strictly matching
 * `packages/contracts/src/storefront.ts#parseAttributionV1`.
 */
export function parseAttributionV1(value: unknown): AttributionV1 {
  const r = assertPlainRecord(value, ['first_touch', 'last_touch'])
  const result: AttributionV1 = {}
  for (const k of ['first_touch', 'last_touch'] as const) {
    if (r[k] === undefined) continue
    const input = assertPlainRecord(r[k], ATTRIBUTION_TOUCH_KEYS)
    const touch: AttributionTouch = {}
    for (const field of ATTRIBUTION_TOUCH_KEYS) {
      if (input[field] === undefined) continue
      const raw = input[field]
      if (
        typeof raw !== 'string' ||
        raw.length > (field === 'landing_path' ? 1024 : field === 'fbclid' ? 512 : 256)
      ) {
        throw new AttributionInputError(`Invalid ${field}`)
      }
      const clean = raw.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim()
      if (field === 'fbclid' && !isMetaClickId(raw)) continue
      if (field === 'landing_path') {
        const normalizedPath = normalizePublicLandingPath(clean)
        if (!normalizedPath) {
          throw new AttributionInputError(`Invalid ${field}`)
        }
        touch[field] = normalizedPath
        continue
      }
      if (
        field === 'captured_at' &&
        (!/^\d{4}-\d\d-\d\dT/.test(clean) || !Number.isFinite(Date.parse(clean)))
      ) {
        throw new AttributionInputError(`Invalid ${field}`)
      }
      touch[field] = clean
    }
    result[k] = touch
  }
  return result
}

const ATTRIBUTION_STORAGE_KEY = 'd4u_attribution_v1'

export function sanitizeLandingPath(pathname: string): string | null {
  if (typeof pathname !== 'string') return null
  const withoutQueryOrHash = pathname.split(/[?#]/, 1)[0] ?? ''
  return normalizePublicLandingPath(withoutQueryOrHash)
}

/**
 * Pure helper that updates an existing `AttributionV1` snapshot on navigation.
 * - Private routes (`/pay/*`, `/payit/*`, `/account/*`, `/checkout/*`, `/share-collection/*`, `/invoices/*`)
 *   are NEVER captured into `first_touch` or `last_touch`.
 * - Any invalid or private-path `existing` touches are immediately discarded.
 * - `first_touch` is preserved once set.
 * - `last_touch` is updated ONLY when at least one non-empty allowlisted marketing param is present.
 * - Direct visits (no marketing params) never wipe prior valid touches.
 */
export function mergeArrivalAttribution(
  existing: AttributionV1 | null | undefined,
  pathname: string,
  searchParams: URLSearchParams,
  nowIso: string = new Date().toISOString()
): AttributionV1 | null {
  let base: AttributionV1 = {}
  if (existing) {
    try {
      base = parseAttributionV1(existing)
    } catch {
      base = {}
    }
  }

  const safePath = sanitizeLandingPath(pathname)
  if (!safePath) {
    return base.first_touch || base.last_touch ? base : null
  }

  const marketingValues: Partial<Record<MarketingParamKey, string>> = {}
  let hasMarketingParam = false

  for (const key of MARKETING_PARAM_KEYS) {
    const raw = uniqueAdParam(searchParams, key)
    if (typeof raw !== 'string') continue
    const clean = sanitizeLegacyMarketingField(key, raw)
    if (clean) {
      marketingValues[key] = clean
      hasMarketingParam = true
    }
  }

  if (!hasMarketingParam) {
    if (base.first_touch) {
      return base
    }
    const initialTouch: AttributionTouch = {
      landing_path: safePath,
      captured_at: nowIso,
    }
    return {
      first_touch: initialTouch,
    }
  }

  const touch: AttributionTouch = {
    ...marketingValues,
    landing_path: safePath,
    captured_at: nowIso,
  }

  return {
    first_touch: base.first_touch ?? touch,
    last_touch: touch,
  }
}

export function clearBrowserAttribution(): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.removeItem(ATTRIBUTION_STORAGE_KEY)
  } catch {
    // Ignore storage errors in private browsing modes.
  }
}

function scrubLegacyAttributionTouch(
  touch: AttributionTouch | undefined
): AttributionTouch | undefined {
  if (!touch) return undefined
  const out: AttributionTouch = {}
  for (const [k, v] of Object.entries(touch) as Array<[AttributionTouchKey, string | undefined]>) {
    if (typeof v !== 'string') continue
    if (FREE_TEXT_UTM_KEYS.has(k) || STRUCTURED_ID_KEYS.has(k)) {
      const cleaned = sanitizeLegacyMarketingField(k, v)
      if (cleaned) out[k] = cleaned
    } else {
      out[k] = v
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function readBrowserAttribution(): AttributionV1 | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(ATTRIBUTION_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    const validated = parseAttributionV1(parsed)
    const sanitized: AttributionV1 = {
      ...(validated.first_touch ? { first_touch: scrubLegacyAttributionTouch(validated.first_touch) } : {}),
      ...(validated.last_touch ? { last_touch: scrubLegacyAttributionTouch(validated.last_touch) } : {}),
    }
    return sanitized.first_touch || sanitized.last_touch ? sanitized : null
  } catch {
    // Immediately discard previously saved invalid or private-route attribution touches.
    clearBrowserAttribution()
    return null
  }
}

export function captureBrowserAttribution(
  pathname: string,
  search: string
): AttributionV1 | null {
  if (typeof window === 'undefined') return null
  try {
    const current = readBrowserAttribution()
    if (isPrivateAttributionPath(pathname)) {
      return current
    }
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
    const merged = mergeArrivalAttribution(current, pathname, params)
    if (!merged) {
      clearBrowserAttribution()
      return null
    }
    window.sessionStorage.setItem(ATTRIBUTION_STORAGE_KEY, JSON.stringify(merged))
    return merged
  } catch {
    return null
  }
}

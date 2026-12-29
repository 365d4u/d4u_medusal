import { isUnifiedInvoiceToken } from '../../../../packages/contracts/src/invoice-token.ts'
import {
  formatOptionValueDisplayLabel,
  formatVariantTitleDisplay,
} from '../../../../packages/contracts/src/product-option-display.ts'

export { formatOptionValueDisplayLabel, formatVariantTitleDisplay }

export const MAX_CUSTOM_ORDER_AMOUNT_CENTS = 100_000_000

/**
 * Pure-string major-currency parser converting user dollar inputs to exact integer cents.
 * Accepts ungrouped digits (e.g. "1500", "1500.5", "1500.50") or strictly 3-digit
 * comma-grouped digits (e.g. "1,500.00", "12,345.67").
 * Rejects malformed grouping ("1,25", "1,,2", "0,500", ",500"), scientific notation,
 * negative numbers, >2 decimal places, and values exceeding maxCents.
 * Zero floating-point math is used.
 */
export function parseMajorToCents(
  raw: string,
  options: { allowZero?: boolean; maxCents?: number } = {}
): number | null {
  const { allowZero = false, maxCents = MAX_CUSTOM_ORDER_AMOUNT_CENTS } = options
  if (typeof raw !== 'string') return null
  const cleaned = raw.trim().replace(/^(?:[$€£¥]\s*)/, '').trim()
  if (!cleaned) return null

  const ungroupedMatch = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned)
  const groupedMatch = ungroupedMatch
    ? null
    : /^([1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(cleaned)
  const match = ungroupedMatch ?? groupedMatch
  if (!match) return null

  const wholePart = match[1].replace(/,/g, '')
  const fracPart = (match[2] ?? '').padEnd(2, '0')
  if (wholePart.length > 15) return null

  const cents = Number(wholePart) * 100 + Number(fracPart)
  if (!Number.isSafeInteger(cents)) return null
  if (allowZero ? cents < 0 : cents <= 0) return null
  if (cents > maxCents) return null
  return cents
}

/**
 * Converts integer cents into an editable major-unit decimal string without float drift.
 */
export function formatCentsToInput(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) return ''
  const whole = Math.trunc(cents / 100)
  const frac = String(cents % 100).padStart(2, '0')
  return `${whole}.${frac}`
}

let cachedSupportsExactIntlDecimal: boolean | null = null

/**
 * Runtime capability check verifying that `Intl.NumberFormat#format(string)` truly
 * formats arbitrary-precision decimal strings (ECMA-402 v3) rather than implicitly
 * coercing to IEEE-754 `Number` (which loses precision on `'9007199254740993.25'`,
 * rounding it to `9007199254740992`).
 */
export function supportsExactIntlDecimalString(): boolean {
  if (cachedSupportsExactIntlDecimal !== null) {
    return cachedSupportsExactIntlDecimal
  }
  try {
    const probeFormatter = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
    })
    const formatted = (
      probeFormatter.format as (value: number | bigint | string) => string
    )('9007199254740993.25')
    cachedSupportsExactIntlDecimal =
      typeof formatted === 'string' &&
      formatted.includes('9,007,199,254,740,993.25')
  } catch {
    cachedSupportsExactIntlDecimal = false
  }
  return cachedSupportsExactIntlDecimal
}

/**
 * Pure-string half-up decimal rounding for unsigned decimal components.
 * Zero floating-point math; handles arbitrary-length integer and fractional strings.
 */
export function roundUnsignedDecimalHalfUp(
  intDigits: string,
  fracDigits: string,
  minFractionDigits: number,
  maxFractionDigits: number
): { intPart: string; fracPart: string; isZero: boolean } {
  const cleanInt = intDigits.replace(/^0+(?=\d)/, '') || '0'
  const safeMax = Math.max(0, Math.floor(maxFractionDigits))
  const safeMin = Math.max(0, Math.min(safeMax, Math.floor(minFractionDigits)))

  let outInt = cleanInt
  let outFrac = fracDigits

  if (fracDigits.length > safeMax) {
    const keptFrac = fracDigits.slice(0, safeMax)
    const roundDigit = fracDigits.charCodeAt(safeMax) - 48
    if (roundDigit >= 5) {
      const combined = (cleanInt + keptFrac).split('')
      let carry = 1
      for (let i = combined.length - 1; i >= 0 && carry > 0; i -= 1) {
        const sum = combined[i].charCodeAt(0) - 48 + carry
        if (sum >= 10) {
          combined[i] = String(sum - 10)
          carry = 1
        } else {
          combined[i] = String(sum)
          carry = 0
        }
      }
      if (carry > 0) {
        combined.unshift('1')
      }
      const incremented = combined.join('')
      if (safeMax === 0) {
        outInt = incremented
        outFrac = ''
      } else {
        outInt = incremented.slice(0, incremented.length - safeMax) || '0'
        outFrac = incremented.slice(incremented.length - safeMax)
      }
    } else {
      outFrac = keptFrac
    }
  }

  outInt = outInt.replace(/^0+(?=\d)/, '') || '0'
  if (outFrac.length < safeMin) {
    outFrac = outFrac.padEnd(safeMin, '0')
  }
  const isZero = /^0+$/.test(outInt) && (outFrac.length === 0 || /^0+$/.test(outFrac))
  return { intPart: outInt, fracPart: outFrac, isZero }
}

/**
 * Formats an exact major-unit decimal string (e.g. Medusa Order.total: "19.95", "1.234", "835",
 * or arbitrary-precision large decimals like "9999999999999999.99") using the currency's native
 * ISO-4217 minor-unit precision without lossy Number() conversion.
 *
 * Uses native ECMA-402 v3 string formatting only after verifying runtime exact-decimal support,
 * otherwise falls back to pure-string currency formatting with half-up rounding.
 */
export function formatMajorDecimalCurrency(
  amount: string | null | undefined,
  currencyCode: string,
  options?: { forceStringFallback?: boolean; fractionDigits?: number }
): string {
  if (amount === null || amount === undefined) return '—'
  const trimmed = amount.trim()
  if (!trimmed) return '—'

  const currency = (currencyCode || 'USD').trim().toUpperCase() || 'USD'
  const match = /^([+-])?(\d+)(?:\.(\d+))?$/.exec(trimmed)
  if (!match) {
    return `${currency} ${trimmed}`
  }

  const sign = match[1] === '-' ? '-' : ''
  const intDigits = match[2].replace(/^0+(?=\d)/, '') || '0'
  const fracDigits = match[3] ?? ''
  const canonicalDecimal = `${sign}${intDigits}${fracDigits ? `.${fracDigits}` : ''}`

  try {
    const formatter = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: options?.fractionDigits,
      maximumFractionDigits: options?.fractionDigits,
    })

    if (!options?.forceStringFallback && supportsExactIntlDecimalString()) {
      try {
        const formatted = (
          formatter.format as (value: number | bigint | string) => string
        )(canonicalDecimal)
        if (
          typeof formatted === 'string' &&
          formatted.length > 0 &&
          !formatted.includes('NaN')
        ) {
          return formatted
        }
      } catch {
        // Fall through to lossless pure-string fallback with half-up rounding.
      }
    }

    const resolved = formatter.resolvedOptions()
    const minFrac = options?.fractionDigits ?? resolved.minimumFractionDigits ?? 2
    const maxFrac = options?.fractionDigits ?? resolved.maximumFractionDigits ?? minFrac
    const rounded = roundUnsignedDecimalHalfUp(intDigits, fracDigits, minFrac, maxFrac)
    const groupedInt = rounded.intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    const decimalPart = rounded.fracPart ? `.${rounded.fracPart}` : ''
    const parts = formatter.formatToParts(0)
    const symbolPart = parts.find((p) => p.type === 'currency')?.value || currency
    const sep = /^[A-Z]{2,}$/.test(symbolPart) ? ' ' : ''
    const effectiveSign = rounded.isZero ? '' : sign
    return `${effectiveSign}${symbolPart}${sep}${groupedInt}${decimalPart}`
  } catch {
    const groupedInt = intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    return `${sign}${currency} ${groupedInt}${fracDigits ? `.${fracDigits}` : ''}`
  }
}

/**
 * Formats integer cents for display with tabular currency formatting.
 */
export function formatMoney(
  cents: number | null | undefined,
  currencyCode = 'usd'
): string {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return '—'
  const normalizedCurrency = (currencyCode || 'usd').trim().toUpperCase() || 'USD'
  const negative = cents < 0
  const absCents = Math.abs(Math.round(cents))
  const majorValue = absCents / 100

  try {
    const formatted = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: normalizedCurrency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(majorValue)
    return negative ? `-${formatted}` : formatted
  } catch {
    const whole = Math.trunc(absCents / 100).toLocaleString('en-US')
    const frac = String(absCents % 100).padStart(2, '0')
    return `${negative ? '-' : ''}${normalizedCurrency} ${whole}.${frac}`
  }
}

/**
 * Strict URL allowlist permitting only http: and https: URLs without embedded credentials.
 * Rejects javascript:, data:, vbscript:, file:, blob:, user:pass@, control characters,
 * protocol-relative, and malformed URLs.
 */
export function toSafeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (
    !trimmed ||
    trimmed.startsWith('//') ||
    !/^https?:\/\/[^/\\\s]/i.test(trimmed) ||
    /[\s\\\x00-\x1f]/.test(trimmed)
  ) {
    return null
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password) return null
    return parsed.href
  } catch {
    return null
  }
}

/**
 * Determines whether a card expiration timestamp has passed.
 */
export function isCardExpired(
  expiresAt: string | null | undefined,
  nowMs = Date.now()
): boolean {
  if (!expiresAt) return false
  const ts = Date.parse(expiresAt)
  if (!Number.isFinite(ts)) return false
  return ts <= nowMs
}

/**
 * Produces a concise human-readable expiration countdown label.
 */
export function formatCountdown(
  expiresAt: string | null | undefined,
  nowMs = Date.now()
): string | null {
  if (!expiresAt) return null
  const ts = Date.parse(expiresAt)
  if (!Number.isFinite(ts)) return null
  const diffMs = ts - nowMs
  if (diffMs <= 0) return 'Expired'

  const totalMinutes = Math.floor(diffMs / 60_000)
  if (totalMinutes < 1) return 'Less than 1m remaining'
  const days = Math.floor(totalMinutes / (60 * 24))
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60)
  const minutes = totalMinutes % 60

  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h remaining` : `${days}d remaining`
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m remaining` : `${hours}h remaining`
  }
  return `${minutes}m remaining`
}

/**
 * Formats an ISO timestamp for North American luxury client presentation.
 */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return '—'
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(ts))
  } catch {
    return iso
  }
}

const RESERVED_PAY_SEGMENTS = new Set(['callback', 'return', 'api'])

/**
 * Extracts a safe payment token (either a payment card token or a unified invoice token
 * `inv_<base36>.<24-b64url>`) from a full `/pay/<token>` link, relative `/pay/<token>` path,
 * or raw token string.
 */
export function extractPaymentCardToken(input: string): string | null {
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  if (!trimmed) return null

  let candidate = trimmed
  const payPathMatch = /(?:^|\/)pay\/([^?#/\s]+)/i.exec(trimmed)
  if (payPathMatch) {
    candidate = payPathMatch[1] ?? ''
  } else if (/^https?:\/\//i.test(trimmed) || trimmed.includes('/')) {
    return null
  }

  try {
    candidate = decodeURIComponent(candidate)
  } catch {
    return null
  }

  if (RESERVED_PAY_SEGMENTS.has(candidate.toLowerCase())) return null
  if (isUnifiedInvoiceToken(candidate)) return candidate
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(candidate)) return null
  return candidate
}

/**
 * Checks whether a safe HTTP URL points to a common video media extension.
 */
export function isVideoMediaUrl(url: string): boolean {
  const safe = toSafeHttpUrl(url)
  if (!safe) return false
  try {
    const pathname = new URL(safe).pathname.toLowerCase()
    return /\.(mp4|mov|webm|m4v)$/.test(pathname)
  } catch {
    return false
  }
}

/**
 * Checks whether a safe HTTP URL points to a common image media extension.
 */
export function isImageMediaUrl(url: string): boolean {
  const safe = toSafeHttpUrl(url)
  if (!safe) return false
  try {
    const pathname = new URL(safe).pathname.toLowerCase()
    return /\.(jpg|jpeg|png|webp|gif|avif)$/.test(pathname)
  } catch {
    return false
  }
}

/**
 * Returns the compact display currency symbol for input prefixes (e.g. "$", "€", "£", "CA$").
 */
export function getCurrencySymbol(currencyCode = 'usd'): string {
  const normalized = (currencyCode || 'usd').trim().toUpperCase() || 'USD'
  try {
    const parts = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: normalized,
      currencyDisplay: 'narrowSymbol',
    }).formatToParts(0)
    const symbolPart = parts.find((p) => p.type === 'currency')?.value
    return symbolPart || normalized
  } catch {
    return normalized
  }
}

/**
 * Formats milestone funding status truthfully for receipts, including stage 0 partial deposits.
 */
export function formatMilestoneFundingLabel(
  isFullyPaid: boolean,
  highestThresholdMetStageNo: number,
  variant: 'card' | 'order' = 'card'
): string {
  if (isFullyPaid) {
    return 'Paid in Full'
  }
  const stage = Number.isFinite(highestThresholdMetStageNo)
    ? Math.trunc(highestThresholdMetStageNo)
    : 0
  if (stage <= 0) {
    return 'Deposit Recorded · Applied Toward Stage 1'
  }
  const clamped = Math.min(4, stage)
  return variant === 'order'
    ? `Milestone Stage ${clamped} Reached`
    : `Stage ${clamped} Funded`
}

/**
 * Normalizes an upstream product `favorites_count` into a safe non-negative integer,
 * defaulting to `0` when absent, negative, or malformed.
 */
export function normalizeFavoritesCount(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : 0
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed)
      return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0
    }
  }
  return 0
}

/**
 * Formats a non-negative favorites count with clear thousands grouping (e.g. `248`, `1,240`).
 */
export function formatFavoritesCount(count: number): string {
  const safe = normalizeFavoritesCount(count)
  try {
    return new Intl.NumberFormat('en-US', {
      maximumFractionDigits: 0,
    }).format(safe)
  } catch {
    return String(safe)
  }
}

/**
 * Builds an accessible label for a product favorites count indicator.
 */
export function formatFavoritesAriaLabel(count: number): string {
  const safe = normalizeFavoritesCount(count)
  return safe === 1 ? '1 favorite' : `${formatFavoritesCount(safe)} favorites`
}

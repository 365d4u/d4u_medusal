/**
 * Builds redirect targets from legacy `/account/products` routes to the unified
 * `/account/orders` page while preserving safe query parameters (e.g. filters
 * or preview hints) and never allowing open redirects.
 */

export type LegacySearchParamsInput =
  | Record<string, string | string[] | undefined>
  | URLSearchParams
  | null
  | undefined

function serializePreservedQuery(input: LegacySearchParamsInput): string {
  if (!input) return ''
  const out = new URLSearchParams()
  if (input instanceof URLSearchParams) {
    for (const [key, value] of input.entries()) {
      if (key && value !== undefined) {
        out.append(key, value)
      }
    }
  } else {
    for (const [key, raw] of Object.entries(input)) {
      if (!key || raw === undefined) continue
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (typeof item === 'string') out.append(key, item)
        }
      } else if (typeof raw === 'string') {
        out.append(key, raw)
      }
    }
  }
  const qs = out.toString()
  return qs ? `?${qs}` : ''
}

export function buildLegacyAccountProductsRedirectUrl(
  searchParams?: LegacySearchParamsInput
): string {
  return `/account/orders${serializePreservedQuery(searchParams)}`
}

export function buildLegacyAccountProductDetailRedirectUrl(
  rawId: string | null | undefined,
  searchParams?: LegacySearchParamsInput
): string {
  const trimmed = typeof rawId === 'string' ? rawId.trim() : ''
  const qs = serializePreservedQuery(searchParams)
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed === '.' || trimmed === '..') {
    return `/account/orders${qs}`
  }
  return `/account/orders/${encodeURIComponent(trimmed)}${qs}`
}

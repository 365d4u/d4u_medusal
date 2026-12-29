// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
/**
 * Shared read-only display formatting rules for legacy WooCommerce glued
 * Material option slugs (Item 990).
 *
 * Zero framework or validator dependencies so this module can be safely
 * imported by storefront web/mobile clients, admin console, and backend
 * without mutating underlying database `product_option_value` or
 * `product_variant` slugs.
 *
 * Synced to `apps/backend/src/shared/contracts/product-option-display.ts` via
 * `npm --prefix apps/backend run sync:shared`.
 */

/**
 * Canonical display copy for the 4 legacy glued WooCommerce Material slugs.
 * Keys are normalized via lowercase + whitespace/underscore-to-hyphen collapse.
 */
export const LEGACY_MATERIAL_DISPLAY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  brassmoissanites: 'Brass moissanites',
  brasscz: 'Brass CZ',
  brassmoissanitescz: 'Brass moissanites & CZ',
  's925-silvermoissanitescz': 'S925 Silver moissanites & CZ',
})

const CANONICAL_LEGACY_MATERIAL_DISPLAY_SET: ReadonlySet<string> = new Set(
  Object.values(LEGACY_MATERIAL_DISPLAY_LABELS)
)

function normalizeLegacyMaterialLookupKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
}

/**
 * Resolves one of the 4 legacy glued Material slugs (case-, whitespace-, and
 * separator-tolerant) to its canonical customer-facing display label.
 * Returns `null` for all non-matching values so existing behavior is preserved.
 */
export function resolveLegacyMaterialDisplayLabel(
  rawValue: string | null | undefined
): string | null {
  if (typeof rawValue !== 'string') return null
  const trimmed = rawValue.trim()
  if (!trimmed) return null
  const key = normalizeLegacyMaterialLookupKey(trimmed)
  return Object.prototype.hasOwnProperty.call(LEGACY_MATERIAL_DISPLAY_LABELS, key)
    ? LEGACY_MATERIAL_DISPLAY_LABELS[key]
    : null
}

/**
 * Formats a single product option value for read-only display:
 * - Maps the 4 legacy glued Material slugs to their exact canonical copy.
 * - Preserves already-canonical legacy material labels idempotently.
 * - Preserves existing humanization behavior for all other option values
 *   (e.g. `s925-silver-moissanites` -> `S925 Silver Moissanites`,
 *   `silver-material` -> `Silver Material`, `brass-material` -> `Brass Material`).
 */
export function formatOptionValueDisplayLabel(
  rawValue: string | null | undefined
): string {
  if (typeof rawValue !== 'string') return ''
  const trimmed = rawValue.trim()
  if (!trimmed) return ''

  const legacyMatch = resolveLegacyMaterialDisplayLabel(trimmed)
  if (legacyMatch !== null) {
    return legacyMatch
  }
  if (CANONICAL_LEGACY_MATERIAL_DISPLAY_SET.has(trimmed)) {
    return trimmed
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return trimmed
  }
  return trimmed
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

/**
 * Formats a read-only `variant_title` (single value or `/` / `·` delimited
 * option segments such as `brassmoissanites / full-payment / 14k-gold-color`)
 * by replacing only segments matching one of the 4 legacy glued Material slugs.
 * Non-matching segments and custom titles are returned untouched.
 */
export function formatVariantTitleDisplay(
  rawTitle: string | null | undefined
): string {
  if (typeof rawTitle !== 'string') return ''
  const trimmed = rawTitle.trim()
  if (!trimmed) return ''

  const wholeMatch = resolveLegacyMaterialDisplayLabel(trimmed)
  if (wholeMatch !== null) {
    return wholeMatch
  }

  const tokens = trimmed.split(/(\s*(?:\/|·)\s*)/)
  if (tokens.length === 1) {
    return trimmed
  }

  let changed = false
  for (let i = 0; i < tokens.length; i += 2) {
    const matched = resolveLegacyMaterialDisplayLabel(tokens[i])
    if (matched !== null && matched !== tokens[i]) {
      tokens[i] = matched
      changed = true
    }
  }

  if (!changed) {
    return trimmed
  }

  return tokens
    .map((token, idx) => {
      if (idx % 2 === 1) {
        return token.includes('·') ? ' · ' : ' / '
      }
      return token.trim()
    })
    .join('')
}

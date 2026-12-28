// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
/**
 * Shared product option value normalization, similarity detection, canonical
 * spelling selection, and API payload contracts for Item 909.
 *
 * Synced to `apps/backend/src/shared/contracts/product-options.ts` via
 * `npm --prefix apps/backend run sync:shared` and imported directly by `apps/admin`.
 */

export interface ProductOptionValueSuggestion {
  canonical: string
  count: number
  normalizedKey: string
  variants: string[]
}

export interface ProductOptionSuggestionsResponse {
  title: string
  suggestions: ProductOptionValueSuggestion[]
}

export interface ProductOptionValueRename {
  from: string
  to: string
}

export interface ProductOptionSyncRequest {
  title: string
  values: string[]
  renames?: ProductOptionValueRename[]
}

export interface ProductOptionSyncInUseValue {
  value: string
  variant_count: number
  variants: Array<{ id: string; title: string }>
}

export interface ProductOptionSyncConflict {
  combination: string
  variants: Array<{ id: string; title: string }>
}

export interface ProductOptionSyncDuplicateConflict {
  first: string
  duplicate: string
  normalizedKey: string
}

export interface ProductOptionSyncResponse {
  product: unknown
  updated_variant_count: number
  applied_renames: ProductOptionValueRename[]
}

/**
 * Normalizes a product option value into a canonical comparison key:
 * - trims outer whitespace
 * - applies Unicode NFKC normalization (e.g. fullwidth digits/letters -> ASCII)
 * - strips all whitespace and non-alphanumeric Unicode punctuation/symbols
 *   (`-`, `_`, `/`, `&`, `.`, `,`, `'`, `"`, `()`, etc.) while preserving
 *   letters (including CJK/Chinese characters) and digits (e.g. `14k`, `18`, `us6`)
 * - lowercases
 */
export function normalizeOptionValueKey(raw: string): string {
  if (typeof raw !== 'string') return ''
  return raw
    .trim()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .toLowerCase()
}

/**
 * Checks whether two option values differ only by a trailing English singular/plural
 * suffix (e.g. `brassmoissanite` vs `brassmoissanites`, `box` vs `boxes`).
 * Returns false for exact normalized matches (duplicates) or empty/short keys.
 * Used ONLY for gentle reuse reminders, never as a hard duplicate block.
 */
export function isPluralSimilarOptionValueKey(a: string, b: string): boolean {
  const ka = normalizeOptionValueKey(a)
  const kb = normalizeOptionValueKey(b)
  if (!ka || !kb || ka === kb) return false

  const [shorter, longer] = ka.length < kb.length ? [ka, kb] : [kb, ka]
  if (shorter.length < 3 || !/[a-z]$/.test(shorter)) return false

  if (longer === `${shorter}s`) {
    return true
  }
  if (longer === `${shorter}es` && /(?:s|x|z|ch|sh)$/.test(shorter)) {
    return true
  }
  return false
}

export interface OptionSpellingCandidate {
  value: string
  count: number
}

function scoreCasingReadability(value: string): number {
  const alphaChars = value.match(/[a-zA-Z]/g)
  if (!alphaChars || alphaChars.length === 0) {
    // Pure CJK or numeric values (e.g. "18", "黄金") are neutrally clean
    return 2
  }
  const hasUpper = /[A-Z]/.test(value)
  const hasLower = /[a-z]/.test(value)

  // Short uppercase unit/code tokens like "14K", "18K", "US", "XL", "XXL", "S", "M", "L"
  if (hasUpper && !hasLower && alphaChars.length <= 3) {
    return 2
  }

  // Title Case / clean mixed words (e.g. "Brass Moissanite", "14K Gold", "US 6", "18K Rose Gold")
  const tokens = value.trim().split(/\s+/).filter(Boolean)
  const allTokensWellCased =
    tokens.length > 0 &&
    tokens.every(tok => {
      const letters = tok.match(/[a-zA-Z]/g)
      if (!letters || letters.length === 0) return true
      // Short unit like "14K", "18K", "US", "mm", "cm", "in", "inch"
      if (letters.length <= 3 && /^[0-9]*[A-Z]{1,3}$/.test(tok)) return true
      if (/^(?:mm|cm|in|inch|inches|ct|kt)$/i.test(tok) && /^[A-Z]?[a-z]+$/.test(tok)) return true
      // Standard capitalized word ("Brass", "Moissanite", "Gold", "Rose")
      return /^[0-9]*[A-Z][a-zA-Z0-9]*$/.test(tok) && /[a-z]/.test(tok)
    })

  if (allTokensWellCased) return 2
  if (hasUpper && hasLower) return 1
  return 0
}

/**
 * Selects the cleanest canonical display spelling among raw spellings sharing
 * the same `normalizeOptionValueKey`.
 * Priority:
 * 1. No separator noise (`-`, `_`, `/`)
 * 2. Contains readable spaces when multi-word variant exists
 * 3. Clean Title/Mixed casing over all-lowercase or shouting ALL-CAPS
 * 4. No extra punctuation/symbols outside letters, digits, spaces
 * 5. Higher usage count
 * 6. Clean single spacing -> shorter length -> deterministic alphabetical
 */
export function pickCanonicalOptionSpelling(
  entries: readonly OptionSpellingCandidate[]
): string {
  const valid = entries
    .map(e => ({ value: e.value.trim(), count: Number.isFinite(e.count) ? e.count : 0 }))
    .filter(e => e.value.length > 0)

  if (valid.length === 0) return ''
  if (valid.length === 1) return valid[0].value

  const ranked = [...valid].sort((a, b) => {
    const aNoSep = /[-_/]/.test(a.value) ? 0 : 1
    const bNoSep = /[-_/]/.test(b.value) ? 0 : 1
    if (aNoSep !== bNoSep) return bNoSep - aNoSep

    const aHasSpace = /\s/.test(a.value) ? 1 : 0
    const bHasSpace = /\s/.test(b.value) ? 1 : 0
    if (aHasSpace !== bHasSpace) return bHasSpace - aHasSpace

    const aCasing = scoreCasingReadability(a.value)
    const bCasing = scoreCasingReadability(b.value)
    if (aCasing !== bCasing) return bCasing - aCasing

    const aCleanChars = /[^\p{L}\p{N}\s]/u.test(a.value) ? 0 : 1
    const bCleanChars = /[^\p{L}\p{N}\s]/u.test(b.value) ? 0 : 1
    if (aCleanChars !== bCleanChars) return bCleanChars - aCleanChars

    if (a.count !== b.count) return b.count - a.count

    const aDoubleSpace = /\s{2,}/.test(a.value) ? 0 : 1
    const bDoubleSpace = /\s{2,}/.test(b.value) ? 0 : 1
    if (aDoubleSpace !== bDoubleSpace) return bDoubleSpace - aDoubleSpace

    if (a.value.length !== b.value.length) return a.value.length - b.value.length
    return a.value.localeCompare(b.value)
  })

  return ranked[0].value
}

/**
 * Finds normalized duplicates inside a list of option values.
 */
export function findNormalizedDuplicateOptionValues(
  values: readonly string[]
): ProductOptionSyncDuplicateConflict[] {
  const firstByKey = new Map<string, string>()
  const conflicts: ProductOptionSyncDuplicateConflict[] = []

  for (const raw of values) {
    const trimmed = raw.trim()
    const key = normalizeOptionValueKey(trimmed)
    if (!key) continue
    const existing = firstByKey.get(key)
    if (existing !== undefined) {
      conflicts.push({ first: existing, duplicate: trimmed, normalizedKey: key })
    } else {
      firstByKey.set(key, trimmed)
    }
  }

  return conflicts
}

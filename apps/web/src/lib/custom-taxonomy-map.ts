/**
 * Single authoritative legacy-to-canonical custom taxonomy mapping shared across:
 * - `next.config.ts` / `src/invoice-routes.mjs` / `src/middleware.ts`
 * - `src/app/semi-custom/page.tsx` / `src/app/full-custom/page.tsx` / `src/app/product-category/[...slug]/page.tsx`
 * - `src/lib/catalog-api.ts` / `src/lib/media-url.ts` / `src/lib/storefront-api.ts`
 * - `src/components/pdp/CustomProductDetailClient.tsx`
 *
 * Strictly 100% aligned with the 41-entry backend migration contract (Item 258 Lane A + Lane B).
 * IMPORTANT: `others-pendant` is an ACTIVE canonical category (`high-custom/pendant/others-pendant`)
 * and is NEVER treated as retired; only `others-pendant-personalized` is retired.
 */

export const LEGACY_CUSTOM_CATEGORY_PATH_MAP: Readonly<
  Record<string, readonly string[]>
> = Object.freeze({
  // Top-level retired custom roots
  'semi-custom': ['high-custom'],
  fullsemi: ['high-custom', 'ring'],

  // Bracelet (9)
  'bracelet-personalized': ['high-custom', 'bracelet'],
  'bangle-bracelet-personalized': ['high-custom', 'bracelet', 'bangle'],
  'cuban-bracelet-personalized': ['high-custom', 'bracelet', 'cuban-bracelet'],
  'dragon-scale-bracelet-personalized': [
    'high-custom',
    'bracelet',
    'dragon-scale-bracelet',
  ],
  'infinity-bracelet-personalized': [
    'high-custom',
    'bracelet',
    'infinity-bracelet',
  ],
  'letters-bracelet-personalized': ['high-custom', 'bracelet', 'letters'],
  'others-bracelet-personalized': [
    'high-custom',
    'bracelet',
    'others-bracelet',
  ],
  'rope-bracelet-personalized': ['high-custom', 'bracelet', 'rope-bracelet'],
  'tennis-bracelet-personalized': [
    'high-custom',
    'bracelet',
    'tennis-bracelet',
  ],

  // Chain (9)
  'chain-personalized': ['high-custom', 'chain'],
  'bead-chain-personalized': ['high-custom', 'chain', 'bead'],
  'box-chain-personalized': ['high-custom', 'chain', 'box'],
  'cuban-chain-personalized': ['high-custom', 'chain', 'cuban'],
  'dragon-scale-chain-personalized': ['high-custom', 'chain', 'dragon-scale'],
  'infinity-chain-personalized': ['high-custom', 'chain', 'infinity'],
  'others-chain-personalized': ['high-custom', 'chain', 'others'],
  'rope-chain-personalized': ['high-custom', 'chain', 'rope'],
  'tennis-chain-personalized': ['high-custom', 'chain', 'tennis'],

  // Top-level leaves (5)
  'earrings-personalized': ['high-custom', 'earrings'],
  'glasses-personalized': ['high-custom', 'glasses'],
  'grillz-personalized': ['high-custom', 'grillz'],
  'group-product-personalized': ['high-custom', 'group-product'],
  'watch-personalized': ['high-custom', 'watch'],

  // Pendant (9)
  'pendant-personalized': ['high-custom', 'pendant'],
  'circle-pendant-personalized': ['high-custom', 'pendant', 'circle'],
  'dogtag-pendant-personalized': ['high-custom', 'pendant', 'dogtag'],
  'logo-pendant-personalized': ['high-custom', 'pendant', 'logo'],
  'multiple-letters-pendant-personalized': [
    'high-custom',
    'pendant',
    'multiple-letters',
  ],
  'others-pendant-personalized': ['high-custom', 'pendant', 'others-pendant'],
  'photo-pendant-personalized': ['high-custom', 'pendant', 'photo'],
  'single-letters-pendant-personalized': [
    'high-custom',
    'pendant',
    'single-letters',
  ],
  'vertical-pendant-personalized': ['high-custom', 'pendant', 'vertical'],

  // Ring (7)
  'ring-personalized': ['high-custom', 'ring'],
  'band-ring-personalized': ['high-custom', 'ring', 'band'],
  'big-pointer': ['high-custom', 'ring', 'big-pointer-ring'],
  'champion-ring-personalized': ['high-custom', 'ring', 'champion'],
  'cocktail-ring-personalized': ['high-custom', 'ring', 'cocktail'],
  'letters-ring-personalized': ['high-custom', 'ring', 'letters-ring'],
  'others-ring-personalized': ['high-custom', 'ring', 'others-ring'],
})

export const CANONICAL_CUSTOM_TOP_CATEGORY_SLUGS: ReadonlySet<string> = new Set([
  'pendant',
  'chain',
  'ring',
  'bracelet',
  'earrings',
  'grillz',
  'watch',
  'glasses',
  'group-product',
])

/**
 * Reverse lookup map from unique active canonical custom leaf handles
 * (e.g. `others-pendant`, `logo`, `big-pointer-ring`, `name-pendants`)
 * to their full canonical path segments under `high-custom`.
 * Auto-derived from the 41-entry authoritative table plus active custom leaves.
 */
export const CANONICAL_CUSTOM_LEAF_PATH_MAP: Readonly<
  Record<string, readonly string[]>
> = Object.freeze(
  (() => {
    const map: Record<string, readonly string[]> = {
      'name-pendants': ['high-custom', 'pendant', 'name-pendants'],
    }
    for (const segs of Object.values(LEGACY_CUSTOM_CATEGORY_PATH_MAP)) {
      if (segs.length >= 3) {
        const leaf = segs[segs.length - 1]
        if (!Object.prototype.hasOwnProperty.call(map, leaf)) {
          map[leaf] = segs
        }
      }
    }
    return map
  })()
)

const PERSONALIZED_SUFFIX = '-personalized'
const SAFE_QUERY_KEY_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/
const FIXED_SAFE_ORIGIN = 'https://365d4u.invalid'

export function normalizeCategorySlugToken(raw: string): string {
  return raw.trim().toLowerCase()
}

/**
 * Returns true ONLY when a category handle belongs to the retired legacy taxonomy
 * (`semi-custom`, `fullsemi`, `big-pointer`, `*-personalized`).
 * Active canonical handles such as `others-pendant` return `false`.
 */
export function isLegacyRetiredCategoryHandle(rawHandle: string): boolean {
  const clean = normalizeCategorySlugToken(rawHandle)
  if (!clean) return false
  if (Object.prototype.hasOwnProperty.call(LEGACY_CUSTOM_CATEGORY_PATH_MAP, clean)) {
    return true
  }
  return (
    clean.endsWith(PERSONALIZED_SUFFIX) &&
    clean.length > PERSONALIZED_SUFFIX.length
  )
}

/**
 * Exact lookup in the authoritative 41-entry legacy-to-canonical path table.
 */
export function lookupLegacyCustomCategoryPath(
  rawHandle: string
): readonly string[] | null {
  const clean = normalizeCategorySlugToken(rawHandle)
  if (!clean) return null
  if (Object.prototype.hasOwnProperty.call(LEGACY_CUSTOM_CATEGORY_PATH_MAP, clean)) {
    return LEGACY_CUSTOM_CATEGORY_PATH_MAP[clean]
  }
  return null
}

/**
 * Strips the legacy `-personalized` suffix if present and non-empty.
 */
export function stripLegacyPersonalizedSuffix(rawHandle: string): string | null {
  const clean = normalizeCategorySlugToken(rawHandle)
  if (
    clean.endsWith(PERSONALIZED_SUFFIX) &&
    clean.length > PERSONALIZED_SUFFIX.length
  ) {
    return clean.slice(0, -PERSONALIZED_SUFFIX.length)
  }
  return null
}

/**
 * Maps a single legacy category token (e.g. from `?category=` or nav trees) to its
 * canonical Medusa category handle (`high-custom`, `ring`, `logo`, `big-pointer-ring`, etc.).
 * Preserves active canonical handles such as `others-pendant` verbatim.
 */
export function canonicalizeLegacyCategoryHandle(rawHandle: string): string {
  const clean = normalizeCategorySlugToken(rawHandle)
  if (!clean) return ''
  if (clean === 'full-custom') return 'high-custom'
  const mapped = lookupLegacyCustomCategoryPath(clean)
  if (mapped && mapped.length > 0) {
    return mapped[mapped.length - 1]
  }
  const stripped = stripLegacyPersonalizedSuffix(clean)
  if (stripped) {
    return stripped
  }
  return clean
}

/**
 * Exact lookup of a unique canonical custom leaf handle (e.g. `others-pendant`,
 * `name-pendants`, `logo`, `big-pointer-ring`) to its full path under `high-custom`.
 */
export function lookupCanonicalCustomLeafPath(
  rawHandle: string
): readonly string[] | null {
  const clean = normalizeCategorySlugToken(rawHandle)
  if (!clean) return null
  if (Object.prototype.hasOwnProperty.call(CANONICAL_CUSTOM_LEAF_PATH_MAP, clean)) {
    return CANONICAL_CUSTOM_LEAF_PATH_MAP[clean]
  }
  return null
}

/**
 * Resolves a single legacy or canonical handle to its canonical custom path segments
 * WITHOUT needing a live backend index (used for static links / `toSafeInternalHref`).
 * Returns `null` when the handle is an unknown `-personalized` slug so callers fall back
 * safely to `['high-custom']` instead of fabricating a 404 path.
 */
export function resolveStaticCanonicalCustomSegments(
  rawHandle: string
): readonly string[] | null {
  const clean = normalizeCategorySlugToken(rawHandle)
  if (!clean) return null
  if (clean === 'high-custom' || clean === 'full-custom') {
    return ['high-custom']
  }
  const exactLegacy = lookupLegacyCustomCategoryPath(clean)
  if (exactLegacy) return exactLegacy
  const exactLeaf = lookupCanonicalCustomLeafPath(clean)
  if (exactLeaf) return exactLeaf
  const stripped = stripLegacyPersonalizedSuffix(clean)
  if (stripped) {
    if (CANONICAL_CUSTOM_TOP_CATEGORY_SLUGS.has(stripped)) {
      return ['high-custom', stripped]
    }
    const strippedLeaf = lookupCanonicalCustomLeafPath(stripped)
    if (strippedLeaf) return strippedLeaf
    return null
  }
  if (CANONICAL_CUSTOM_TOP_CATEGORY_SLUGS.has(clean)) {
    return ['high-custom', clean]
  }
  return null
}

/**
 * Returns the first non-empty string value from a Next.js `searchParams` entry
 * (so duplicate `?type=&type=ring-personalized` resolves cleanly to `'ring-personalized'`).
 */
export function firstNonEmptySearchParam(
  raw: string | string[] | undefined | null
): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    return trimmed ? trimmed : undefined
  }
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry === 'string') {
        const trimmed = entry.trim()
        if (trimmed) return trimmed
      }
    }
  }
  return undefined
}

/**
 * Safely appends preserved non-consumed query parameters (such as `utm_*`, `tag`,
 * `sort`, `page`) onto a strict same-origin internal destination path.
 * Never allows protocol-relative or cross-origin redirects.
 */
export function appendPreservedQueryParams(
  destinationPath: string,
  rawSearchParams:
    | Record<string, string | string[] | undefined>
    | URLSearchParams
    | null
    | undefined,
  options: { omitKeys?: ReadonlySet<string> } = {}
): string {
  if (!destinationPath || !destinationPath.startsWith('/') || destinationPath.startsWith('//')) {
    return '/product-category/high-custom'
  }
  let parsedDest: URL
  try {
    parsedDest = new URL(destinationPath, FIXED_SAFE_ORIGIN)
    if (
      parsedDest.origin !== FIXED_SAFE_ORIGIN ||
      !parsedDest.pathname.startsWith('/') ||
      parsedDest.pathname.startsWith('//')
    ) {
      return '/product-category/high-custom'
    }
  } catch {
    return '/product-category/high-custom'
  }

  if (!rawSearchParams) {
    return `${parsedDest.pathname}${parsedDest.search}`
  }

  const omitKeys = options.omitKeys ?? new Set<string>()
  // Snapshot only keys already fixed on the canonical destination (e.g. `tag=woman` on `/shop?tag=woman`)
  // so multi-value incoming params (e.g. `?tag=abc&tag=xyz`) are all preserved via `.append()`.
  const destFixedKeys = new Set(
    Array.from(parsedDest.searchParams.keys()).map((k) => k.toLowerCase())
  )
  const appendSafeEntry = (key: string, rawVal: string) => {
    const cleanKey = key.trim()
    if (!cleanKey || !SAFE_QUERY_KEY_PATTERN.test(cleanKey)) return
    const lowerKey = cleanKey.toLowerCase()
    if (omitKeys.has(lowerKey)) return
    if (destFixedKeys.has(lowerKey)) return
    if (lowerKey === 'fbclid' && !/^[A-Za-z0-9_.-]{1,512}$/.test(rawVal)) return
    const click = ['fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid'].includes(lowerKey)
    if (click && (rawVal.length > 512 || /[\x00-\x1f\x7f]/.test(rawVal))) return
    const cleanVal = click ? rawVal : rawVal.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 240)
    parsedDest.searchParams.append(cleanKey, cleanVal)
  }

  if (rawSearchParams instanceof URLSearchParams) {
    for (const [key, val] of rawSearchParams.entries()) {
      appendSafeEntry(key, val)
    }
  } else {
    for (const [key, rawVal] of Object.entries(rawSearchParams)) {
      if (rawVal === undefined) continue
      if (Array.isArray(rawVal)) {
        for (const item of rawVal) {
          if (typeof item === 'string') appendSafeEntry(key, item)
        }
      } else if (typeof rawVal === 'string') {
        appendSafeEntry(key, rawVal)
      }
    }
  }

  return `${parsedDest.pathname}${parsedDest.search}`
}

export const PDP_CAMPAIGN_HEADER = 'x-d4u-product-campaign'
const campaignKeys = new Set([
  'fbclid', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
  'utm_id', 'ad_id', 'adset_id', 'campaign_id', 'gclid', 'gbraid', 'wbraid', 'ttclid',
])

export function withCampaign(destination: string, search: URLSearchParams | Record<string, string | string[] | undefined>) {
  const params = new URLSearchParams()
  for (const key of campaignKeys) {
    const value = search instanceof URLSearchParams ? search.get(key) : search?.[key]
    const first = Array.isArray(value) ? value[0] : value
    if (first) params.set(key, first)
  }
  return appendPreservedQueryParams(destination, params)
}

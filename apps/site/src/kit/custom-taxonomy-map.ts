/**
 * Self-contained 41-entry legacy-to-canonical custom taxonomy mapping for `apps/site`.
 * Mirrors `apps/web/src/lib/custom-taxonomy-map.ts` so old category aliases 308-redirect
 * cleanly in a single hop.
 */

export const LEGACY_CUSTOM_CATEGORY_PATH_MAP: Readonly<
  Record<string, readonly string[]>
> = Object.freeze({
  'semi-custom': ['high-custom'],
  fullsemi: ['high-custom', 'ring'],

  // Bracelet (9)
  'bracelet-personalized': ['high-custom', 'bracelet'],
  'bangle-bracelet-personalized': ['high-custom', 'bracelet', 'bangle'],
  'cuban-bracelet-personalized': ['high-custom', 'bracelet', 'cuban-bracelet'],
  'dragon-scale-bracelet-personalized': ['high-custom', 'bracelet', 'dragon-scale-bracelet'],
  'infinity-bracelet-personalized': ['high-custom', 'bracelet', 'infinity-bracelet'],
  'letters-bracelet-personalized': ['high-custom', 'bracelet', 'letters'],
  'others-bracelet-personalized': ['high-custom', 'bracelet', 'others-bracelet'],
  'rope-bracelet-personalized': ['high-custom', 'bracelet', 'rope-bracelet'],
  'tennis-bracelet-personalized': ['high-custom', 'bracelet', 'tennis-bracelet'],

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
  'multiple-letters-pendant-personalized': ['high-custom', 'pendant', 'multiple-letters'],
  'others-pendant-personalized': ['high-custom', 'pendant', 'others-pendant'],
  'photo-pendant-personalized': ['high-custom', 'pendant', 'photo'],
  'single-letters-pendant-personalized': ['high-custom', 'pendant', 'single-letters'],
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

const PERSONALIZED_SUFFIX = '-personalized'
const SAFE_QUERY_KEY_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/
const FIXED_SAFE_ORIGIN = 'https://365d4u.invalid'

export function normalizeCategorySlugToken(raw: string): string {
  return raw.trim().toLowerCase()
}

export function isLegacyRetiredCategoryHandle(rawHandle: string): boolean {
  const clean = normalizeCategorySlugToken(rawHandle)
  if (!clean) return false
  if (Object.prototype.hasOwnProperty.call(LEGACY_CUSTOM_CATEGORY_PATH_MAP, clean)) {
    return true
  }
  return clean.endsWith(PERSONALIZED_SUFFIX) && clean.length > PERSONALIZED_SUFFIX.length
}

export function lookupLegacyCustomCategoryPath(rawHandle: string): readonly string[] | null {
  const clean = normalizeCategorySlugToken(rawHandle)
  if (!clean) return null
  if (Object.prototype.hasOwnProperty.call(LEGACY_CUSTOM_CATEGORY_PATH_MAP, clean)) {
    return LEGACY_CUSTOM_CATEGORY_PATH_MAP[clean]
  }
  return null
}

export function stripLegacyPersonalizedSuffix(rawHandle: string): string | null {
  const clean = normalizeCategorySlugToken(rawHandle)
  if (clean.endsWith(PERSONALIZED_SUFFIX) && clean.length > PERSONALIZED_SUFFIX.length) {
    return clean.slice(0, -PERSONALIZED_SUFFIX.length)
  }
  return null
}

export function canonicalizeLegacyCategoryHandle(rawHandle: string): string {
  const clean = normalizeCategorySlugToken(rawHandle)
  if (!clean) return ''
  if (clean === 'full-custom') return 'high-custom'
  const mapped = lookupLegacyCustomCategoryPath(clean)
  if (mapped && mapped.length > 0) {
    return mapped[mapped.length - 1]!
  }
  const stripped = stripLegacyPersonalizedSuffix(clean)
  if (stripped) return stripped
  return clean
}

export function appendPreservedQueryParams(
  destinationPath: string,
  rawSearchParams: URLSearchParams | null | undefined,
  options: { omitKeys?: ReadonlySet<string> } = {},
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
  const destFixedKeys = new Set(
    Array.from(parsedDest.searchParams.keys()).map((k) => k.toLowerCase()),
  )

  for (const [key, rawVal] of rawSearchParams.entries()) {
    const cleanKey = key.trim()
    if (!cleanKey || !SAFE_QUERY_KEY_PATTERN.test(cleanKey)) continue
    const lowerKey = cleanKey.toLowerCase()
    if (omitKeys.has(lowerKey) || destFixedKeys.has(lowerKey)) continue
    if (lowerKey === 'fbclid' && !/^[A-Za-z0-9_.-]{1,512}$/.test(rawVal)) continue
    const click = ['fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid'].includes(lowerKey)
    if (click && (rawVal.length > 512 || /[\x00-\x1f\x7f]/.test(rawVal))) continue
    const cleanVal = click ? rawVal : rawVal.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 240)
    parsedDest.searchParams.append(cleanKey, cleanVal)
  }

  return `${parsedDest.pathname}${parsedDest.search}`
}

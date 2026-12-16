import {
  appendPreservedQueryParams,
  canonicalizeLegacyCategoryHandle,
  firstNonEmptySearchParam,
  isLegacyRetiredCategoryHandle,
  lookupLegacyCustomCategoryPath,
  resolveStaticCanonicalCustomSegments,
} from './custom-taxonomy-map.ts'
import { ALLOWED_MEDIA_HOSTS, SITE_UI_ASSETS } from './site-assets.ts'

export { ALLOWED_MEDIA_HOSTS }
export const PLACEHOLDER_JEWELRY_IMAGE = SITE_UI_ASSETS.jewelryPlaceholder

const VIDEO_EXT_PATTERN = /\.(mp4|mov|webm|m4v)$/i
const SAFE_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,120}$/i

const ALLOWED_INTERNAL_ORIGINS: ReadonlySet<string> = new Set([
  '365d4u.com',
  'www.365d4u.com',
])

const FIXED_INTERNAL_ORIGIN = 'https://365d4u.invalid'

function isStrictSingleSlashPath(pathname: string): boolean {
  return /^\/(?!\/)/.test(pathname)
}

function finalizeSafeInternalHref(candidate: string, fallback: string): string {
  if (!candidate || /[\x00-\x1f\x7f\\]/.test(candidate)) return fallback
  if (candidate.startsWith('#')) {
    return /^#[A-Za-z0-9_-]{1,80}$/.test(candidate) ? candidate : fallback
  }
  if (!isStrictSingleSlashPath(candidate)) return fallback
  try {
    const reparsed = new URL(candidate, FIXED_INTERNAL_ORIGIN)
    if (reparsed.origin !== FIXED_INTERNAL_ORIGIN) return fallback
    if (!isStrictSingleSlashPath(reparsed.pathname)) return fallback
    return candidate
  } catch {
    return fallback
  }
}

/**
 * Strictly validates an external media URL against the 365D4U CDN host allowlist.
 * - Requires `https:` scheme only (no `http:`, `javascript:`, `data:`, `//`).
 * - Rejects embedded credentials (`user:pass@`), explicit non-default ports,
 *   whitespace/control characters/backslashes, and any host outside ALLOWED_MEDIA_HOSTS.
 * - Rejects query parameters by default unless `allowQuery: true`.
 */
export function toSafeMediaUrl(
  raw: unknown,
  options: { allowQuery?: boolean } = {}
): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (
    !trimmed ||
    trimmed.startsWith('//') ||
    !/^https:\/\/[^/\\\s]/i.test(trimmed) ||
    /[\s\\\x00-\x1f\x7f]/.test(trimmed)
  ) {
    return null
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }

  if (parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (parsed.port !== '') return null

  const hostname = parsed.hostname.toLowerCase()
  if (!ALLOWED_MEDIA_HOSTS.has(hostname)) return null

  if (!options.allowQuery && parsed.search !== '') return null
  if (!parsed.pathname || parsed.pathname === '/') return null

  parsed.hash = ''
  return parsed.href
}

/**
 * Validates an external image URL against the strict CDN host allowlist and
 * rejects known video file extensions.
 */
export function toSafeImageUrl(
  raw: unknown,
  options: { allowQuery?: boolean } = {}
): string | null {
  const safe = toSafeMediaUrl(raw, options)
  if (!safe) return null
  try {
    const pathname = new URL(safe).pathname
    if (VIDEO_EXT_PATTERN.test(pathname)) return null
    return safe
  } catch {
    return null
  }
}

/**
 * Validates an external video URL against the strict CDN host allowlist.
 */
export function toSafeVideoUrl(
  raw: unknown,
  options: { allowQuery?: boolean } = {}
): string | null {
  const safe = toSafeMediaUrl(raw, options)
  if (!safe) return null
  try {
    const pathname = new URL(safe).pathname
    if (!VIDEO_EXT_PATTERN.test(pathname)) return null
    return safe
  } catch {
    return null
  }
}

/**
 * Decodes common HTML entities present in migrated catalog titles and category names.
 */
export function decodeHtmlEntities(raw: string): string {
  if (!raw || !raw.includes('&')) return raw
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#8217;/g, '’')
    .replace(/&#8216;/g, '‘')
    .replace(/&#8211;/g, '–')
    .replace(/&#8212;/g, '—')
    .replace(/&#8220;/g, '“')
    .replace(/&#8221;/g, '”')
    .replace(/\s+/g, ' ')
    .trim()
}

function stripTrailingSlash(pathname: string): string {
  if (pathname === '/') return '/'
  return pathname.replace(/\/+$/, '') || '/'
}

/**
 * Normalizes legacy storefront and CMS links to safe internal Next.js routes.
 * Rejects `javascript:`, `data:`, protocol-relative `//`, and arbitrary external domains.
 */
export function toSafeInternalHref(raw: unknown, fallback = '/shop'): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  if (!trimmed || /[\x00-\x1f\x7f\\]/.test(trimmed)) return fallback
  if (trimmed.startsWith('//')) return fallback

  if (trimmed.startsWith('#')) {
    return /^#[A-Za-z0-9_-]{1,80}$/.test(trimmed) ? trimmed : fallback
  }

  let parsed: URL
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      parsed = new URL(trimmed)
      if (!ALLOWED_INTERNAL_ORIGINS.has(parsed.hostname.toLowerCase())) {
        return fallback
      }
      if (parsed.username || parsed.password) return fallback
    } else if (trimmed.startsWith('/')) {
      parsed = new URL(trimmed, FIXED_INTERNAL_ORIGIN)
      if (parsed.origin !== FIXED_INTERNAL_ORIGIN) {
        return fallback
      }
    } else {
      return fallback
    }
  } catch {
    return fallback
  }

  if (!isStrictSingleSlashPath(parsed.pathname)) {
    return fallback
  }

  const normalizedPath = stripTrailingSlash(parsed.pathname)
  if (!isStrictSingleSlashPath(normalizedPath)) {
    return fallback
  }

  const sanitizeCategoryQueryToken = (rawCategory: string): string | null => {
    const clean = rawCategory.trim()
    if (!clean || !SAFE_SLUG_PATTERN.test(clean)) return null
    if (!isLegacyRetiredCategoryHandle(clean)) return clean
    const mapped = lookupLegacyCustomCategoryPath(clean)
    if (mapped && mapped.length > 0) {
      return mapped[mapped.length - 1]
    }
    const staticSegs = resolveStaticCanonicalCustomSegments(clean)
    if (staticSegs && staticSegs.length > 0) {
      return staticSegs[staticSegs.length - 1]
    }
    return 'high-custom'
  }

  // Map legacy /list/ catalog filters to /shop (canonicalizing retired category query values)
  if (normalizedPath === '/list') {
    const tags = parsed.searchParams.get('tags')?.trim()
    const collections = parsed.searchParams.get('collections')?.trim()
    const category = parsed.searchParams.get('category')?.trim()
    const nextParams = new URLSearchParams()
    if (tags && SAFE_SLUG_PATTERN.test(tags)) nextParams.set('tag', tags)
    if (collections && SAFE_SLUG_PATTERN.test(collections)) {
      nextParams.set('collection', collections)
    }
    if (category) {
      const safeCategory = sanitizeCategoryQueryToken(category)
      if (safeCategory) nextParams.set('category', safeCategory)
    }
    const qs = nextParams.toString()
    return qs ? `/shop?${qs}` : '/shop'
  }

  // Canonicalize retired category filter values on /shop?category=...
  if (normalizedPath === '/shop' && parsed.searchParams.has('category')) {
    const rawCat = parsed.searchParams.get('category')?.trim() ?? ''
    if (rawCat && isLegacyRetiredCategoryHandle(rawCat)) {
      const safeCategory = sanitizeCategoryQueryToken(rawCat) ?? 'high-custom'
      parsed.searchParams.set('category', safeCategory)
    }
  }

  const resolveShortcutDestination = (
    searchParams: URLSearchParams
  ): string => {
    const rawType = firstNonEmptySearchParam(searchParams.getAll('type'))
    const rawSubtype = firstNonEmptySearchParam(searchParams.getAll('subtype'))
    const safeType = rawType && SAFE_SLUG_PATTERN.test(rawType) ? rawType : null
    const safeSubtype =
      rawSubtype && SAFE_SLUG_PATTERN.test(rawSubtype) ? rawSubtype : null

    const primary = safeType ?? safeSubtype
    const secondary = safeType ? safeSubtype : null

    let segments: string[] = ['high-custom']
    if (secondary) {
      const exactSub = lookupLegacyCustomCategoryPath(secondary)
      if (exactSub) {
        segments = [...exactSub]
      } else if (primary) {
        const primarySegs = resolveStaticCanonicalCustomSegments(primary)
        const cleanSecondary = canonicalizeLegacyCategoryHandle(secondary)
        if (
          primarySegs &&
          primarySegs.length > 1 &&
          cleanSecondary &&
          !isLegacyRetiredCategoryHandle(secondary)
        ) {
          segments = [...primarySegs, cleanSecondary]
        } else if (primarySegs) {
          segments = [...primarySegs]
        }
      }
    } else if (primary) {
      const primarySegs = resolveStaticCanonicalCustomSegments(primary)
      if (primarySegs) {
        segments = [...primarySegs]
      }
    }

    const baseDest = `/product-category/${segments.map(encodeURIComponent).join('/')}`
    return appendPreservedQueryParams(baseDest, searchParams, {
      omitKeys: new Set(['type', 'subtype']),
    })
  }

  // Map legacy /full-custom/?type=... to category or custom atelier section
  if (normalizedPath === '/full-custom') {
    const hasShortcutParam =
      parsed.searchParams.has('type') || parsed.searchParams.has('subtype')
    if (hasShortcutParam) {
      return finalizeSafeInternalHref(
        resolveShortcutDestination(parsed.searchParams),
        '/product-category/high-custom'
      )
    }
    return '/#custom-atelier'
  }

  // Smoothly canonicalize retired /semi-custom(?type=...&subtype=...) links
  if (normalizedPath === '/semi-custom') {
    return finalizeSafeInternalHref(
      resolveShortcutDestination(parsed.searchParams),
      '/product-category/high-custom'
    )
  }

  const legacyCatMatch = /^\/product-category\/(.+)$/i.exec(normalizedPath)
  if (legacyCatMatch) {
    const rawSegs = legacyCatMatch[1].split('/').filter(Boolean)
    const hasLegacy = rawSegs.some(isLegacyRetiredCategoryHandle)
    if (hasLegacy && rawSegs.every((seg) => SAFE_SLUG_PATTERN.test(seg))) {
      let targetSegments: readonly string[] | null = null
      for (let i = rawSegs.length - 1; i >= 0; i -= 1) {
        const exact = lookupLegacyCustomCategoryPath(rawSegs[i])
        if (exact && (exact.length > 1 || targetSegments === null)) {
          targetSegments = exact
          if (exact.length > 1) break
        }
      }
      if (!targetSegments) {
        const leaf = rawSegs[rawSegs.length - 1]
        targetSegments =
          resolveStaticCanonicalCustomSegments(leaf) ?? ['high-custom']
      }
      const baseDest = `/product-category/${targetSegments.map(encodeURIComponent).join('/')}`
      const withQuery = appendPreservedQueryParams(baseDest, parsed.searchParams)
      const hash =
        parsed.hash && /^#[A-Za-z0-9_-]{1,80}$/.test(parsed.hash)
          ? parsed.hash
          : ''
      return finalizeSafeInternalHref(
        `${withQuery}${hash}`,
        '/product-category/high-custom'
      )
    }
  }

  if (normalizedPath === '/flash-sale') {
    return '/shop?sale=flash'
  }

  if (normalizedPath === '/live-sale') {
    return '/shop?sale=live'
  }

  const tagMatch = /^\/product-tag\/([^/]+)$/i.exec(normalizedPath)
  if (tagMatch && SAFE_SLUG_PATTERN.test(tagMatch[1])) {
    return `/shop?tag=${encodeURIComponent(tagMatch[1])}`
  }

  const brandMatch = /^\/brand\/([^/]+)$/i.exec(normalizedPath)
  if (brandMatch && SAFE_SLUG_PATTERN.test(brandMatch[1])) {
    return `/shop?collection=${encodeURIComponent(brandMatch[1])}`
  }

  const qs = parsed.searchParams.toString()
  const hash =
    parsed.hash && /^#[A-Za-z0-9_-]{1,80}$/.test(parsed.hash) ? parsed.hash : ''
  return finalizeSafeInternalHref(
    `${normalizedPath}${qs ? `?${qs}` : ''}${hash}`,
    fallback
  )
}

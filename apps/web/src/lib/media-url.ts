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

  // Map legacy /list/ catalog filters to /shop
  if (normalizedPath === '/list') {
    const tags = parsed.searchParams.get('tags')?.trim()
    const collections = parsed.searchParams.get('collections')?.trim()
    const category = parsed.searchParams.get('category')?.trim()
    const nextParams = new URLSearchParams()
    if (tags && SAFE_SLUG_PATTERN.test(tags)) nextParams.set('tag', tags)
    if (collections && SAFE_SLUG_PATTERN.test(collections)) {
      nextParams.set('collection', collections)
    }
    if (category && SAFE_SLUG_PATTERN.test(category)) {
      nextParams.set('category', category)
    }
    const qs = nextParams.toString()
    return qs ? `/shop?${qs}` : '/shop'
  }

  const canonicalizeLegacySlug = (raw: string): string => {
    const clean = raw.trim().toLowerCase()
    if (clean === 'semi-custom' || clean === 'full-custom') return 'high-custom'
    if (clean === 'fullsemi') return 'ring'
    if (clean === 'others-pendant') return 'pendant'
    if (clean.endsWith('-personalized') && clean.length > '-personalized'.length) {
      return clean.slice(0, -'-personalized'.length)
    }
    return clean
  }

  // Map legacy /full-custom/?type=... to category or custom atelier section
  if (normalizedPath === '/full-custom') {
    const typeParam = parsed.searchParams.get('type')?.trim()
    if (typeParam && SAFE_SLUG_PATTERN.test(typeParam)) {
      const canonical = canonicalizeLegacySlug(typeParam)
      if (canonical && canonical !== 'high-custom') {
        return `/product-category/high-custom/${encodeURIComponent(canonical)}`
      }
      return '/product-category/high-custom'
    }
    return '/#custom-atelier'
  }

  // Smoothly canonicalize retired /semi-custom(?type=...) links (e.g. announcement bars)
  if (normalizedPath === '/semi-custom') {
    const typeParam = parsed.searchParams.get('type')?.trim()
    if (typeParam && SAFE_SLUG_PATTERN.test(typeParam)) {
      const canonical = canonicalizeLegacySlug(typeParam)
      if (canonical && canonical !== 'high-custom') {
        return `/product-category/high-custom/${encodeURIComponent(canonical)}`
      }
    }
    return '/product-category/high-custom'
  }

  const legacyCatMatch = /^\/product-category\/(.+)$/i.exec(normalizedPath)
  if (legacyCatMatch) {
    const rawSegs = legacyCatMatch[1].split('/').filter(Boolean)
    const hasLegacy = rawSegs.some((seg) => {
      const s = seg.toLowerCase()
      return (
        s === 'semi-custom' ||
        s === 'fullsemi' ||
        s === 'others-pendant' ||
        (s.endsWith('-personalized') && s.length > '-personalized'.length)
      )
    })
    if (hasLegacy && rawSegs.every((seg) => SAFE_SLUG_PATTERN.test(seg))) {
      const mappedSegs: string[] = []
      for (const seg of rawSegs) {
        const canonical = canonicalizeLegacySlug(seg)
        if (!canonical) continue
        if (canonical === 'high-custom' && mappedSegs.length > 0) continue
        if (mappedSegs[mappedSegs.length - 1] === canonical) continue
        mappedSegs.push(canonical)
      }
      const withRoot =
        mappedSegs[0] === 'high-custom'
          ? mappedSegs
          : ['high-custom', ...mappedSegs]
      return `/product-category/${withRoot.map(encodeURIComponent).join('/')}`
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

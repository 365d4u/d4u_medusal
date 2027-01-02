export const ALLOWED_MEDIA_HOSTS: ReadonlySet<string> = new Set([
  'img.3654u.top',
  'img.365d4u.com',
])

const configuredOrigin = (
  typeof import.meta !== 'undefined' && import.meta.env?.PUBLIC_R2_PUBLIC_URL
    ? String(import.meta.env.PUBLIC_R2_PUBLIC_URL)
    : ''
)
  .trim()
  .replace(/\/+$/, '')

const origin =
  configuredOrigin &&
  [...ALLOWED_MEDIA_HOSTS].some((host) => configuredOrigin === `https://${host}`)
    ? configuredOrigin
    : 'https://img.3654u.top'

const brand = `${origin}/c365/brand`
const ui = `${origin}/c365/site-assets`

export const SITE_BRAND_ASSETS = {
  logoDark: `${brand}/logo-365d4u-dark.png`,
  logoLight: `${brand}/logo-365d4u-light.png`,
  favicon: `${brand}/favicon.ico`,
  appleTouchIcon: `${brand}/apple-touch-icon.png`,
} as const

export const SITE_UI_ASSETS = {
  jewelryPlaceholder: `${ui}/placeholders/placeholder-365d4u-obsidian-v2.webp`,
  settings: {
    '01': `${ui}/settings/setting-01.png`,
    '02': `${ui}/settings/setting-02.png`,
    '03': `${ui}/settings/setting-03.png`,
    '04': `${ui}/settings/setting-04.png`,
    '05': `${ui}/settings/setting-05.png`,
    '06': `${ui}/settings/setting-06.png`,
    '07': `${ui}/settings/setting-07.png`,
    '08': `${ui}/settings/setting-08.png`,
  },
  live: {
    iconWhite: `${ui}/live/live-icon-white.png`,
    posterDesktop: `${ui}/live/live-poster-desktop.png`,
    posterMobile: `${ui}/live/live-poster-mobile.png`,
  },
} as const

export const PLACEHOLDER_JEWELRY_IMAGE = SITE_UI_ASSETS.jewelryPlaceholder

const VIDEO_EXT_PATTERN = /\.(mp4|mov|webm|m4v)$/i
const ALLOWED_INTERNAL_ORIGINS: ReadonlySet<string> = new Set([
  '365d4u.com',
  'www.365d4u.com',
])
const FIXED_INTERNAL_ORIGIN = 'https://365d4u.invalid'

export function toSafeMediaUrl(
  raw: unknown,
  options: { allowQuery?: boolean; allowLocalSite?: boolean } = {},
): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || /[\s\\\x00-\x1f\x7f]/.test(trimmed)) return null

  if (options.allowLocalSite && trimmed.startsWith('/_site/') && !trimmed.includes('..')) {
    return /^\/_site\/[a-z0-9._/-]+$/i.test(trimmed) ? trimmed : null
  }

  if (trimmed.startsWith('//') || !/^https:\/\/[^/\\\s]/i.test(trimmed)) {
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
  if (!ALLOWED_MEDIA_HOSTS.has(parsed.hostname.toLowerCase())) return null
  if (!options.allowQuery && parsed.search !== '') return null
  if (!parsed.pathname || parsed.pathname === '/') return null

  parsed.hash = ''
  return parsed.href
}

export function toSafeImageUrl(
  raw: unknown,
  options: { allowQuery?: boolean; allowLocalSite?: boolean } = {},
): string | null {
  const safe = toSafeMediaUrl(raw, { allowLocalSite: true, ...options })
  if (!safe) return null
  if (safe.startsWith('/_site/')) {
    return VIDEO_EXT_PATTERN.test(safe) ? null : safe
  }
  try {
    const pathname = new URL(safe).pathname
    if (VIDEO_EXT_PATTERN.test(pathname)) return null
    return safe
  } catch {
    return null
  }
}

export function toSafeVideoUrl(
  raw: unknown,
  options: { allowQuery?: boolean } = {},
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

export function toSafeCoverVideoUrl(raw: unknown): string | null {
  const safe = toSafeVideoUrl(raw)
  if (!safe) return null
  try {
    const parsed = new URL(safe)
    if (parsed.pathname.includes('..') || !/\.mp4$/i.test(parsed.pathname)) {
      return null
    }
    return parsed.href
  } catch {
    return null
  }
}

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
      if (parsed.origin !== FIXED_INTERNAL_ORIGIN) return fallback
    } else {
      return fallback
    }
  } catch {
    return fallback
  }

  if (!/^\/(?!\/)/.test(parsed.pathname)) return fallback
  const normalizedPath =
    parsed.pathname === '/' ? '/' : parsed.pathname.replace(/\/+$/, '') || '/'

  if (normalizedPath === '/flash-sale') return '/shop?sale=flash'
  if (normalizedPath === '/live-sale') return '/shop?sale=live'

  const qs = parsed.searchParams.toString()
  const hash =
    parsed.hash && /^#[A-Za-z0-9_-]{1,80}$/.test(parsed.hash) ? parsed.hash : ''
  return `${normalizedPath}${qs ? `?${qs}` : ''}${hash}`
}

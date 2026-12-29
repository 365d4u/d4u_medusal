import { ALLOWED_MEDIA_HOSTS } from './site-assets.ts'

export const PREVIEW_ORDERS_ROOT = '/account/preview-orders'
export const LANDING_PREVIEW_ROOT = '/preview/landing'
export const CATEGORY_PREVIEW_ROOT = '/preview/category'
export const PRODUCTION_PREVIEW_PARENT_ORIGIN = 'https://madmin.365d4u.com'
export const PREVIEW_STUDIO_MEDIA_HOST = 'img.365d4u.cn'
export const PREVIEW_ALLOWED_MEDIA_HOSTS: ReadonlySet<string> = new Set([
  ...ALLOWED_MEDIA_HOSTS,
  PREVIEW_STUDIO_MEDIA_HOST,
])
export const PREVIEW_TRUSTED_MEDIA_ORIGINS: readonly string[] = Object.freeze(
  [...PREVIEW_ALLOWED_MEDIA_HOSTS].map((host) => `https://${host}`)
)

export const PREVIEW_HANDSHAKE_MESSAGE_TYPES = {
  READY: 'd4u.storefront_preview.ready',
  CODE: 'd4u.storefront_preview.code',
  ACK: 'd4u.storefront_preview.ack',
  EXPIRED: 'd4u.storefront_preview.expired',
  ROUTE: 'd4u.storefront_preview.route',
  NAVIGATE: 'd4u.storefront_preview.navigate',
} as const

export type PreviewSyncedRouteKind =
  | 'products'
  | 'studio-detail'
  | 'orders'
  | 'custom-orders'
  | 'custom-detail'
  | 'messages'
  | 'chat-history'

export type PreviewNavigateTarget = 'products' | 'orders' | 'messages' | 'chat-history'

export const PREVIEW_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
export const PREVIEW_RESOURCE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
export const PREVIEW_CHAT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,4096}$/
const PREVIEW_HANDSHAKE_NONCE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/

export function buildPreviewChatMediaUrl(
  viewId: string,
  key: string
): string | null {
  if (!PREVIEW_TOKEN_PATTERN.test(viewId) || !PREVIEW_CHAT_TOKEN_PATTERN.test(key)) {
    return null
  }
  return `${PREVIEW_ORDERS_ROOT}/${encodeURIComponent(viewId)}/api/chat-history/media?key=${encodeURIComponent(key)}`
}

/**
 * Strictly validates a media URL exclusively for read-only storefront preview
 * responses and preview components. Allows ONLY strict HTTPS hosts in
 * `PREVIEW_ALLOWED_MEDIA_HOSTS` (storefront CDN + Flow studio host
 * `img.365d4u.cn`) with zero query strings, credentials, non-default ports,
 * control characters, or protocol-relative paths.
 */
export function toSafePreviewMediaUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  if (
    raw.length > 2048 ||
    !/^https:\/\/[a-z0-9.-]+\//i.test(raw) ||
    /[\s\\?#\x00-\x1f\x7f-\x9f]/.test(raw)
  ) {
    return null
  }

  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return null
  }

  if (parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (parsed.port !== '') return null
  if (!PREVIEW_ALLOWED_MEDIA_HOSTS.has(parsed.hostname.toLowerCase())) return null
  if (parsed.search !== '') return null
  if (!parsed.pathname || parsed.pathname === '/') return null

  return parsed.href.length <= 2048 ? parsed.href : null
}

export function isValidPreviewHandshakeNonce(value: unknown): value is string {
  return typeof value === 'string' && PREVIEW_HANDSHAKE_NONCE_PATTERN.test(value)
}

export function parsePreviewNavigateMessage(
  event: Pick<MessageEvent, 'origin' | 'source' | 'data'>,
  options: {
    allowedOrigins: ReadonlySet<string>
    expectedParentOrigin: string | null
    expectedSource: MessageEventSource | null
    expectedNonce: string | null
    expectedViewId: string
  }
): { target: PreviewNavigateTarget } | null {
  if (!options.expectedSource || event.source !== options.expectedSource) {
    return null
  }
  if (!options.allowedOrigins.has(event.origin)) return null
  if (
    options.expectedParentOrigin &&
    event.origin !== options.expectedParentOrigin
  ) {
    return null
  }
  if (!options.expectedNonce || !isValidPreviewHandshakeNonce(options.expectedNonce)) {
    return null
  }
  if (!PREVIEW_TOKEN_PATTERN.test(options.expectedViewId)) return null

  const data = event.data as Record<string, unknown> | null | undefined
  if (!data || typeof data !== 'object') return null
  if (data.type !== PREVIEW_HANDSHAKE_MESSAGE_TYPES.NAVIGATE) return null
  if (data.nonce !== options.expectedNonce) return null
  if (data.viewId !== options.expectedViewId) return null
  if (
    data.target !== 'products' &&
    data.target !== 'orders' &&
    data.target !== 'messages' &&
    data.target !== 'chat-history'
  ) {
    return null
  }

  return { target: data.target }
}

const DEV_DEFAULT_PARENT_ORIGINS = [
  'http://localhost:3002',
  'http://127.0.0.1:3002',
] as const

export function normalizePreviewPathname(
  pathname: string | null | undefined
): string {
  if (typeof pathname !== 'string') return ''
  const trimmed = pathname.trim().toLowerCase()
  if (!trimmed) return ''
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? ''
  if (!withoutQuery) return ''
  const withLeading = (
    withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`
  ).replace(/\/{2,}/g, '/')
  if (withLeading === '/') return '/'
  return withLeading.replace(/\/+$/, '') || '/'
}

export function isLandingPreviewPath(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizePreviewPathname(pathname)
  return (
    normalized === LANDING_PREVIEW_ROOT ||
    normalized.startsWith(`${LANDING_PREVIEW_ROOT}/`)
  )
}

export function isLandingPreviewApiPath(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizePreviewPathname(pathname)
  return (
    normalized === `${LANDING_PREVIEW_ROOT}/api` ||
    normalized.startsWith(`${LANDING_PREVIEW_ROOT}/api/`)
  )
}

export function isCategoryPreviewPath(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizePreviewPathname(pathname)
  return (
    normalized === CATEGORY_PREVIEW_ROOT ||
    normalized.startsWith(`${CATEGORY_PREVIEW_ROOT}/`)
  )
}

export function isCategoryPreviewApiPath(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizePreviewPathname(pathname)
  return (
    normalized === `${CATEGORY_PREVIEW_ROOT}/api` ||
    normalized.startsWith(`${CATEGORY_PREVIEW_ROOT}/api/`)
  )
}

export function isStorefrontPreviewPath(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizePreviewPathname(pathname)
  return (
    normalized === PREVIEW_ORDERS_ROOT ||
    normalized.startsWith(`${PREVIEW_ORDERS_ROOT}/`) ||
    isLandingPreviewPath(normalized) ||
    isCategoryPreviewPath(normalized)
  )
}

/**
 * Returns `true` only on authenticated preview view pages (`/account/preview-orders/<43-char-view-id>`
 * and its sub-routes), excluding the blank `/account/preview-orders` handshake shell.
 */
export function isStorefrontPreviewViewPath(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizePreviewPathname(pathname)
  if (!normalized.startsWith(`${PREVIEW_ORDERS_ROOT}/`)) return false
  const rest = normalized.slice(PREVIEW_ORDERS_ROOT.length + 1)
  const firstSegment = rest.split('/', 1)[0] ?? ''
  return /^[a-z0-9_-]{43}$/.test(firstSegment)
}

export function isStorefrontPreviewApiPath(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizePreviewPathname(pathname)
  return (
    normalized === `${PREVIEW_ORDERS_ROOT}/exchange` ||
    /^\/account\/preview-orders\/[a-z0-9_-]{43}\/api(?:\/|$)/.test(normalized)
  )
}

function parseOrigin(
  raw: string,
  options: { loopbackOnly?: boolean } = {}
): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null
    }
    if (options.loopbackOnly) {
      const host = parsed.hostname.toLowerCase()
      const isLoopback =
        host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
      if (!isLoopback || parsed.protocol !== 'http:') {
        return null
      }
    }
    return parsed.origin
  } catch {
    return null
  }
}

/**
 * Resolves allowed parent origins for Storefront Read-Only Preview (`frame-ancestors`
 * and `postMessage` origin lock).
 *
 * - Production (`NODE_ENV === 'production'`): STRICTLY `https://madmin.365d4u.com`.
 *   Local loopback origins are ONLY permitted when BOTH `ALLOW_LOCAL_HTTP_AUTH_COOKIES=1`
 *   AND `allowLoopbackOverride` (verified local loopback HTTP request) are true.
 * - Non-production (`NODE_ENV !== 'production'`): allows `https://madmin.365d4u.com` plus
 *   configured `STOREFRONT_PREVIEW_ALLOWED_PARENT_ORIGINS` (or default localhost:3002).
 */
export function resolveAllowedPreviewParentOrigins(
  options: {
    env?: Record<string, string | undefined>
    allowLoopbackOverride?: boolean
  } = {}
): string[] {
  const env = options.env ?? process.env
  const isProd = env.NODE_ENV === 'production'
  const rawConfigured = (env.STOREFRONT_PREVIEW_ALLOWED_PARENT_ORIGINS || '').trim()
  const origins = new Set<string>([PRODUCTION_PREVIEW_PARENT_ORIGIN])

  if (!isProd) {
    if (rawConfigured) {
      for (const token of rawConfigured.split(/[\s,]+/)) {
        const parsed = parseOrigin(token)
        if (parsed) origins.add(parsed)
      }
    } else {
      for (const devOrigin of DEV_DEFAULT_PARENT_ORIGINS) {
        origins.add(devOrigin)
      }
    }
    return [...origins]
  }

  if (
    options.allowLoopbackOverride === true &&
    env.ALLOW_LOCAL_HTTP_AUTH_COOKIES === '1' &&
    rawConfigured
  ) {
    for (const token of rawConfigured.split(/[\s,]+/)) {
      const parsed = parseOrigin(token, { loopbackOnly: true })
      if (parsed) origins.add(parsed)
    }
  }

  return [...origins]
}

export function buildStorefrontPreviewCsp(
  allowedParentOrigins: readonly string[]
): string {
  const validOrigins = allowedParentOrigins.filter(
    (origin) => parseOrigin(origin) !== null
  )
  const ancestors =
    validOrigins.length > 0
      ? validOrigins.join(' ')
      : PRODUCTION_PREVIEW_PARENT_ORIGIN
  const mediaOrigins = PREVIEW_TRUSTED_MEDIA_ORIGINS.join(' ')
  return `frame-ancestors ${ancestors}; form-action 'none'; base-uri 'none'; img-src 'self' data: ${mediaOrigins}; media-src 'self' ${mediaOrigins}`
}

export function buildLandingPreviewCsp(): string {
  const mediaOrigins = [...ALLOWED_MEDIA_HOSTS]
    .map((host) => `https://${host}`)
    .join(' ')
  return `frame-ancestors 'none'; form-action 'none'; base-uri 'none'; img-src 'self' data: ${mediaOrigins}; media-src 'self' ${mediaOrigins}`
}

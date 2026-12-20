/**
 * Strict Cloudflare R2 presigned PUT URL & published CDN URL validators for `apps/admin`.
 *
 * - Presigned PUT URLs: HTTPS-only Cloudflare R2 account endpoint (or explicitly pinned origin),
 *   exact bucket + environment staging directory (`pending-media/` vs `pending-video/`),
 *   and strict filename patterns (`admin-product-<uuid>.(webp|jpg|png|gif)` for images,
 *   `video-*.mp4` for videos). In production (`NODE_ENV === 'production'`), BOTH origin and
 *   staging path prefix pins are mandatory (fail closed when missing).
 * - Published CDN URLs: HTTPS-only allowlisted public CDN origin (`img.3654u.top`,
 *   `img.365d4u.com`, or configured `R2_PUBLIC_URL`/`NEXT_PUBLIC_R2_PUBLIC_URL`),
 *   environment prefix derived from `R2_UPLOAD_PATH_PREFIX` (preventing `c365` <-> `test_c365`
 *   cross-env mismatch), exact URL-path === `key` match, and extension matching `content_type`.
 */

export type AdminR2UploadKind = 'image' | 'video'

const R2_ACCOUNT_HOST_RE = /^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/i
const PINNED_STAGING_PREFIX_RE =
  /^\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\/((?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)+)pending-(?:media|video)\/$/
const ADMIN_IMAGE_FILENAME_RE =
  /^admin-product-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(?:webp|jpg|png|gif)$/
const ADMIN_VIDEO_FILENAME_RE = /^video-[A-Za-z0-9._-]+\.mp4$/

const DEFAULT_ADMIN_IMAGE_PATH_RE =
  /^\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\/(?:c365|test_c365)\/medusa\/pending-media\/admin-product-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(?:webp|jpg|png|gif)$/
const DEFAULT_ADMIN_VIDEO_PATH_RE =
  /^\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\/(?:c365|test_c365)\/medusa\/pending-video\/video-[A-Za-z0-9._-]+\.mp4$/

const ALLOWED_PUBLISHED_CDN_HOSTS: ReadonlySet<string> = new Set([
  'img.3654u.top',
  'img.365d4u.com',
])
const PUBLISHED_IMAGE_PATH_RE =
  /^\/(?:c365|test_c365)\/medusa\/(?!pending-(?:media|video)\/)[A-Za-z0-9._-]+\.(?:webp|jpg|png|gif)$/
const PUBLISHED_VIDEO_PATH_RE =
  /^\/(?:c365|test_c365)\/medusa\/(?!pending-(?:media|video)\/)[A-Za-z0-9._-]+\.mp4$/
const SAFE_PUBLISHED_LEAF_IMAGE_RE = /^[A-Za-z0-9._-]+\.(?:webp|jpg|png|gif)$/
const SAFE_PUBLISHED_LEAF_VIDEO_RE = /^[A-Za-z0-9._-]+\.mp4$/

const MIME_TO_EXPECTED_EXT: Record<string, string> = {
  'image/webp': '.webp',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
}

export interface AdminR2UrlValidationConfig {
  kind: AdminR2UploadKind
  production?: boolean
  origin?: string
  prefix?: string
  bucket?: string
  /** When true (or when `production: true`), both `origin` and `prefix` must be configured. */
  requirePin?: boolean
}

export interface PublishedCdnUrlValidationConfig {
  publicOrigin?: string
  stagingPrefix?: string
  expectedKey?: string
  expectedContentType?: string
}

function isLoopbackOrLocalHost(hostname: string): boolean {
  const hostLower = hostname.toLowerCase()
  return (
    hostLower === 'localhost' ||
    hostLower.endsWith('.localhost') ||
    hostLower === '127.0.0.1' ||
    hostLower === '0.0.0.0' ||
    hostLower === '::1' ||
    hostLower === '[::1]'
  )
}

/**
 * Extracts the published key prefix (e.g. `c365/medusa/` or `test_c365/medusa/`)
 * from a validated staging path prefix (`/bucket/<env>/medusa/pending-(video|media)/`).
 */
export function derivePublishedKeyPrefix(stagingPrefix?: string | null): string | null {
  if (!stagingPrefix || typeof stagingPrefix !== 'string') return null
  const clean = stagingPrefix.trim()
  const m = PINNED_STAGING_PREFIX_RE.exec(clean)
  if (!m) return null
  return m[1]
}

export function validateAdminR2UploadUrl(
  value: unknown,
  config: AdminR2UrlValidationConfig
): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!/^https:\/\//i.test(raw) || /[\s\\\x00-\x1f\x7f#]/.test(raw)) return null
  // Reject dot segments and encoded path/dot traversal before URL normalization
  const rawPathPart = raw.split('?')[0]
  if (/(?:\/\.{1,2}(?:\/|$)|%(?:2e|2f|5c))/i.test(rawPathPart)) return null

  const origin = config.origin?.trim()
  const prefix = config.prefix?.trim()
  const bucket = config.bucket?.trim()
  const mustPin = Boolean(config.requirePin || config.production)
  if (mustPin && (!origin || !prefix)) return null

  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) {
      return null
    }
    if (isLoopbackOrLocalHost(url.hostname)) {
      return null
    }

    if (origin) {
      const pin = new URL(origin)
      if (
        pin.protocol !== 'https:' ||
        pin.username ||
        pin.password ||
        pin.port ||
        pin.href !== `${pin.origin}/` ||
        pin.origin !== url.origin ||
        isLoopbackOrLocalHost(pin.hostname)
      ) {
        return null
      }
    } else if (!R2_ACCOUNT_HOST_RE.test(url.hostname)) {
      return null
    }

    if (bucket && !url.pathname.startsWith(`/${bucket}/`)) {
      return null
    }

    if (prefix) {
      if (!PINNED_STAGING_PREFIX_RE.test(prefix)) return null
      const expectedPrefix =
        config.kind === 'image'
          ? prefix.replace(/pending-(?:media|video)\/$/, 'pending-media/')
          : prefix.replace(/pending-(?:media|video)\/$/, 'pending-video/')
      if (!url.pathname.startsWith(expectedPrefix)) return null
      const leaf = url.pathname.slice(expectedPrefix.length)
      const leafRe =
        config.kind === 'image' ? ADMIN_IMAGE_FILENAME_RE : ADMIN_VIDEO_FILENAME_RE
      if (!leafRe.test(leaf)) return null
    } else {
      const defaultPathRe =
        config.kind === 'image'
          ? DEFAULT_ADMIN_IMAGE_PATH_RE
          : DEFAULT_ADMIN_VIDEO_PATH_RE
      if (!defaultPathRe.test(url.pathname)) return null
    }

    return url.href
  } catch {
    return null
  }
}

export function validateClientAdminR2UploadUrl(
  rawUrl: unknown,
  kind: AdminR2UploadKind = 'image',
  overrides?: { origin?: string; prefix?: string; bucket?: string; requirePin?: boolean }
): string | null {
  const production = process.env.NODE_ENV === 'production'
  return validateAdminR2UploadUrl(rawUrl, {
    kind,
    production,
    origin:
      (production ? undefined : overrides?.origin) ??
      process.env.NEXT_PUBLIC_R2_UPLOAD_ORIGIN,
    prefix:
      (production ? undefined : overrides?.prefix) ??
      process.env.NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX,
    bucket: production ? undefined : overrides?.bucket,
    requirePin: production ? true : overrides?.requirePin,
  })
}

export function validatePublishedAdminCdnUrl(
  value: unknown,
  kind: AdminR2UploadKind,
  config?: PublishedCdnUrlValidationConfig
): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!/^https:\/\//i.test(raw) || /[\s\\\x00-\x1f\x7f#?]/.test(raw)) return null
  if (/(?:\/\.{1,2}(?:\/|$)|%(?:2e|2f|5c))/i.test(raw)) return null

  try {
    const url = new URL(raw)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      url.search !== '' ||
      url.hash !== '' ||
      isLoopbackOrLocalHost(url.hostname)
    ) {
      return null
    }

    const configuredOriginRaw = (
      config?.publicOrigin ??
      process.env.R2_PUBLIC_URL ??
      process.env.NEXT_PUBLIC_R2_PUBLIC_URL ??
      ''
    ).trim()

    let originAllowed = ALLOWED_PUBLISHED_CDN_HOSTS.has(url.hostname.toLowerCase())
    if (configuredOriginRaw) {
      try {
        const pin = new URL(configuredOriginRaw)
        if (
          pin.protocol === 'https:' &&
          !pin.username &&
          !pin.password &&
          !pin.port &&
          !isLoopbackOrLocalHost(pin.hostname) &&
          pin.origin === url.origin
        ) {
          originAllowed = true
        }
      } catch {
        // ignore invalid configured origin
      }
    }
    if (!originAllowed) return null

    // Enforce exact environment published prefix when stagingPrefix is configured
    const configuredStagingPrefix = config?.stagingPrefix?.trim()
    if (configuredStagingPrefix) {
      const envKeyPrefix = derivePublishedKeyPrefix(configuredStagingPrefix)
      if (!envKeyPrefix) return null
      const expectedPathPrefix = `/${envKeyPrefix}`
      if (!url.pathname.startsWith(expectedPathPrefix)) return null
      const leaf = url.pathname.slice(expectedPathPrefix.length)
      const leafRe =
        kind === 'image' ? SAFE_PUBLISHED_LEAF_IMAGE_RE : SAFE_PUBLISHED_LEAF_VIDEO_RE
      if (!leafRe.test(leaf)) return null
    } else {
      const pathRe = kind === 'image' ? PUBLISHED_IMAGE_PATH_RE : PUBLISHED_VIDEO_PATH_RE
      if (!pathRe.test(url.pathname)) return null
    }

    // Verify exact URL path === `/${expectedKey}` when provided (image complete)
    if (config?.expectedKey !== undefined) {
      const cleanKey = config.expectedKey.trim()
      if (!cleanKey || url.pathname !== `/${cleanKey}`) return null
    }

    // Verify extension matches declared content_type
    if (config?.expectedContentType !== undefined) {
      const expectedExt = MIME_TO_EXPECTED_EXT[config.expectedContentType.trim().toLowerCase()]
      if (!expectedExt || !url.pathname.toLowerCase().endsWith(expectedExt)) {
        return null
      }
    }

    return url.href
  } catch {
    return null
  }
}

export function extractSingleR2ContentType(
  rawHeaders: unknown,
  expectedMime?: string
): string | null {
  if (!rawHeaders || typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
    return null
  }
  let found: string | null = null
  for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
    if (k.trim().toLowerCase() !== 'content-type') continue
    if (typeof v !== 'string') return null
    const clean = v.trim().toLowerCase()
    if (!clean || clean.length > 128 || /[\r\n\x00-\x1f\x7f;\s]/.test(clean)) {
      return null
    }
    if (found && found !== clean) return null
    found = clean
  }
  if (!found) return null
  if (expectedMime && found !== expectedMime.trim().toLowerCase()) return null
  return found
}

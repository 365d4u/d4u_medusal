export type R2UploadKind = 'video' | 'image'

const R2_HOST = /^[a-z0-9][a-z0-9-]*\.r2\.cloudflarestorage\.com$/i
const STAGING_PREFIX =
  /^\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)+pending-video\/$/
const VIDEO_FILENAME = /^review-[A-Za-z0-9._-]+\.mp4$/
const IMAGE_FILENAME =
  /^store-review-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(?:webp|jpg|png|gif)$/
const DEV_VIDEO_STAGING_PATH =
  /^\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\/(?:test_c365|c365)\/medusa\/pending-video\/review-[A-Za-z0-9._-]+\.mp4$/
const DEV_IMAGE_STAGING_PATH =
  /^\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\/(?:test_c365|c365)\/medusa\/pending-media\/store-review-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(?:webp|jpg|png|gif)$/

export function validateR2UploadUrl(
  value: unknown,
  config: {
    production: boolean
    origin?: string
    prefix?: string
    bucket?: string
    kind?: R2UploadKind
  }
): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!/^https:\/\//i.test(raw) || /[\s\\\x00-\x1f\x7f#]/.test(raw)) return null
  // URL normalizes dot segments. Check the original path before comparing destinations.
  if (/(?:\/\.{1,2}(?:\/|$)|%(?:2e|2f|5c))/i.test(raw.split('?')[0])) return null

  const kind: R2UploadKind = config.kind === 'image' ? 'image' : 'video'
  const origin = config.origin?.trim()
  const prefix = config.prefix?.trim()
  if (config.production && (!origin || !prefix)) return null

  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null

    const hostLower = url.hostname.toLowerCase()
    if (
      hostLower === 'localhost' ||
      hostLower.endsWith('.localhost') ||
      hostLower === '127.0.0.1' ||
      hostLower === '0.0.0.0' ||
      hostLower === '::1' ||
      hostLower === '[::1]'
    ) {
      return null
    }

    if (origin) {
      const pin = new URL(origin)
      if (
        pin.protocol !== 'https:' ||
        pin.username ||
        pin.password ||
        pin.port ||
        pin.href !== pin.origin + '/' ||
        pin.origin !== url.origin
      ) {
        return null
      }
    } else if (!R2_HOST.test(url.hostname)) {
      return null
    }

    if (config.bucket && !url.pathname.startsWith(`/${config.bucket}/`)) return null

    if (prefix) {
      if (!STAGING_PREFIX.test(prefix)) return null
      // Derive image staging directory strictly by replacing only the trailing `pending-video/` segment
      const expectedPrefix =
        kind === 'image'
          ? prefix.replace(/pending-video\/$/, 'pending-media/')
          : prefix
      if (!url.pathname.startsWith(expectedPrefix)) return null
      const leaf = url.pathname.slice(expectedPrefix.length)
      const leafPattern = kind === 'image' ? IMAGE_FILENAME : VIDEO_FILENAME
      if (!leafPattern.test(leaf)) return null
    } else {
      const devPathPattern =
        kind === 'image' ? DEV_IMAGE_STAGING_PATH : DEV_VIDEO_STAGING_PATH
      if (!devPathPattern.test(url.pathname)) return null
    }
    return url.href
  } catch {
    return null
  }
}

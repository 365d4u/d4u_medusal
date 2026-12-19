const R2_HOST = /^[a-z0-9][a-z0-9-]*\.r2\.cloudflarestorage\.com$/i
const STAGING_PREFIX = /^\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)+pending-video\/$/
const DEV_STAGING_PATH = /^\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\/(?:test_c365|c365)\/medusa\/pending-video\/(?:review|video)-[A-Za-z0-9._-]+\.mp4$/

export function validateR2UploadUrl(
  value: unknown,
  config: { production: boolean; origin?: string; prefix?: string; bucket?: string }
): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!/^https:\/\//i.test(raw) || /[\s\\\x00-\x1f\x7f#]/.test(raw)) return null
  // URL normalizes dot segments. Check the original path before comparing destinations.
  if (/(?:\/\.{1,2}(?:\/|$)|%(?:2e|2f|5c))/i.test(raw.split('?')[0])) return null

  const origin = config.origin?.trim()
  const prefix = config.prefix?.trim()
  if (config.production && (!origin || !prefix)) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
    if (origin) {
      const pin = new URL(origin)
      if (pin.href !== pin.origin + '/' || pin.origin !== url.origin) return null
    } else if (!R2_HOST.test(url.hostname)) return null

    if (config.bucket && !url.pathname.startsWith(`/${config.bucket}/`)) return null
    if (prefix) {
      if (!STAGING_PREFIX.test(prefix) || !url.pathname.startsWith(prefix) ||
          !/^[A-Za-z0-9._-]+\.mp4$/.test(url.pathname.slice(prefix.length))) return null
    } else if (!DEV_STAGING_PATH.test(url.pathname)) return null
    return url.href
  } catch {
    return null
  }
}

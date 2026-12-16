import { ADMIN_AUTH_COOKIE_NAME } from './config'

export function shouldSetSecureCookie(headers: Headers, requestUrl?: string): boolean {
  const forwardedProto = headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  if (forwardedProto === 'https') return true
  if (forwardedProto === 'http') return false
  if (requestUrl) {
    try {
      return new URL(requestUrl).protocol === 'https:'
    } catch {
      return false
    }
  }
  return process.env.NODE_ENV === 'production'
}

export function buildAuthCookieHeader(
  token: string,
  options: { secure: boolean; maxAgeSeconds?: number }
): string {
  const maxAge = options.maxAgeSeconds ?? 60 * 60 * 12 // 12 hours
  const parts = [
    `${ADMIN_AUTH_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${Math.max(0, Math.trunc(maxAge))}`,
  ]
  if (options.secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function buildClearAuthCookieHeader(options: { secure: boolean }): string {
  const parts = [
    `${ADMIN_AUTH_COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=0',
  ]
  if (options.secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function parseCookieHeader(cookieHeader: string | null | undefined): Record<string, string> {
  const map: Record<string, string> = {}
  if (!cookieHeader) return map
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const value = part.slice(idx + 1).trim()
    if (!key) continue
    try {
      map[key] = decodeURIComponent(value)
    } catch {
      map[key] = value
    }
  }
  return map
}

export function readAuthTokenFromHeaders(headers: Headers): string | null {
  const cookies = parseCookieHeader(headers.get('cookie'))
  const token = cookies[ADMIN_AUTH_COOKIE_NAME]
  if (!token || !token.trim()) return null
  if (/[\r\n\x00-\x1f\x7f]/.test(token)) return null
  return token.trim()
}

export function sanitizeReturnTo(raw: string | null | undefined, fallback = '/'): string {
  if (!raw || typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return fallback
  if (/[\\\s\x00-\x1f\x7f]/.test(trimmed)) return fallback
  if (/\/(?:\.|%2e){2}(?:[/?#]|$)/i.test(trimmed)) return fallback
  if (/^\/login(?:[/?#]|$)/i.test(trimmed)) return fallback
  if (/^\/api(?:[/?#]|$)/i.test(trimmed)) return fallback
  return trimmed
}

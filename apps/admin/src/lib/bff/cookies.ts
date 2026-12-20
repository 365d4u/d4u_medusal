import { getAdminCookiePath, stripBasePath } from '../base-path'
import {
  ADMIN_AUTH_COOKIE_NAME,
  CONSOLE_IAM_SID_COOKIE_NAME,
  CONSOLE_IAM_TX_COOKIE_NAME,
} from './config'

const CONTROL_CHAR_RE = /[\r\n\x00-\x1f\x7f]/
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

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

function buildHttpOnlyCookie(
  name: string,
  value: string,
  options: { secure: boolean; maxAgeSeconds: number; path?: string }
): string {
  const cookiePath = options.path ?? getAdminCookiePath()
  const parts = [
    `${name}=${value ? encodeURIComponent(value) : ''}`,
    'HttpOnly',
    'SameSite=Lax',
    `Path=${cookiePath}`,
    `Max-Age=${Math.max(0, Math.trunc(options.maxAgeSeconds))}`,
  ]
  if (options.secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function maxAgeMsToSeconds(maxAgeMs: number | string | null | undefined): number | null {
  if (maxAgeMs === null || maxAgeMs === undefined) return null
  const num = typeof maxAgeMs === 'number' ? maxAgeMs : Number(String(maxAgeMs).trim())
  if (!Number.isFinite(num) || num <= 0) return null
  return Math.max(1, Math.floor(num / 1000))
}

/** Primary 365D Staff IAM browser session cookie (`d4u_console_iam_sid`, isolated from Medusa `/app`'s `d4u_staff_iam_sid`). */
export function buildStaffIamSidCookieHeader(
  sid: string,
  options: { secure: boolean; maxAgeSeconds: number }
): string {
  return buildHttpOnlyCookie(CONSOLE_IAM_SID_COOKIE_NAME, sid, {
    secure: options.secure,
    maxAgeSeconds: Math.max(1, Math.floor(options.maxAgeSeconds)),
  })
}

export function buildClearStaffIamSidCookieHeader(options: { secure: boolean }): string {
  return buildHttpOnlyCookie(CONSOLE_IAM_SID_COOKIE_NAME, '', {
    secure: options.secure,
    maxAgeSeconds: 0,
  })
}

/** Login-CSRF / handoff binding transaction cookie (`d4u_console_iam_tx`). */
export function buildConsoleIamTxCookieHeader(
  tx: string,
  options: { secure: boolean; maxAgeSeconds?: number }
): string {
  return buildHttpOnlyCookie(CONSOLE_IAM_TX_COOKIE_NAME, tx, {
    secure: options.secure,
    maxAgeSeconds: options.maxAgeSeconds ?? 600,
  })
}

export function buildClearConsoleIamTxCookieHeader(options: { secure: boolean }): string {
  return buildHttpOnlyCookie(CONSOLE_IAM_TX_COOKIE_NAME, '', {
    secure: options.secure,
    maxAgeSeconds: 0,
  })
}

/** Emergency password fallback cookie (`d4u_admin_token`). Mutually exclusive with `d4u_console_iam_sid`. */
export function buildAuthCookieHeader(
  token: string,
  options: { secure: boolean; maxAgeSeconds?: number }
): string {
  const maxAge = options.maxAgeSeconds ?? 60 * 60 * 12 // 12 hours
  return buildHttpOnlyCookie(ADMIN_AUTH_COOKIE_NAME, token, {
    secure: options.secure,
    maxAgeSeconds: maxAge,
  })
}

export function buildClearAuthCookieHeader(options: { secure: boolean }): string {
  return buildHttpOnlyCookie(ADMIN_AUTH_COOKIE_NAME, '', {
    secure: options.secure,
    maxAgeSeconds: 0,
  })
}

/** Mutual exclusion: set 365D IAM session cookie while clearing emergency token & login tx cookie. */
export function buildStaffIamLoginCookieHeaders(
  sid: string,
  options: { secure: boolean; maxAgeSeconds: number }
): string[] {
  return [
    buildClearConsoleIamTxCookieHeader({ secure: options.secure }),
    buildClearAuthCookieHeader({ secure: options.secure }),
    buildStaffIamSidCookieHeader(sid, options),
  ]
}

/** Mutual exclusion: set emergency password cookie while clearing 365D IAM session & login tx cookie. */
export function buildPasswordLoginCookieHeaders(
  token: string,
  options: { secure: boolean; maxAgeSeconds?: number }
): string[] {
  return [
    buildClearStaffIamSidCookieHeader({ secure: options.secure }),
    buildClearConsoleIamTxCookieHeader({ secure: options.secure }),
    buildAuthCookieHeader(token, options),
  ]
}

/** Clear all local console auth cookies (IAM sid, login tx, emergency password token). */
export function buildClearAllAuthCookieHeaders(options: { secure: boolean }): string[] {
  return [
    buildClearStaffIamSidCookieHeader({ secure: options.secure }),
    buildClearConsoleIamTxCookieHeader({ secure: options.secure }),
    buildClearAuthCookieHeader({ secure: options.secure }),
  ]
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

function readSafeCookie(headers: Headers, cookieName: string): string | null {
  const cookies = parseCookieHeader(headers.get('cookie'))
  const val = cookies[cookieName]
  if (!val || !val.trim()) return null
  if (CONTROL_CHAR_RE.test(val)) return null
  return val.trim()
}

export function readStaffIamSidFromHeaders(headers: Headers): string | null {
  return readSafeCookie(headers, CONSOLE_IAM_SID_COOKIE_NAME)
}

export function readConsoleIamTxFromHeaders(headers: Headers): string | null {
  return readSafeCookie(headers, CONSOLE_IAM_TX_COOKIE_NAME)
}

export function readAuthTokenFromHeaders(headers: Headers): string | null {
  return readSafeCookie(headers, ADMIN_AUTH_COOKIE_NAME)
}

export function sanitizeReturnTo(raw: string | null | undefined, fallback = '/'): string {
  if (!raw || typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return fallback
  if (/[\\\s\x00-\x1f\x7f]/.test(trimmed)) return fallback
  if (/\/(?:\.|%2e){2}(?:[/?#]|$)/i.test(trimmed)) return fallback

  // Strip any leading configured basePath (even if repeated) so internal returnTo never double-prefixes
  let normalized = trimmed
  let stripped = stripBasePath(normalized)
  while (stripped !== normalized) {
    normalized = stripped
    stripped = stripBasePath(normalized)
  }

  if (!normalized.startsWith('/') || normalized.startsWith('//')) return fallback
  if (/^\/login(?:[/?#]|$)/i.test(normalized)) return fallback
  if (/^\/api(?:[/?#]|$)/i.test(normalized)) return fallback

  try {
    const parsed = new URL(normalized, 'http://console.local')
    if (parsed.origin !== 'http://console.local') return fallback
    const decodedPath = decodeURIComponent(parsed.pathname)
    if (decodedPath.includes('..') || decodedPath.includes('\\')) return fallback
    let decodedNormalized = decodedPath
    let decodedStripped = stripBasePath(decodedNormalized)
    while (decodedStripped !== decodedNormalized) {
      decodedNormalized = decodedStripped
      decodedStripped = stripBasePath(decodedNormalized)
    }
    if (/^\/login(?:\/|$)/i.test(decodedNormalized)) return fallback
    if (/^\/api(?:\/|$)/i.test(decodedNormalized)) return fallback
  } catch {
    return fallback
  }

  return normalized
}

/**
 * Builds the internal Next.js App Router target for redirecting an expired session
 * to `/login` while preserving both internal pathname and query string (e.g. Feishu
 * deep links like `/payment-bills?source=self_serve_deposit&q=...`).
 * Never prefixes `basePath` because `router.replace(...)` adds `basePath` once.
 */
export function buildLoginRedirectTarget(
  rawPathname: string | null | undefined,
  rawSearch: string | null | undefined = ''
): string {
  const path = (rawPathname || '/').trim() || '/'
  const search = typeof rawSearch === 'string' && rawSearch.startsWith('?') ? rawSearch : ''
  const returnTo = sanitizeReturnTo(`${path}${search}`, '/')
  if (!returnTo || returnTo === '/' || returnTo.startsWith('/login')) {
    return '/login'
  }
  return `/login?returnTo=${encodeURIComponent(returnTo)}`
}

/**
 * Only allow navigating to an upstream `end_session_url` if it uses `https:`
 * or a localhost/loopback `http:` URL (prevents open redirect / javascript: XSS).
 */
export function isSafeEndSessionUrl(raw: string | null | undefined): raw is string {
  if (!raw || typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    if (parsed.username || parsed.password) return false
    if (parsed.protocol === 'https:') return true
    if (parsed.protocol === 'http:' && LOCAL_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
      return true
    }
    return false
  } catch {
    return false
  }
}

/** Validates staff avatar URL before rendering inside `<AvatarImage />`. */
export function getSafeAvatarUrl(raw: string | null | undefined): string | null {
  if (!isSafeEndSessionUrl(raw)) return null
  return raw.trim()
}

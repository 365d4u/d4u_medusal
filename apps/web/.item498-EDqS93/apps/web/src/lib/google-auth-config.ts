const GOOGLE_CLIENT_ID_MAX_LENGTH = 256
const SAFE_GOOGLE_CLIENT_ID_PATTERN = /^[A-Za-z0-9._-]{1,256}$/

const PRIMARY_GOOGLE_CLIENT_ID_ENV_KEY = 'GOOGLE_OAUTH_CLIENT_ID'
// Dynamic key construction prevents Next.js from statically inlining NEXT_PUBLIC_*
// during `next build`, allowing runtime `.env.local` / systemd updates on server restart.
const PUBLIC_GOOGLE_CLIENT_ID_ENV_KEY = ['NEXT_PUBLIC', 'GOOGLE_CLIENT_ID'].join('_')

/**
 * Validates and normalizes a Google OAuth 2.0 Web Client ID.
 * Rejects empty strings, whitespace/control characters, oversized values (> 256 chars),
 * or unexpected characters outside `[A-Za-z0-9._-]`.
 */
export function sanitizeGoogleClientId(
  raw: string | null | undefined
): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > GOOGLE_CLIENT_ID_MAX_LENGTH) {
    return null
  }
  if (/[\s\u0000-\u001f\u007f]/u.test(trimmed)) {
    return null
  }
  if (!SAFE_GOOGLE_CLIENT_ID_PATTERN.test(trimmed)) {
    return null
  }
  return trimmed
}

/**
 * Resolves the Google OAuth Web Client ID dynamically from server runtime env:
 * 1. Prefers `GOOGLE_OAUTH_CLIENT_ID` when non-blank.
 * 2. Falls back to `NEXT_PUBLIC_GOOGLE_CLIENT_ID` when non-blank.
 * Returns `null` when unconfigured or invalid.
 */
export function resolveRuntimeGoogleClientId(
  env: Record<string, string | undefined> = process.env
): string | null {
  const primaryRaw = env[PRIMARY_GOOGLE_CLIENT_ID_ENV_KEY]
  if (typeof primaryRaw === 'string' && primaryRaw.trim().length > 0) {
    return sanitizeGoogleClientId(primaryRaw)
  }

  const publicRaw = env[PUBLIC_GOOGLE_CLIENT_ID_ENV_KEY]
  if (typeof publicRaw === 'string' && publicRaw.trim().length > 0) {
    return sanitizeGoogleClientId(publicRaw)
  }

  return null
}

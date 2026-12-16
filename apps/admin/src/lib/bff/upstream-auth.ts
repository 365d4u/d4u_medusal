import {
  CONSOLE_BFF_SECRET_HEADER,
  getStaffConsoleBffSecret,
  getStaffConsoleOrigin,
  STAFF_IAM_MAX_AGE_HEADER,
  STAFF_IAM_SID_COOKIE_NAME,
} from './config'
import {
  buildClearAuthCookieHeader,
  buildClearStaffIamSidCookieHeader,
  buildStaffIamSidCookieHeader,
  maxAgeMsToSeconds,
  readAuthTokenFromHeaders,
  readStaffIamSidFromHeaders,
} from './cookies'

export type UpstreamStaffAuth =
  | {
      mode: 'staff_iam'
      sid: string
      consoleOrigin: string
      bffSecret: string
    }
  | {
      mode: 'password_emergency'
      token: string
      consoleOrigin: string
    }

/**
 * Resolves staff authentication from incoming BFF request headers.
 * Prioritizes 365D IAM session (`d4u_staff_iam_sid`) over emergency password token (`d4u_admin_token`).
 */
export function resolveUpstreamStaffAuth(request: {
  headers: Headers
  url?: string
}): UpstreamStaffAuth | null {
  const consoleOrigin = getStaffConsoleOrigin(request)
  const sid = readStaffIamSidFromHeaders(request.headers)
  if (sid) {
    return {
      mode: 'staff_iam',
      sid,
      consoleOrigin,
      bffSecret: getStaffConsoleBffSecret(),
    }
  }

  const token = readAuthTokenFromHeaders(request.headers)
  if (token) {
    return {
      mode: 'password_emergency',
      token,
      consoleOrigin,
    }
  }

  return null
}

/**
 * Builds upstream Medusa headers for authenticated staff requests.
 * CRITICAL CONTRACT: In `staff_iam` mode, NEVER attach `Authorization: Bearer`,
 * because Medusa's `authenticateStaffIam` skips IAM Cookie verification when Bearer is present!
 */
export function buildUpstreamStaffHeaders(
  auth: UpstreamStaffAuth,
  extraHeaders?: Record<string, string | null | undefined>
): Headers {
  const headers = new Headers()

  if (auth.mode === 'staff_iam') {
    headers.set('Cookie', `${STAFF_IAM_SID_COOKIE_NAME}=${encodeURIComponent(auth.sid)}`)
    headers.set('Origin', auth.consoleOrigin)
    if (auth.bffSecret) {
      headers.set(CONSOLE_BFF_SECRET_HEADER, auth.bffSecret)
    }
  } else {
    headers.set('Authorization', `Bearer ${auth.token}`)
  }

  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      if (!value) continue
      // Enforce strict invariant: never allow Authorization header to leak in staff_iam mode
      if (auth.mode === 'staff_iam' && key.toLowerCase() === 'authorization') {
        continue
      }
      headers.set(key, value)
    }
  }

  return headers
}

/** Reads `x-d4u-staff-iam-max-age-ms` returned when backend silently refreshes an IAM session. */
export function parseRefreshedStaffIamMaxAgeSeconds(headers: Headers): number | null {
  return maxAgeMsToSeconds(headers.get(STAFF_IAM_MAX_AGE_HEADER))
}

/**
 * Computes Set-Cookie headers to attach to BFF responses:
 * - On 401: clears invalid auth cookie(s)
 * - On non-401 in `staff_iam` mode with `x-d4u-staff-iam-max-age-ms`: refreshes `d4u_staff_iam_sid` TTL
 */
export function buildUpstreamAuthSideEffectCookies(
  auth: UpstreamStaffAuth,
  upstreamStatus: number,
  upstreamHeaders: Headers,
  options: { secure: boolean }
): string[] {
  if (upstreamStatus === 401) {
    if (auth.mode === 'staff_iam') {
      return [
        buildClearStaffIamSidCookieHeader({ secure: options.secure }),
        buildClearAuthCookieHeader({ secure: options.secure }),
      ]
    }
    return [buildClearAuthCookieHeader({ secure: options.secure })]
  }

  if (auth.mode === 'staff_iam') {
    const refreshedSeconds = parseRefreshedStaffIamMaxAgeSeconds(upstreamHeaders)
    if (refreshedSeconds !== null) {
      return [
        buildStaffIamSidCookieHeader(auth.sid, {
          secure: options.secure,
          maxAgeSeconds: refreshedSeconds,
        }),
      ]
    }
  }

  return []
}

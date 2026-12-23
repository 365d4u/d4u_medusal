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
 * Prioritizes 365D IAM console browser cookie (`d4u_console_iam_sid`) over emergency password token (`d4u_admin_token`).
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
 * CRITICAL CONTRACT: In `staff_iam` mode:
 * - Attach `Origin` (`STAFF_CONSOLE_ORIGIN`) + `x-d4u-console-bff-secret` (`STAFF_CONSOLE_BFF_SECRET`)
 *   so backend `isTrustedConsoleBff` verifies the trusted console BFF and records `source_channel = 'admin_web'`.
 * - NEVER attach `Authorization` or `x-d4u-integration-key`, because Medusa's `authenticateStaffIam`
 *   and `GET /admin/staff/audit-logs` reject conflicting auth/integration headers!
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
      const lower = key.toLowerCase()
      // Enforce strict invariant: never allow Authorization or CRM integration key to leak in staff_iam mode
      if (
        auth.mode === 'staff_iam' &&
        (lower === 'authorization' || lower === 'x-d4u-integration-key')
      ) {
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
 * Computes Set-Cookie headers to attach to BFF responses across one or more upstream calls:
 * - If any response is 401: clears invalid auth cookie(s) (401 cleanup always takes priority)
 * - Otherwise, in `staff_iam` mode: if any response carries a valid `x-d4u-staff-iam-max-age-ms`
 *   header (including 200, 403, 503, etc.), emits a single refreshed `d4u_console_iam_sid` Set-Cookie
 *   using the latest valid TTL.
 */
export function buildUpstreamResponsesSideEffectCookies(
  auth: UpstreamStaffAuth,
  responses: ReadonlyArray<{ status: number; headers: Headers }>,
  options: { secure: boolean }
): string[] {
  if (responses.some(res => res.status === 401)) {
    if (auth.mode === 'staff_iam') {
      return [
        buildClearStaffIamSidCookieHeader({ secure: options.secure }),
        buildClearAuthCookieHeader({ secure: options.secure }),
      ]
    }
    return [buildClearAuthCookieHeader({ secure: options.secure })]
  }

  if (auth.mode === 'staff_iam') {
    let latestRefreshedSeconds: number | null = null
    for (const res of responses) {
      const refreshedSeconds = parseRefreshedStaffIamMaxAgeSeconds(res.headers)
      if (refreshedSeconds !== null) {
        latestRefreshedSeconds = refreshedSeconds
      }
    }
    if (latestRefreshedSeconds !== null) {
      return [
        buildStaffIamSidCookieHeader(auth.sid, {
          secure: options.secure,
          maxAgeSeconds: latestRefreshedSeconds,
        }),
      ]
    }
  }

  return []
}

/** Single-response convenience wrapper shared by `/api/admin/[...path]` and `/api/auth/session`. */
export function buildUpstreamAuthSideEffectCookies(
  auth: UpstreamStaffAuth,
  upstreamStatus: number,
  upstreamHeaders: Headers,
  options: { secure: boolean }
): string[] {
  return buildUpstreamResponsesSideEffectCookies(
    auth,
    [{ status: upstreamStatus, headers: upstreamHeaders }],
    options
  )
}

export function appendCookiesToHeaders(headers: Headers, cookies: readonly string[]): void {
  for (const cookie of cookies) {
    headers.append('Set-Cookie', cookie)
  }
}

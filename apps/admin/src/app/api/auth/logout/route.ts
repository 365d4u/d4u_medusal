import { NextResponse } from 'next/server'
import {
  CONSOLE_BFF_SECRET_HEADER,
  getMedusaBackendUrl,
  getStaffConsoleBffSecret,
  getStaffConsoleOrigin,
  STAFF_IAM_SID_COOKIE_NAME,
} from '@/lib/bff/config'
import {
  buildClearAllAuthCookieHeaders,
  isSafeEndSessionUrl,
  readAuthTokenFromHeaders,
  readStaffIamSidFromHeaders,
  shouldSetSecureCookie,
} from '@/lib/bff/cookies'
import { createCsrfForbiddenResponse, validateCsrfSameOrigin } from '@/lib/bff/csrf'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const csrf = validateCsrfSameOrigin(request)
  if (!csrf.ok) {
    return createCsrfForbiddenResponse(csrf.message)
  }

  const secure = shouldSetSecureCookie(request.headers, request.url)
  const iamSid = readStaffIamSidFromHeaders(request.headers)
  const emergencyToken = readAuthTokenFromHeaders(request.headers)

  const authMode: 'staff_iam' | 'password_emergency' | 'none' = iamSid
    ? 'staff_iam'
    : emergencyToken
      ? 'password_emergency'
      : 'none'

  let upstreamSessionRevoked = false
  let endSessionUrl: string | null = null

  if (iamSid) {
    const backendUrl = getMedusaBackendUrl()
    const consoleOrigin = getStaffConsoleOrigin(request)
    const bffSecret = getStaffConsoleBffSecret()
    const headers = new Headers({
      Cookie: `${STAFF_IAM_SID_COOKIE_NAME}=${encodeURIComponent(iamSid)}`,
      Origin: consoleOrigin,
      Accept: 'application/json',
    })
    if (bffSecret) {
      headers.set(CONSOLE_BFF_SECRET_HEADER, bffSecret)
    }

    try {
      const upstreamRes = await fetch(`${backendUrl}/auth/staff/iam/logout`, {
        method: 'POST',
        headers,
        cache: 'no-store',
      })
      upstreamSessionRevoked = upstreamRes.ok
      const payload = (await upstreamRes.json().catch(() => null)) as {
        end_session_url?: unknown
      } | null
      if (payload && typeof payload.end_session_url === 'string' && isSafeEndSessionUrl(payload.end_session_url)) {
        endSessionUrl = payload.end_session_url.trim()
      }
    } catch {
      // Never block local cookie cleanup if upstream logout endpoint is temporarily unreachable
      upstreamSessionRevoked = false
    }
  }

  const response = NextResponse.json({
    ok: true,
    auth_mode: authMode,
    mode: authMode === 'staff_iam' ? 'staff_iam' : 'local_jwt_cookie',
    upstream_session_revoked: upstreamSessionRevoked,
    end_session_url: endSessionUrl,
  })
  response.headers.set('Cache-Control', 'private, no-store')
  for (const cookie of buildClearAllAuthCookieHeaders({ secure })) {
    response.headers.append('Set-Cookie', cookie)
  }
  return response
}

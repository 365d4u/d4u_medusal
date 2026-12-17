import { NextResponse } from 'next/server'
import { withBasePath } from '@/lib/base-path'
import {
  CONSOLE_BFF_SECRET_HEADER,
  getMedusaBackendUrl,
  getStaffConsoleBffSecret,
  getStaffConsoleOrigin,
} from '@/lib/bff/config'
import {
  buildClearAuthCookieHeader,
  buildClearConsoleIamTxCookieHeader,
  buildStaffIamSidCookieHeader,
  maxAgeMsToSeconds,
  readConsoleIamTxFromHeaders,
  sanitizeReturnTo,
  shouldSetSecureCookie,
} from '@/lib/bff/cookies'

export const dynamic = 'force-dynamic'

const CONTROL_CHAR_RE = /[\r\n\x00-\x1f\x7f]/

interface ConsoleExchangeResponse {
  sid?: unknown
  return_to?: unknown
  max_age_ms?: unknown
  code?: unknown
  message?: unknown
}

export async function GET(request: Request) {
  const reqUrl = new URL(request.url)
  const code = reqUrl.searchParams.get('code')?.trim() || ''
  const consoleTx = readConsoleIamTxFromHeaders(request.headers)
  const secure = shouldSetSecureCookie(request.headers, request.url)
  const consoleOrigin = getStaffConsoleOrigin(request)

  const redirectOnConsole = (targetPath: string, extraCookies: string[] = []): NextResponse => {
    const dest = new URL(withBasePath(targetPath), `${consoleOrigin}/`)
    const response = NextResponse.redirect(dest.toString(), { status: 302 })
    response.headers.set('Cache-Control', 'private, no-store')
    response.headers.set('Referrer-Policy', 'no-referrer')
    // Always clear the one-time login transaction cookie unconditionally
    response.headers.append('Set-Cookie', buildClearConsoleIamTxCookieHeader({ secure }))
    for (const cookie of extraCookies) {
      response.headers.append('Set-Cookie', cookie)
    }
    return response
  }

  if (!code || !consoleTx) {
    return redirectOnConsole('/login?iam_error=invalid_state')
  }

  const backendUrl = getMedusaBackendUrl()
  const bffSecret = getStaffConsoleBffSecret()
  const exchangeHeaders = new Headers({
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Origin: consoleOrigin,
  })
  if (bffSecret) {
    exchangeHeaders.set(CONSOLE_BFF_SECRET_HEADER, bffSecret)
  }

  let exchangeRes: Response
  try {
    exchangeRes = await fetch(`${backendUrl}/auth/staff/iam/console/exchange`, {
      method: 'POST',
      headers: exchangeHeaders,
      body: JSON.stringify({ code, console_tx: consoleTx }),
      cache: 'no-store',
    })
  } catch {
    return redirectOnConsole('/login?iam_error=iam_unavailable')
  }

  const payload = (await exchangeRes.json().catch(() => null)) as ConsoleExchangeResponse | null

  if (!exchangeRes.ok || !payload) {
    if (exchangeRes.status === 403 && payload?.code === 'ADMIN_ACCESS_PENDING') {
      return redirectOnConsole('/login?iam_error=access_pending')
    }
    if (exchangeRes.status === 403) {
      return redirectOnConsole('/login?iam_error=access_denied')
    }
    if (exchangeRes.status >= 500) {
      return redirectOnConsole('/login?iam_error=iam_unavailable')
    }
    return redirectOnConsole('/login?iam_error=invalid_state')
  }

  const sid = typeof payload.sid === 'string' ? payload.sid.trim() : ''
  if (!sid || CONTROL_CHAR_RE.test(sid)) {
    return redirectOnConsole('/login?iam_error=invalid_state')
  }

  const maxAgeSeconds = maxAgeMsToSeconds(
    typeof payload.max_age_ms === 'number' || typeof payload.max_age_ms === 'string'
      ? payload.max_age_ms
      : null
  )
  if (maxAgeSeconds === null) {
    return redirectOnConsole('/login?iam_error=invalid_state')
  }

  const returnTo = sanitizeReturnTo(
    typeof payload.return_to === 'string' ? payload.return_to : '/',
    '/'
  )

  return redirectOnConsole(returnTo, [
    // Strict mutual exclusion: clear emergency password cookie upon IAM sign-in
    buildClearAuthCookieHeader({ secure }),
    buildStaffIamSidCookieHeader(sid, { secure, maxAgeSeconds }),
  ])
}

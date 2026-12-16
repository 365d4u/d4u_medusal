import crypto from 'node:crypto'
import { NextResponse } from 'next/server'
import { getPublicMedusaBackendUrl } from '@/lib/bff/config'
import {
  buildConsoleIamTxCookieHeader,
  sanitizeReturnTo,
  shouldSetSecureCookie,
} from '@/lib/bff/cookies'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const reqUrl = new URL(request.url)
  const returnTo = sanitizeReturnTo(reqUrl.searchParams.get('returnTo'), '/')
  const reauth = reqUrl.searchParams.get('reauth') === '1'

  const consoleTx = crypto.randomBytes(32).toString('base64url')
  const publicBackendUrl = getPublicMedusaBackendUrl()
  const targetUrl = new URL('/auth/staff/iam/start', `${publicBackendUrl}/`)
  targetUrl.searchParams.set('client', 'console')
  targetUrl.searchParams.set('returnTo', returnTo)
  targetUrl.searchParams.set('console_tx', consoleTx)
  if (reauth) {
    targetUrl.searchParams.set('reauth', '1')
  }

  const secure = shouldSetSecureCookie(request.headers, request.url)
  const response = NextResponse.redirect(targetUrl.toString(), { status: 302 })
  response.headers.set('Cache-Control', 'private, no-store')
  response.headers.set('Referrer-Policy', 'no-referrer')
  response.headers.append(
    'Set-Cookie',
    buildConsoleIamTxCookieHeader(consoleTx, { secure, maxAgeSeconds: 600 })
  )
  return response
}

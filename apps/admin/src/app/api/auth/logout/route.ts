import { NextResponse } from 'next/server'
import { buildClearAuthCookieHeader, shouldSetSecureCookie } from '@/lib/bff/cookies'

export const dynamic = 'force-dynamic'

/**
 * Local stateless JWT BFF logout:
 * The email/password BFF flow stores a Medusa JWT inside the console's HttpOnly cookie
 * rather than establishing an upstream Express session (`DELETE /auth/session`).
 * Clearing the HttpOnly cookie terminates the independent console session cleanly.
 */
export async function POST(request: Request) {
  const secure = shouldSetSecureCookie(request.headers, request.url)
  const response = NextResponse.json({
    ok: true,
    mode: 'local_jwt_cookie',
    upstream_session_revoked: false,
  })
  response.headers.set('Cache-Control', 'private, no-store')
  response.headers.append('Set-Cookie', buildClearAuthCookieHeader({ secure }))
  return response
}

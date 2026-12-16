import { NextResponse } from 'next/server'
import { getMedusaBackendUrl } from '@/lib/bff/config'
import {
  buildClearAuthCookieHeader,
  readAuthTokenFromHeaders,
  shouldSetSecureCookie,
} from '@/lib/bff/cookies'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const token = readAuthTokenFromHeaders(request.headers)
  const backendUrl = getMedusaBackendUrl()

  if (token) {
    try {
      await fetch(`${backendUrl}/auth/session`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      })
    } catch {
      // Best-effort upstream logout; always clear local HttpOnly cookie
    }
  }

  const secure = shouldSetSecureCookie(request.headers, request.url)
  const response = NextResponse.json({ ok: true })
  response.headers.set('Cache-Control', 'private, no-store')
  response.headers.append('Set-Cookie', buildClearAuthCookieHeader({ secure }))
  return response
}

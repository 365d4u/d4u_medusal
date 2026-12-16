import { NextResponse, type NextRequest } from 'next/server'
import { ADMIN_AUTH_COOKIE_NAME } from '@/lib/bff/config'
import { sanitizeReturnTo } from '@/lib/bff/cookies'

export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl

  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/api') ||
    pathname === '/login' ||
    pathname === '/favicon.ico'
  ) {
    return NextResponse.next()
  }

  const token = request.cookies.get(ADMIN_AUTH_COOKIE_NAME)?.value
  if (!token) {
    const returnTo = sanitizeReturnTo(`${pathname}${search || ''}`, '/')
    const loginUrl = new URL('/login', request.url)
    if (returnTo && returnTo !== '/') {
      loginUrl.searchParams.set('returnTo', returnTo)
    }
    return NextResponse.redirect(loginUrl)
  }

  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|api/).*)'],
}

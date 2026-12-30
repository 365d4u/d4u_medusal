import { NextResponse, type NextRequest } from 'next/server'
import { stripBasePath, withBasePath } from '@/lib/base-path'
import {
  ADMIN_AUTH_COOKIE_NAME,
  CONSOLE_IAM_SID_COOKIE_NAME,
  getStaffConsoleOrigin,
} from '@/lib/bff/config'
import { sanitizeReturnTo } from '@/lib/bff/cookies'

const PUBLIC_ICON_PATHS = new Set(['/favicon.ico', '/icon.png', '/apple-icon.png'])

export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl
  const internalPath = stripBasePath(pathname)

  if (
    internalPath.startsWith('/_next') ||
    internalPath.startsWith('/api') ||
    internalPath === '/login' ||
    PUBLIC_ICON_PATHS.has(internalPath)
  ) {
    return NextResponse.next()
  }

  const iamSid = request.cookies.get(CONSOLE_IAM_SID_COOKIE_NAME)?.value?.trim()
  const emergencyToken = request.cookies.get(ADMIN_AUTH_COOKIE_NAME)?.value?.trim()
  if (!iamSid && !emergencyToken) {
    const returnTo = sanitizeReturnTo(`${internalPath}${search || ''}`, '/')
    const consoleOrigin = getStaffConsoleOrigin(request)
    const loginUrl = new URL(withBasePath('/login'), `${consoleOrigin}/`)
    if (returnTo && returnTo !== '/') {
      loginUrl.searchParams.set('returnTo', returnTo)
    }
    return NextResponse.redirect(loginUrl)
  }

  return NextResponse.next()
}

export const config = {
  // Include `'/'` explicitly so bare `basePath` (e.g. `/test-admin` without trailing slash) is matched by Next.js middleware
  matcher: ['/', '/((?!_next/static|_next/image|favicon.ico|icon.png|apple-icon.png|api/).*)'],
}

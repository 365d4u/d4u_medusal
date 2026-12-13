import { NextResponse, type NextRequest } from 'next/server'
import { buildUnifiedInvoicePostReturnResponse } from '@/lib/invoice-return-redirect'

const LEGACY_INVOICE_TRAILING_SLASH =
  /^\/(?:checkout\/order-pay\/[^/]+|payit\/[^/]+\/[^/]+)\/$/

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl

  if (request.method === 'POST') {
    const redirect = buildUnifiedInvoicePostReturnResponse(pathname, {
      hasNextActionHeader: request.headers.has('next-action'),
      baseUrl: request.url,
    })
    if (redirect) {
      return redirect
    }
  }

  // Allow legacy trailing-slash invoice URLs (/checkout/order-pay/:number/ and
  // /payit/:number/:key/) to reach their route handlers directly without an
  // intermediate 308 redirect that would echo the legacy key.
  if (LEGACY_INVOICE_TRAILING_SLASH.test(pathname)) {
    return NextResponse.next()
  }

  // Preserve Next.js default trailing-slash normalization for all other routes.
  if (pathname.length > 1 && pathname.endsWith('/')) {
    const normalized = new URL(request.url)
    normalized.pathname = pathname.slice(0, -1)
    return NextResponse.redirect(normalized, 308)
  }

  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|vendor/).*)'],
}

import { NextResponse, type NextRequest } from 'next/server'
import { invoiceReturnToken } from '@/lib/invoice-return-redirect'

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl
  const gatewayPost = request.method === 'POST' && !request.headers.has('next-action')
  const needsRedirect = (gatewayPost || pathname.endsWith('/')) && invoiceReturnToken(pathname)
  const marker = 'x-invoice-redirect'
  if (!needsRedirect && !request.headers.has(marker)) return NextResponse.next()

  const headers = new Headers(request.headers)
  if (needsRedirect) headers.set(marker, '1')
  else headers.delete(marker)
  return NextResponse.next({ request: { headers } })
}

export const config = { matcher: '/pay/:token' }

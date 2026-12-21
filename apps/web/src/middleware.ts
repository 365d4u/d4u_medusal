import { PDP_CAMPAIGN_HEADER, withCampaign } from '@/lib/custom-taxonomy-map'
import { NextResponse, type NextRequest } from 'next/server'
import { invoiceReturnToken } from '@/lib/invoice-return-redirect'
import { resolveLegacyInvoicePath } from '@/lib/invoice-bff'

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl
  // Layouts cannot read searchParams. Overwrite any client-supplied header and
  // carry only campaign parameters into the pre-stream document redirect.
  if (pathname.startsWith('/product/')) {
    const headers = new Headers(request.headers)
    headers.set(PDP_CAMPAIGN_HEADER, withCampaign('/', request.nextUrl.searchParams).slice(1))
    return NextResponse.next({ request: { headers } })
  }
  const payit = /^\/payit\/(\d+)\/([^/]+)\/?$/.exec(pathname)
  if (pathname.startsWith('/payit/')) {
    const headers = new Headers(request.headers)
    headers.delete('x-invoice-redirect')
    headers.delete('x-verified-invoice-token')
    if (!payit || (request.method !== 'GET' && request.method !== 'HEAD')) {
      return NextResponse.next({ request: { headers } })
    }
    const paymentPath = await resolveLegacyInvoicePath({ number: payit[1], key: payit[2] })
    if (typeof paymentPath !== 'string') return paymentPath
    // The relative beforeFiles rewrite stays local behind a TLS-terminating reverse proxy.
    headers.set('x-verified-invoice-token', paymentPath.slice('/pay/'.length))
    return NextResponse.next({ request: { headers } })
  }
  const gatewayPost = request.method === 'POST' && !request.headers.has('next-action')
  const needsRedirect = (gatewayPost || pathname.endsWith('/')) && invoiceReturnToken(pathname)
  const marker = 'x-invoice-redirect'
  if (!needsRedirect && !request.headers.has(marker)) return NextResponse.next()

  const headers = new Headers(request.headers)
  if (needsRedirect) headers.set(marker, '1')
  else headers.delete(marker)
  return NextResponse.next({ request: { headers } })
}

export const config = { matcher: ['/product/:handle', '/pay/:token', '/payit/:number/:key'], runtime: 'nodejs' }

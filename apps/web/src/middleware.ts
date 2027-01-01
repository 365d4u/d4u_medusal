import { unifiedInvoiceEnabled } from './lib/unified-payment-bff'
import { PDP_CAMPAIGN_HEADER, withCampaign } from '@/lib/custom-taxonomy-map'
import { NextResponse, type NextRequest } from 'next/server'
import { invoiceReturnToken } from '@/lib/invoice-return-redirect'
import { resolveLegacyInvoicePath } from '@/lib/invoice-bff'
import {
  SMS_SEED_COOKIE_NAME,
  SMS_SEED_MAX_AGE_SECONDS,
  generateUniformSmsSeed,
  isValidSmsSeed,
  shouldSetSmsSeedForRequest,
} from '@/lib/sms-rotation'
import { isLocalDirectHttpRequest } from '@/lib/bff-auth'
import {
  buildStorefrontPreviewCsp,
  isCategoryPreviewPath,
  isLandingPreviewPath,
  isStorefrontPreviewApiPath,
  isStorefrontPreviewPath,
  resolveAllowedPreviewParentOrigins,
} from '@/lib/preview-orders-path'

function isHttpsRequest(request: NextRequest): boolean {
  const forwardedProto = request.headers
    .get('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim()
    .toLowerCase()
  if (forwardedProto) return forwardedProto === 'https'
  return request.nextUrl.protocol === 'https:'
}

function attachSmsSeedCookieIfNeeded(
  request: NextRequest,
  response: NextResponse
): NextResponse {
  if (!shouldSetSmsSeedForRequest(request.nextUrl.pathname, request.method)) {
    return response
  }
  const existing = request.cookies.get(SMS_SEED_COOKIE_NAME)?.value
  if (isValidSmsSeed(existing)) {
    return response
  }
  const seed = generateUniformSmsSeed()
  response.cookies.set({
    name: SMS_SEED_COOKIE_NAME,
    value: String(seed),
    path: '/',
    maxAge: SMS_SEED_MAX_AGE_SECONDS,
    sameSite: 'lax',
    secure: isHttpsRequest(request),
    httpOnly: false,
  })
  return response
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl
  if (isLandingPreviewPath(pathname)) {
    return NextResponse.next()
  }
  if (isCategoryPreviewPath(pathname)) {
    return NextResponse.next()
  }
  if (isStorefrontPreviewPath(pathname)) {
    const response = NextResponse.next()
    if (!isStorefrontPreviewApiPath(pathname)) {
      const allowLoopbackOverride =
        process.env.ALLOW_LOCAL_HTTP_AUTH_COOKIES === '1' &&
        isLocalDirectHttpRequest(request)
      if (process.env.NODE_ENV !== 'production' || allowLoopbackOverride) {
        const allowedParents = resolveAllowedPreviewParentOrigins({
          allowLoopbackOverride,
        })
        response.headers.set(
          'Content-Security-Policy',
          buildStorefrontPreviewCsp(allowedParents)
        )
      }
    }
    return response
  }
  // Layouts cannot read searchParams. Overwrite any client-supplied header and
  // carry only campaign parameters into the pre-stream document redirect.
  if (pathname.startsWith('/product/')) {
    const headers = new Headers(request.headers)
    headers.set(PDP_CAMPAIGN_HEADER, withCampaign('/', request.nextUrl.searchParams).slice(1))
    return attachSmsSeedCookieIfNeeded(
      request,
      NextResponse.next({ request: { headers } })
    )
  }
  const payit = /^\/payit\/(\d+)\/([^/]+)\/?$/.exec(pathname)
  if (pathname.startsWith('/payit/')) {
    const headers = new Headers(request.headers)
    headers.delete('x-invoice-redirect')
    headers.delete('x-verified-invoice-token')
    if (!payit || (request.method !== 'GET' && request.method !== 'HEAD')) {
      return NextResponse.next({ request: { headers } })
    }
    const unified = await unifiedInvoiceEnabled({ number: payit[1] })
    const paymentPath = await resolveLegacyInvoicePath({ number: payit[1], key: payit[2] }, { unified })
    if (typeof paymentPath !== 'string') return paymentPath
    // Short receipt links must stay short-lived. The existing inv_ rewrite
    // intentionally accepts only permanent invoice tokens.
    if (unified && paymentPath.startsWith('/pay/irt_')) {
      return NextResponse.rewrite(new URL(paymentPath, request.url), { request: { headers } })
    }
    // The relative beforeFiles rewrite stays local behind a TLS-terminating reverse proxy.
    headers.set('x-verified-invoice-token', paymentPath.slice('/pay/'.length))
    return NextResponse.next({ request: { headers } })
  }
  const gatewayPost = request.method === 'POST' && !request.headers.has('next-action')
  const needsRedirect = (gatewayPost || pathname.endsWith('/')) && invoiceReturnToken(pathname)
  const marker = 'x-invoice-redirect'
  if (!needsRedirect && !request.headers.has(marker)) {
    return attachSmsSeedCookieIfNeeded(request, NextResponse.next())
  }

  const headers = new Headers(request.headers)
  if (needsRedirect) headers.set(marker, '1')
  else headers.delete(marker)
  return attachSmsSeedCookieIfNeeded(
    request,
    NextResponse.next({ request: { headers } })
  )
}

export const config = {
  matcher: [
    '/pay/:token',
    '/payit/:number/:key',
    {
      source:
        '/((?!_next/|api/|shop/api/|account/api/|health$|feeds$|feeds/|pay$|pay/|payit$|payit/|payment/return$|payment/return/|track$|track/|tracking$|tracking/|checkout$|checkout/|account/checkout-resume$|account/checkout-resume/|favicon\\.ico$|robots\\.txt$|sitemap\\.xml$|.*\\.(?:png|jpe?g|gif|webp|avif|svg|ico|css|js|mjs|map|woff2?|ttf|eot|mp4|webm|ogg|mp3|pdf|txt|xml|json)$).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
  runtime: 'nodejs',
}

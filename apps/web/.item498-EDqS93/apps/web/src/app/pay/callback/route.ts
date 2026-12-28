import { unifiedReturnLocation } from '@/lib/unified-payment-return'
import type { NextRequest } from 'next/server'
import { buildCallbackRedirectLocation } from '@/lib/store-api'

const CALLBACK_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
} as const

function redirectToReturnPage(request: NextRequest): Response {
  const location = unifiedReturnLocation(request.nextUrl.searchParams) ?? buildCallbackRedirectLocation(request.nextUrl.searchParams)
  return new Response(null, {
    status: 303,
    headers: {
      Location: location,
      ...CALLBACK_HEADERS,
    },
  })
}

export async function POST(request: NextRequest): Promise<Response> {
  // Explicitly discard any cross-site POST form body (e.g., Oceanpayment Hosted Page);
  // settlement verification happens strictly server-side via /store/payment-cards/returns/confirm
  // or authenticated single-order capture.
  return redirectToReturnPage(request)
}

export async function GET(request: NextRequest): Promise<Response> {
  return redirectToReturnPage(request)
}

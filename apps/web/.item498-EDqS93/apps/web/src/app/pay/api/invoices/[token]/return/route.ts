import {
  buildUnifiedInvoicePostReturnResponse,
  INVOICE_PRIVACY_HEADERS,
  isSafeInvoicePaymentPath,
} from '@/lib/invoice-return-redirect'

type Context = { params: Promise<{ token: string }> }

function unavailable() {
  return new Response(null, { status: 404, headers: INVOICE_PRIVACY_HEADERS })
}

// Keep the canonical GET redirect for the slash variant of an invoice URL.
// Next's built-in 308 precedes response headers, so it cannot carry this policy.
export async function GET(request: Request, context: Context): Promise<Response> {
  const { token } = await context.params
  const path = `/pay/${token}`
  if (!isSafeInvoicePaymentPath(path)) return unavailable()
  return new Response(null, {
    status: 308,
    headers: { ...INVOICE_PRIVACY_HEADERS, Location: path + new URL(request.url).search },
  })
}

export async function POST(request: Request, context: Context): Promise<Response> {
  const { token } = await context.params
  return buildUnifiedInvoicePostReturnResponse(`/pay/${encodeURIComponent(token)}`, {
    hasNextActionHeader: request.headers.has('next-action'),
  }) ?? unavailable()
}

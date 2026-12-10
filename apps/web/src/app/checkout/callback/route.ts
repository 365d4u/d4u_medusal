import { handleCheckoutCallbackRedirect } from '@/lib/cart-checkout-bff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  // Explicitly discard any cross-site POST form body from Oceanpayment;
  // settlement verification happens strictly server-side via capability-bound complete/status.
  return handleCheckoutCallbackRedirect(request)
}

export async function GET(request: Request): Promise<Response> {
  return handleCheckoutCallbackRedirect(request)
}

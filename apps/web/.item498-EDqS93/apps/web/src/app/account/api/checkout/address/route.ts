import { handleCheckoutAddress } from '@/lib/cart-checkout-bff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleCheckoutAddress(request)
}

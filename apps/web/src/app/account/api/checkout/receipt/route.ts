import { handleCheckoutReceiptGet } from '@/lib/cart-checkout-bff'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handleCheckoutReceiptGet(request)
}

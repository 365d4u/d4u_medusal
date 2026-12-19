import { handleCheckoutCompletePost } from '@/lib/cart-checkout-bff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleCheckoutCompletePost(request)
}

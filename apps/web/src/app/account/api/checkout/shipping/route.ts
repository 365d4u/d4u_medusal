import {
  handleCheckoutShippingGet,
  handleCheckoutShippingPost,
} from '@/lib/cart-checkout-bff'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handleCheckoutShippingGet(request)
}

export async function POST(request: Request): Promise<Response> {
  return handleCheckoutShippingPost(request)
}

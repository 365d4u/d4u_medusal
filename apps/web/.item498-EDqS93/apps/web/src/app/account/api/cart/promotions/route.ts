import {
  handleCartAddPromotion,
  handleCartRemovePromotion,
} from '@/lib/cart-checkout-bff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleCartAddPromotion(request)
}

export async function DELETE(request: Request): Promise<Response> {
  return handleCartRemovePromotion(request)
}

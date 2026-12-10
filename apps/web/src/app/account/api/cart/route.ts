import { handleCartDelete, handleCartGet } from '@/lib/cart-checkout-bff'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handleCartGet(request)
}

export async function DELETE(request: Request): Promise<Response> {
  return handleCartDelete(request)
}

import {
  handleCartDeleteItem,
  handleCartUpdateItem,
} from '@/lib/cart-checkout-bff'

export const dynamic = 'force-dynamic'

export async function PATCH(
  request: Request,
  context: { params: Promise<{ lineId: string }> }
): Promise<Response> {
  const { lineId } = await context.params
  return handleCartUpdateItem(request, { lineId })
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ lineId: string }> }
): Promise<Response> {
  const { lineId } = await context.params
  return handleCartDeleteItem(request, { lineId })
}

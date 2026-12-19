import { handleOrderCenterAction } from '@/lib/order-center-bff'

export const dynamic = 'force-dynamic'

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  const { id } = await context.params
  return handleOrderCenterAction(request, { id })
}

import { handleOrderCenterDetail } from '@/lib/order-center-bff'

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  const { id } = await context.params
  return handleOrderCenterDetail(request, { id })
}

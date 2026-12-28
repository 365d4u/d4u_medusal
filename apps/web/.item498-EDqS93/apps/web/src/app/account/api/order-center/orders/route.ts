import { handleOrderCenterList } from '@/lib/order-center-bff'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handleOrderCenterList(request)
}

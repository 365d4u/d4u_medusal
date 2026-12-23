import { handleUnifiedOrdersList } from '@/lib/unified-orders-bff'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handleUnifiedOrdersList(request)
}

import { handleDailyShipmentsQuery } from '@/lib/daily-shipments'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  return handleDailyShipmentsQuery(request)
}

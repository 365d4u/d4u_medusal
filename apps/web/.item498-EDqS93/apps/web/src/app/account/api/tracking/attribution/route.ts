import { handleTrackingAttributionPost } from '@/lib/tracking/bff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleTrackingAttributionPost(request)
}

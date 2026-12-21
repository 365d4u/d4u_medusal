import { handleContactChannelsQuery } from '@/lib/runtime-config-bff'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  return handleContactChannelsQuery(request)
}

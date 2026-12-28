import { handleSmsRotationQuery } from '@/lib/runtime-config-bff'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  return handleSmsRotationQuery(request)
}

import { handleAccountSession } from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handleAccountSession(request)
}

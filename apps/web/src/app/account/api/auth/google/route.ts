import { handleBffGoogleLogin } from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleBffGoogleLogin(request)
}

import { handleSelfServeDeposit } from '@/lib/self-serve-deposit-bff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleSelfServeDeposit(request)
}

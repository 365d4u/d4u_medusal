import { handleGuestDeposit } from '@/lib/guest-deposit-bff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleGuestDeposit(request)
}

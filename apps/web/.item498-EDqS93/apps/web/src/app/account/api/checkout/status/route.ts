import { checkoutStatus } from '@/lib/unified-payment-bff'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return checkoutStatus(request)
}

import { proxyUnifiedPayment } from '@/lib/unified-payment-bff'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return proxyUnifiedPayment(request, (await context.params).path)
}
export const POST = GET

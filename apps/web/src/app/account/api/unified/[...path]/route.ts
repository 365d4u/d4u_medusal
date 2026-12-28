import { proxyUnifiedPayment } from '@/lib/unified-payment-bff'

export async function GET(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return proxyUnifiedPayment(request, (await context.params).path, {}, true)
}

export async function POST(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return proxyUnifiedPayment(request, (await context.params).path, {}, true)
}

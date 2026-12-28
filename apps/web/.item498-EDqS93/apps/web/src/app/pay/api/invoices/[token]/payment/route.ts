import type { NextRequest } from 'next/server'
import { proxyInvoicePayment } from '@/lib/invoice-bff'

export const dynamic = 'force-dynamic'

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ token: string }> }
): Promise<Response> {
  const { token } = await context.params
  return proxyInvoicePayment(request, token)
}

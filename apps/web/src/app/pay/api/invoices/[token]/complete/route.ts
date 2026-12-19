import type { NextRequest } from 'next/server'
import { proxyInvoiceComplete } from '@/lib/invoice-bff'

export const dynamic = 'force-dynamic'

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ token: string }> }
): Promise<Response> {
  const { token } = await context.params
  return proxyInvoiceComplete(request, token)
}

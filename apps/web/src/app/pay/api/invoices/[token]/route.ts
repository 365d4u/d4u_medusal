import type { NextRequest } from 'next/server'
import { proxyInvoiceGet } from '@/lib/invoice-bff'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ token: string }> }
): Promise<Response> {
  const { token } = await context.params
  return proxyInvoiceGet(request, token)
}

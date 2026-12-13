import type { NextRequest } from 'next/server'
import { handleLegacyInvoiceRedirect } from '@/lib/invoice-bff'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ number: string; key: string }> }
): Promise<Response> {
  const { number, key } = await context.params
  return handleLegacyInvoiceRedirect(request, { number, key })
}

export const POST = GET

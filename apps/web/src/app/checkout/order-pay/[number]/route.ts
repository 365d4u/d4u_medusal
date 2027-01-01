import { unifiedInvoiceEnabled } from '@/lib/unified-payment-bff'
import type { NextRequest } from 'next/server'
import { handleLegacyInvoiceRedirect } from '@/lib/invoice-bff'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ number: string }> }
): Promise<Response> {
  const { number } = await context.params
  const key = request.nextUrl.searchParams.get('key') ?? ''
  return handleLegacyInvoiceRedirect(
    request,
    { number, key },
    { unified: await unifiedInvoiceEnabled({ number }) }
  )
}

export const POST = GET

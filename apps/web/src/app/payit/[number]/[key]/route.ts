import { unifiedInvoiceEnabled } from '@/lib/unified-payment-bff'
import type { NextRequest } from 'next/server'
import { handleLegacyInvoiceRedirect } from '@/lib/invoice-bff'

export const dynamic = 'force-dynamic'

// GET and HEAD render the invoice through the checked internal rewrite in middleware.
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ number: string; key: string }> }
): Promise<Response> {
  const { number, key } = await context.params
  return handleLegacyInvoiceRedirect(request, { number, key }, { unified: await unifiedInvoiceEnabled({ number }) })
}

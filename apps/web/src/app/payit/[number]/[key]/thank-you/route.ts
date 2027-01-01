import type { NextRequest } from 'next/server'
import { handleLegacyInvoiceThankYou } from '@/lib/legacy-storefront-compat'
import { unifiedInvoiceEnabled } from '@/lib/unified-payment-bff'

export const dynamic = 'force-dynamic'

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ number: string; key: string }> }
): Promise<Response> {
  const { number, key } = await context.params
  return handleLegacyInvoiceThankYou(
    { number, key },
    { unified: await unifiedInvoiceEnabled({ number }) }
  )
}

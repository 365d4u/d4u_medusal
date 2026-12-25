import { unifiedCardEnabled, unifiedInvoiceEnabled } from '@/lib/unified-payment-bff'
import { handleCheckoutDraft } from '@/lib/checkout-draft-bff'

export const dynamic = 'force-dynamic'

export function POST(request: Request) {
  return handleCheckoutDraft(request, { unifiedCardEnabled, unifiedInvoiceEnabled })
}

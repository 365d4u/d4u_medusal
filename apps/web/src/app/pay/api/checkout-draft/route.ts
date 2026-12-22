import { handleCheckoutDraft } from '@/lib/checkout-draft-bff'

export const dynamic = 'force-dynamic'

export function POST(request: Request) {
  return handleCheckoutDraft(request)
}

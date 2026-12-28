import { handleOrderPaymentIntentCapture } from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; intentId: string }> }
): Promise<Response> {
  const { id, intentId } = await context.params
  return handleOrderPaymentIntentCapture(request, { id, intentId })
}

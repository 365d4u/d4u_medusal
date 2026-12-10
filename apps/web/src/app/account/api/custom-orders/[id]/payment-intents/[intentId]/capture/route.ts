import {
  proxyAuthenticatedMedusa,
  readAllowedJsonBody,
  validateMutationRequest,
  validatePathId,
} from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; intentId: string }> }
): Promise<Response> {
  const csrfError = validateMutationRequest(request, { requireJson: true })
  if (csrfError) return csrfError

  const { id, intentId } = await context.params
  const orderIdCheck = validatePathId(id, 'id')
  if (!orderIdCheck.ok) return orderIdCheck.response

  const intentIdCheck = validatePathId(intentId, 'intentId')
  if (!intentIdCheck.ok) return intentIdCheck.response

  const parsedBody = await readAllowedJsonBody(request, [])
  if (!parsedBody.ok) return parsedBody.response

  return proxyAuthenticatedMedusa(request, {
    method: 'POST',
    upstreamPath: `/store/custom-orders/payment-intents/${encodeURIComponent(intentIdCheck.value)}/capture`,
    body: {},
  })
}

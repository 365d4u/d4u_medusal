import {
  proxyAuthenticatedMedusa,
  readAllowedJsonBody,
  validateMutationRequest,
  validatePathId,
} from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function POST(
  request: Request,
  context: { params: Promise<{ intentId: string }> }
): Promise<Response> {
  const csrfError = validateMutationRequest(request, { requireJson: true })
  if (csrfError) return csrfError

  const { intentId } = await context.params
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

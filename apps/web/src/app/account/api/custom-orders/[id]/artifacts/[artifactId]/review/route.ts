import {
  proxyAuthenticatedMedusa,
  readAllowedJsonBody,
  validateMutationRequest,
  validatePathId,
} from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

const REVIEW_ALLOWED_FIELDS = ['decision', 'review_note'] as const

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; artifactId: string }> }
): Promise<Response> {
  const csrfError = validateMutationRequest(request, { requireJson: true })
  if (csrfError) return csrfError

  const { id, artifactId } = await context.params
  const orderIdCheck = validatePathId(id, 'id')
  if (!orderIdCheck.ok) return orderIdCheck.response

  const artifactIdCheck = validatePathId(artifactId, 'artifactId')
  if (!artifactIdCheck.ok) return artifactIdCheck.response

  const parsedBody = await readAllowedJsonBody(request, REVIEW_ALLOWED_FIELDS)
  if (!parsedBody.ok) return parsedBody.response

  return proxyAuthenticatedMedusa(request, {
    method: 'POST',
    upstreamPath: `/store/custom-orders/${encodeURIComponent(orderIdCheck.value)}/artifacts/${encodeURIComponent(artifactIdCheck.value)}/review`,
    body: parsedBody.body,
  })
}

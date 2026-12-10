import {
  proxyAuthenticatedMedusa,
  readAllowedJsonBody,
  validateMutationRequest,
} from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  const csrfError = validateMutationRequest(request, { requireJson: true })
  if (csrfError) return csrfError

  const parsedBody = await readAllowedJsonBody(request, [])
  if (!parsedBody.ok) return parsedBody.response

  return proxyAuthenticatedMedusa(request, {
    method: 'POST',
    upstreamPath: '/store/account/password/otp',
    body: {},
  })
}

import {
  proxyAuthenticatedMedusa,
  readAllowedJsonBody,
  validateMutationRequest,
} from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

const PATCH_ALLOWED_FIELDS = ['first_name', 'last_name', 'phone'] as const

export async function GET(request: Request): Promise<Response> {
  return proxyAuthenticatedMedusa(request, {
    method: 'GET',
    upstreamPath: '/store/account/profile',
  })
}

export async function PATCH(request: Request): Promise<Response> {
  const csrfError = validateMutationRequest(request, { requireJson: true })
  if (csrfError) return csrfError

  const parsedBody = await readAllowedJsonBody(request, PATCH_ALLOWED_FIELDS)
  if (!parsedBody.ok) return parsedBody.response

  return proxyAuthenticatedMedusa(request, {
    method: 'PATCH',
    upstreamPath: '/store/account/profile',
    body: parsedBody.body,
  })
}

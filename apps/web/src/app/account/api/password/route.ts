import {
  proxyAuthenticatedMedusa,
  readAllowedJsonBody,
  validateMutationRequest,
} from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

// Client never supplies keep_refresh_token; BFF always injects the live HttpOnly refresh cookie.
const ALLOWED_FIELDS = ['current_password', 'code', 'new_password'] as const

export async function POST(request: Request): Promise<Response> {
  const csrfError = validateMutationRequest(request, { requireJson: true })
  if (csrfError) return csrfError

  const parsedBody = await readAllowedJsonBody(request, ALLOWED_FIELDS)
  if (!parsedBody.ok) return parsedBody.response

  return proxyAuthenticatedMedusa(request, {
    method: 'POST',
    upstreamPath: '/store/account/password',
    buildBody: ({ refreshToken }) => ({
      ...parsedBody.body,
      ...(refreshToken ? { keep_refresh_token: refreshToken } : {}),
    }),
  })
}

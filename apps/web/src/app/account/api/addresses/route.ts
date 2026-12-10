import {
  proxyAuthenticatedMedusa,
  readAllowedJsonBody,
  validateMutationRequest,
} from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

const ADDRESS_ALLOWED_FIELDS = [
  'address_1',
  'address_2',
  'city',
  'province',
  'postal_code',
  'country_code',
  'first_name',
  'last_name',
  'phone',
  'company',
  'address_name',
  'is_default_shipping',
  'is_default_billing',
] as const

export async function GET(request: Request): Promise<Response> {
  return proxyAuthenticatedMedusa(request, {
    method: 'GET',
    upstreamPath: '/store/account/addresses',
  })
}

export async function POST(request: Request): Promise<Response> {
  const csrfError = validateMutationRequest(request, { requireJson: true })
  if (csrfError) return csrfError

  const parsedBody = await readAllowedJsonBody(request, ADDRESS_ALLOWED_FIELDS)
  if (!parsedBody.ok) return parsedBody.response

  return proxyAuthenticatedMedusa(request, {
    method: 'POST',
    upstreamPath: '/store/account/addresses',
    body: parsedBody.body,
  })
}

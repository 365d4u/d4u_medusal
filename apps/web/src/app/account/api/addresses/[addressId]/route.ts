import {
  proxyAuthenticatedMedusa,
  readAllowedJsonBody,
  validateMutationRequest,
  validatePathId,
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

export async function PATCH(
  request: Request,
  context: { params: Promise<{ addressId: string }> }
): Promise<Response> {
  const csrfError = validateMutationRequest(request, { requireJson: true })
  if (csrfError) return csrfError

  const { addressId } = await context.params
  const idCheck = validatePathId(addressId, 'addressId')
  if (!idCheck.ok) return idCheck.response

  const parsedBody = await readAllowedJsonBody(request, ADDRESS_ALLOWED_FIELDS)
  if (!parsedBody.ok) return parsedBody.response

  return proxyAuthenticatedMedusa(request, {
    method: 'PATCH',
    upstreamPath: `/store/account/addresses/${encodeURIComponent(idCheck.value)}`,
    body: parsedBody.body,
  })
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ addressId: string }> }
): Promise<Response> {
  const csrfError = validateMutationRequest(request, { requireJson: false })
  if (csrfError) return csrfError

  const { addressId } = await context.params
  const idCheck = validatePathId(addressId, 'addressId')
  if (!idCheck.ok) return idCheck.response

  return proxyAuthenticatedMedusa(request, {
    method: 'DELETE',
    upstreamPath: `/store/account/addresses/${encodeURIComponent(idCheck.value)}`,
  })
}

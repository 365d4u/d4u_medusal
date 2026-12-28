import {
  proxyAuthenticatedMedusa,
  readAllowedJsonBody,
  validateMutationRequest,
  validatePathId,
} from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

const PAYMENT_INTENT_ALLOWED_FIELDS = [
  'payment_provider',
  'payment_mode',
  'currency_code',
  'amount_cents',
  'expected_version',
  'idempotency_key',
  'return_path',
  'billing_address',
] as const

const SAFE_IDEMPOTENCY_HEADER = /^[A-Za-z0-9_.:-]{1,128}$/

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  const csrfError = validateMutationRequest(request, { requireJson: true })
  if (csrfError) return csrfError

  const { id } = await context.params
  const idCheck = validatePathId(id, 'id')
  if (!idCheck.ok) return idCheck.response

  const parsedBody = await readAllowedJsonBody(
    request,
    PAYMENT_INTENT_ALLOWED_FIELDS
  )
  if (!parsedBody.ok) return parsedBody.response

  const rawIdempotency = request.headers.get('idempotency-key')?.trim()
  const extraUpstreamHeaders: Record<string, string> = {}
  if (rawIdempotency && SAFE_IDEMPOTENCY_HEADER.test(rawIdempotency)) {
    extraUpstreamHeaders['Idempotency-Key'] = rawIdempotency
  }

  return proxyAuthenticatedMedusa(request, {
    method: 'POST',
    upstreamPath: `/store/custom-orders/${encodeURIComponent(idCheck.value)}/payment-intents`,
    body: parsedBody.body,
    extraUpstreamHeaders,
  })
}

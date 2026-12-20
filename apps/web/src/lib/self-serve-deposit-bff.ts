import { SELF_SERVE_DEPOSIT_FIELDS } from '../../../../packages/contracts/src/self-serve-deposit.ts'
import {
  jsonBffResponse,
  proxyAuthenticatedMedusa,
  readAllowedJsonBody,
  validateMutationRequest,
  type BffRuntimeOptions,
} from './bff-auth.ts'

export const SAFE_SELF_SERVE_IDEMPOTENCY_HEADER = /^[A-Za-z0-9_.:-]{1,128}$/

/**
 * Authenticated BFF handler for `POST /account/api/custom-orders/self-serve-deposit`.
 * - Enforces same-origin CSRF check and strict `application/json` Content-Type.
 * - Rejects any request key outside `SELF_SERVE_DEPOSIT_FIELDS`.
 * - Validates and forwards `Idempotency-Key` header when supplied.
 * - Proxies to `POST /store/custom-orders/self-serve-deposit` using `/account`-scoped
 *   HttpOnly session cookies (with automatic single-flight token refresh), preserving
 *   HTTP status, JSON payload (`card_token`, `pay_path`), `Cache-Control: no-store`,
 *   `Referrer-Policy: no-referrer`, and `Retry-After` on 429.
 */
export async function handleSelfServeDeposit(
  request: Request,
  runtime: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: runtime.env,
  })
  if (csrfError) return csrfError

  const parsedBody = await readAllowedJsonBody(
    request,
    SELF_SERVE_DEPOSIT_FIELDS
  )
  if (!parsedBody.ok) return parsedBody.response

  const rawIdempotencyHeader = request.headers.get('idempotency-key')
  const extraUpstreamHeaders: Record<string, string> = {}
  if (rawIdempotencyHeader !== null) {
    const trimmed = rawIdempotencyHeader.trim()
    if (!trimmed || !SAFE_SELF_SERVE_IDEMPOTENCY_HEADER.test(trimmed)) {
      return jsonBffResponse(
        {
          code: 'IDEMPOTENCY_KEY_REQUIRED',
          message: 'A valid idempotency key is required.',
        },
        { status: 400 }
      )
    }
    extraUpstreamHeaders['Idempotency-Key'] = trimmed
  }

  return proxyAuthenticatedMedusa(request, {
    method: 'POST',
    upstreamPath: '/store/custom-orders/self-serve-deposit',
    body: parsedBody.body,
    extraUpstreamHeaders,
    ...runtime,
  })
}

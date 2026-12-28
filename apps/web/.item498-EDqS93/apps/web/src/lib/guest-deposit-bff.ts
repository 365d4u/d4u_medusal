import { randomBytes } from 'node:crypto'
import { GUEST_DEPOSIT_FIELDS, assertGuestDepositRequest } from '../../../../packages/contracts/src/self-serve-deposit.ts'
import {
  buildForwardedClientHeaders, fetchUpstreamJsonWithTimeout, isSecureCookieRequest,
  jsonBffResponse, parseCookieHeader, readAllowedJsonBody, resolveBffUpstreamConfig,
  validateMutationRequest, type BffRuntimeOptions,
} from './bff-auth.ts'
import { validateSelfServeDepositResponse } from './self-serve-deposit.ts'

const cookieName = 'd4u_guest_deposit'
const cookiePath = '/pay/api/self-serve-deposit'
const publicErrors = new Set([
  'RATE_LIMITED', 'CARD_EXPIRED', 'PAYMENT_CONFLICT', 'NOT_FOUND',
  'DEPOSIT_NOT_CONFIGURED', 'NOT_CUSTOM_QUOTE_PRODUCT', 'SELF_SERVE_DEPOSIT_DISABLED',
  'INVALID_CUSTOMER_EMAIL', 'INVALID_DRAFT_REQUEST', 'IDEMPOTENCY_KEY_REQUIRED',
])

export async function handleGuestDeposit(request: Request, runtime: BffRuntimeOptions = {}) {
  const csrf = validateMutationRequest(request, { requireJson: true, env: runtime.env })
  if (csrf) return csrf
  const parsed = await readAllowedJsonBody(request, GUEST_DEPOSIT_FIELDS, 8192)
  if (!parsed.ok) return parsed.response
  let body
  try {
    body = assertGuestDepositRequest(parsed.body, request.headers.get('idempotency-key') ?? undefined)
  } catch (error) {
    const code = (error as { code?: string }).code
    return jsonBffResponse({ code: code && publicErrors.has(code) ? code : 'INVALID_DRAFT_REQUEST' }, { status: 400 })
  }
  const config = resolveBffUpstreamConfig(runtime.env)
  if (!config.ok) return config.response
  const { backendUrl, publishableKey } = config.config
  const prior = parseCookieHeader(request.headers.get('cookie'))[cookieName]
  const session = prior && /^[\w-]{43}$/.test(prior) ? prior : randomBytes(32).toString('base64url')
  const secure = isSecureCookieRequest(request, runtime.env) ? '; Secure' : ''
  const setCookies = [`${cookieName}=${session}; Path=${cookiePath}; Max-Age=86400; HttpOnly; SameSite=Lax${secure}`]
  try {
    // Do not forward Authorization, raw cookies or caller-supplied session headers.
    const result = await fetchUpstreamJsonWithTimeout(runtime.fetchImpl ?? fetch, backendUrl + '/store/guest-deposits', {
      method: 'POST', cache: 'no-store', redirect: 'error',
      headers: buildForwardedClientHeaders(request, {
        'Content-Type': 'application/json',
        'x-publishable-api-key': publishableKey,
        'x-d4u-deposit-session': session,
        'Idempotency-Key': body.idempotency_key,
      }, runtime.env),
      body: JSON.stringify(body),
    }, { timeoutMs: runtime.timeoutMs, maxResponseBytes: 8192 })
    if (result.status === 201) {
      const valid = validateSelfServeDepositResponse(result.body)
      if (valid.ok) {
        const { card_token, pay_path, card_id, draft_id } = valid.data
        return jsonBffResponse({ card_token, pay_path, card_id, draft_id }, { status: 201, setCookies })
      }
    } else if (result.status >= 400) {
      const retry = result.headers.get('retry-after')
      const code = typeof result.body.code === 'string' && publicErrors.has(result.body.code)
        ? result.body.code : 'DEPOSIT_UNAVAILABLE'
      return jsonBffResponse({ code }, {
        status: result.status, setCookies,
        extraHeaders: result.status === 429 && retry && /^\d+$/.test(retry) ? { 'Retry-After': retry } : {},
      })
    }
  } catch {
    // Preserve the browser credential even when the upstream response is lost.
  }
  return jsonBffResponse({ code: 'DEPOSIT_UNAVAILABLE' }, { status: 502, setCookies })
}

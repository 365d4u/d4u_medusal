import {
  unifiedConfirmSchema, unifiedCreateSchema, unifiedPaymentIntentResponseSchema,
  unifiedResolveResponseSchema, unifiedResolveSchema,
} from '@d4u/contracts/unified-payment'
import { isUnifiedInvoiceToken } from '@d4u/contracts/invoice-token'
import { executeAuthenticatedMedusa, readAuthCookies, isSecureCookieRequest, parseCookieHeader, readJsonObjectBody, validateMutationRequest } from './bff-auth.ts'
import {
  fetchAnonymousPayment, INVOICE_PRIVACY_HEADERS, paymentVisitorHeaders, type InvoiceBffOptions,
} from './invoice-bff.ts'

// Backend owns the rollout. A web-only switch can veto it, never turn on a disabled backend.
export const unifiedInvoiceEnabled = (options: InvoiceBffOptions = {}) => enabled('invoice', options)
export const unifiedCardEnabled = (options: InvoiceBffOptions = {}) => enabled('card', options)

async function enabled(kind: 'card' | 'invoice', options: InvoiceBffOptions) {
  const env = options.env ?? process.env
  if ((kind === 'invoice' ? env.UNIFIED_PAYMENT_INVOICE_ENABLED : env.UNIFIED_PAYMENT_CARD_ENABLED) === 'false') return false
  const result = await fetchAnonymousPayment('/store/payments/capabilities', { method: 'GET' },
    { timeoutMs: 2500, ...options })
  return result.ok && result.status === 200 && result.data.version === 1 && result.data[kind] === true
}

const cardPattern = /^[\w-]{43}$/
const refPattern = /^upi_[\w-]{1,150}$/
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: INVOICE_PRIVACY_HEADERS })
const failure = (status: number, code = 'PAYMENT_UNAVAILABLE') => json({ code }, status)

function credentials(request: Request, ref: string) {
  if (!refPattern.test(ref)) return
  const cookie = parseCookieHeader(request.headers.get('cookie'))['pay_' + ref]
  const [cap, rt, token] = (cookie || '').split('|')
  if (!/^upc_[\w-]{43}$/.test(cap) || !/^urt_[\w-]{43}$/.test(rt)) return
  return { cap, rt, token }
}

export async function proxyUnifiedPayment(request: Request, parts: string[], options: InvoiceBffOptions = {}, account = false) {
  const path = parts.join('/')
  const ref = parts[1]
  const read = request.method === 'GET'
  const entry = path === 'resolve' || path === 'intents'
  const confirm = path === 'returns/confirm'
  const scoped = parts[0] === 'intents' && refPattern.test(ref) &&
    (read ? parts.length === 2 : parts.length === 3 && ['cancel', 'verify'].includes(parts[2]))
  if (parts.some(p => p.includes('/')) || (!scoped && (read || !(entry || confirm))) ||
      (!read && request.method !== 'POST')) return failure(404, 'PAYMENT_NOT_FOUND')

  const headers: Record<string, string> = paymentVisitorHeaders(request, options.env)
  let body: Record<string, unknown> | undefined
  let resumeToken = ''
  let authenticated = false
  if (account && !entry) return failure(404, 'PAYMENT_NOT_FOUND')
  if (!read) {
    const invalid = validateMutationRequest(request, { env: options.env })
    if (invalid) return invalid
    const raw = await readJsonObjectBody(request)
    if (!raw.ok) return raw.response
    if (entry) {
      const parsed = (path === 'resolve' ? unifiedResolveSchema : unifiedCreateSchema).safeParse(raw.body)
      if (!parsed.success) return failure(422, 'INVALID_PAYMENT_REQUEST')
      const target = parsed.data.target
      if (target.kind === 'cart' || (target.kind === 'custom_order' && !account)) return failure(404, 'PAYMENT_NOT_FOUND')
      if (account) {
        if (target.kind !== 'custom_order' && target.kind !== 'self_serve_deposit') return failure(404, 'PAYMENT_NOT_FOUND')
        const auth = readAuthCookies(request)
        authenticated = !!(auth.accessToken || auth.refreshToken)
        if (!authenticated && target.kind === 'custom_order') return failure(401, 'AUTH_REQUIRED')
      }
      const canEnter = target.kind === 'invoice' || target.kind === 'legacy_invoice' ? unifiedInvoiceEnabled : unifiedCardEnabled
      if (!await canEnter(options)) return failure(409, 'PAYMENT_DISABLED')
      body = parsed.data
      if (path === 'intents') {
        const key = request.headers.get('idempotency-key') ?? ''
        if (!/^[\w-]{16,128}$/.test(key)) return failure(400, 'IDEMPOTENCY_KEY_REQUIRED')
        headers['Idempotency-Key'] = key
        body.platform = 'web'
        if (target.kind === 'invoice' || target.kind === 'payment_card') resumeToken = target.token
      }
    } else if (confirm) {
      const cookie = credentials(request, String(raw.body.intent_id))
      const parsed = unifiedConfirmSchema.safeParse({ ...raw.body, platform: 'web',
        return_token: raw.body.return_token ?? cookie?.rt })
      if (!parsed.success) return failure(404, 'PAYMENT_NOT_FOUND')
      body = parsed.data
    } else body = {}
  }
  if (scoped) {
    const cookie = credentials(request, ref)
    if (!cookie) return failure(404, 'PAYMENT_NOT_FOUND')
    headers['x-unified-payment-capability'] = cookie.cap
  }

  // Account cookies are scoped to /account. Never forward them on bearer-link reads or returns.
  const upstreamPath = '/store/payments/' + path
  const member = authenticated ? await executeAuthenticatedMedusa(request, {
    timeoutMs: 45_000, ...options, upstreamPath, method: 'POST', body, extraUpstreamHeaders: headers,
  }) : null
  function respond(response: Response) {
    for (const cookie of member?.setCookies ?? []) response.headers.append('Set-Cookie', cookie)
    return response
  }
  const result = member ? { ok: true as const, data: member.body, status: member.status }
    : await fetchAnonymousPayment(upstreamPath, {
    method: read ? 'GET' : 'POST', body, extraHeaders: headers,
  }, { timeoutMs: 45_000, ...options })
  if (!result.ok) return failure(503)
  if (result.status < 200 || result.status >= 300) {
    const code = String(result.data.code)
    return respond(failure(result.status, /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : undefined))
  }
  if (path === 'resolve') {
    const resolved = unifiedResolveResponseSchema.safeParse(result.data)
    if (!resolved.success) return failure(502)
    const current = resolved.data.current
    if (current) {
      delete current.capability_token
      delete current.return_token
      delete current.deposit_card_token
    }
    return respond(json(resolved.data))
  }
  const parsed = unifiedPaymentIntentResponseSchema.safeParse(result.data)
  if (!parsed.success || (scoped && parsed.data.ref !== ref) ||
      (confirm && body?.intent_id && parsed.data.ref !== body.intent_id)) return failure(502)
  const { capability_token, return_token, deposit_card_token, cancel_path, ...view } = parsed.data
  const own = credentials(request, view.ref)
  const resume = confirm && own?.token && own.rt === body?.return_token &&
    ((view.target_type === 'invoice' && isUnifiedInvoiceToken(own.token)) ||
      (view.target_type === 'payment_card' && cardPattern.test(own.token)))
  const response = json({ ...view, ...(resume && { resume_path: '/pay/' + own.token }) }, result.status)
  if (path === 'intents' && capability_token && return_token && refPattern.test(view.ref)) {
    if (view.target_type === 'payment_card' && deposit_card_token) resumeToken = deposit_card_token
    const value = encodeURIComponent([capability_token, return_token, resumeToken].join('|'))
    const secure = isSecureCookieRequest(request, options.env) ? '; Secure' : ''
    response.headers.set('Set-Cookie', 'pay_' + view.ref + '=' + value +
      '; Path=/pay/api/unified; Max-Age=7200; HttpOnly; SameSite=Lax' + secure)
  }
  return respond(response)
}

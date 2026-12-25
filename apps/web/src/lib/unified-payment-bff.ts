import {
  unifiedConfirmSchema, unifiedCreateSchema, unifiedPaymentIntentResponseSchema,
  unifiedResolveResponseSchema, unifiedResolveSchema,
} from '@d4u/contracts/unified-payment'
import { isUnifiedInvoiceToken } from '@d4u/contracts/invoice-token'
import { isSecureCookieRequest, parseCookieHeader, readJsonObjectBody, validateMutationRequest } from './bff-auth.ts'
import {
  fetchAnonymousPayment, INVOICE_PRIVACY_HEADERS, paymentVisitorHeaders, type InvoiceBffOptions,
} from './invoice-bff.ts'

// Backend owns the rollout. A web-only switch can veto it, never turn on a disabled backend.
export async function unifiedInvoiceEnabled(options: InvoiceBffOptions = {}) {
  const env = options.env ?? process.env
  if (env.UNIFIED_PAYMENT_INVOICE_ENABLED === 'false') return false
  const result = await fetchAnonymousPayment('/store/payments/capabilities', { method: 'GET' },
    { timeoutMs: 2500, ...options })
  return result.ok && result.status === 200 && result.data.version === 1 && result.data.invoice === true
}

const refPattern = /^upi_[\w-]{1,150}$/
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: INVOICE_PRIVACY_HEADERS })
const failure = (status: number, code = 'PAYMENT_UNAVAILABLE') => json({ code }, status)

function credentials(request: Request, ref: string) {
  if (!refPattern.test(ref)) return
  const cookie = parseCookieHeader(request.headers.get('cookie'))['pay_' + ref]
  const [cap, rt, invoice] = (cookie || '').split('|')
  if (!/^upc_[\w-]{43}$/.test(cap) || !/^urt_[\w-]{43}$/.test(rt)) return
  return { cap, rt, invoice: isUnifiedInvoiceToken(invoice) ? invoice : undefined }
}

export async function proxyUnifiedPayment(request: Request, parts: string[], options: InvoiceBffOptions = {}) {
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
  let invoice = ''
  if (!read) {
    const invalid = validateMutationRequest(request, { env: options.env })
    if (invalid) return invalid
    const raw = await readJsonObjectBody(request)
    if (!raw.ok) return raw.response
    if (entry) {
      const parsed = (path === 'resolve' ? unifiedResolveSchema : unifiedCreateSchema).safeParse(raw.body)
      if (!parsed.success) return failure(422, 'INVALID_PAYMENT_REQUEST')
      const target = parsed.data.target
      if (target.kind !== 'invoice' && target.kind !== 'legacy_invoice') return failure(404, 'PAYMENT_NOT_FOUND')
      if (!await unifiedInvoiceEnabled(options)) return failure(409, 'PAYMENT_DISABLED')
      body = parsed.data
      if (path === 'intents') {
        const key = request.headers.get('idempotency-key') ?? ''
        if (!/^[\w-]{16,128}$/.test(key)) return failure(400, 'IDEMPOTENCY_KEY_REQUIRED')
        headers['Idempotency-Key'] = key
        body.platform = 'web'
        if (target.kind === 'invoice') invoice = target.token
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

  const result = await fetchAnonymousPayment('/store/payments/' + path, {
    method: read ? 'GET' : 'POST', body, extraHeaders: headers,
  }, { timeoutMs: 45_000, ...options })
  if (!result.ok) return failure(503)
  if (result.status < 200 || result.status >= 300) {
    const code = String(result.data.code)
    return failure(result.status, /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : undefined)
  }
  if (path === 'resolve') {
    const resolved = unifiedResolveResponseSchema.safeParse(result.data)
    if (!resolved.success) return failure(502)
    const current = resolved.data.current
    if (current) {
      delete current.capability_token
      delete current.return_token
    }
    return json(resolved.data)
  }
  const parsed = unifiedPaymentIntentResponseSchema.safeParse(result.data)
  if (!parsed.success || (scoped && parsed.data.ref !== ref) ||
      (confirm && body?.intent_id && parsed.data.ref !== body.intent_id)) return failure(502)
  const { capability_token, return_token, cancel_path, ...view } = parsed.data
  const own = credentials(request, view.ref)
  const resume = confirm && own?.invoice && view.target_type === 'invoice' && own.rt === body?.return_token
  const response = json({ ...view, ...(resume && { resume_path: '/pay/' + own.invoice }) }, result.status)
  if (path === 'intents' && capability_token && return_token && refPattern.test(view.ref)) {
    const value = encodeURIComponent([capability_token, return_token, invoice].join('|'))
    const secure = isSecureCookieRequest(request, options.env) ? '; Secure' : ''
    response.headers.set('Set-Cookie', 'pay_' + view.ref + '=' + value +
      '; Path=/pay/api/unified; Max-Age=7200; HttpOnly; SameSite=Lax' + secure)
  }
  return response
}

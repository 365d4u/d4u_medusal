import {
  unifiedConfirmSchema, unifiedCreateSchema, unifiedPaymentIntentResponseSchema,
  unifiedResolveResponseSchema, unifiedResolveSchema,
} from '@d4u/contracts/unified-payment'
import { isUnifiedInvoiceToken, parseUnifiedInvoiceDisplayId } from '@d4u/contracts/invoice-token'
import { buildCookieTimestamps, buildSetSignedCookieHeader, completedReturnCleanup, handleCheckoutStatusGet, readSignedCartCookie,
  RECEIPT_COOKIE_MAX_AGE_SECONDS, RECEIPT_COOKIE_NAME, resolveCookieSigningSecret } from './cart-checkout-bff.ts'
import { purchaseSignals } from './tracking/types.ts'
import { sha256Hex, executeAuthenticatedMedusa, readAuthCookies, isSecureCookieRequest, parseCookieHeader, readJsonObjectBody, validateMutationRequest } from './bff-auth.ts'
import {
  fetchAnonymousPayment, INVOICE_PRIVACY_HEADERS, paymentVisitorHeaders, type InvoiceBffOptions,
} from './invoice-bff.ts'

export type UnifiedInvoiceOptions = InvoiceBffOptions & {
  number?: string
  token?: string
}

// Backend owns the rollout. A web-only switch can veto it, never turn on a disabled backend,
// except when the backend reports force_invoice=true for a native d4u_invoice target (P0-02).
export async function unifiedInvoiceEnabled(options: UnifiedInvoiceOptions = {}) {
  const env = options.env ?? process.env
  const rawNumber = typeof options.number === 'string' ? options.number.trim() : ''
  const parsedFromToken = !rawNumber && typeof options.token === 'string'
    ? parseUnifiedInvoiceDisplayId(options.token)
    : null
  const displayId = /^[1-9]\d{0,17}$/.test(rawNumber)
    ? rawNumber
    : parsedFromToken !== null
      ? String(parsedFromToken)
      : null

  if (displayId) {
    const result = await fetchAnonymousPayment(
      `/store/payments/capabilities?number=${encodeURIComponent(displayId)}`,
      { method: 'GET' },
      { timeoutMs: 2500, ...options },
    )
    if (!result.ok || result.status !== 200 || result.data.version !== 1) return false
    if (result.data.force_invoice === true) return true
    if (env.UNIFIED_PAYMENT_INVOICE_ENABLED === 'false') return false
    return result.data.invoice === true
  }

  return enabled('invoice', options)
}
export const unifiedCardEnabled = (options: InvoiceBffOptions = {}) => enabled('card', options)

export const unifiedCartEnabled = (options: InvoiceBffOptions = {}) => enabled('cart', options)

async function enabled(kind: 'cart' | 'card' | 'invoice', options: InvoiceBffOptions) {
  const env = options.env ?? process.env
  if (env['UNIFIED_PAYMENT_' + kind.toUpperCase() + '_ENABLED'] === 'false') return false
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
  const cartStatus = account && read && path === 'cart-status'
  const scoped = parts[0] === 'intents' && refPattern.test(ref) &&
    (read ? parts.length === 2 : parts.length === 3 && ['cancel', 'verify'].includes(parts[2]))
  if (parts.some(p => p.includes('/')) || (!scoped && !cartStatus && (read || !(entry || confirm))) ||
      (!read && request.method !== 'POST')) return failure(404, 'PAYMENT_NOT_FOUND')

  const headers: Record<string, string> = paymentVisitorHeaders(request, options.env)
  let body: Record<string, unknown> | undefined
  let resumeToken = ''
  let authenticated = false
  const secret = resolveCookieSigningSecret(request, options.env)
  const bag = secret && readSignedCartCookie(request, secret).payload
  let cart = cartStatus || (account && scoped)
  if (account && confirm) return failure(404, 'PAYMENT_NOT_FOUND')
  if (!read) {
    const invalid = validateMutationRequest(request, { env: options.env })
    if (invalid) return invalid
    const raw = await readJsonObjectBody(request)
    if (!raw.ok) return raw.response
    if (entry) {
      const parsed = (path === 'resolve' ? unifiedResolveSchema : unifiedCreateSchema).safeParse(raw.body)
      if (!parsed.success) return failure(422, 'INVALID_PAYMENT_REQUEST')
      const target = parsed.data.target
      if (target.kind === 'cart') {
        if (!account || !bag || bag.cart_id !== target.cart_id) return failure(404, 'PAYMENT_NOT_FOUND')
        cart = true
        resumeToken = target.cart_id
      } else if (account) {
        if (target.kind !== 'custom_order' && target.kind !== 'self_serve_deposit') return failure(404, 'PAYMENT_NOT_FOUND')
        const auth = readAuthCookies(request)
        authenticated = !!(auth.accessToken || auth.refreshToken)
        if (!authenticated && target.kind === 'custom_order') return failure(401, 'AUTH_REQUIRED')
      }
      else if (target.kind === 'custom_order') return failure(404, 'PAYMENT_NOT_FOUND')
      const allowed = cart
        ? await unifiedCartEnabled(options)
        : target.kind === 'invoice'
          ? await unifiedInvoiceEnabled({ ...options, token: target.token })
          : target.kind === 'legacy_invoice'
            ? await unifiedInvoiceEnabled({ ...options, number: target.number })
            : await unifiedCardEnabled(options)
      if (!allowed) return failure(409, 'PAYMENT_DISABLED')
      body = parsed.data
      if (path === 'intents') {
        const key = request.headers.get('idempotency-key') ?? ''
        if (!/^[\w-]{16,128}$/.test(key)) return failure(400, 'IDEMPOTENCY_KEY_REQUIRED')
        headers['Idempotency-Key'] = key
        body.platform = 'web'
        if (target.kind === 'invoice' || target.kind === 'payment_card') resumeToken = target.token
      }
    } else if (confirm) {
      const id = String(raw.body.intent_id)
      const cookie = credentials(request, id)
      const cartReturn = refPattern.test(id) ? parseCookieHeader(request.headers.get('cookie'))['cart_return_' + id] : undefined
      const parsed = unifiedConfirmSchema.safeParse({ ...raw.body, platform: 'web',
        return_token: raw.body.return_token ?? cookie?.rt ?? cartReturn })
      if (!parsed.success) return failure(404, 'PAYMENT_NOT_FOUND')
      body = parsed.data
    } else body = {}
  }
  if (cart) {
    if (!bag) return failure(404, 'PAYMENT_NOT_FOUND')
    const auth = readAuthCookies(request)
    authenticated = !!(auth.accessToken || auth.refreshToken)
    headers['x-unified-cart-id'] = bag.cart_id
    if (bag.sales_channel_id) headers['x-unified-sales-channel'] = bag.sales_channel_id
  }
  if (scoped) {
    const cookie = credentials(request, ref)
    if (!cookie || (cart && (!bag || cookie.token !== bag.cart_id))) return failure(404, 'PAYMENT_NOT_FOUND')
    headers['x-unified-payment-capability'] = cookie.cap
  }

  // Account cookies are scoped to /account. Never forward them on bearer-link reads or returns.
  const upstreamPath = '/store/payments/' + (cartStatus && bag ? 'carts/' + bag.cart_id + '/status' : path)
  const member = authenticated ? await executeAuthenticatedMedusa(request, {
    timeoutMs: 45_000, ...options, upstreamPath, method: read ? 'GET' : 'POST', body, extraUpstreamHeaders: headers,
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
  if (cartStatus && result.data.current === null) return respond(json({ current: null }))
  if (path === 'resolve') {
    const resolved = unifiedResolveResponseSchema.safeParse(result.data)
    if (!resolved.success || (resolved.data.target_type === 'cart') !== cart ||
        (cart && (!bag || resolved.data.display_ref !== bag.cart_id))) return failure(502)
    const current = resolved.data.current
    if (current) {
      delete current.capability_token
      delete current.return_token
      delete current.deposit_card_token
    }
    return respond(json(resolved.data))
  }
  const parsed = unifiedPaymentIntentResponseSchema.safeParse(cartStatus ? result.data.current : result.data)
  if (!parsed.success || (!confirm && (parsed.data.target_type === 'cart') !== cart) || (scoped && parsed.data.ref !== ref) ||
      (confirm && body?.intent_id && parsed.data.ref !== body.intent_id)) return failure(502)
  const { capability_token, return_token, deposit_card_token, cancel_path, ...view } = parsed.data
  const own = credentials(request, view.ref)
  const resume = confirm && own?.token && own.rt === body?.return_token &&
    ((view.target_type === 'invoice' && isUnifiedInvoiceToken(own.token)) ||
      (view.target_type === 'payment_card' && cardPattern.test(own.token)))
  if (view.target_type === 'cart' && /(?:urt|upc)_/.test(JSON.stringify(view.next_action))) return failure(502)
  const response = json(cartStatus ? { current: view } :
    { ...view, ...(resume && { resume_path: '/pay/' + own.token }) }, result.status)
  if (view.target_type === 'cart' && view.status === 'settled') {
    if (!secret || !view.receipt?.order_id) return failure(502)
    const secure = isSecureCookieRequest(request, options.env)
    const paid = bag && sha256Hex(bag.cart_id) === view.receipt.cart_hash ? bag.cart_id : undefined
    const now = Date.now()
    const receipt = { id: view.receipt.order_id, display_id: view.receipt.display_ref,
      total: (view.amount_cents / 100).toFixed(2), currency_code: view.currency_code, status: 'completed',
      ...(paid && { cart_id: paid }), completed_at: view.receipt.paid_at,
      tracking_purchases: purchaseSignals(view.receipt.tracking_purchases),
      ...buildCookieTimestamps(RECEIPT_COOKIE_MAX_AGE_SECONDS, now) }
    response.headers.append('Set-Cookie', buildSetSignedCookieHeader(RECEIPT_COOKIE_NAME, receipt,
      { maxAge: RECEIPT_COOKIE_MAX_AGE_SECONDS, secure, secret }))
    if (paid) for (const clear of completedReturnCleanup(request, secret, secure, now, paid))
      response.headers.append('Set-Cookie', clear)
  }
  if (path === 'intents' && capability_token && return_token && refPattern.test(view.ref)) {
    if (view.target_type === 'payment_card' && deposit_card_token) resumeToken = deposit_card_token
    const value = encodeURIComponent([capability_token, return_token, resumeToken].join('|'))
    const secure = isSecureCookieRequest(request, options.env) ? '; Secure' : ''
    const attrs = '; Max-Age=7200; HttpOnly; SameSite=Lax' + secure
    response.headers.append('Set-Cookie', 'pay_' + view.ref + '=' + value +
      '; Path=' + (cart ? '/account/api/unified' : '/pay/api/unified') + attrs)
    if (cart) response.headers.append('Set-Cookie', 'cart_return_' + view.ref + '=' + encodeURIComponent(return_token) +
      '; Path=/pay/api/unified/returns' + attrs)
  }
  return respond(response)
}

// The legacy page must still see money in flight after an entry rollback.
// Preserve the original lookup for old backends and unpaid bags.
export async function checkoutStatus(request: Request, options: InvoiceBffOptions = {}) {
  const secret = resolveCookieSigningSecret(request, options.env)
  const bag = secret && readSignedCartCookie(request, secret).payload
  if (bag) {
    const result = await proxyUnifiedPayment(request, ['cart-status'], options, true)
    if (result.ok) {
      const { current } = await result.json()
      if (current && (!current.safe_to_retry || current.status === 'capturing')) {
        return Response.json({ cart_id: bag.cart_id, unified: current }, { headers: result.headers })
      }
    }
  }
  return handleCheckoutStatusGet(request, options)
}

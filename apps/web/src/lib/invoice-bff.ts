import { BlockList, isIP } from 'node:net'
import { isUnifiedInvoiceToken, parseUnifiedInvoiceDisplayId } from '../../../../packages/contracts/src/invoice-token.ts'
import {
  isExactJsonContentType,
  visitorHeaders,
  validateMutationRequest,
  readJsonObjectBody,
  MAX_BFF_JSON_BODY_BYTES,
  MAX_UPSTREAM_PROXY_RESPONSE_BYTES,
  readBoundedText,
  resolveBffUpstreamConfig,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
} from './bff-auth.ts'
import {
  INVOICE_PRIVACY_HEADERS,
  isSafeInvoicePaymentPath,
  isValidLegacyInvoiceKey,
} from './invoice-return-redirect.ts'

export {
  INVOICE_PRIVACY_HEADERS,
  isSafeInvoicePaymentPath,
  isValidLegacyInvoiceKey,
}

const INVOICE_UPSTREAM_TIMEOUT_MS = 30_000
const INVOICE_ADDRESS_KEYS = [
  'first_name',
  'last_name',
  'address_1',
  'address_2',
  'city',
  'province',
  'postal_code',
  'country_code',
  'phone',
] as const

export interface InvoiceBffOptions {
  unified?: boolean
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  timeoutMs?: number
  maxResponseBytes?: number
}

function invoiceJsonResponse(
  body: unknown,
  options: { status?: number; retryAfter?: string | null } = {}
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    ...INVOICE_PRIVACY_HEADERS,
  })
  if (options.retryAfter) {
    headers.set('Retry-After', options.retryAfter)
  }
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers,
  })
}

function invoicePlainTextResponse(text: string, status: number): Response {
  return new Response(text, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      ...INVOICE_PRIVACY_HEADERS,
    },
  })
}

const localAddresses = new BlockList()
localAddresses.addSubnet('127.0.0.0', 8)
localAddresses.addSubnet('10.0.0.0', 8)
localAddresses.addSubnet('172.16.0.0', 12)
localAddresses.addSubnet('192.168.0.0', 16)
localAddresses.addSubnet('169.254.0.0', 16)
localAddresses.addSubnet('fc00::', 7, 'ipv6')
localAddresses.addSubnet('fe80::', 10, 'ipv6')
localAddresses.addAddress('0.0.0.0')
localAddresses.addAddress('::', 'ipv6')
localAddresses.addAddress('::1', 'ipv6')

function normalizeCandidateIp(raw: string): string | null {
  let candidate = raw.trim()
  if (!candidate || candidate.length > 64 || /\s/.test(candidate)) {
    return null
  }
  const bracketed = /^\[([0-9a-f:.]+)\](?::(\d{1,5}))?$/i.exec(candidate)
  const endpoint = bracketed ?? /^([\d.]+):(\d{1,5})$/.exec(candidate)
  if (endpoint) {
    const [, address, port] = endpoint
    if ((port && Number(port) > 65535) || isIP(address) !== (bracketed ? 6 : 4)) return null
    candidate = address
  }
  if (candidate.includes('%')) return null
  if (candidate.toLowerCase().startsWith('::ffff:')) {
    const mapped = candidate.slice('::ffff:'.length)
    if (isIP(mapped) === 4) {
      return mapped
    }
  }
  return isIP(candidate) !== 0 ? candidate : null
}

// Nginx overwrites both headers with $remote_addr. Trust Cloudflare only
// when the deployment explicitly guarantees it overwrites the incoming value.
export function extractClientIpAddress(
  request: Request,
  env: Record<string, string | undefined> = process.env
): string | null {
  const production = env.NODE_ENV === 'production'
  const candidates = [
    env.TRUST_CF_CONNECTING_IP === 'true' && request.headers.get('cf-connecting-ip'),
    request.headers.get('x-real-ip'),
    ...(request.headers.get('x-forwarded-for')?.split(',').reverse() ?? []),
  ]
  for (const raw of candidates) {
    if (!raw) continue
    const ip = normalizeCandidateIp(raw)
    if (!ip) continue
    // Next may synthesize X-Forwarded-For from its own loopback connection.
    if (localAddresses.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4')) {
      continue
    }
    return ip
  }
  return production ? null : '127.0.0.1'
}

function resolveInvoiceUpstreamConfig(
  env: Record<string, string | undefined> = process.env
): { ok: true; backendUrl: string; publishableKey: string } | { ok: false; response: Response } {
  const resolved = resolveBffUpstreamConfig(env)
  if (!resolved.ok) {
    return {
      ok: false,
      response: invoiceJsonResponse(
        {
          type: 'not_allowed',
          code: 'BFF_CONFIG_UNAVAILABLE',
          message: 'Payment service configuration is temporarily unavailable.',
        },
        { status: 503 }
      ),
    }
  }
  return {
    ok: true,
    backendUrl: resolved.config.backendUrl,
    publishableKey: resolved.config.publishableKey,
  }
}

async function readIncomingJsonObject(
  request: Request,
  options: { allowEmpty?: boolean } = {}
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }> {
  const contentType = request.headers.get('content-type')
  if (contentType && !isExactJsonContentType(contentType)) {
    return {
      ok: false,
      response: invoiceJsonResponse(
        {
          type: 'invalid_data',
          code: 'UNSUPPORTED_MEDIA_TYPE',
          message: 'Content-Type must be application/json.',
        },
        { status: 415 }
      ),
    }
  }

  try {
    const raw = await readBoundedText(
      request as unknown as Response,
      MAX_BFF_JSON_BODY_BYTES
    )
    if (!raw.trim()) {
      if (options.allowEmpty) {
        return { ok: true, body: {} }
      }
      return {
        ok: false,
        response: invoiceJsonResponse(
          {
            type: 'invalid_data',
            code: 'INVALID_JSON',
            message: 'Request body is required.',
          },
          { status: 400 }
        ),
      }
    }
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        response: invoiceJsonResponse(
          {
            type: 'invalid_data',
            code: 'INVALID_JSON',
            message: 'Request body must be a JSON object.',
          },
          { status: 400 }
        ),
      }
    }
    return { ok: true, body: parsed as Record<string, unknown> }
  } catch (err) {
    if (err instanceof UpstreamResponseTooLargeError) {
      return {
        ok: false,
        response: invoiceJsonResponse(
          {
            type: 'invalid_data',
            code: 'PAYLOAD_TOO_LARGE',
            message: 'Request body exceeds the maximum allowed size.',
          },
          { status: 413 }
        ),
      }
    }
    return {
      ok: false,
      response: invoiceJsonResponse(
        {
          type: 'invalid_data',
          code: 'INVALID_JSON',
          message: 'Invalid JSON request payload.',
        },
        { status: 400 }
      ),
    }
  }
}

function sanitizeIncomingAddress(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined
  }
  const source = raw as Record<string, unknown>
  const out: Record<string, string> = {}
  for (const key of INVOICE_ADDRESS_KEYS) {
    const val = source[key]
    if (typeof val === 'string') {
      out[key] = key === 'country_code' ? val.trim().toLowerCase() : val.trim()
    }
  }
  return out
}

export async function fetchAnonymousPayment(
  upstreamPath: string,
  init: {
    method: 'GET' | 'POST'
    body?: Record<string, unknown>
    extraHeaders?: Record<string, string>
  },
  options: InvoiceBffOptions = {}
): Promise<
  | {
      ok: true
      status: number
      headers: Headers
      data: Record<string, unknown>
    }
  | { ok: false; response: Response }
> {
  const config = resolveInvoiceUpstreamConfig(options.env)
  if (!config.ok) return config

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs =
    typeof options.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : INVOICE_UPSTREAM_TIMEOUT_MS
  const maxBytes =
    typeof options.maxResponseBytes === 'number' &&
    Number.isFinite(options.maxResponseBytes) &&
    options.maxResponseBytes > 0
      ? Math.floor(options.maxResponseBytes)
      : MAX_UPSTREAM_PROXY_RESPONSE_BYTES

  // Strictly anonymous: ONLY publishable key (+ optional x-invoice-key on legacy redirect),
  // NEVER any customer Cookie, Authorization Bearer JWT, or session header.
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'x-publishable-api-key': config.publishableKey,
    ...(init.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
    ...(init.extraHeaders ?? {}),
  }

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') {
    timer.unref()
  }

  try {
    const response = await fetchImpl(`${config.backendUrl}${upstreamPath}`, {
      method: init.method,
      headers,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
      ...(init.method === 'POST' ? { body: JSON.stringify(init.body ?? {}) } : {}),
    })
    const rawText = await readBoundedText(response, maxBytes, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })
    let data: Record<string, unknown> = {}
    if (rawText) {
      try {
        const parsed = JSON.parse(rawText) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          data = parsed as Record<string, unknown>
        }
      } catch {
        data = {}
      }
    }
    return {
      ok: true,
      status: response.status,
      headers: response.headers,
      data,
    }
  } catch (err) {
    if (timedOut || err instanceof UpstreamTimeoutError) {
      return {
        ok: false,
        response: invoiceJsonResponse(
          {
            type: 'timeout',
            code: 'UPSTREAM_TIMEOUT',
            message: 'The payment service took too long to respond. Please try again.',
          },
          { status: 504 }
        ),
      }
    }
    if (err instanceof UpstreamResponseTooLargeError) {
      return {
        ok: false,
        response: invoiceJsonResponse(
          {
            type: 'upstream_error',
            code: 'INVALID_UPSTREAM_RESPONSE',
            message: 'Received an invalid response from the payment service.',
          },
          { status: 502 }
        ),
      }
    }
    return {
      ok: false,
      response: invoiceJsonResponse(
        {
          type: 'upstream_error',
          code: 'UPSTREAM_UNAVAILABLE',
          message: 'Unable to reach the payment service right now. Please try again.',
        },
        { status: 502 }
      ),
    }
  } finally {
    clearTimeout(timer)
  }
}

function invalidTokenNotFoundResponse(): Response {
  return invoiceJsonResponse(
    {
      type: 'not_found',
      code: 'NOT_FOUND',
      message: 'Invoice not found or payment link is invalid.',
    },
    { status: 404 }
  )
}

/**
 * Anonymous BFF proxy: `GET /pay/api/invoices/:token` -> Medusa `GET /store/invoices/by-token/:token`.
 */
export async function proxyInvoiceGet(
  _request: Request,
  token: string,
  options: InvoiceBffOptions = {}
): Promise<Response> {
  if (!isUnifiedInvoiceToken(token)) {
    return invalidTokenNotFoundResponse()
  }

  const upstream = await fetchAnonymousPayment(
    `/store/invoices/by-token/${encodeURIComponent(token)}`,
    { method: 'GET' },
    options
  )
  if (!upstream.ok) return upstream.response

  return invoiceJsonResponse(upstream.data, {
    status: upstream.status,
    retryAfter: upstream.status === 429 ? upstream.headers.get('retry-after') : null,
  })
}

// Only the server verifies the complete invoice key. Keep it out of the upstream URL.
export async function proxyInvoiceEvents(request: Request, token: string, options: InvoiceBffOptions = {}) {
  const number = parseUnifiedInvoiceDisplayId(token)
  if (!number || request.method !== 'GET') return invalidTokenNotFoundResponse()
  const config = resolveInvoiceUpstreamConfig(options.env)
  if (!config.ok) return config.response
  const unavailable = () => new Response(null, { status: 503, headers: INVOICE_PRIVACY_HEADERS })
  const handshake = new AbortController()
  const timer = setTimeout(() => handshake.abort(), options.timeoutMs ?? 15_000)
  try {
    const response = await (options.fetchImpl ?? fetch)(`${config.backendUrl}/store/invoices/${number}/events`, {
      headers: {
        Accept: 'text/event-stream',
        'x-publishable-api-key': config.publishableKey,
        'x-invoice-key': token,
      },
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.any([request.signal, handshake.signal]),
    })
    if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
      await response.body?.cancel()
      return response.status === 404 ? invalidTokenNotFoundResponse() : unavailable()
    }
    return new Response(response.body, {
      headers: {
        ...INVOICE_PRIVACY_HEADERS,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'private, no-store, no-transform',
        'X-Accel-Buffering': 'no',
      },
    })
  } catch {
    return unavailable()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Anonymous BFF proxy: `POST /pay/api/invoices/:token/method` -> Medusa `POST /store/invoices/by-token/:token/method`.
 */
export async function proxyInvoiceMethod(
  request: Request,
  token: string,
  options: InvoiceBffOptions = {}
): Promise<Response> {
  if (!isUnifiedInvoiceToken(token)) {
    return invalidTokenNotFoundResponse()
  }

  const parsed = await readIncomingJsonObject(request)
  if (!parsed.ok) return parsed.response

  const body: Record<string, unknown> = {
    provider_id:
      typeof parsed.body.provider_id === 'string'
        ? parsed.body.provider_id.trim()
        : '',
    payment_version: parsed.body.payment_version,
  }

  const upstream = await fetchAnonymousPayment(
    `/store/invoices/by-token/${encodeURIComponent(token)}/method`,
    { method: 'POST', body },
    options
  )
  if (!upstream.ok) return upstream.response

  return invoiceJsonResponse(upstream.data, {
    status: upstream.status,
    retryAfter: upstream.status === 429 ? upstream.headers.get('retry-after') : null,
  })
}

/**
 * Anonymous BFF proxy: `POST /pay/api/invoices/:token/payment` -> Medusa `POST /store/invoices/by-token/:token/payment`.
 * Injects server-derived `ip_address` and strictly isolates from any customer auth cookies/headers.
 */
export async function proxyInvoicePayment(
  request: Request,
  token: string,
  options: InvoiceBffOptions = {}
): Promise<Response> {
  if (!isUnifiedInvoiceToken(token)) {
    return invalidTokenNotFoundResponse()
  }

  const parsed = await readIncomingJsonObject(request)
  if (!parsed.ok) return parsed.response

  const ocean = typeof parsed.body.provider_id === 'string' &&
    parsed.body.provider_id.trim().startsWith('pp_oceanpayment')
  const ip = ocean ? extractClientIpAddress(request, options.env) : null
  if (ocean && !ip) console.warn('Oceanpayment invoice missing public client IP')

  const sameAddress = parsed.body.same_address !== false
  const shippingAddress = sanitizeIncomingAddress(parsed.body.shipping_address)
  const billingAddress = sameAddress
    ? undefined
    : sanitizeIncomingAddress(parsed.body.billing_address)

  const orderNotificationConsent =
    typeof parsed.body.order_notification_consent === 'boolean'
      ? parsed.body.order_notification_consent
      : undefined

  // Strictly allowlist invoice payment fields; NEVER forward client ip_address, amount, or customer identity.
  const body: Record<string, unknown> = {
    provider_id:
      typeof parsed.body.provider_id === 'string'
        ? parsed.body.provider_id.trim()
        : '',
    payment_version: parsed.body.payment_version,
    terms_accepted: parsed.body.terms_accepted === true,
    email:
      typeof parsed.body.email === 'string'
        ? parsed.body.email.trim().toLowerCase()
        : '',
    shipping_address: shippingAddress ?? {},
    same_address: sameAddress,
    ...(sameAddress ? {} : { billing_address: billingAddress ?? {} }),
    ...(orderNotificationConsent !== undefined ? { order_notification_consent: orderNotificationConsent } : {}),
    ...(ip && { ip_address: ip }),
  }

  const upstream = await fetchAnonymousPayment(
    `/store/invoices/by-token/${encodeURIComponent(token)}/payment`,
    { method: 'POST', body, extraHeaders: {
      ...visitorHeaders(request, options.env),
      ...(ip && { 'x-forwarded-for': ip }),
    } },
    options
  )
  if (!upstream.ok) return upstream.response

  return invoiceJsonResponse(upstream.data, {
    status: upstream.status,
    retryAfter: upstream.status === 429 ? upstream.headers.get('retry-after') : null,
  })
}

/**
 * Anonymous BFF proxy: `POST /pay/api/invoices/:token/complete` -> Medusa `POST /store/invoices/by-token/:token/complete`.
 */
export async function proxyInvoiceComplete(
  request: Request,
  token: string,
  options: InvoiceBffOptions = {}
): Promise<Response> {
  if (!isUnifiedInvoiceToken(token)) {
    return invalidTokenNotFoundResponse()
  }

  // Drain/validate content-type if provided, but ALWAYS forward `{}` upstream.
  const parsed = await readIncomingJsonObject(request, { allowEmpty: true })
  if (!parsed.ok) return parsed.response

  const upstream = await fetchAnonymousPayment(
    `/store/invoices/by-token/${encodeURIComponent(token)}/complete`,
    { method: 'POST', body: {} },
    options
  )
  if (!upstream.ok) return upstream.response

  return invoiceJsonResponse(upstream.data, {
    status: upstream.status,
    retryAfter: upstream.status === 429 ? upstream.headers.get('retry-after') : null,
  })
}

// Resolve the exact number/key pair anonymously before routing to the payment UI.
export async function resolveLegacyInvoicePath(
  params: { number: string; key: string },
  options: InvoiceBffOptions = {}
): Promise<string | Response> {
  const { number, key } = params
  if (!/^\d+$/.test(number) || !isValidLegacyInvoiceKey(key)) {
    return invoicePlainTextResponse(
      'Invoice not found or payment link is invalid.',
      404
    )
  }

  const upstream = options.unified ? await fetchAnonymousPayment(
    '/store/payments/resolve',
    { method: 'POST', body: { version: 1, target: { kind: 'legacy_invoice', number, key } } },
    options
  ) : await fetchAnonymousPayment(
    `/store/invoices/${encodeURIComponent(number)}`,
    {
      method: 'GET',
      extraHeaders: { 'x-invoice-key': key },
    },
    options
  )
  if (!upstream.ok) {
    return invoicePlainTextResponse(
      'Payment service is temporarily unavailable. Please try again.',
      upstream.response.status >= 500 ? upstream.response.status : 503
    )
  }

  if (upstream.status === 404 || upstream.status === 400) {
    return invoicePlainTextResponse(
      'Invoice not found or payment link is invalid.',
      404
    )
  }

  if (upstream.status < 200 || upstream.status >= 300) {
    return invoicePlainTextResponse(
      'Unable to verify this payment link right now. Please try again.',
      upstream.status === 429 ? 429 : 502
    )
  }

  const invoice = upstream.data.invoice as Record<string, unknown> | undefined
  const paymentPath = options.unified && key.startsWith('irt_') && upstream.data.display_ref === number && invoice
    ? '/pay/' + key : invoice?.payment_path
  if (!isSafeInvoicePaymentPath(paymentPath) ||
      String(parseUnifiedInvoiceDisplayId(paymentPath.slice('/pay/'.length))) !== number) {
    return invoicePlainTextResponse(
      'Invoice not found or payment link is invalid.',
      404
    )
  }

  return paymentPath
}

// Only the historical order-pay GET and gateway return POSTs redirect.
export async function handleLegacyInvoiceRedirect(
  request: Request,
  params: { number: string; key: string },
  options: InvoiceBffOptions = {}
): Promise<Response> {
  const paymentPath = await resolveLegacyInvoicePath(params, options)
  if (typeof paymentPath !== 'string') return paymentPath
  let isPaymentReturn = false
  try {
    const parsedUrl = new URL(request.url)
    isPaymentReturn = parsedUrl.searchParams.get('payment_return') === '1'
  } catch {
    isPaymentReturn = false
  }

  const location = request.method === 'POST' || isPaymentReturn
    ? `${paymentPath}?payment_return=1`
    : paymentPath

  return new Response(null, {
    status: request.method === 'POST' ? 303 : 302,
    headers: {
      Location: location,
      ...INVOICE_PRIVACY_HEADERS,
    },
  })
}

// This route is capability-only even in a signed-in browser. Never forward
// cookies, customer auth, client-supplied proxy headers or arbitrary paths.
export async function proxyPaymentCard(request:Request, parts:string[], options:InvoiceBffOptions={}) {
  const path=parts.join('/')
  const read=request.method==='GET'
  const allowed=read ? /^(?:payment-policy|payment-cards\/[\w-]{1,160})$/ :
    /^payment-cards\/(?:returns\/confirm|[\w-]{1,160}\/payment-intents(?:\/[\w-]{1,160}\/(?:status|dispatch|capture))?)$/
  if ((!read && request.method!=='POST') || !allowed.test(path) || parts.some(p=>p.includes('/')))
    return invalidTokenNotFoundResponse()
  let body:Record<string,unknown>|undefined
  if (!read) {
    const csrf=validateMutationRequest(request,{env:options.env})
    if (csrf) return csrf
    const parsed=await readJsonObjectBody(request,path.endsWith('/payment-intents')?MAX_BFF_JSON_BODY_BYTES:2048)
    if (!parsed.ok) return parsed.response
    body=parsed.body
  }
  const upstream=await fetchAnonymousPayment('/store/'+path,{method:read?'GET':'POST',body,
    extraHeaders:paymentVisitorHeaders(request,options.env)},
    {timeoutMs:45_000,...options})
  if (!upstream.ok) return upstream.response
  return invoiceJsonResponse(upstream.data,{status:upstream.status,retryAfter:upstream.headers.get('retry-after')})
}

export function paymentVisitorHeaders(request:Request,env?:InvoiceBffOptions['env']) {
  // Only the outer proxy's final hop is authoritative. Never walk back
  // into caller-supplied entries if the proxy peer is private or malformed.
  const trusted=new Headers()
  for (const name of ['cf-connecting-ip','x-real-ip','x-forwarded-for']) {
    const value=request.headers.get(name)
    if (value) trusted.set(name,name==='x-forwarded-for'?value.split(',').at(-1)!:value)
  }
  const ip=extractClientIpAddress(new Request(request.url,{headers:trusted}),env)
  const ua=visitorHeaders(request,env)['user-agent']
  return {...(ip && {'x-real-ip':ip,'x-forwarded-for':ip}),...(ua && {'user-agent':ua})}
}

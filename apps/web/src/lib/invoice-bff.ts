import { isIP } from 'node:net'
import { isUnifiedInvoiceToken } from '../../../../packages/contracts/src/invoice-token.ts'
import {
  isExactJsonContentType,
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

function normalizeCandidateIp(raw: string): string | null {
  let candidate = raw.trim()
  if (!candidate || candidate.length > 64 || /\s/.test(candidate)) {
    return null
  }
  // Strip IPv6 brackets and optional port (e.g. "[2001:db8::1]:443")
  if (candidate.startsWith('[')) {
    const closeIdx = candidate.indexOf(']')
    if (closeIdx <= 1) return null
    candidate = candidate.slice(1, closeIdx)
  } else {
    // Strip IPv4 port (e.g. "203.0.113.9:51234"), leaving IPv6 untouched
    const firstColon = candidate.indexOf(':')
    const lastColon = candidate.lastIndexOf(':')
    if (firstColon > 0 && firstColon === lastColon) {
      candidate = candidate.slice(0, firstColon)
    }
  }
  if (candidate.toLowerCase().startsWith('::ffff:')) {
    const mapped = candidate.slice('::ffff:'.length)
    if (isIP(mapped) === 4) {
      return mapped
    }
  }
  return isIP(candidate) !== 0 ? candidate : null
}

/**
 * Extracts the real payer IP address from trusted proxy headers for OceanPayment,
 * falling back to loopback `127.0.0.1` in local/headless test environments.
 */
export function extractClientIpAddress(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip')
  if (cfIp) {
    const valid = normalizeCandidateIp(cfIp)
    if (valid) return valid
  }

  const realIp = request.headers.get('x-real-ip')
  if (realIp) {
    const valid = normalizeCandidateIp(realIp)
    if (valid) return valid
  }

  const forwardedFor = request.headers.get('x-forwarded-for')
  if (forwardedFor) {
    for (const part of forwardedFor.split(',')) {
      const valid = normalizeCandidateIp(part)
      if (valid) return valid
    }
  }

  return '127.0.0.1'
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

async function fetchMedusaAnonymousInvoice(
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

  const upstream = await fetchMedusaAnonymousInvoice(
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

  const upstream = await fetchMedusaAnonymousInvoice(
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

  const sameAddress = parsed.body.same_address !== false
  const shippingAddress = sanitizeIncomingAddress(parsed.body.shipping_address)
  const billingAddress = sameAddress
    ? undefined
    : sanitizeIncomingAddress(parsed.body.billing_address)

  // Strictly allowlist invoice payment fields; NEVER forward client ip_address, amount, or customer identity.
  const body: Record<string, unknown> = {
    provider_id:
      typeof parsed.body.provider_id === 'string'
        ? parsed.body.provider_id.trim()
        : '',
    payment_version: parsed.body.payment_version,
    email:
      typeof parsed.body.email === 'string'
        ? parsed.body.email.trim().toLowerCase()
        : '',
    shipping_address: shippingAddress ?? {},
    same_address: sameAddress,
    ...(sameAddress ? {} : { billing_address: billingAddress ?? {} }),
    ip_address: extractClientIpAddress(request),
  }

  const upstream = await fetchMedusaAnonymousInvoice(
    `/store/invoices/by-token/${encodeURIComponent(token)}/payment`,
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

  const upstream = await fetchMedusaAnonymousInvoice(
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

/**
 * Legacy invoice GET redirect handler shared by:
 * - `GET /payit/:number/:key`
 * - `GET /checkout/order-pay/:number/?key=...`
 * Verifies the legacy link against Medusa `GET /store/invoices/:number` with `x-invoice-key`,
 * validates `invoice.payment_path` is a safe same-origin `/pay/inv_...` path,
 * and returns HTTP `302` stripping the legacy key and all arbitrary query parameters
 * (preserving ONLY `?payment_return=1` when originally present).
 */
export async function handleLegacyInvoiceRedirect(
  request: Request,
  params: { number: string; key: string },
  options: InvoiceBffOptions = {}
): Promise<Response> {
  const number = (params.number ?? '').trim()
  const key = (params.key ?? '').trim()
  if (!/^\d+$/.test(number) || !isValidLegacyInvoiceKey(key)) {
    return invoicePlainTextResponse(
      'Invoice not found or payment link is invalid.',
      404
    )
  }

  const upstream = await fetchMedusaAnonymousInvoice(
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
  const paymentPath = invoice?.payment_path
  if (!isSafeInvoicePaymentPath(paymentPath)) {
    return invoicePlainTextResponse(
      'Invoice not found or payment link is invalid.',
      404
    )
  }

  let isPaymentReturn = false
  try {
    const parsedUrl = new URL(request.url)
    isPaymentReturn = parsedUrl.searchParams.get('payment_return') === '1'
  } catch {
    isPaymentReturn = false
  }

  const location = isPaymentReturn
    ? `${paymentPath}?payment_return=1`
    : paymentPath

  return new Response(null, {
    status: 302,
    headers: {
      Location: location,
      ...INVOICE_PRIVACY_HEADERS,
    },
  })
}

/**
 * Legacy gateway POST return handler for `POST /payit/:number/:key`.
 * Converts POST into `303 See Other` GET to `/payit/:number/:key?payment_return=1`,
 * which immediately verifies against Medusa and 302-redirects to `/pay/inv_...?payment_return=1`.
 */
export function handleLegacyPayitPost(number: string, key: string): Response {
  const cleanNumber = (number ?? '').trim()
  const cleanKey = (key ?? '').trim()
  if (!/^\d+$/.test(cleanNumber) || !isValidLegacyInvoiceKey(cleanKey)) {
    return invoicePlainTextResponse(
      'Invoice not found or payment link is invalid.',
      404
    )
  }

  return new Response(null, {
    status: 303,
    headers: {
      Location: `/payit/${encodeURIComponent(cleanNumber)}/${encodeURIComponent(cleanKey)}?payment_return=1`,
      ...INVOICE_PRIVACY_HEADERS,
    },
  })
}

/**
 * Legacy gateway POST return handler for `POST /checkout/order-pay/:number/?key=...`.
 * Preserves ONLY `key` in the `303 See Other` GET location alongside `payment_return=1`
 * so the follow-up GET handler verifies and immediately 302-strips `key` to `/pay/inv_...?payment_return=1`.
 */
export function handleLegacyOrderPayPost(number: string, key: string): Response {
  const cleanNumber = (number ?? '').trim()
  const cleanKey = (key ?? '').trim()
  if (!/^\d+$/.test(cleanNumber) || !isValidLegacyInvoiceKey(cleanKey)) {
    return invoicePlainTextResponse(
      'Invoice not found or payment link is invalid.',
      404
    )
  }

  const query = new URLSearchParams({
    key: cleanKey,
    payment_return: '1',
  })

  return new Response(null, {
    status: 303,
    headers: {
      Location: `/checkout/order-pay/${encodeURIComponent(cleanNumber)}?${query.toString()}`,
      ...INVOICE_PRIVACY_HEADERS,
    },
  })
}

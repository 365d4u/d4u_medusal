import { buildCheckoutCallbackRedirectLocation } from './cart-checkout-bff.ts'
import {
  INVOICE_PRIVACY_HEADERS,
  resolveLegacyInvoicePath,
  type InvoiceBffOptions,
} from './invoice-bff.ts'
import { unifiedReturnLocation } from './unified-payment-return.ts'

const DEFAULT_HEALTH_BACKEND_URL = 'http://127.0.0.1:9055'
const DEFAULT_HEALTH_TIMEOUT_MS = 3_000

const HEALTH_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
}

export interface LegacyHealthCheckOptions {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  timeoutMs?: number
  headOnly?: boolean
}

function resolveHealthBackendUrl(
  env: Record<string, string | undefined> = process.env
): string {
  const raw = env.MEDUSA_BACKEND_URL?.trim()
  if (!raw) return DEFAULT_HEALTH_BACKEND_URL
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin + parsed.pathname.replace(/\/+$/, '')
    }
  } catch {
    // Fall back to loopback backend when env is malformed.
  }
  return DEFAULT_HEALTH_BACKEND_URL
}

/**
 * Drop-in replacement for legacy `:8100` `GET /health`.
 * Probes Medusa backend `/health` and preserves `{ storefront, backend }` JSON
 * and 200/503 semantics for public monitors and smoke checks.
 */
export async function handleLegacyHealthCheck(
  options: LegacyHealthCheckOptions = {}
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs =
    typeof options.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : DEFAULT_HEALTH_TIMEOUT_MS
  const backendUrl = resolveHealthBackendUrl(options.env)

  let backendOk = false
  try {
    const response = await fetchImpl(`${backendUrl}/health`, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
    backendOk = response.ok
  } catch {
    backendOk = false
  }

  const status = backendOk ? 200 : 503
  if (options.headOnly) {
    return new Response(null, {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ...HEALTH_HEADERS,
      },
    })
  }

  return new Response(
    JSON.stringify({
      storefront: 'ok',
      backend: backendOk ? 'ok' : 'unavailable',
    }),
    {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ...HEALTH_HEADERS,
      },
    }
  )
}

/**
 * Drop-in replacement for legacy `:8100` `GET/POST /payment/return` (and `/payment/return/`).
 * Discards any cross-site gateway POST body and redirects via private 303 to
 * `/pay/return` (for unified return params) or `/checkout/return` (for cart checkout returns).
 */
export function handleLegacyPaymentReturn(request: Request): Response {
  let searchParams: URLSearchParams
  try {
    searchParams = new URL(request.url).searchParams
  } catch {
    searchParams = new URLSearchParams()
  }

  const location =
    unifiedReturnLocation(searchParams) ??
    buildCheckoutCallbackRedirectLocation(searchParams)

  return new Response(null, {
    status: 303,
    headers: {
      Location: location,
      ...INVOICE_PRIVACY_HEADERS,
    },
  })
}

/**
 * Drop-in replacement for legacy `:8100` `GET /payit/:number/:key/thank-you` (and trailing slash).
 * Verifies the legacy number/key pair anonymously before redirecting 302 to
 * the canonical receipt route `/pay/<token>/thank-you`. Never echoes invalid keys.
 */
export async function handleLegacyInvoiceThankYou(
  params: { number: string; key: string },
  options: InvoiceBffOptions = {}
): Promise<Response> {
  const paymentPath = await resolveLegacyInvoicePath(params, options)
  if (typeof paymentPath !== 'string') return paymentPath

  return new Response(null, {
    status: 302,
    headers: {
      Location: `${paymentPath}/thank-you`,
      ...INVOICE_PRIVACY_HEADERS,
    },
  })
}

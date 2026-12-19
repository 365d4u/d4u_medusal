import {
  buildForwardedClientHeaders,
  jsonBffResponse,
  readAllowedJsonBody,
  resolveBffUpstreamConfig,
  UPSTREAM_FETCH_TIMEOUT_MS,
  validateMutationRequest,
  type BffRuntimeOptions,
} from './bff-auth.ts'
import { extractClientIpAddress } from './invoice-bff.ts'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export function normalizeNewsletterEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const normalized = raw.trim().toLowerCase()
  if (normalized.length < 5 || normalized.length > 254) return null
  if (!EMAIL_PATTERN.test(normalized)) return null
  return normalized
}

/**
 * Same-origin BFF handler for `POST /shop/api/newsletter`.
 * - Guest-accessible (no customer sign-in required).
 * - Enforces strict same-origin CSRF check + `application/json` Content-Type.
 * - Strictly allowlists `{ email }` (rejects arbitrary smuggled fields).
 * - Safely forwards visitor client IP headers (`x-forwarded-for` / `x-real-ip`)
 *   so backend per-IP newsletter rate limiting never collapses behind a local reverse proxy.
 * - Forwards `{ type: 'newsletter', email }` to Medusa `POST /store/feedback` and preserves `429` + `Retry-After`.
 */
export async function handleNewsletterSubscribe(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS

  const csrfRejection = validateMutationRequest(request, {
    requireJson: true,
    env,
  })
  if (csrfRejection) return csrfRejection

  const bodyResult = await readAllowedJsonBody(request, ['email'])
  if (!bodyResult.ok) return bodyResult.response

  const email = normalizeNewsletterEmail(bodyResult.body.email)
  if (!email) {
    return jsonBffResponse(
      {
        code: 'INVALID_EMAIL',
        message: 'Please enter a valid email address.',
      },
      { status: 400 }
    )
  }

  const upstream = resolveBffUpstreamConfig(env)
  if (!upstream.ok) return upstream.response

  const upstreamHeaders = buildForwardedClientHeaders(request, {
    'Content-Type': 'application/json',
    'x-publishable-api-key': upstream.config.publishableKey,
  })
  if (!upstreamHeaders['x-forwarded-for']) {
    const hasExplicitProxyIp =
      Boolean(request.headers.get('x-real-ip')?.trim()) ||
      (env.TRUST_CF_CONNECTING_IP === 'true' &&
        Boolean(request.headers.get('cf-connecting-ip')?.trim()))
    if (hasExplicitProxyIp) {
      const clientIp = extractClientIpAddress(request, env)
      if (clientIp) {
        upstreamHeaders['x-forwarded-for'] = clientIp
      }
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()

  try {
    const response = await fetchImpl(`${upstream.config.backendUrl}/store/feedback`, {
      method: 'POST',
      headers: upstreamHeaders,
      body: JSON.stringify({
        type: 'newsletter',
        email,
      }),
      signal: controller.signal,
    })

    if (response.ok) {
      return jsonBffResponse(
        {
          success: true,
          message: 'You are on the list. Welcome to the 365D4U Family.',
        },
        { status: 200 }
      )
    }

    if (response.status === 400 || response.status === 422) {
      return jsonBffResponse(
        {
          code: 'INVALID_EMAIL',
          message: 'Please enter a valid email address.',
        },
        { status: 400 }
      )
    }

    if (response.status === 429) {
      const retryAfter = response.headers.get('retry-after')?.trim() || null
      return jsonBffResponse(
        {
          code: 'RATE_LIMITED',
          message: 'Too many requests. Please try again in a moment.',
        },
        {
          status: 429,
          extraHeaders: retryAfter ? { 'Retry-After': retryAfter } : undefined,
        }
      )
    }

    return jsonBffResponse(
      {
        code: 'UPSTREAM_ERROR',
        message: 'Unable to complete your subscription right now. Please try again.',
      },
      { status: 502 }
    )
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return jsonBffResponse(
        {
          code: 'UPSTREAM_TIMEOUT',
          message: 'Request timed out. Please try again.',
        },
        { status: 504 }
      )
    }
    return jsonBffResponse(
      {
        code: 'UPSTREAM_UNAVAILABLE',
        message: 'Subscription service is temporarily unavailable.',
      },
      { status: 502 }
    )
  } finally {
    clearTimeout(timer)
  }
}

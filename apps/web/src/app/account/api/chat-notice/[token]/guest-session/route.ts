import {
  chatNoticeToken,
  noticeGuestError,
  noticeGuestSession,
} from '@d4u/contracts/live-chat-outbound'
import {
  buildForwardedClientHeaders,
  fetchUpstreamJsonWithTimeout,
  jsonBffResponse,
  readAllowedJsonBody,
  readAuthCookies,
  resolveBffUpstreamConfig,
  validateMutationRequest,
} from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

const PASSTHROUGH_ERROR_STATUSES = new Set([400, 403, 404, 409, 410, 429, 500, 503])

function extractRetryAfter(headers: Headers, body: Record<string, unknown>): {
  retryAfterHeader?: string
  retryAfterSeconds?: number
} {
  const rawHeader = headers.get('retry-after')?.trim()
  const rawBody = body.retry_after_seconds
  let retryAfterSeconds: number | undefined
  if (typeof rawBody === 'number' && Number.isInteger(rawBody) && rawBody >= 0) {
    retryAfterSeconds = rawBody
  } else if (rawHeader && /^\d+$/.test(rawHeader)) {
    retryAfterSeconds = Number(rawHeader)
  }
  const retryAfterHeader =
    rawHeader && /^[\x20-\x7e]{1,64}$/.test(rawHeader) ? rawHeader : undefined
  return { retryAfterHeader, retryAfterSeconds }
}

/**
 * Same-origin BFF proxy for `POST /store/account/chat-notice/:token/guest-session`.
 *
 * Security invariants:
 * - Enforces same-origin CSRF (`Origin`/`Referer`) and strict `Content-Type: application/json` + `{}` body.
 * - Strictly `Cache-Control: no-store` and `Referrer-Policy: no-referrer` (via `jsonBffResponse`).
 * - Reads existing customer access token cookie only; NEVER writes, refreshes, or clears any cookie.
 * - Validates both success (`noticeGuestSession`) and error (`noticeGuestError`) contracts before returning.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> }
) {
  const mutationError = validateMutationRequest(request, { requireJson: true })
  if (mutationError) return mutationError

  const bodyResult = await readAllowedJsonBody(request, [])
  if (!bodyResult.ok) return bodyResult.response

  const { token } = await context.params
  if (!chatNoticeToken.safeParse(token).success) {
    return jsonBffResponse({ code: 'INVALID_NOTICE' }, { status: 404 })
  }

  const configResult = resolveBffUpstreamConfig()
  if (!configResult.ok) return configResult.response

  const { backendUrl, publishableKey } = configResult.config
  const { accessToken } = readAuthCookies(request)
  const upstreamHeaders = buildForwardedClientHeaders(request, {
    'Content-Type': 'application/json',
    'x-publishable-api-key': publishableKey,
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
  })

  try {
    const upstream = await fetchUpstreamJsonWithTimeout(
      fetch,
      `${backendUrl}/store/account/chat-notice/${token}/guest-session`,
      {
        method: 'POST',
        cache: 'no-store',
        redirect: 'error',
        headers: upstreamHeaders,
        body: '{}',
      }
    )

    if (upstream.status === 200) {
      const parsed = noticeGuestSession.parse(upstream.body)
      return jsonBffResponse(parsed, { status: 200 })
    }

    if (upstream.status === 401) {
      return jsonBffResponse({ code: 'AUTH_REQUIRED' }, { status: 401 })
    }

    if (PASSTHROUGH_ERROR_STATUSES.has(upstream.status)) {
      const parsedError = noticeGuestError.safeParse(upstream.body)
      if (upstream.status === 429) {
        const { retryAfterHeader, retryAfterSeconds } = extractRetryAfter(
          upstream.headers,
          upstream.body
        )
        return jsonBffResponse(
          {
            code: parsedError.success ? parsedError.data.code : 'RATE_LIMITED',
            ...(retryAfterSeconds !== undefined
              ? { retry_after_seconds: retryAfterSeconds }
              : {}),
          },
          {
            status: 429,
            extraHeaders: retryAfterHeader
              ? { 'Retry-After': retryAfterHeader }
              : undefined,
          }
        )
      }

      if (parsedError.success) {
        return jsonBffResponse(
          { code: parsedError.data.code },
          { status: upstream.status }
        )
      }
    }
  } catch {
    // Fail closed without exposing upstream diagnostics or tokens.
  }

  return jsonBffResponse({ code: 'CHAT_UNAVAILABLE' }, { status: 503 })
}

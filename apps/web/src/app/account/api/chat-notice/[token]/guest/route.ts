import { chatNoticeGuestInfo, chatNoticeToken } from '@d4u/contracts/live-chat-outbound'
import {
  buildForwardedClientHeaders,
  fetchUpstreamJsonWithTimeout,
  jsonBffResponse,
  readAuthCookies,
  resolveBffUpstreamConfig,
} from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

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
 * Same-origin read-only BFF proxy for `GET /store/account/chat-notice/:token?guest=1`.
 *
 * Security invariants:
 * - Strictly `Cache-Control: no-store` and `Referrer-Policy: no-referrer` (via `jsonBffResponse`).
 * - Reads existing customer access token cookie only; NEVER writes, refreshes, or clears any cookie.
 * - Never logs tokens, JWTs, or media URLs and never leaks unvalidated upstream payloads.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ token: string }> }
) {
  const { token } = await context.params
  if (!chatNoticeToken.safeParse(token).success) {
    return jsonBffResponse({
      status: 'not_found',
      guest_access_mode: 'unavailable',
    })
  }

  const configResult = resolveBffUpstreamConfig()
  if (!configResult.ok) return configResult.response

  const { backendUrl, publishableKey } = configResult.config
  const { accessToken } = readAuthCookies(request)
  const upstreamHeaders = buildForwardedClientHeaders(request, {
    'x-publishable-api-key': publishableKey,
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
  })

  try {
    const upstream = await fetchUpstreamJsonWithTimeout(
      fetch,
      `${backendUrl}/store/account/chat-notice/${token}?guest=1`,
      {
        method: 'GET',
        cache: 'no-store',
        redirect: 'error',
        headers: upstreamHeaders,
      }
    )

    if (upstream.status === 200) {
      const parsed = chatNoticeGuestInfo.parse(upstream.body)
      return jsonBffResponse(parsed, { status: 200 })
    }

    if (upstream.status === 401) {
      return jsonBffResponse({ code: 'AUTH_REQUIRED' }, { status: 401 })
    }

    if (upstream.status === 429) {
      const { retryAfterHeader, retryAfterSeconds } = extractRetryAfter(
        upstream.headers,
        upstream.body
      )
      return jsonBffResponse(
        {
          code: 'RATE_LIMITED',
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
  } catch {
    // Fail closed without exposing upstream diagnostics or tokens.
  }

  return jsonBffResponse({ code: 'NOTICE_UNAVAILABLE' }, { status: 503 })
}

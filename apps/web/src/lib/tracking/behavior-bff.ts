import {
  inquiryPath,
  parseSiteBehaviorIngestRequest,
  type SiteBehaviorEvent,
} from '../../../../../packages/contracts/src/inquiry-tracking.ts'
import {
  MAX_BFF_JSON_BODY_BYTES,
  UPSTREAM_FETCH_TIMEOUT_MS,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
  jsonBffResponse,
  readBoundedText,
  resolveBffUpstreamConfig,
  visitorHeaders,
  type BffRuntimeOptions,
} from '../bff-auth.ts'
import { isStorefrontPreviewPath } from '../preview-orders-path.ts'
import { isPreviewTrackingSignal, validateTrackingMutationRequest } from './bff.ts'

const MAX_BEHAVIOR_UPSTREAM_RESPONSE_BYTES = 32 * 1024

export const BEHAVIOR_SENSITIVE_PATH_PATTERN =
  /\/(?:checkout|pay|payit|account|auth|reset-password|preview|invoices|payment-cards|share-collection|track|sms-consent)(?:\/|$)/i

export function isBehaviorSensitivePath(rawPath: string | null | undefined): boolean {
  if (typeof rawPath !== 'string') return true
  const trimmed = rawPath.trim()
  if (!trimmed) return true
  let pathname = trimmed
  if (!pathname.startsWith('/')) {
    try {
      pathname = new URL(pathname).pathname
    } catch {
      return true
    }
  } else {
    pathname = pathname.split(/[?#]/, 1)[0] ?? ''
  }
  if (!pathname) return true
  if (isStorefrontPreviewPath(pathname) || BEHAVIOR_SENSITIVE_PATH_PATTERN.test(pathname)) {
    return true
  }
  try {
    const decoded = decodeURIComponent(pathname)
    if (isStorefrontPreviewPath(decoded) || BEHAVIOR_SENSITIVE_PATH_PATTERN.test(decoded)) {
      return true
    }
  } catch {
    return true
  }
  try {
    inquiryPath(pathname)
    return false
  } catch {
    return true
  }
}

function isIgnoredPrivacyOrPreviewRequest(
  request: Request,
  env: Record<string, string | undefined>
): boolean {
  if (env.D4U_INQUIRY_DISABLED === 'true') return true
  if (isPreviewTrackingSignal(request)) return true
  if (request.headers.get('dnt')?.trim() === '1') return true
  if (request.headers.get('sec-gpc')?.trim() === '1') return true
  return false
}

function hasSensitiveReferer(request: Request): boolean {
  const referer = request.headers.get('referer')?.trim()
  if (!referer) return false
  try {
    const pathname = new URL(referer).pathname
    return isBehaviorSensitivePath(pathname)
  } catch {
    return true
  }
}

function extractSafeOriginHeader(request: Request): string | null {
  const origin = request.headers.get('origin')?.trim()
  if (origin) {
    try {
      return new URL(origin).origin
    } catch {
      return null
    }
  }
  const referer = request.headers.get('referer')?.trim()
  if (referer) {
    try {
      return new URL(referer).origin
    } catch {
      return null
    }
  }
  return null
}

async function readBoundedBehaviorJsonBody(
  request: Request,
  maxBytes = MAX_BFF_JSON_BODY_BYTES
): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  const rawContentLength = request.headers.get('content-length')?.trim()
  if (rawContentLength) {
    const parsedLength = Number(rawContentLength)
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      return {
        ok: false,
        response: jsonBffResponse(
          { code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds 32 KiB limit.' },
          { status: 413 }
        ),
      }
    }
  }

  let rawText = ''
  if (request.body) {
    const reader = request.body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          try {
            await reader.cancel()
          } catch {
            // Ignore stream cancellation errors.
          }
          return {
            ok: false,
            response: jsonBffResponse(
              { code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds 32 KiB limit.' },
              { status: 413 }
            ),
          }
        }
        chunks.push(value)
      }
    } catch {
      return {
        ok: false,
        response: jsonBffResponse(
          { code: 'INVALID_BEHAVIOR', message: 'Failed to read behavior payload.' },
          { status: 400 }
        ),
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // Ignore already released lock.
      }
    }

    if (totalBytes > 0) {
      const combined = new Uint8Array(totalBytes)
      let offset = 0
      for (const chunk of chunks) {
        combined.set(chunk, offset)
        offset += chunk.byteLength
      }
      rawText = new TextDecoder('utf-8').decode(combined)
    }
  }

  if (!rawText.trim()) {
    return {
      ok: false,
      response: jsonBffResponse(
        { code: 'INVALID_BEHAVIOR', message: 'Behavior payload is required.' },
        { status: 400 }
      ),
    }
  }

  try {
    return { ok: true, body: JSON.parse(rawText) }
  } catch {
    return {
      ok: false,
      response: jsonBffResponse(
        { code: 'INVALID_BEHAVIOR', message: 'Expected valid JSON behavior payload.' },
        { status: 400 }
      ),
    }
  }
}

function isValidBehaviorUpstreamBody(body: Record<string, unknown>): boolean {
  if (body.ignored === true) return true
  return (
    typeof body.accepted === 'number' &&
    Number.isSafeInteger(body.accepted) &&
    body.accepted >= 0
  )
}

/**
 * Same-origin BFF proxy for first-party v2 site behavior collection (`POST /api/tracking/behavior`).
 * - Strictly anonymous (never attaches customer cookies or cart credentials).
 * - Enforces same-origin CSRF check, `application/json`, and 32 KiB body cap.
 * - Rejects sensitive paths (including `/checkout`, `/pay`, `/payit`, `/account`, `/sms-consent`, etc.)
 *   and any extra or PII fields via `parseSiteBehaviorIngestRequest`.
 * - Forwards pure validated `{ events }` JSON to Medusa `POST /store/tracking/behavior`.
 */
export async function handleTrackingBehaviorPost(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env
  const csrfRejection = validateTrackingMutationRequest(request, env)
  if (csrfRejection) return csrfRejection

  if (isIgnoredPrivacyOrPreviewRequest(request, env)) {
    return jsonBffResponse({ ignored: true }, { status: 202 })
  }

  if (hasSensitiveReferer(request)) {
    return jsonBffResponse(
      { code: 'INVALID_BEHAVIOR', message: 'Behavior collection is blocked on sensitive routes.' },
      { status: 400 }
    )
  }

  const bodyResult = await readBoundedBehaviorJsonBody(request)
  if (!bodyResult.ok) return bodyResult.response

  let validated: SiteBehaviorEvent[]
  try {
    validated = parseSiteBehaviorIngestRequest(bodyResult.body)
  } catch {
    return jsonBffResponse(
      { code: 'INVALID_BEHAVIOR', message: 'Invalid site behavior payload.' },
      { status: 400 }
    )
  }

  // Double-guard every event's path against sensitive routes.
  for (const event of validated) {
    if (
      isBehaviorSensitivePath(event.page_path) ||
      (event.landing_page != null && isBehaviorSensitivePath(event.landing_page))
    ) {
      return jsonBffResponse(
        { code: 'INVALID_BEHAVIOR', message: 'Sensitive paths cannot be recorded.' },
        { status: 400 }
      )
    }
  }

  const configuredEnv = env.BUSINESS_ENVIRONMENT?.trim()
  if (
    (configuredEnv === 'production' || configuredEnv === 'test') &&
    validated.some((event) => event.environment !== configuredEnv)
  ) {
    return jsonBffResponse(
      { code: 'FORBIDDEN', message: 'Environment mismatch.' },
      { status: 403 }
    )
  }

  const upstream = resolveBffUpstreamConfig(env)
  if (!upstream.ok) return upstream.response

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS
  const maxBytes = options.maxResponseBytes ?? MAX_BEHAVIOR_UPSTREAM_RESPONSE_BYTES

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') {
    timer.unref()
  }

  const forwardOrigin = extractSafeOriginHeader(request)
  const upstreamHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'x-publishable-api-key': upstream.config.publishableKey,
    ...(forwardOrigin ? { origin: forwardOrigin } : {}),
    ...visitorHeaders(request, env),
  }

  try {
    const response = await fetchImpl(
      `${upstream.config.backendUrl}/store/tracking/behavior`,
      {
        method: 'POST',
        headers: upstreamHeaders,
        body: JSON.stringify({ events: validated }),
        cache: 'no-store',
        signal: controller.signal,
      }
    )

    const rawText = await readBoundedText(response, maxBytes, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })

    let parsedBody: Record<string, unknown> | null = null
    if (rawText) {
      try {
        const parsed = JSON.parse(rawText)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsedBody = parsed as Record<string, unknown>
        }
      } catch {
        parsedBody = null
      }
    }

    const retryAfter = response.headers.get('retry-after')

    if (response.ok) {
      if (!parsedBody || !isValidBehaviorUpstreamBody(parsedBody)) {
        return jsonBffResponse(
          {
            code: 'INVALID_UPSTREAM_RESPONSE',
            message: 'Behavior upstream returned an invalid response payload.',
          },
          { status: 502 }
        )
      }
      return jsonBffResponse(parsedBody, {
        status: response.status,
        extraHeaders: retryAfter ? { 'Retry-After': retryAfter } : undefined,
      })
    }

    return jsonBffResponse(parsedBody ?? { code: `HTTP_${response.status}` }, {
      status: response.status,
      extraHeaders: retryAfter ? { 'Retry-After': retryAfter } : undefined,
    })
  } catch (err) {
    if (timedOut || err instanceof UpstreamTimeoutError) {
      return jsonBffResponse(
        { code: 'UPSTREAM_TIMEOUT', message: 'Behavior tracking service timed out.' },
        { status: 504 }
      )
    }
    if (err instanceof UpstreamResponseTooLargeError) {
      return jsonBffResponse(
        { code: 'INVALID_UPSTREAM_RESPONSE', message: 'Upstream response exceeded size limit.' },
        { status: 502 }
      )
    }
    return jsonBffResponse(
      { code: 'BEHAVIOR_UNAVAILABLE', message: 'Behavior tracking service is temporarily unavailable.' },
      { status: 503 }
    )
  } finally {
    clearTimeout(timer)
  }
}

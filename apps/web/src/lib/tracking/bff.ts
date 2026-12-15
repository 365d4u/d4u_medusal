import {
  parseStoreTrackingAttribution,
  parseStoreTrackingEvent,
  SERVER_TRACKING_EVENTS,
  TrackingInputError,
  type StoreTrackingEventRequest,
} from '../../../../../packages/contracts/src/tracking.ts'
import {
  executeAuthenticatedMedusa,
  isExactJsonContentType,
  isLocalDirectHttpRequest,
  jsonBffResponse,
  readAuthCookies,
  readBoundedText,
  readJsonObjectBody,
  resolveBffUpstreamConfig,
  UPSTREAM_FETCH_TIMEOUT_MS,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
  validateMutationRequest,
  type BffRuntimeOptions,
} from '../bff-auth.ts'
import { hasReservedServerEventIdPrefix } from './adapters.ts'
import type { StoreTrackingEventName } from './types.ts'

const SERVER_ONLY_EVENTS = new Set<string>(SERVER_TRACKING_EVENTS)
const MAX_TRACKING_UPSTREAM_RESPONSE_BYTES = 64 * 1024

function validateTrackingMutationRequest(
  request: Request,
  env: Record<string, string | undefined> = process.env
): Response | null {
  const rejection = validateMutationRequest(request, {
    requireJson: true,
    env,
  })
  if (!rejection) return null

  // In explicit local loopback smoke-test mode (`ALLOW_LOCAL_HTTP_AUTH_COOKIES=1`),
  // ephemeral ports like `http://127.0.0.1:54321` may differ from portless
  // `APP_ORIGIN=http://127.0.0.1` (and `next start -p 0` sets `request.url` port to `0`
  // while `Host` carries the real loopback port). Still require exact same-origin match
  // against the validated loopback request/Host origin AND exact `application/json`.
  if (
    rejection.status === 403 &&
    env.ALLOW_LOCAL_HTTP_AUTH_COOKIES === '1' &&
    isLocalDirectHttpRequest(request) &&
    isExactJsonContentType(request.headers.get('content-type'))
  ) {
    try {
      const loopbackOrigins = new Set<string>([
        new URL(request.url).origin.toLowerCase(),
      ])
      const hostHeader = request.headers.get('host')?.trim()
      if (hostHeader && !/[\s,/@\\]/.test(hostHeader)) {
        loopbackOrigins.add(new URL(`http://${hostHeader}`).origin.toLowerCase())
      }
      const rawOrigin = request.headers.get('origin')?.trim()
      const rawReferer = request.headers.get('referer')?.trim()
      const headerOrigin = rawOrigin
        ? new URL(rawOrigin).origin.toLowerCase()
        : rawReferer
          ? new URL(rawReferer).origin.toLowerCase()
          : null
      if (headerOrigin && loopbackOrigins.has(headerOrigin)) {
        return null
      }
    } catch {
      // Fall through to rejection.
    }
  }

  return rejection
}

function buildPublicForwardedHeaders(
  request: Request,
  publishableKey: string
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'x-publishable-api-key': publishableKey,
  }
  const userAgent = request.headers.get('user-agent')?.trim()
  if (userAgent) {
    headers['user-agent'] = userAgent
  }
  const forwardedFor = request.headers.get('x-forwarded-for')?.trim()
  if (forwardedFor) {
    headers['x-forwarded-for'] = forwardedFor
  }
  const realIp = request.headers.get('x-real-ip')?.trim()
  if (realIp) {
    headers['x-real-ip'] = realIp
  }
  return headers
}

async function forwardPublicTrackingPost(
  request: Request,
  upstreamPath: string,
  payload: Record<string, unknown>,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env
  const upstream = resolveBffUpstreamConfig(env)
  if (!upstream.ok) return upstream.response

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS
  const maxBytes = options.maxResponseBytes ?? MAX_TRACKING_UPSTREAM_RESPONSE_BYTES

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
    const response = await fetchImpl(`${upstream.config.backendUrl}${upstreamPath}`, {
      method: 'POST',
      headers: buildPublicForwardedHeaders(request, upstream.config.publishableKey),
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: controller.signal,
    })

    const rawText = await readBoundedText(response, maxBytes, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })

    let parsedBody: Record<string, unknown> = {}
    if (rawText) {
      try {
        const parsed = JSON.parse(rawText)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsedBody = parsed as Record<string, unknown>
        }
      } catch {
        parsedBody = {}
      }
    }

    const retryAfter = response.headers.get('retry-after')
    return jsonBffResponse(parsedBody, {
      status: response.status,
      extraHeaders: retryAfter ? { 'Retry-After': retryAfter } : undefined,
    })
  } catch (err) {
    if (timedOut || err instanceof UpstreamTimeoutError) {
      return jsonBffResponse(
        { code: 'UPSTREAM_TIMEOUT', message: 'Tracking service timed out.' },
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
      { code: 'TRACKING_UNAVAILABLE', message: 'Tracking service is temporarily unavailable.' },
      { status: 503 }
    )
  } finally {
    clearTimeout(timer)
  }
}

async function forwardTrackingPostWithOptionalAuth(
  request: Request,
  upstreamPath: string,
  payload: Record<string, unknown>,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const authCookies = readAuthCookies(request)
  if (authCookies.accessToken || authCookies.refreshToken) {
    const result = await executeAuthenticatedMedusa(request, {
      method: 'POST',
      upstreamPath,
      body: payload,
      maxResponseBytes: options.maxResponseBytes ?? MAX_TRACKING_UPSTREAM_RESPONSE_BYTES,
      ...options,
    })
    return jsonBffResponse(result.body, {
      status: result.status,
      setCookies: result.setCookies,
      extraHeaders: result.retryAfter ? { 'Retry-After': result.retryAfter } : undefined,
    })
  }
  return forwardPublicTrackingPost(request, upstreamPath, payload, options)
}

/**
 * Same-origin BFF handler for `POST /api/tracking/attribution` (and `/account/api/tracking/attribution`).
 * - Enforces same-origin CSRF check + `application/json` Content-Type + 32 KiB body cap.
 * - Strictly validates payload against Wave 1 `parseStoreTrackingAttribution`.
 * - Forwards customer login session (when auth cookies are present) + publishable key + client context
 *   to Medusa `POST /store/tracking/attribution`.
 */
export async function handleTrackingAttributionPost(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfRejection = validateTrackingMutationRequest(request, options.env)
  if (csrfRejection) return csrfRejection

  const bodyResult = await readJsonObjectBody(request)
  if (!bodyResult.ok) return bodyResult.response

  let validated: Record<string, unknown>
  try {
    validated = parseStoreTrackingAttribution(bodyResult.body) as unknown as Record<string, unknown>
  } catch (err) {
    if (err instanceof TrackingInputError) {
      return jsonBffResponse(
        { code: 'INVALID_TRACKING_INPUT', message: err.message },
        { status: 400 }
      )
    }
    return jsonBffResponse(
      { code: 'INVALID_TRACKING_INPUT', message: 'Invalid attribution payload.' },
      { status: 400 }
    )
  }

  return forwardTrackingPostWithOptionalAuth(
    request,
    '/store/tracking/attribution',
    validated,
    options
  )
}

/**
 * Same-origin BFF handler for `POST /api/tracking/events` (and `/account/api/tracking/events`).
 * - Enforces same-origin CSRF check + `application/json` Content-Type + 32 KiB body cap.
 * - Explicitly blocks the 4 server-authoritative events (`purchase`, `custom_payment_received`,
 *   `order_refunded`, `complete_registration`) and reserved server event_id prefixes at the BFF layer.
 * - Strictly validates payload against Wave 1 `parseStoreTrackingEvent` and forwards ONLY the
 *   allowlisted Store wire fields to Medusa `POST /store/tracking/events`.
 */
export async function handleTrackingEventsPost(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfRejection = validateTrackingMutationRequest(request, options.env)
  if (csrfRejection) return csrfRejection

  const bodyResult = await readJsonObjectBody(request)
  if (!bodyResult.ok) return bodyResult.response

  const rawBody = bodyResult.body
  const rawEventName = typeof rawBody.event_name === 'string' ? rawBody.event_name.trim() : ''
  if (SERVER_ONLY_EVENTS.has(rawEventName)) {
    return jsonBffResponse(
      {
        code: 'SERVER_ONLY_EVENT_REJECTED',
        message: 'Server-authoritative conversion events cannot be submitted from web clients.',
      },
      { status: 403 }
    )
  }

  const rawEventId = typeof rawBody.event_id === 'string' ? rawBody.event_id.trim() : ''
  if (rawEventId && hasReservedServerEventIdPrefix(rawEventId)) {
    return jsonBffResponse(
      {
        code: 'RESERVED_EVENT_ID_REJECTED',
        message: 'Reserved server event_id prefixes are not allowed from web clients.',
      },
      { status: 403 }
    )
  }

  let wirePayload: StoreTrackingEventRequest
  try {
    const parsed = parseStoreTrackingEvent(rawBody)
    wirePayload = {
      event_id: parsed.event_id,
      event_name: parsed.event_name as StoreTrackingEventName,
      source: parsed.source as 'web' | 'app',
      event_time: parsed.event_time,
      ...(parsed.items.length > 0 ? { items: parsed.items } : {}),
      ...(Object.keys(parsed.attribution).length > 0
        ? { attribution: parsed.attribution }
        : {}),
      ...(Object.keys(parsed.metadata).length > 0
        ? { metadata: parsed.metadata as StoreTrackingEventRequest['metadata'] }
        : {}),
    }
  } catch (err) {
    if (err instanceof TrackingInputError) {
      return jsonBffResponse(
        { code: 'INVALID_TRACKING_INPUT', message: err.message },
        { status: 400 }
      )
    }
    return jsonBffResponse(
      { code: 'INVALID_TRACKING_INPUT', message: 'Invalid tracking event payload.' },
      { status: 400 }
    )
  }

  const response = await forwardTrackingPostWithOptionalAuth(
    request,
    '/store/tracking/events',
    wirePayload as unknown as Record<string, unknown>,
    options
  )

  // Non-blocking telemetry degradation: if Medusa's tracking endpoint is not mounted (404)
  // or temporarily unavailable (5xx), return 202 `{ event_id, queued: false }` so background
  // web telemetry never pollutes browser consoles or disrupts shopper UX.
  // Validation/security/rate-limit errors (400/401/403/413/429) still surface faithfully.
  if (response.status === 404 || response.status >= 500) {
    return jsonBffResponse(
      { event_id: wirePayload.event_id, queued: false },
      { status: 202 }
    )
  }

  return response
}

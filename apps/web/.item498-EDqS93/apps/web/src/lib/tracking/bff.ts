import {
  isPaymentLinkSubmission,
  parseStoreTrackingAttribution,
  parseStoreTrackingEvent,
  SERVER_TRACKING_EVENTS,
  TrackingInputError,
  type StoreTrackingEventRequest,
} from '../../../../../packages/contracts/src/tracking.ts'
import {
  executeAuthenticatedMedusa,
  visitorHeaders,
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
import {
  hasReservedServerEventIdPrefix,
  isPaymentCardIsolatedEvent,
} from './adapters.ts'
import { isStorefrontPreviewPath } from '../preview-orders-path.ts'
import type { StoreTrackingEventName } from './types.ts'

const SERVER_ONLY_EVENTS = new Set<string>(SERVER_TRACKING_EVENTS)
const MAX_TRACKING_UPSTREAM_RESPONSE_BYTES = 64 * 1024

function extractPathnameFromUrlOrPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('/')) {
    return trimmed.split(/[?#]/, 1)[0] ?? null
  }
  try {
    return new URL(trimmed).pathname
  } catch {
    return null
  }
}

function isPreviewUrlOrPath(raw: unknown): boolean {
  const pathname = extractPathnameFromUrlOrPath(raw)
  return pathname !== null && isStorefrontPreviewPath(pathname)
}

function isPreviewRequestSignal(request: Request): boolean {
  if (request.headers.get('x-d4u-preview-mode')?.trim() === '1') {
    return true
  }
  const referer = request.headers.get('referer')
  if (isPreviewUrlOrPath(referer)) {
    return true
  }
  return false
}

function isPreviewBodySignal(body: Record<string, unknown>): boolean {
  if (isPreviewUrlOrPath(body.page_url)) return true

  const checkTouch = (touch: unknown): boolean => {
    if (!touch || typeof touch !== 'object' || Array.isArray(touch)) return false
    const record = touch as Record<string, unknown>
    return isPreviewUrlOrPath(record.landing_page) || isPreviewUrlOrPath(record.referrer)
  }

  if (checkTouch(body.first_touch) || checkTouch(body.last_touch)) {
    return true
  }

  if (
    body.attribution &&
    typeof body.attribution === 'object' &&
    !Array.isArray(body.attribution)
  ) {
    const attr = body.attribution as Record<string, unknown>
    if (checkTouch(attr.first_touch) || checkTouch(attr.last_touch)) {
      return true
    }
  }

  if (
    body.metadata &&
    typeof body.metadata === 'object' &&
    !Array.isArray(body.metadata)
  ) {
    const meta = body.metadata as Record<string, unknown>
    if (isPreviewUrlOrPath(meta.page_path) || isPreviewUrlOrPath(meta.page_url)) {
      return true
    }
  }

  if (
    body.properties &&
    typeof body.properties === 'object' &&
    !Array.isArray(body.properties)
  ) {
    const props = body.properties as Record<string, unknown>
    if (isPreviewUrlOrPath(props.page_path) || isPreviewUrlOrPath(props.pathname)) {
      return true
    }
  }

  return false
}

export function isPreviewTrackingSignal(
  request: Request,
  body?: Record<string, unknown> | null
): boolean {
  if (isPreviewRequestSignal(request)) return true
  if (body && isPreviewBodySignal(body)) return true
  return false
}

function previewIgnoredTrackingResponse(): Response {
  return jsonBffResponse(
    { ok: true, ignored: true, code: 'PREVIEW_IGNORED' },
    { status: 202 }
  )
}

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

type UpstreamSuccessValidator = (body: Record<string, unknown>) => boolean

function isValidAttributionUpstreamBody(body: Record<string, unknown>): boolean {
  return (
    typeof body.entity_type === 'string' &&
    typeof body.entity_id === 'string' &&
    typeof body.source_locked === 'boolean'
  )
}

function isValidEventUpstreamBody(body: Record<string, unknown>): boolean {
  return typeof body.event_id === 'string' && typeof body.queued === 'boolean'
}

async function forwardPublicTrackingPost(
  request: Request,
  upstreamPath: string,
  payload: Record<string, unknown>,
  validateSuccessBody: UpstreamSuccessValidator,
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
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-publishable-api-key': upstream.config.publishableKey,
        ...visitorHeaders(request, env),
      },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: controller.signal,
    })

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

    // Validate 2xx upstream JSON contract rather than silently passing malformed/empty bodies (P2-04).
    if (response.ok) {
      if (!parsedBody || !validateSuccessBody(parsedBody)) {
        return jsonBffResponse(
          {
            code: 'INVALID_UPSTREAM_RESPONSE',
            message: 'Tracking upstream returned an invalid response payload.',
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
  validateSuccessBody: UpstreamSuccessValidator,
  options: BffRuntimeOptions & { forceAnonymous?: boolean } = {}
): Promise<Response> {
  if (!options.forceAnonymous) {
    const authCookies = readAuthCookies(request)
    if (authCookies.accessToken || authCookies.refreshToken) {
      const result = await executeAuthenticatedMedusa(request, {
        method: 'POST',
        upstreamPath,
        body: payload,
        maxResponseBytes: options.maxResponseBytes ?? MAX_TRACKING_UPSTREAM_RESPONSE_BYTES,
        ...options,
      })
      if (result.status >= 200 && result.status < 300 && !validateSuccessBody(result.body)) {
        return jsonBffResponse(
          {
            code: 'INVALID_UPSTREAM_RESPONSE',
            message: 'Tracking upstream returned an invalid response payload.',
          },
          { status: 502, setCookies: result.setCookies }
        )
      }
      return jsonBffResponse(result.body, {
        status: result.status,
        setCookies: result.setCookies,
        extraHeaders: result.retryAfter ? { 'Retry-After': result.retryAfter } : undefined,
      })
    }
  }
  return forwardPublicTrackingPost(
    request,
    upstreamPath,
    payload,
    validateSuccessBody,
    options
  )
}

/**
 * Same-origin BFF handler for `POST /api/tracking/attribution` and `POST /account/api/tracking/attribution`.
 * - Enforces same-origin CSRF check + `application/json` Content-Type + 32 KiB body cap.
 * - Strictly validates payload against Wave 1 R2 `parseStoreTrackingAttribution`.
 * - Forwards customer login session (when auth cookies are present) + publishable key + client context
 *   to Medusa `POST /store/tracking/attribution`.
 */
export async function handleTrackingAttributionPost(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfRejection = validateTrackingMutationRequest(request, options.env)
  if (csrfRejection) return csrfRejection

  if (isPreviewRequestSignal(request)) {
    return previewIgnoredTrackingResponse()
  }

  const bodyResult = await readJsonObjectBody(request)
  if (!bodyResult.ok) return bodyResult.response

  if (isPreviewBodySignal(bodyResult.body)) {
    return previewIgnoredTrackingResponse()
  }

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
    isValidAttributionUpstreamBody,
    options
  )
}

/**
 * Same-origin BFF handler for `POST /api/tracking/events`.
 * - Enforces same-origin CSRF check + `application/json` Content-Type + 32 KiB body cap.
 * - Explicitly blocks the 4 server-authoritative events (`purchase`, `custom_payment_received`,
 *   `order_refunded`, `complete_registration`) and reserved server event_id prefixes.
 * - Strictly isolates `payment_card_viewed` and `/pay/*` page views (P1-03): strips any
 *   device attribution and forces the anonymous public path (never attaches customer auth).
 * - Preserves distinguishable upstream status codes, `Retry-After`, and validates 2xx JSON (P2-04).
 */
export async function handleTrackingEventsPost(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfRejection = validateTrackingMutationRequest(request, options.env)
  if (csrfRejection) return csrfRejection

  if (isPreviewRequestSignal(request)) {
    return previewIgnoredTrackingResponse()
  }

  const bodyResult = await readJsonObjectBody(request)
  if (!bodyResult.ok) return bodyResult.response

  if (isPreviewBodySignal(bodyResult.body)) {
    return previewIgnoredTrackingResponse()
  }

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
  let forceAnonymous = false
  try {
    const parsed = parseStoreTrackingEvent(rawBody)
    const cleanMetadata = parsed.metadata as StoreTrackingEventRequest['metadata']
    forceAnonymous = isPaymentCardIsolatedEvent(parsed.event_name, cleanMetadata)

    wirePayload = {
      event_id: parsed.event_id,
      event_name: parsed.event_name as StoreTrackingEventName,
      source: parsed.source as 'web' | 'app',
      event_time: parsed.event_time,
      ...(!forceAnonymous && parsed.page_url && { page_url: parsed.page_url }),
      ...(parsed.currency && { currency: parsed.currency }),
      ...(parsed.value_cents != null && { value_cents: parsed.value_cents }),
      ...(parsed.items.length > 0 ? { items: parsed.items } : {}),
      ...((!forceAnonymous || isPaymentLinkSubmission(parsed.event_name, cleanMetadata?.page_type)) &&
          Object.keys(parsed.attribution).length > 0
        ? { attribution: parsed.attribution }
        : {}),
      ...(Object.keys(parsed.metadata).length > 0
        ? { metadata: cleanMetadata }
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

  return forwardTrackingPostWithOptionalAuth(
    request,
    '/store/tracking/events',
    wirePayload as unknown as Record<string, unknown>,
    isValidEventUpstreamBody,
    { ...options, forceAnonymous }
  )
}

import {
  PREVIEW_HEADERS,
  PREVIEW_SESSION_TTL_SECONDS,
  type PreviewCustomerSummary,
  type StorefrontPreviewSession,
} from '../../../../packages/contracts/src/customer-tools.ts'
import {
  ORDER_FILTERS,
  type OrderKind,
} from '../../../../packages/contracts/src/order-center.ts'
import { studioOrderNumber } from '../../../../packages/contracts/src/studio-order.ts'
import {
  isLocalDirectHttpRequest,
  isSecureCookieRequest,
  MAX_UPSTREAM_PROXY_RESPONSE_BYTES,
  parseAuthoritativeRefreshExpiresAt,
  readBoundedText,
  readJsonObjectBody,
  UPSTREAM_FETCH_TIMEOUT_MS,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
} from './bff-auth.ts'
import { toSafeMediaUrl } from './media-url.ts'
import {
  PREVIEW_ORDERS_ROOT,
  PREVIEW_RESOURCE_ID_PATTERN,
  PREVIEW_TOKEN_PATTERN,
  toSafePreviewMediaUrl,
} from './preview-orders-path.ts'

export const PREVIEW_COOKIE_NAME_SECURE = '__Secure-d4u_orders_preview'
export const PREVIEW_COOKIE_NAME_LOCAL = 'd4u_orders_preview'
export const PREVIEW_BACKEND_ROOT = '/api/internal/storefront-preview'

const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/
const ORDER_CENTER_ALLOWED_QUERY_KEYS = new Set([
  'order_kind',
  'source',
  'q',
  'order_status',
  'payment_status',
  'refund_status',
  'fulfillment_status',
  'risk_status',
  'currency_code',
  'limit',
  'offset',
])
const CUSTOM_ORDERS_ALLOWED_QUERY_KEYS = new Set(['limit', 'offset'])

export interface PreviewBffRuntimeOptions {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  nowMs?: () => number
  timeoutMs?: number
  maxResponseBytes?: number
}

export const PREVIEW_BFF_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
}

export function previewJsonResponse(
  body: unknown,
  options: {
    status?: number
    setCookie?: string
    extraHeaders?: Record<string, string>
  } = {}
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    ...PREVIEW_BFF_HEADERS,
    ...(options.extraHeaders ?? {}),
  })
  if (options.setCookie) {
    headers.append('Set-Cookie', options.setCookie)
  }
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers,
  })
}

export function previewForbiddenResponse(
  message = 'Preview sessions are read-only.'
): Response {
  return previewJsonResponse(
    {
      code: 'READ_ONLY_PREVIEW_FORBIDDEN',
      message,
    },
    { status: 403 }
  )
}

function previewExpiredResponse(
  message = 'Preview session expired.'
): Response {
  return previewJsonResponse(
    {
      code: 'PREVIEW_EXPIRED',
      message,
    },
    { status: 401 }
  )
}

function previewUnavailableResponse(
  message = 'Storefront preview is temporarily unavailable.'
): Response {
  return previewJsonResponse(
    {
      code: 'PREVIEW_UNAVAILABLE',
      message,
    },
    { status: 503 }
  )
}

export function resolvePreviewBackendConfig(
  env: Record<string, string | undefined> = process.env
):
  | { ok: true; backendUrl: string; internalSecret: string }
  | { ok: false; response: Response } {
  const internalSecret = (env.STOREFRONT_PREVIEW_INTERNAL_SECRET || '').trim()
  if (!internalSecret) {
    return {
      ok: false,
      response: previewUnavailableResponse(),
    }
  }
  const backendUrl = (
    env.MEDUSA_BACKEND_URL ||
    env.NEXT_PUBLIC_MEDUSA_BACKEND_URL ||
    'http://localhost:9000'
  )
    .trim()
    .replace(/\/+$/, '')

  return { ok: true, backendUrl, internalSecret }
}

function parseExactOrigin(
  raw: string,
  options: { requireHttps?: boolean } = {}
): string | null {
  try {
    const parsed = new URL(raw)
    if (options.requireHttps) {
      if (parsed.protocol !== 'https:') return null
    } else if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    return parsed.origin.toLowerCase()
  } catch {
    return null
  }
}

function collectAllowedSameOrigins(
  request: Request,
  env: Record<string, string | undefined> = process.env
): Set<string> {
  const allowed = new Set<string>()
  const strictProduction =
    env.NODE_ENV === 'production' &&
    !(
      env.ALLOW_LOCAL_HTTP_AUTH_COOKIES === '1' &&
      isLocalDirectHttpRequest(request)
    )

  const appOriginRaw = env.APP_ORIGIN?.trim() || ''
  const siteUrlRaw = env.NEXT_PUBLIC_SITE_URL?.trim() || ''

  if (strictProduction) {
    for (const raw of [appOriginRaw, siteUrlRaw]) {
      if (!raw) continue
      const parsed = parseExactOrigin(raw, { requireHttps: true })
      if (parsed) allowed.add(parsed)
    }
    return allowed
  }

  if (appOriginRaw || siteUrlRaw) {
    for (const raw of [appOriginRaw, siteUrlRaw]) {
      if (!raw) continue
      const parsed = parseExactOrigin(raw)
      if (parsed) allowed.add(parsed)
    }
    return allowed
  }

  try {
    const parsedUrl = new URL(request.url)
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return allowed
    }
    const rawHostHeader = request.headers.get('host')?.trim() || ''
    let host = parsedUrl.host
    if (rawHostHeader) {
      if (/[\s,/@\\]/.test(rawHostHeader)) return allowed
      host = rawHostHeader
    }
    const forwardedProto = request.headers
      .get('x-forwarded-proto')
      ?.split(',')[0]
      ?.trim()
      .toLowerCase()
    const proto =
      parsedUrl.protocol === 'https:' || forwardedProto === 'https'
        ? 'https:'
        : 'http:'
    const origin = parseExactOrigin(`${proto}//${host}`)
    if (origin) allowed.add(origin)
  } catch {
    // Fail closed
  }
  return allowed
}

export function validatePreviewExchangeOrigin(
  request: Request,
  env: Record<string, string | undefined> = process.env
): Response | null {
  const allowedOrigins = collectAllowedSameOrigins(request, env)
  const rawOrigin = request.headers.get('origin')?.trim() || ''
  const candidateOrigin =
    rawOrigin && rawOrigin.toLowerCase() !== 'null'
      ? parseExactOrigin(rawOrigin)
      : null

  if (!candidateOrigin || !allowedOrigins.has(candidateOrigin)) {
    return previewJsonResponse(
      {
        code: 'FORBIDDEN_ORIGIN',
        message: 'Cross-origin preview exchange rejected.',
      },
      { status: 403 }
    )
  }

  const contentType = request.headers.get('content-type') || ''
  const mediaType = contentType.split(';', 1)[0].trim().toLowerCase()
  if (mediaType !== 'application/json') {
    return previewJsonResponse(
      {
        code: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Content-Type must be application/json.',
      },
      { status: 415 }
    )
  }

  return null
}

export function buildPreviewSessionCookie(
  previewToken: string,
  viewId: string,
  options: { maxAgeSeconds: number; secure: boolean }
): string {
  const cookieName = options.secure
    ? PREVIEW_COOKIE_NAME_SECURE
    : PREVIEW_COOKIE_NAME_LOCAL
  const maxAge = Math.max(
    0,
    Math.min(PREVIEW_SESSION_TTL_SECONDS, Math.floor(options.maxAgeSeconds))
  )
  const parts = [
    `${cookieName}=${encodeURIComponent(previewToken)}`,
    `Path=${PREVIEW_ORDERS_ROOT}/${viewId}`,
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAge}`,
  ]
  if (options.secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

/**
 * Scans a raw `Cookie` header strictly for the preview session cookie name and
 * decodes ONLY that single value. Never touches or decodes unrelated customer
 * session cookies (`d4u_cust_at`, `d4u_cust_rt`, `d4u_cust_did`).
 */
export function extractSinglePreviewCookieValue(
  cookieHeader: string | null | undefined,
  options: { secure: boolean; decode?: (raw: string) => string }
): string | null {
  if (!cookieHeader) return null
  const decode = options.decode ?? decodeURIComponent
  let secureMatch: string | null = null
  let localMatch: string | null = null

  for (const segment of cookieHeader.split(';')) {
    const idx = segment.indexOf('=')
    if (idx <= 0) continue
    const name = segment.slice(0, idx).trim()
    if (name === PREVIEW_COOKIE_NAME_SECURE) {
      if (secureMatch === null) {
        secureMatch = segment.slice(idx + 1).trim()
      }
    } else if (!options.secure && name === PREVIEW_COOKIE_NAME_LOCAL) {
      if (localMatch === null) {
        localMatch = segment.slice(idx + 1).trim()
      }
    }
  }

  const rawMatched = options.secure ? secureMatch : (secureMatch ?? localMatch)
  if (!rawMatched) return null

  let decoded: string
  try {
    decoded = decode(rawMatched).trim()
  } catch {
    decoded = rawMatched.trim()
  }
  if (!decoded || !PREVIEW_TOKEN_PATTERN.test(decoded)) {
    return null
  }
  return decoded
}

export function readPreviewSessionCookie(
  request: Request,
  options: { secure: boolean; decode?: (raw: string) => string }
): string | null {
  return extractSinglePreviewCookieValue(request.headers.get('cookie'), options)
}

export function sanitizePreviewMediaUrls(rawUrls: unknown): string[] {
  if (!Array.isArray(rawUrls)) return []
  const out: string[] = []
  for (const item of rawUrls) {
    const safe = toSafeMediaUrl(item)
    if (safe) out.push(safe)
  }
  return out
}

/**
 * Strips any untrusted external media URLs (including third-party trackers,
 * non-HTTPS links, or query-bearing URLs) from preview payloads before they
 * reach the browser, allowing ONLY strict HTTPS hosts in `ALLOWED_MEDIA_HOSTS`
 * for local orders and `PREVIEW_ALLOWED_MEDIA_HOSTS` (adding `img.365d4u.cn`)
 * for Flow studio order `preview_url` and `galleries`.
 */
export function sanitizePreviewPayloadMedia(
  body: Record<string, unknown>
): Record<string, unknown> {
  const sanitizeArtifact = (raw: unknown): unknown => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
    const obj = raw as Record<string, unknown>
    const next: Record<string, unknown> = { ...obj }
    if ('media_urls' in obj) {
      next.media_urls = sanitizePreviewMediaUrls(obj.media_urls)
    }
    if ('url' in obj) {
      next.url = toSafeMediaUrl(obj.url)
    }
    return next
  }

  const sanitizeStudioGalleries = (rawGalleries: unknown): unknown[] => {
    if (!Array.isArray(rawGalleries)) return []
    const out: unknown[] = []
    for (const rawGroup of rawGalleries) {
      if (!rawGroup || typeof rawGroup !== 'object' || Array.isArray(rawGroup)) {
        continue
      }
      const groupObj = rawGroup as Record<string, unknown>
      if (!Array.isArray(groupObj.media)) continue
      const safeMedia: unknown[] = []
      for (const rawMedia of groupObj.media) {
        if (!rawMedia || typeof rawMedia !== 'object' || Array.isArray(rawMedia)) {
          continue
        }
        const mediaObj = rawMedia as Record<string, unknown>
        const safeUrl = toSafePreviewMediaUrl(mediaObj.url)
        if (!safeUrl) continue
        safeMedia.push({ ...mediaObj, url: safeUrl })
      }
      if (safeMedia.length > 0) {
        out.push({ ...groupObj, media: safeMedia })
      }
    }
    return out
  }

  const sanitizeOrderObject = (raw: unknown): unknown => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
    const obj = raw as Record<string, unknown>
    const next: Record<string, unknown> = { ...obj }
    if ('preview_url' in obj) {
      next.preview_url = toSafePreviewMediaUrl(obj.preview_url)
    }
    if ('galleries' in obj) {
      next.galleries = sanitizeStudioGalleries(obj.galleries)
    }
    if (Array.isArray(obj.artifacts)) {
      next.artifacts = obj.artifacts.map(sanitizeArtifact)
    }
    if (Array.isArray(obj.items)) {
      next.items = obj.items.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item
        const itemObj = item as Record<string, unknown>
        if ('thumbnail' in itemObj) {
          return { ...itemObj, thumbnail: toSafeMediaUrl(itemObj.thumbnail) }
        }
        return item
      })
    }
    if (
      obj.custom &&
      typeof obj.custom === 'object' &&
      !Array.isArray(obj.custom)
    ) {
      const customObj = obj.custom as Record<string, unknown>
      if (Array.isArray(customObj.artifacts)) {
        next.custom = {
          ...customObj,
          artifacts: customObj.artifacts.map(sanitizeArtifact),
        }
      }
    }
    return next
  }

  const sanitized: Record<string, unknown> = { ...body }
  if (Array.isArray(body.artifacts)) {
    sanitized.artifacts = body.artifacts.map(sanitizeArtifact)
  }
  if (
    body.order &&
    typeof body.order === 'object' &&
    !Array.isArray(body.order)
  ) {
    sanitized.order = sanitizeOrderObject(body.order)
  }
  if (Array.isArray(body.orders)) {
    sanitized.orders = body.orders.map(sanitizeOrderObject)
  }
  return sanitized
}

export function parsePreviewOrderCenterQuery(
  searchParams: URLSearchParams
): { ok: true; queryString: string } | { ok: false; response: Response } {
  const out = new URLSearchParams()
  const seen = new Set<string>()

  for (const [key, raw] of searchParams.entries()) {
    if (!ORDER_CENTER_ALLOWED_QUERY_KEYS.has(key)) {
      return {
        ok: false,
        response: previewJsonResponse(
          {
            code: 'INVALID_ORDER_QUERY',
            message: `Unsupported query parameter: ${key}`,
          },
          { status: 400 }
        ),
      }
    }
    if (seen.has(key)) {
      return {
        ok: false,
        response: previewJsonResponse(
          {
            code: 'INVALID_ORDER_QUERY',
            message: `Duplicate query parameter: ${key}`,
          },
          { status: 400 }
        ),
      }
    }
    seen.add(key)

    const trimmed = raw.trim()
    if (!trimmed) {
      return {
        ok: false,
        response: previewJsonResponse(
          { code: 'INVALID_ORDER_QUERY', message: `Invalid ${key}` },
          { status: 400 }
        ),
      }
    }

    if (key === 'limit' || key === 'offset') {
      if (!/^\d{1,10}$/.test(trimmed)) {
        return {
          ok: false,
          response: previewJsonResponse(
            { code: 'INVALID_ORDER_QUERY', message: `Invalid ${key}` },
            { status: 400 }
          ),
        }
      }
      const num = Number(trimmed)
      if (
        !Number.isSafeInteger(num) ||
        num > (key === 'limit' ? 100 : 2_147_483_647) ||
        (key === 'limit' && num < 1)
      ) {
        return {
          ok: false,
          response: previewJsonResponse(
            { code: 'INVALID_ORDER_QUERY', message: `Invalid ${key}` },
            { status: 400 }
          ),
        }
      }
      out.set(key, String(num))
      continue
    }

    if (key === 'q') {
      if (trimmed.length > 128 || CONTROL_CHAR_PATTERN.test(raw)) {
        return {
          ok: false,
          response: previewJsonResponse(
            { code: 'INVALID_ORDER_QUERY', message: 'Invalid search query' },
            { status: 400 }
          ),
        }
      }
      out.set('q', trimmed)
      continue
    }

    if (key === 'currency_code') {
      if (!/^[a-z]{3}$/i.test(trimmed)) {
        return {
          ok: false,
          response: previewJsonResponse(
            { code: 'INVALID_ORDER_QUERY', message: 'Invalid currency_code' },
            { status: 400 }
          ),
        }
      }
      out.set('currency_code', trimmed.toLowerCase())
      continue
    }

    const allowedValues = ORDER_FILTERS[
      key as keyof typeof ORDER_FILTERS
    ] as readonly string[] | undefined
    if (!allowedValues || !allowedValues.includes(trimmed)) {
      return {
        ok: false,
        response: previewJsonResponse(
          { code: 'INVALID_ORDER_QUERY', message: `Invalid ${key}` },
          { status: 400 }
        ),
      }
    }
    out.set(key, trimmed)
  }

  const qs = out.toString()
  return { ok: true, queryString: qs ? `?${qs}` : '' }
}

export function parsePreviewCustomOrdersQuery(
  searchParams: URLSearchParams
): { ok: true; queryString: string } | { ok: false; response: Response } {
  const out = new URLSearchParams()
  const seen = new Set<string>()

  for (const [key, raw] of searchParams.entries()) {
    if (!CUSTOM_ORDERS_ALLOWED_QUERY_KEYS.has(key) || seen.has(key)) {
      return {
        ok: false,
        response: previewJsonResponse(
          {
            code: 'INVALID_PREVIEW_REQUEST',
            message: `Unsupported query parameter: ${key}`,
          },
          { status: 400 }
        ),
      }
    }
    seen.add(key)
    const trimmed = raw.trim()
    if (!/^\d{1,10}$/.test(trimmed)) {
      return {
        ok: false,
        response: previewJsonResponse(
          { code: 'INVALID_PREVIEW_REQUEST', message: `Invalid ${key}` },
          { status: 400 }
        ),
      }
    }
    const num = Number(trimmed)
    if (
      !Number.isSafeInteger(num) ||
      (key === 'limit' && (num < 1 || num > 50)) ||
      (key === 'offset' && (num < 0 || num > 2_147_483_647))
    ) {
      return {
        ok: false,
        response: previewJsonResponse(
          { code: 'INVALID_PREVIEW_REQUEST', message: `Invalid ${key}` },
          { status: 400 }
        ),
      }
    }
    out.set(key, String(num))
  }

  const qs = out.toString()
  return { ok: true, queryString: qs ? `?${qs}` : '' }
}

export function resolvePreviewResourceUpstreamPath(
  resource: readonly string[] | undefined | null,
  searchParams: URLSearchParams
): { ok: true; upstreamPath: string } | { ok: false; response: Response } {
  if (!Array.isArray(resource) || resource.length === 0) {
    return { ok: false, response: previewForbiddenResponse() }
  }

  if (
    resource.length === 2 &&
    resource[0] === 'order-center' &&
    resource[1] === 'orders'
  ) {
    const query = parsePreviewOrderCenterQuery(searchParams)
    if (!query.ok) return query
    return {
      ok: true,
      upstreamPath: `${PREVIEW_BACKEND_ROOT}/order-center/orders${query.queryString}`,
    }
  }

  if (
    resource.length === 3 &&
    resource[0] === 'order-center' &&
    resource[1] === 'orders'
  ) {
    const id = resource[2] ?? ''
    if (!PREVIEW_RESOURCE_ID_PATTERN.test(id)) {
      return { ok: false, response: previewForbiddenResponse() }
    }
    if (Array.from(searchParams.keys()).length > 0) {
      return {
        ok: false,
        response: previewJsonResponse(
          {
            code: 'INVALID_PREVIEW_REQUEST',
            message: 'Unexpected query parameters.',
          },
          { status: 400 }
        ),
      }
    }
    return {
      ok: true,
      upstreamPath: `${PREVIEW_BACKEND_ROOT}/order-center/orders/${encodeURIComponent(id)}`,
    }
  }

  if (resource.length === 1 && resource[0] === 'custom-orders') {
    const query = parsePreviewCustomOrdersQuery(searchParams)
    if (!query.ok) return query
    return {
      ok: true,
      upstreamPath: `${PREVIEW_BACKEND_ROOT}/custom-orders${query.queryString}`,
    }
  }

  if (resource.length === 2 && resource[0] === 'custom-orders') {
    const id = resource[1] ?? ''
    if (!PREVIEW_RESOURCE_ID_PATTERN.test(id)) {
      return { ok: false, response: previewForbiddenResponse() }
    }
    if (Array.from(searchParams.keys()).length > 0) {
      return {
        ok: false,
        response: previewJsonResponse(
          {
            code: 'INVALID_PREVIEW_REQUEST',
            message: 'Unexpected query parameters.',
          },
          { status: 400 }
        ),
      }
    }
    return {
      ok: true,
      upstreamPath: `${PREVIEW_BACKEND_ROOT}/custom-orders/${encodeURIComponent(id)}`,
    }
  }

  if (resource.length === 1 && resource[0] === 'studio-orders') {
    if (Array.from(searchParams.keys()).length > 0) {
      return {
        ok: false,
        response: previewJsonResponse(
          {
            code: 'INVALID_PREVIEW_REQUEST',
            message: 'Unexpected query parameters.',
          },
          { status: 400 }
        ),
      }
    }
    return {
      ok: true,
      upstreamPath: `${PREVIEW_BACKEND_ROOT}/studio-orders`,
    }
  }

  if (
    resource.length === 2 &&
    resource[0] === 'studio-orders' &&
    resource[1] === 'detail'
  ) {
    const entries = Array.from(searchParams.entries())
    if (entries.length !== 1 || entries[0]?.[0] !== 'order_no') {
      return {
        ok: false,
        response: previewJsonResponse(
          {
            code: 'INVALID_PREVIEW_REQUEST',
            message: 'A single valid order_no query parameter is required.',
          },
          { status: 400 }
        ),
      }
    }
    const orderNo = entries[0][1]
    if (!studioOrderNumber.test(orderNo)) {
      return {
        ok: false,
        response: previewJsonResponse(
          {
            code: 'INVALID_PREVIEW_REQUEST',
            message: 'Invalid studio order number.',
          },
          { status: 400 }
        ),
      }
    }
    const qs = new URLSearchParams({ order_no: orderNo }).toString()
    return {
      ok: true,
      upstreamPath: `${PREVIEW_BACKEND_ROOT}/studio-orders/detail?${qs}`,
    }
  }

  return { ok: false, response: previewForbiddenResponse() }
}

async function fetchPreviewUpstreamJson(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  options: { timeoutMs?: number; maxResponseBytes?: number } = {}
): Promise<
  | { ok: true; status: number; body: Record<string, unknown> }
  | { ok: false; response: Response }
> {
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : UPSTREAM_FETCH_TIMEOUT_MS
  const maxBytes =
    typeof options.maxResponseBytes === 'number' && options.maxResponseBytes > 0
      ? Math.floor(options.maxResponseBytes)
      : MAX_UPSTREAM_PROXY_RESPONSE_BYTES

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
    const upstream = await fetchImpl(url, {
      ...init,
      cache: 'no-store',
      signal: controller.signal,
    })
    const rawText = await readBoundedText(upstream, maxBytes, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })
    let body: Record<string, unknown> = {}
    if (rawText) {
      try {
        const parsed = JSON.parse(rawText)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          body = parsed as Record<string, unknown>
        }
      } catch {
        body = {}
      }
    }
    return { ok: true, status: upstream.status, body }
  } catch (err) {
    if (
      timedOut ||
      err instanceof UpstreamTimeoutError ||
      err instanceof UpstreamResponseTooLargeError
    ) {
      return { ok: false, response: previewUnavailableResponse() }
    }
    return { ok: false, response: previewUnavailableResponse() }
  } finally {
    clearTimeout(timer)
  }
}

function parseCustomerSummary(raw: unknown): PreviewCustomerSummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  if (typeof obj.id !== 'string' || !obj.id.trim()) return null
  const nullableStr = (v: unknown) =>
    v === null || v === undefined ? null : typeof v === 'string' ? v : null
  return {
    id: obj.id.trim(),
    email: nullableStr(obj.email),
    first_name: nullableStr(obj.first_name),
    last_name: nullableStr(obj.last_name),
  }
}

function parseAuthorizedOrderKinds(raw: unknown): OrderKind[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null
  const valid: OrderKind[] = []
  const seen = new Set<OrderKind>()
  for (const item of raw) {
    if (item !== 'standard' && item !== 'custom' && item !== 'invoice') {
      return null
    }
    if (!seen.has(item)) {
      seen.add(item)
      valid.push(item)
    }
  }
  return valid
}

export async function handlePreviewExchange(
  request: Request,
  runtime: PreviewBffRuntimeOptions = {}
): Promise<Response> {
  if (request.method.toUpperCase() !== 'POST') {
    return previewForbiddenResponse()
  }

  const env = runtime.env ?? process.env
  const originError = validatePreviewExchangeOrigin(request, env)
  if (originError) return originError

  const url = new URL(request.url)
  if (Array.from(url.searchParams.keys()).length > 0) {
    return previewJsonResponse(
      { code: 'INVALID_PREVIEW_REQUEST', message: 'Unexpected query parameters.' },
      { status: 400 }
    )
  }

  const parsedBody = await readJsonObjectBody(request)
  if (!parsedBody.ok) return parsedBody.response

  const keys = Object.keys(parsedBody.body)
  if (keys.length !== 1 || keys[0] !== 'code' || typeof parsedBody.body.code !== 'string') {
    return previewJsonResponse(
      { code: 'INVALID_PREVIEW_REQUEST', message: 'A valid preview code is required.' },
      { status: 400 }
    )
  }

  const code = parsedBody.body.code
  if (!PREVIEW_TOKEN_PATTERN.test(code)) {
    return previewExpiredResponse()
  }

  const configResult = resolvePreviewBackendConfig(env)
  if (!configResult.ok) return configResult.response

  const fetchImpl = runtime.fetchImpl ?? fetch
  const upstreamResult = await fetchPreviewUpstreamJson(
    fetchImpl,
    `${configResult.backendUrl}${PREVIEW_BACKEND_ROOT}/exchange`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        [PREVIEW_HEADERS.internal]: configResult.internalSecret,
      },
      body: JSON.stringify({ code }),
    },
    {
      timeoutMs: runtime.timeoutMs,
      maxResponseBytes: runtime.maxResponseBytes,
    }
  )
  if (!upstreamResult.ok) return upstreamResult.response

  if (upstreamResult.status >= 500) {
    if (
      upstreamResult.status === 503 &&
      upstreamResult.body.code === 'STUDIO_ORDERS_UNAVAILABLE'
    ) {
      return previewJsonResponse(
        {
          code: 'STUDIO_ORDERS_UNAVAILABLE',
          message: 'Studio products are temporarily unavailable.',
        },
        { status: 503 }
      )
    }
    return previewUnavailableResponse()
  }

  if (upstreamResult.status !== 200) {
    const upstreamCode =
      typeof upstreamResult.body.code === 'string' && upstreamResult.body.code.trim()
        ? upstreamResult.body.code.trim()
        : upstreamResult.status === 401
          ? 'PREVIEW_EXPIRED'
          : upstreamResult.status === 403
            ? 'READ_ONLY_PREVIEW_FORBIDDEN'
            : 'INVALID_PREVIEW_REQUEST'
    return previewJsonResponse(
      { code: upstreamCode },
      { status: upstreamResult.status }
    )
  }

  const previewToken = upstreamResult.body.preview_token
  const viewId = upstreamResult.body.view_id
  const expiresAtRaw = upstreamResult.body.expires_at
  const customerSummary = parseCustomerSummary(upstreamResult.body.customer_summary)
  const authorizedKinds = parseAuthorizedOrderKinds(
    upstreamResult.body.authorized_order_kinds
  )
  const parsedExpiry = parseAuthoritativeRefreshExpiresAt(expiresAtRaw)

  if (
    typeof previewToken !== 'string' ||
    !PREVIEW_TOKEN_PATTERN.test(previewToken) ||
    typeof viewId !== 'string' ||
    !PREVIEW_TOKEN_PATTERN.test(viewId) ||
    !parsedExpiry ||
    !customerSummary ||
    !authorizedKinds
  ) {
    return previewUnavailableResponse()
  }

  const nowMs = runtime.nowMs ? runtime.nowMs() : Date.now()
  const remainingSeconds = Math.floor((parsedExpiry.expiresAtMs - nowMs) / 1000)
  if (remainingSeconds <= 0) {
    return previewExpiredResponse()
  }

  const secure = isSecureCookieRequest(request, env)
  const setCookie = buildPreviewSessionCookie(previewToken, viewId, {
    maxAgeSeconds: Math.min(PREVIEW_SESSION_TTL_SECONDS, remainingSeconds),
    secure,
  })

  // Strictly strip `preview_token` before returning metadata to the browser.
  // Enable Flow Products ONLY when backend explicitly returns `allowed_studio_orders === true`
  // (older tokens/responses omitting the field fail closed to `false`).
  const allowedStudioOrders = upstreamResult.body.allowed_studio_orders === true
  const browserSafeMetadata: StorefrontPreviewSession = {
    view_id: viewId,
    expires_at: parsedExpiry.iso,
    customer_summary: customerSummary,
    authorized_order_kinds: authorizedKinds,
    allowed_studio_orders: allowedStudioOrders,
  }

  return previewJsonResponse(browserSafeMetadata, {
    status: 200,
    setCookie,
  })
}

export async function handlePreviewResourceRead(
  request: Request,
  params: { view?: string; resource?: string[] },
  runtime: PreviewBffRuntimeOptions = {}
): Promise<Response> {
  if (request.method.toUpperCase() !== 'GET') {
    return previewForbiddenResponse()
  }

  const url = new URL(request.url)
  const resourceResult = resolvePreviewResourceUpstreamPath(
    params.resource,
    url.searchParams
  )
  if (!resourceResult.ok) return resourceResult.response

  const viewId = typeof params.view === 'string' ? params.view.trim() : ''
  if (!PREVIEW_TOKEN_PATTERN.test(viewId)) {
    return previewExpiredResponse()
  }

  const env = runtime.env ?? process.env
  const secure = isSecureCookieRequest(request, env)
  const previewToken = readPreviewSessionCookie(request, { secure })
  if (!previewToken) {
    return previewExpiredResponse()
  }

  const configResult = resolvePreviewBackendConfig(env)
  if (!configResult.ok) return configResult.response

  const fetchImpl = runtime.fetchImpl ?? fetch
  const upstreamResult = await fetchPreviewUpstreamJson(
    fetchImpl,
    `${configResult.backendUrl}${resourceResult.upstreamPath}`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        [PREVIEW_HEADERS.internal]: configResult.internalSecret,
        [PREVIEW_HEADERS.session]: previewToken,
        [PREVIEW_HEADERS.view]: viewId,
      },
    },
    {
      timeoutMs: runtime.timeoutMs,
      maxResponseBytes: runtime.maxResponseBytes,
    }
  )
  if (!upstreamResult.ok) return upstreamResult.response

  if (upstreamResult.status >= 500) {
    if (
      upstreamResult.status === 503 &&
      upstreamResult.body.code === 'STUDIO_ORDERS_UNAVAILABLE'
    ) {
      return previewJsonResponse(
        {
          code: 'STUDIO_ORDERS_UNAVAILABLE',
          message: 'Studio products are temporarily unavailable.',
        },
        { status: 503 }
      )
    }
    return previewUnavailableResponse()
  }

  const responseBody =
    upstreamResult.status === 200
      ? sanitizePreviewPayloadMedia(upstreamResult.body)
      : upstreamResult.body

  return previewJsonResponse(responseBody, {
    status: upstreamResult.status,
  })
}

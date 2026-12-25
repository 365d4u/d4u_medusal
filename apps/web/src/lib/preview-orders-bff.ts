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
  ORDER_STAGE_MEDIA_BUCKETS,
  type OrderStageMediaBucket,
} from '../../../../packages/contracts/src/order-master.ts'
import {
  parseStoreUnifiedOrderQuery,
  storeMediaStages,
  storeUnifiedOrderId,
} from '../../../../packages/contracts/src/store-unified-orders.ts'
import { AccountInputError } from '../../../../packages/contracts/src/account.ts'
import { matchesChatMediaRange, parseChatMediaRange } from '../../../../packages/contracts/src/chat-media-range.ts'
import {
  isLocalDirectHttpRequest,
  isSecureCookieRequest,
  MAX_UPSTREAM_PROXY_RESPONSE_BYTES,
  parseAuthoritativeRefreshExpiresAt,
  readBoundedText,
  readJsonObjectBody,
  STUDIO_PRODUCTS_TIMEOUT_MS,
  UPSTREAM_FETCH_TIMEOUT_MS,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
} from './bff-auth.ts'
import { publicChatThreads } from './chat-proxy.ts'
import { toSafeMediaUrl } from './media-url.ts'
import {
  PREVIEW_CHAT_TOKEN_PATTERN,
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
const CHAT_HISTORY_TIMEOUT_MS = 12_000
const CHAT_MEDIA_TIMEOUT_MS = 18_000
const MAX_CHAT_MEDIA_ERROR_BYTES = 16 * 1024
const MAX_CHAT_IMAGE_BYTES = 32 * 1024 * 1024
const MAX_CHAT_VIDEO_BYTES = 512 * 1024 * 1024
const ALLOWED_CHAT_MEDIA_CONTENT_TYPE =
  /^(?:image\/(?:jpeg|png|webp|gif|avif|bmp)|video\/(?:mp4|quicktime|webm|ogg))$/
const CHAT_ATTACHMENTS: ReadonlySet<string> = new Set([
  'image',
  'video',
  'audio',
  'file',
  'share',
])
const CHAT_REQUEST_ID_PATTERN = /^[a-f0-9]{16}$/
const CHAT_ATTEMPT_PATTERN = /^[123]$/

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
        if (!safeUrl || (mediaObj.type !== 'image' && mediaObj.type !== 'video')) continue
        safeMedia.push({ type: mediaObj.type, url: safeUrl })
      }
      if (safeMedia.length > 0) {
        out.push({ kind: groupObj.kind, media: safeMedia })
      }
    }
    return out
  }

  const sanitizeStageMedia = (
    rawStageMedia: unknown
  ): Record<string, Array<{ type: 'image' | 'video'; url: string }>> => {
    const empty: Record<string, Array<{ type: 'image' | 'video'; url: string }>> = {}
    for (const stage of storeMediaStages) {
      empty[stage] = []
    }
    if (!rawStageMedia || typeof rawStageMedia !== 'object' || Array.isArray(rawStageMedia)) {
      return empty
    }
    const obj = rawStageMedia as Record<string, unknown>
    for (const stage of storeMediaStages) {
      const list = obj[stage]
      if (!Array.isArray(list)) continue
      for (const rawMedia of list) {
        if (!rawMedia || typeof rawMedia !== 'object' || Array.isArray(rawMedia)) {
          continue
        }
        const mediaObj = rawMedia as Record<string, unknown>
        const safeUrl = toSafePreviewMediaUrl(mediaObj.url)
        if (!safeUrl || (mediaObj.type !== 'image' && mediaObj.type !== 'video')) continue
        empty[stage].push({ type: mediaObj.type, url: safeUrl })
      }
    }
    return empty
  }

  const sanitizeStageMediaGroups = (
    rawGroups: unknown
  ): Array<{
    bucket: OrderStageMediaBucket
    versions: Array<{
      version_no: number
      media: Array<{ type: 'image' | 'video'; url: string; version_no: number }>
    }>
  }> => {
    if (!Array.isArray(rawGroups)) return []
    const byBucket = new Map<
      OrderStageMediaBucket,
      Array<{
        version_no: number
        media: Array<{ type: 'image' | 'video'; url: string; version_no: number }>
      }>
    >()
    for (const rawGroup of rawGroups) {
      if (!rawGroup || typeof rawGroup !== 'object' || Array.isArray(rawGroup)) continue
      const groupObj = rawGroup as Record<string, unknown>
      const bucket = groupObj.bucket
      if (
        typeof bucket !== 'string' ||
        !(ORDER_STAGE_MEDIA_BUCKETS as readonly string[]).includes(bucket)
      ) {
        continue
      }
      const safeVersions: Array<{
        version_no: number
        media: Array<{ type: 'image' | 'video'; url: string; version_no: number }>
      }> = []
      if (Array.isArray(groupObj.versions)) {
        for (const rawVer of groupObj.versions) {
          if (!rawVer || typeof rawVer !== 'object' || Array.isArray(rawVer)) continue
          const verObj = rawVer as Record<string, unknown>
          const versionNo = verObj.version_no
          if (typeof versionNo !== 'number' || !Number.isSafeInteger(versionNo) || versionNo < 1) {
            continue
          }
          if (!Array.isArray(verObj.media)) continue
          const safeMedia: Array<{ type: 'image' | 'video'; url: string; version_no: number }> = []
          for (const rawMedia of verObj.media) {
            if (!rawMedia || typeof rawMedia !== 'object' || Array.isArray(rawMedia)) continue
            const mediaObj = rawMedia as Record<string, unknown>
            const safeUrl = toSafePreviewMediaUrl(mediaObj.url)
            if (!safeUrl || (mediaObj.type !== 'image' && mediaObj.type !== 'video')) continue
            safeMedia.push({ type: mediaObj.type, url: safeUrl, version_no: versionNo })
          }
          if (safeMedia.length > 0) {
            safeVersions.push({ version_no: versionNo, media: safeMedia })
          }
        }
      }
      safeVersions.sort((a, b) => b.version_no - a.version_no)
      byBucket.set(bucket as OrderStageMediaBucket, safeVersions)
    }
    return ORDER_STAGE_MEDIA_BUCKETS.map((bucket) => ({
      bucket,
      versions: byBucket.get(bucket) ?? [],
    }))
  }

  const sanitizeOrderObject = (raw: unknown): unknown => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
    const obj = raw as Record<string, unknown>
    const next: Record<string, unknown> = { ...obj }
    if ('preview_url' in obj) {
      next.preview_url = toSafePreviewMediaUrl(obj.preview_url)
    }
    if ('product_thumbnail' in obj) {
      next.product_thumbnail = toSafePreviewMediaUrl(obj.product_thumbnail)
    }
    if ('product_public_url' in obj) {
      const rawPublicUrl =
        typeof obj.product_public_url === 'string' ? obj.product_public_url.trim() : ''
      next.product_public_url =
        obj.is_generic_custom_product !== true &&
        /^\/product\/[A-Za-z0-9._~%-]+$/.test(rawPublicUrl)
          ? rawPublicUrl
          : null
    }
    if (Array.isArray(obj.line_items)) {
      next.line_items = obj.line_items.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item
        const itemObj = item as Record<string, unknown>
        if ('product_thumbnail' in itemObj) {
          return {
            ...itemObj,
            product_thumbnail: toSafePreviewMediaUrl(itemObj.product_thumbnail),
          }
        }
        return item
      })
    }
    if ('galleries' in obj) {
      next.galleries = sanitizeStudioGalleries(obj.galleries)
    }
    if ('stage_media' in obj) {
      next.stage_media = sanitizeStageMedia(obj.stage_media)
    }
    if ('stage_media_groups' in obj) {
      const groups = sanitizeStageMediaGroups(obj.stage_media_groups)
      next.stage_media_groups = obj.fulfillment_mode === 'standard'
        ? groups.filter(group => group.bucket === 'finished')
        : groups
    }
    // Defense-in-depth: read-only preview must never expose payment links.
    if ('pending_payments' in obj) {
      next.pending_payments = []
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

export function parsePreviewChatHistoryQuery(
  searchParams: URLSearchParams
): { ok: true; queryString: string } | { ok: false; response: Response } {
  const seen = new Set<string>()
  let thread: string | null = null
  let earlier: string | null = null

  for (const [key, value] of searchParams.entries()) {
    if ((key !== 'thread' && key !== 'earlier') || seen.has(key)) {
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
    if (!PREVIEW_CHAT_TOKEN_PATTERN.test(value)) {
      return {
        ok: false,
        response: previewJsonResponse(
          { code: 'INVALID_PREVIEW_REQUEST', message: `Invalid ${key}` },
          { status: 400 }
        ),
      }
    }
    seen.add(key)
    if (key === 'thread') thread = value
    else earlier = value
  }

  if (earlier !== null && thread === null) {
    return {
      ok: false,
      response: previewJsonResponse(
        {
          code: 'INVALID_PREVIEW_REQUEST',
          message: 'The earlier cursor requires a thread parameter.',
        },
        { status: 400 }
      ),
    }
  }

  const out = new URLSearchParams()
  if (thread !== null) out.set('thread', thread)
  if (earlier !== null) out.set('earlier', earlier)
  const qs = out.toString()
  return { ok: true, queryString: qs ? `?${qs}` : '' }
}

export function parsePreviewChatMediaQuery(
  searchParams: URLSearchParams
): { ok: true; queryString: string } | { ok: false; response: Response } {
  const entries = Array.from(searchParams.entries())
  if (entries.length !== 1 || entries[0]?.[0] !== 'key') {
    return {
      ok: false,
      response: previewJsonResponse(
        {
          code: 'INVALID_PREVIEW_REQUEST',
          message: 'A single valid media key query parameter is required.',
        },
        { status: 400 }
      ),
    }
  }
  const key = entries[0][1]
  if (!PREVIEW_CHAT_TOKEN_PATTERN.test(key)) {
    return {
      ok: false,
      response: previewJsonResponse(
        { code: 'INVALID_PREVIEW_REQUEST', message: 'Invalid media key.' },
        { status: 400 }
      ),
    }
  }
  const qs = new URLSearchParams({ key }).toString()
  return { ok: true, queryString: `?${qs}` }
}

export function parsePreviewUnifiedOrdersQuery(
  searchParams: URLSearchParams
): { ok: true; queryString: string } | { ok: false; response: Response } {
  const allowedKeys = new Set(['limit', 'offset', 'fulfillment_mode', 'q'])
  const rawInput: Record<string, string> = {}
  const seen = new Set<string>()

  for (const [key, value] of searchParams.entries()) {
    if (!allowedKeys.has(key) || seen.has(key)) {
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
    rawInput[key] = value
  }

  try {
    const parsed = parseStoreUnifiedOrderQuery(rawInput)
    const out = new URLSearchParams()
    if (parsed.limit !== undefined) out.set('limit', String(parsed.limit))
    if (parsed.offset !== undefined) out.set('offset', String(parsed.offset))
    if (parsed.fulfillment_mode !== undefined) {
      out.set('fulfillment_mode', parsed.fulfillment_mode)
    }
    if (parsed.q !== undefined) out.set('q', parsed.q)
    const qs = out.toString()
    return { ok: true, queryString: qs ? `?${qs}` : '' }
  } catch (err) {
    return {
      ok: false,
      response: previewJsonResponse(
        {
          code: 'INVALID_PREVIEW_REQUEST',
          message:
            err instanceof AccountInputError
              ? err.message
              : 'Invalid unified order query.',
        },
        { status: 400 }
      ),
    }
  }
}

export function resolvePreviewResourceUpstreamPath(
  resource: readonly string[] | undefined | null,
  searchParams: URLSearchParams
):
  | { ok: true; upstreamPath: string; resourceKind?: 'chat-history' | 'chat-media' }
  | { ok: false; response: Response } {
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

  if (resource.length === 1 && resource[0] === 'unified-orders') {
    const query = parsePreviewUnifiedOrdersQuery(searchParams)
    if (!query.ok) return query
    return {
      ok: true,
      upstreamPath: `${PREVIEW_BACKEND_ROOT}/unified-orders${query.queryString}`,
    }
  }

  if (resource.length === 2 && resource[0] === 'unified-orders') {
    const id = resource[1] ?? ''
    if (!storeUnifiedOrderId.test(id)) {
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
      upstreamPath: `${PREVIEW_BACKEND_ROOT}/unified-orders/${encodeURIComponent(id)}`,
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

  if (resource.length === 1 && resource[0] === 'chat-history') {
    const query = parsePreviewChatHistoryQuery(searchParams)
    if (!query.ok) return query
    return {
      ok: true,
      upstreamPath: `${PREVIEW_BACKEND_ROOT}/chat-history${query.queryString}`,
      resourceKind: 'chat-history',
    }
  }

  if (
    resource.length === 2 &&
    resource[0] === 'chat-history' &&
    resource[1] === 'media'
  ) {
    const query = parsePreviewChatMediaQuery(searchParams)
    if (!query.ok) return query
    return {
      ok: true,
      upstreamPath: `${PREVIEW_BACKEND_ROOT}/chat-history/media${query.queryString}`,
      resourceKind: 'chat-media',
    }
  }

  return { ok: false, response: previewForbiddenResponse() }
}

function parseValidRetryAfterHeader(raw: string | null): string | undefined {
  const trimmed = raw?.trim() ?? ''
  return /^[1-9]\d{0,4}$/.test(trimmed) ? trimmed : undefined
}

function buildSafePreviewChatErrorResponse(
  status: number,
  body: Record<string, unknown>,
  retryAfter: string | undefined,
  isMedia: boolean
): Response {
  const rawCode =
    typeof body.code === 'string' && body.code.trim() ? body.code.trim() : ''

  if (status === 400) {
    return previewJsonResponse({ code: 'INVALID_PREVIEW_REQUEST' }, { status: 400 })
  }
  if (status === 401) {
    return previewJsonResponse({ code: 'PREVIEW_EXPIRED' }, { status: 401 })
  }
  if (status === 403) {
    return previewJsonResponse(
      { code: 'READ_ONLY_PREVIEW_FORBIDDEN' },
      { status: 403 }
    )
  }
  if (status === 404) {
    const allowed404 = isMedia
      ? new Set(['MEDIA_UNAVAILABLE', 'CUSTOMER_NOT_FOUND'])
      : new Set(['CHAT_UNAVAILABLE', 'CUSTOMER_NOT_FOUND'])
    const code = allowed404.has(rawCode)
      ? rawCode
      : isMedia
        ? 'MEDIA_UNAVAILABLE'
        : 'CHAT_UNAVAILABLE'
    return previewJsonResponse({ code }, { status: 404 })
  }
  if (status === 409) {
    return previewJsonResponse({ code: 'CHAT_ACCOUNT_CONFLICT' }, { status: 409 })
  }
  if (status === 416) {
    return previewJsonResponse({ code: 'INVALID_RANGE' }, { status: 416 })
  }
  if (status === 429) {
    return previewJsonResponse(
      { code: 'RATE_LIMITED' },
      {
        status: 429,
        extraHeaders: retryAfter ? { 'Retry-After': retryAfter } : undefined,
      }
    )
  }
  if (status === 503) {
    const allowed503 = isMedia
      ? new Set(['MEDIA_UNAVAILABLE', 'PREVIEW_UNAVAILABLE'])
      : new Set(['CHAT_UNAVAILABLE', 'PREVIEW_UNAVAILABLE'])
    const code = allowed503.has(rawCode) ? rawCode : 'PREVIEW_UNAVAILABLE'
    return previewJsonResponse({ code }, { status: 503 })
  }
  return previewUnavailableResponse()
}

function sanitizePreviewChatHistoryPayload(
  body: Record<string, unknown>
): Record<string, unknown> | null {
  const threads = publicChatThreads(body.threads)
  if (!threads || !Array.isArray(body.messages)) {
    return null
  }
  if (
    body.selected !== null &&
    (typeof body.selected !== 'string' || !PREVIEW_TOKEN_PATTERN.test(body.selected))
  ) {
    return null
  }
  if (
    body.earlier !== null &&
    (typeof body.earlier !== 'string' || !PREVIEW_CHAT_TOKEN_PATTERN.test(body.earlier))
  ) {
    return null
  }

  const messages: Array<{
    side: 'customer' | 'support'
    at: string
    text: string | null
    attachment: string | null
    media: Array<{ type: 'image' | 'video'; key: string }>
  }> = []
  for (const rawMsg of body.messages.slice(0, 30)) {
    if (!rawMsg || typeof rawMsg !== 'object' || Array.isArray(rawMsg)) {
      return null
    }
    const m = rawMsg as Record<string, unknown>
    if (
      (m.side !== 'customer' && m.side !== 'support') ||
      typeof m.at !== 'string' ||
      !Number.isFinite(Date.parse(m.at))
    ) {
      return null
    }
    const text =
      m.text === null || m.text === undefined
        ? null
        : typeof m.text === 'string'
          ? m.text
          : null
    const attachment =
      m.attachment === null || m.attachment === undefined
        ? null
        : typeof m.attachment === 'string' && CHAT_ATTACHMENTS.has(m.attachment)
          ? m.attachment
          : null
    const media: Array<{ type: 'image' | 'video'; key: string }> = []
    if (Array.isArray(m.media)) {
      // The backend reviews each attachment and permits one archived reply with 30 files.
      for (const rawFile of m.media.slice(0, 30)) {
        if (!rawFile || typeof rawFile !== 'object' || Array.isArray(rawFile)) {
          continue
        }
        const f = rawFile as Record<string, unknown>
        if (
          (f.type === 'image' || f.type === 'video') &&
          typeof f.key === 'string' &&
          PREVIEW_CHAT_TOKEN_PATTERN.test(f.key)
        ) {
          media.push({ type: f.type, key: f.key })
        }
      }
    }
    messages.push({
      side: m.side,
      at: m.at,
      text,
      attachment,
      media,
    })
  }

  const sanitized: Record<string, unknown> = {
    threads,
    selected: body.selected,
    messages,
    earlier: body.earlier,
  }
  if (body.empty_reason === 'missing_customer_email') {
    sanitized.empty_reason = 'missing_customer_email'
  }
  return sanitized
}

async function handlePreviewChatMediaStream(params: {
  request: Request
  upstreamUrl: string
  internalSecret: string
  previewToken: string
  viewId: string
  fetchImpl: typeof fetch
  timeoutMs?: number
}): Promise<Response> {
  const range = params.request.headers.get('range')
  const requested = range === null ? null : parseChatMediaRange(range)
  if (range !== null && !requested) {
    return previewJsonResponse({ code: 'INVALID_RANGE' }, { status: 416 })
  }

  const timeoutMs =
    typeof params.timeoutMs === 'number' && params.timeoutMs > 0
      ? Math.floor(params.timeoutMs)
      : CHAT_MEDIA_TIMEOUT_MS

  const controller = new AbortController()
  let timedOut = false
  const onClientAbort = () => controller.abort()
  params.request.signal?.addEventListener('abort', onClientAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') {
    timer.unref()
  }

  const upstreamHeaders: Record<string, string> = {
    'Accept-Encoding': 'identity',
    [PREVIEW_HEADERS.internal]: params.internalSecret,
    [PREVIEW_HEADERS.session]: params.previewToken,
    [PREVIEW_HEADERS.view]: params.viewId,
    ...(range ? { Range: range } : {}),
  }

  let keepClientAbortListener = false
  try {
    const upstream = await params.fetchImpl(params.upstreamUrl, {
      method: 'GET',
      headers: upstreamHeaders,
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    })

    if (upstream.status === 200 || upstream.status === 206) {
      const rawType = upstream.headers.get('content-type') || ''
      const contentType = rawType.split(';', 1)[0]?.trim().toLowerCase() || ''
      const isValidType = ALLOWED_CHAT_MEDIA_CONTENT_TYPE.test(contentType)
      const isImage = contentType.startsWith('image/')
      const rawLength = upstream.headers.get('content-length')?.trim() || ''
      let validLength: string | null = null
      if (rawLength) {
        if (!/^[1-9]\d{0,11}$/.test(rawLength)) {
          await upstream.body?.cancel().catch(() => {})
          return previewJsonResponse({ code: 'MEDIA_UNAVAILABLE' }, { status: 404 })
        }
        const lengthNum = Number(rawLength)
        const maxBytes = isImage ? MAX_CHAT_IMAGE_BYTES : MAX_CHAT_VIDEO_BYTES
        if (!Number.isSafeInteger(lengthNum) || lengthNum <= 0 || lengthNum > maxBytes) {
          await upstream.body?.cancel().catch(() => {})
          return previewJsonResponse({ code: 'MEDIA_UNAVAILABLE' }, { status: 404 })
        }
        validLength = rawLength
      }

      const rawContentRange = upstream.headers.get('content-range')?.trim() || ''
      const partialInvalid =
        upstream.status === 206 &&
        !matchesChatMediaRange(requested, rawContentRange, Number(validLength))

      if (!isValidType || !upstream.body || partialInvalid) {
        await upstream.body?.cancel().catch(() => {})
        return previewJsonResponse({ code: 'MEDIA_UNAVAILABLE' }, { status: 404 })
      }

      const headers = new Headers({
        ...PREVIEW_BFF_HEADERS,
        'Content-Type': contentType,
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Security-Policy': "default-src 'none'; media-src 'self'; sandbox",
      })
      if (validLength) {
        headers.set('Content-Length', validLength)
      }
      if (upstream.status === 206 && rawContentRange) {
        headers.set('Content-Range', rawContentRange)
      }
      const acceptRanges = upstream.headers.get('accept-ranges')?.trim().toLowerCase()
      if (acceptRanges === 'bytes' || upstream.status === 206) {
        headers.set('Accept-Ranges', 'bytes')
      }

      keepClientAbortListener = true
      return new Response(upstream.body, {
        status: upstream.status,
        headers,
      })
    }

    const rawText = await readBoundedText(upstream, MAX_CHAT_MEDIA_ERROR_BYTES, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })
    let errorBody: Record<string, unknown> = {}
    if (rawText) {
      try {
        const parsed = JSON.parse(rawText)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          errorBody = parsed as Record<string, unknown>
        }
      } catch {
        errorBody = {}
      }
    }
    const retryAfter = parseValidRetryAfterHeader(
      upstream.headers.get('retry-after')
    )
    return buildSafePreviewChatErrorResponse(
      upstream.status,
      errorBody,
      retryAfter,
      true
    )
  } catch {
    return previewJsonResponse({ code: 'MEDIA_UNAVAILABLE' }, { status: 503 })
  } finally {
    clearTimeout(timer)
    if (!keepClientAbortListener) {
      params.request.signal?.removeEventListener('abort', onClientAbort)
    }
  }
}

async function fetchPreviewUpstreamJson(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  options: {
    timeoutMs?: number
    maxResponseBytes?: number
    clientSignal?: AbortSignal
  } = {}
): Promise<
  | { ok: true; status: number; body: Record<string, unknown>; retryAfter?: string }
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
  const onClientAbort = () => controller.abort()
  options.clientSignal?.addEventListener('abort', onClientAbort, { once: true })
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
    const retryAfter = parseValidRetryAfterHeader(
      upstream.headers.get('retry-after')
    )
    return { ok: true, status: upstream.status, body, retryAfter }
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
    options.clientSignal?.removeEventListener('abort', onClientAbort)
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
  // Enable Flow Products and Chat History ONLY when backend explicitly returns `=== true`
  // (older tokens/responses omitting either field fail closed to `false`).
  const allowedStudioOrders = upstreamResult.body.allowed_studio_orders === true
  const allowedChatHistory = upstreamResult.body.allowed_chat_history === true
  const browserSafeMetadata: StorefrontPreviewSession = {
    view_id: viewId,
    expires_at: parsedExpiry.iso,
    customer_summary: customerSummary,
    authorized_order_kinds: authorizedKinds,
    allowed_studio_orders: allowedStudioOrders,
    allowed_chat_history: allowedChatHistory,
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
  const upstreamUrl = `${configResult.backendUrl}${resourceResult.upstreamPath}`

  // Branch binary chat media proxy BEFORE any JSON parsing!
  if (resourceResult.resourceKind === 'chat-media') {
    return handlePreviewChatMediaStream({
      request,
      upstreamUrl,
      internalSecret: configResult.internalSecret,
      previewToken,
      viewId,
      fetchImpl,
      timeoutMs: runtime.timeoutMs,
    })
  }

  const upstreamHeaders: Record<string, string> = {
    Accept: 'application/json',
    [PREVIEW_HEADERS.internal]: configResult.internalSecret,
    [PREVIEW_HEADERS.session]: previewToken,
    [PREVIEW_HEADERS.view]: viewId,
  }
  if (resourceResult.resourceKind === 'chat-history') {
    const rawReqId = request.headers.get('x-chat-request-id')?.trim() ?? ''
    if (CHAT_REQUEST_ID_PATTERN.test(rawReqId)) {
      upstreamHeaders['x-chat-request-id'] = rawReqId
    }
    const rawAttempt = request.headers.get('x-chat-attempt')?.trim() ?? ''
    if (CHAT_ATTEMPT_PATTERN.test(rawAttempt)) {
      upstreamHeaders['x-chat-attempt'] = rawAttempt
    }
  }

  const upstreamResult = await fetchPreviewUpstreamJson(
    fetchImpl,
    upstreamUrl,
    {
      method: 'GET',
      headers: upstreamHeaders,
    },
    {
      timeoutMs:
        runtime.timeoutMs ??
        (resourceResult.resourceKind === 'chat-history'
          ? CHAT_HISTORY_TIMEOUT_MS
          : params.resource?.[0] === 'studio-orders' ||
              params.resource?.[0] === 'unified-orders'
            ? STUDIO_PRODUCTS_TIMEOUT_MS
            : undefined),
      maxResponseBytes: runtime.maxResponseBytes,
      clientSignal: request.signal,
    }
  )
  if (!upstreamResult.ok) return upstreamResult.response

  if (resourceResult.resourceKind === 'chat-history') {
    if (upstreamResult.status !== 200) {
      return buildSafePreviewChatErrorResponse(
        upstreamResult.status,
        upstreamResult.body,
        upstreamResult.retryAfter,
        false
      )
    }
    const sanitizedChat = sanitizePreviewChatHistoryPayload(upstreamResult.body)
    if (!sanitizedChat) {
      return previewJsonResponse({ code: 'CHAT_UNAVAILABLE' }, { status: 503 })
    }
    return previewJsonResponse(sanitizedChat, { status: 200 })
  }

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

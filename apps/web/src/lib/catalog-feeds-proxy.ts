import {
  CATALOG_FEED_PLATFORMS,
  type CatalogFeedPlatform,
} from '../../../../packages/contracts/src/catalog-feeds.ts'
import { resolveStorefrontUpstreamConfig, type StorefrontFetchOptions } from './storefront-api.ts'

export const CATALOG_FEEDS_REVALIDATE_TAG = 'catalog-feeds'
export const CATALOG_FEEDS_REVALIDATE_SECONDS = 300
export const DEFAULT_CATALOG_FEED_CACHE_CONTROL =
  'public, max-age=300, stale-while-revalidate=900'
export const DEFAULT_CATALOG_FEED_PROXY_TIMEOUT_MS = 30_000
export const MAX_CATALOG_FEED_XML_BYTES = 50 * 1024 * 1024 // 50 MiB

const HEADER_VALUE_UNSAFE_RE = /[\r\n\x00-\x1f\x7f]/
const PLATFORM_PARAM_RE = /^(google|meta|pinterest)(?:\.xml)?$/
const MAX_IF_NONE_MATCH_LENGTH = 512
const MAX_PASSTHROUGH_HEADER_LENGTH = 256

export interface PlatformCatalogFeedProxyOptions extends StorefrontFetchOptions {
  revalidate?: number
  maxResponseBytes?: number
}

export function parsePlatformFeedParam(rawParam: string): CatalogFeedPlatform | null {
  if (typeof rawParam !== 'string') return null
  const match = PLATFORM_PARAM_RE.exec(rawParam)
  if (!match) return null
  const candidate = match[1] as CatalogFeedPlatform
  return (CATALOG_FEED_PLATFORMS as readonly string[]).includes(candidate) ? candidate : null
}

export type CatalogFeedQueryResult =
  | { ok: true; includeCustom: boolean }
  | { ok: false; status: 400; code: 'INVALID_FEED_INPUT' }

export function parseCatalogFeedProxyQuery(
  searchParams: URLSearchParams,
  platform: CatalogFeedPlatform
): CatalogFeedQueryResult {
  const keys = Array.from(new Set(searchParams.keys()))
  for (const key of keys) {
    if (key !== 'include_custom') {
      return { ok: false, status: 400, code: 'INVALID_FEED_INPUT' }
    }
  }
  const values = searchParams.getAll('include_custom')
  if (values.length > 1) {
    return { ok: false, status: 400, code: 'INVALID_FEED_INPUT' }
  }
  const raw = values[0]
  if (raw !== undefined && raw !== '0' && raw !== '1') {
    return { ok: false, status: 400, code: 'INVALID_FEED_INPUT' }
  }
  // Per backend contract: only Meta and Pinterest allow include_custom=1; Google forces 0.
  const includeCustom = platform !== 'google' && raw === '1'
  return { ok: true, includeCustom }
}

export function buildUpstreamCatalogFeedPath(
  platform: CatalogFeedPlatform,
  includeCustom: boolean
): string {
  const effectiveCustom = platform !== 'google' && includeCustom
  return `/store/feeds/${platform}.xml${effectiveCustom ? '?include_custom=1' : ''}`
}

function sanitizeHeaderValue(
  raw: string | null | undefined,
  maxLength = MAX_PASSTHROUGH_HEADER_LENGTH
): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > maxLength || HEADER_VALUE_UNSAFE_RE.test(trimmed)) {
    return null
  }
  return trimmed
}

function matchesIfNoneMatch(ifNoneMatch: string | null, etag: string | null): boolean {
  if (!ifNoneMatch || !etag) return false
  const normalizedTarget = etag.replace(/^W\//, '').trim()
  if (!normalizedTarget) return false
  return ifNoneMatch
    .split(',')
    .some((token) => {
      const cleaned = token.trim()
      return cleaned === '*' || cleaned.replace(/^W\//, '') === normalizedTarget
    })
}

function jsonErrorResponse(
  status: 400 | 404,
  code: 'INVALID_FEED_INPUT' | 'UNKNOWN_FEED',
  method: 'GET' | 'HEAD'
): Response {
  const body = method === 'HEAD' ? null : JSON.stringify({ code })
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

function unavailableFeedResponse(method: 'GET' | 'HEAD'): Response {
  return new Response(
    method === 'HEAD' ? null : 'Catalog feed temporarily unavailable.\n',
    {
      status: 503,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
        'X-Content-Type-Options': 'nosniff',
      },
    }
  )
}

async function readBoundedText(
  response: Response,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false }> {
  const declaredLen = response.headers.get('content-length')
  if (declaredLen !== null) {
    const parsedLen = Number.parseInt(declaredLen, 10)
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      await response.body?.cancel().catch(() => undefined)
      return { ok: false }
    }
  }

  if (!response.body) {
    return { ok: true, text: '' }
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        return { ok: false }
      }
      chunks.push(value)
    }
  } catch {
    await reader.cancel().catch(() => undefined)
    return { ok: false }
  } finally {
    reader.releaseLock()
  }

  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, text: new TextDecoder('utf-8').decode(combined) }
}

function isValidRssXmlPayload(body: string): boolean {
  const trimmed = body.trim()
  return (
    trimmed.length > 0 &&
    trimmed.startsWith('<?xml') &&
    trimmed.includes('<rss') &&
    trimmed.includes('</rss>')
  )
}

function buildFeedSuccessHeaders(
  upstreamHeaders: Headers,
  contentLength?: number
): Headers {
  const headers = new Headers()
  headers.set('Content-Type', 'application/xml; charset=utf-8')
  const cacheControl =
    sanitizeHeaderValue(upstreamHeaders.get('cache-control')) ??
    DEFAULT_CATALOG_FEED_CACHE_CONTROL
  headers.set('Cache-Control', cacheControl)
  headers.set('X-Robots-Tag', 'noindex')
  headers.set('X-Content-Type-Options', 'nosniff')
  const etag = sanitizeHeaderValue(upstreamHeaders.get('etag'))
  if (etag) {
    headers.set('ETag', etag)
  }
  if (typeof contentLength === 'number') {
    headers.set('Content-Length', String(contentLength))
  }
  return headers
}

/**
 * Public XML catalog feed proxy for `/feeds/{google,meta,pinterest}[.xml]`.
 * - Forwards validated requests to backend `/store/feeds/{platform}.xml`.
 * - Preserves `ETag`, `304 Not Modified`, `Content-Type`, `Cache-Control`, and `X-Robots-Tag: noindex`.
 * - Tags Next.js Data Cache entries with `catalog-feeds` for on-demand HMAC revalidation.
 * - Never injects cookies or HTML and fails closed with a clean `503` on upstream failures.
 */
export async function handlePlatformCatalogFeedRequest(
  request: Request,
  rawPlatform: string,
  options: PlatformCatalogFeedProxyOptions = {}
): Promise<Response> {
  const method: 'GET' | 'HEAD' =
    request.method.toUpperCase() === 'HEAD' ? 'HEAD' : 'GET'

  const platform = parsePlatformFeedParam(rawPlatform)
  if (!platform) {
    return jsonErrorResponse(404, 'UNKNOWN_FEED', method)
  }

  let searchParams: URLSearchParams
  try {
    searchParams = new URL(request.url).searchParams
  } catch {
    return jsonErrorResponse(400, 'INVALID_FEED_INPUT', method)
  }

  const parsedQuery = parseCatalogFeedProxyQuery(searchParams, platform)
  if (!parsedQuery.ok) {
    return jsonErrorResponse(400, parsedQuery.code, method)
  }

  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) {
    return unavailableFeedResponse(method)
  }

  const upstreamPath = buildUpstreamCatalogFeedPath(platform, parsedQuery.includeCustom)
  const upstreamUrl = `${config.backendUrl}${upstreamPath}`
  const ifNoneMatch = sanitizeHeaderValue(
    request.headers.get('if-none-match'),
    MAX_IF_NONE_MATCH_LENGTH
  )

  const upstreamHeaders: Record<string, string> = {
    'x-publishable-api-key': config.publishableKey,
    Accept: 'application/xml, text/xml;q=0.9',
  }
  if (ifNoneMatch) {
    upstreamHeaders['If-None-Match'] = ifNoneMatch
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_CATALOG_FEED_PROXY_TIMEOUT_MS
  const revalidate = options.revalidate ?? CATALOG_FEEDS_REVALIDATE_SECONDS
  const maxBytes = options.maxResponseBytes ?? MAX_CATALOG_FEED_XML_BYTES

  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()

  let upstreamRes: Response
  try {
    const fetchInit: RequestInit & {
      next?: { revalidate: number; tags: string[] }
    } = {
      method: 'GET',
      headers: upstreamHeaders,
      redirect: 'error',
      signal: controller.signal,
    }
    if (ifNoneMatch) {
      fetchInit.cache = 'no-store'
    } else {
      fetchInit.next = {
        revalidate,
        tags: [CATALOG_FEEDS_REVALIDATE_TAG],
      }
    }
    upstreamRes = await fetchImpl(upstreamUrl, fetchInit)
  } catch {
    clearTimeout(timer)
    return unavailableFeedResponse(method)
  }

  try {
    if (upstreamRes.status === 304) {
      await upstreamRes.body?.cancel().catch(() => undefined)
      return new Response(null, {
        status: 304,
        headers: buildFeedSuccessHeaders(upstreamRes.headers),
      })
    }

    if (upstreamRes.status === 400) {
      await upstreamRes.body?.cancel().catch(() => undefined)
      return jsonErrorResponse(400, 'INVALID_FEED_INPUT', method)
    }

    if (upstreamRes.status === 404) {
      await upstreamRes.body?.cancel().catch(() => undefined)
      return jsonErrorResponse(404, 'UNKNOWN_FEED', method)
    }

    if (upstreamRes.status !== 200) {
      await upstreamRes.body?.cancel().catch(() => undefined)
      return unavailableFeedResponse(method)
    }

    const upstreamContentType = upstreamRes.headers.get('content-type') ?? ''
    if (!/\bxml\b/i.test(upstreamContentType)) {
      await upstreamRes.body?.cancel().catch(() => undefined)
      return unavailableFeedResponse(method)
    }

    const readResult = await readBoundedText(upstreamRes, maxBytes)
    if (!readResult.ok || !isValidRssXmlPayload(readResult.text)) {
      return unavailableFeedResponse(method)
    }

    const etag = sanitizeHeaderValue(upstreamRes.headers.get('etag'))
    if (ifNoneMatch && matchesIfNoneMatch(ifNoneMatch, etag)) {
      return new Response(null, {
        status: 304,
        headers: buildFeedSuccessHeaders(upstreamRes.headers),
      })
    }

    const xml = readResult.text
    const byteLength = Buffer.byteLength(xml, 'utf8')
    return new Response(method === 'HEAD' ? null : xml, {
      status: 200,
      headers: buildFeedSuccessHeaders(upstreamRes.headers, byteLength),
    })
  } finally {
    clearTimeout(timer)
  }
}

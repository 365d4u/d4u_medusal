import { createHash } from 'node:crypto'
import { readBoundedJson } from './bounded-json.ts'
import { resolveStorefrontUpstreamConfig } from './storefront-api.ts'
import {
  DAILY_SHIPMENTS_CACHE_TTL_MS,
  DAILY_SHIPMENTS_NEGATIVE_CACHE_TTL_MS,
  DEFAULT_TIMELINE_PAGE_SIZE,
  MAX_SHIPMENT_ANCHOR_LENGTH,
  MAX_TIMELINE_PAGE_NUMBER,
  MAX_TIMELINE_PAGE_SIZE,
  MAX_TIMELINE_QUERY_LENGTH,
  filterDailyShipments,
  findShipmentByHash,
  recentShipments,
  toShipmentAnchorId,
  type DailyShipmentFilter,
  type DailyShipmentItem,
  type DailyShipmentMediaItem,
  type DailyShipmentsPayload,
  type TimelineApiPayload,
} from './daily-shipments-shared.ts'

// Client components import the shared module directly so parsing and hashing stay server-side.
export * from './daily-shipments-shared.ts'

export interface FetchDailyShipmentsOptions {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  timeoutMs?: number
  maxResponseBytes?: number
  useCache?: boolean
  cacheTtlMs?: number
  negativeCacheTtlMs?: number
  nowMs?: number
}

export const DAILY_SHIPMENTS_UPSTREAM_PATH =
  '/store/legacy?action=feishu_daily_shipments'
export const MAX_DAILY_SHIPMENTS_UPSTREAM_BYTES = 2 * 1024 * 1024 // 2 MiB

const VIDEO_EXT_PATTERN = /\.(mp4|mov|webm|m4v|m3u8)$/i
const MIN_VALID_TIMESTAMP_MS = 946684800000 // 2000-01-01T00:00:00Z
const MAX_VALID_TIMESTAMP_MS = 4102444800000 // 2100-01-01T00:00:00Z

interface CacheEntry {
  items: DailyShipmentItem[]
  expiresAt: number
}

const shipmentCache = new Map<string, CacheEntry>()
const inFlightRequests = new Map<string, Promise<DailyShipmentItem[]>>()

export function resetDailyShipmentsCache(): void {
  shipmentCache.clear()
  inFlightRequests.clear()
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const EMAIL_LOCAL = /^[a-z0-9_+'-]+(?:\.[a-z0-9_+'-]+)*$/i
const EMAIL_HOST = /[@＠][\p{L}\p{M}\p{N}_-]+[.。．｡][\p{L}\p{N}_-]/u
const MASKED_LOCAL = /^(?:[a-z0-9_+'-]?\*{3}|[a-z0-9_+'-][a-z0-9_.+'-]\*{3}[a-z0-9_+'-])$/i

function isEmailDomain(domain: string): boolean {
  if (domain.length > 253) return false
  const labels = domain.split('.')
  return (
    labels.length >= 2 &&
    labels.every((label) => DOMAIN_LABEL.test(label)) &&
    /^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/i.test(labels[labels.length - 1])
  )
}

// Only a single, unambiguous address can supply a display mask. Never reuse a
// free-form suffix, a pre-masked address, or a later entry in an address list.
export function maskShipmentEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const first = raw.split(/[,;]/, 1)[0]
  if (/[\s\x00-\x1f\x7f，、]/.test(first) || first.indexOf('@') !== first.lastIndexOf('@')) {
    return null
  }
  const address = /^mailto:/i.test(first) ? first.slice(7).split('?', 1)[0] : first
  const [local, domain] = address.split('@')
  if (
    !domain ||
    address.length > 254 ||
    local.length > 64 ||
    !EMAIL_LOCAL.test(local) ||
    !isEmailDomain(domain)
  ) return null

  const prefix = local.length > 3 ? local.slice(0, 2) : local.length > 1 ? local[0] : ''
  const suffix = local.length > 3 ? local.slice(-1) : ''
  const masked = prefix + '***' + suffix + '@' + domain.toLowerCase()
  return masked.toLowerCase() === address.toLowerCase() ? null : masked
}

// Inspect the entire value, including URL queries and fragments. Reject ambiguous
// or excessively nested escapes instead of trying to rewrite a signed URL.
function isPublicTextSafe(value: string): boolean {
  for (let depth = 0; depth <= 3; depth++) {
    if (/[\\\x00-\x1f\x7f]/.test(value) || EMAIL_HOST.test(value)) {
      return false
    }
    if (!value.includes('%')) return true
    try {
      value = decodeURIComponent(value)
    } catch {
      return false
    }
  }
  return false
}

function isPublicValueSafe(value: unknown): boolean {
  if (typeof value === 'string') return isPublicTextSafe(value)
  if (value && typeof value === 'object') return Object.values(value).every(isPublicValueSafe)
  return true
}

// The only exception at the shared JSON / SSR / Flight boundary is a verified mask.
function isPublicShipmentSafe({ customerMasked, ...fields }: DailyShipmentItem): boolean {
  if (customerMasked !== null) {
    const [local, domain, extra] = customerMasked.split('@')
    if (extra !== undefined || !domain || !MASKED_LOCAL.test(local) || !isEmailDomain(domain)) {
      return false
    }
  }
  return isPublicValueSafe(fields)
}

function publicOrderId(raw: string): string {
  // Keep legacy order numbers like "D4U 8839" and "Order #A / B+7". Check
  // the full input before truncation. Neither @ nor percent escapes are allowed.
  if (/^[A-Za-z0-9_#./+ -]{1,120}$/.test(raw) && /[A-Za-z0-9]/.test(raw)) return raw
  const digest = createHash('sha256').update(raw).digest('hex').slice(0, 16)
  return 'CUSTOM-' + digest.toUpperCase()
}

export function toSafeShipmentMediaUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || /[\x00-\x1f\x7f]/.test(raw)) return null
  const trimmed = raw.trim()
  const cleaned = trimmed.startsWith('`') && trimmed.endsWith('`')
    ? trimmed.slice(1, -1)
    : trimmed
  if (
    !/^https:\/\/[^/\\\s]/i.test(cleaned) ||
    /[\s`]/.test(cleaned) ||
    !isPublicTextSafe(cleaned)
  ) return null

  try {
    const parsed = new URL(cleaned)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null
    const labels = parsed.hostname.split('.')
    if (labels.length < 2 || !labels.every((label) => DOMAIN_LABEL.test(label))) return null
    if (!parsed.pathname || parsed.pathname === '/') return null
    return cleaned
  } catch {
    return null
  }
}

function extractTextField(field: unknown): string {
  if (typeof field === 'string') return field.trim()
  if (typeof field === 'number' && Number.isFinite(field)) return String(field)

  const mapList = (list: unknown[]): string => {
    const parts: string[] = []
    for (const item of list) {
      if (typeof item === 'string') {
        if (item.trim()) parts.push(item)
      } else if (typeof item === 'number' && Number.isFinite(item)) {
        parts.push(String(item))
      } else {
        const rec = asRecord(item)
        if (!rec) continue
        const text =
          typeof rec.text === 'string'
            ? rec.text
            : typeof rec.name === 'string'
              ? rec.name
              : ''
        if (text) parts.push(text)
      }
    }
    return parts.join('').trim()
  }

  if (Array.isArray(field)) return mapList(field)

  const rec = asRecord(field)
  if (!rec) return ''
  if (Array.isArray(rec.value)) return mapList(rec.value)
  if (typeof rec.text === 'string') return rec.text.trim()
  if (typeof rec.name === 'string') return rec.name.trim()
  return ''
}

function extractMaskedEmail(field: unknown): string | null {
  const value = asRecord(field)?.value ?? field
  for (const entry of Array.isArray(value) ? value : [value]) {
    const rec = asRecord(entry)
    for (const text of [entry, rec?.text, rec?.link, rec?.name]) {
      if (typeof text === 'string' && text.trim()) return maskShipmentEmail(text)
    }
  }
  return null
}

function normalizeNumericTimestamp(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  const ms = value < 1e12 ? Math.round(value * 1000) : Math.round(value)
  if (ms < MIN_VALID_TIMESTAMP_MS || ms > MAX_VALID_TIMESTAMP_MS) return 0
  return ms
}

function extractTimestampMs(field: unknown, depth = 0): number {
  if (depth > 3 || field === null || field === undefined) return 0

  if (typeof field === 'number') {
    return normalizeNumericTimestamp(field)
  }

  if (typeof field === 'string') {
    const trimmed = field.trim()
    if (!trimmed) return 0
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      return normalizeNumericTimestamp(Number(trimmed))
    }
    const parsed = Date.parse(trimmed)
    return Number.isFinite(parsed) ? normalizeNumericTimestamp(parsed) : 0
  }

  if (Array.isArray(field)) {
    for (const entry of field) {
      const ts = extractTimestampMs(entry, depth + 1)
      if (ts > 0) return ts
    }
    return 0
  }

  const rec = asRecord(field)
  if (!rec) return 0
  if (Array.isArray(rec.value)) {
    return extractTimestampMs(rec.value, depth + 1)
  }
  if (rec.timestamp !== undefined) {
    return extractTimestampMs(rec.timestamp, depth + 1)
  }
  if (rec.text !== undefined) {
    return extractTimestampMs(rec.text, depth + 1)
  }
  return 0
}

function detectMediaType(
  rec: Record<string, unknown>,
  safeUrl: string
): 'image' | 'video' {
  const typeCandidates = [rec.type, rec.mime_type, rec.file_type, rec.media_type]
  for (const candidate of typeCandidates) {
    if (typeof candidate === 'string') {
      const lower = candidate.trim().toLowerCase()
      if (lower === 'video' || lower.startsWith('video/')) {
        return 'video'
      }
    }
  }
  try {
    const pathname = new URL(safeUrl).pathname
    if (VIDEO_EXT_PATTERN.test(pathname)) return 'video'
  } catch {
    // ignore
  }
  return 'image'
}

function extractMediaItems(field: unknown): DailyShipmentMediaItem[] {
  const list = Array.isArray(field)
    ? field
    : Array.isArray(asRecord(field)?.value)
      ? (asRecord(field)?.value as unknown[])
      : []

  const media: DailyShipmentMediaItem[] = []
  const seenUrls = new Set<string>()

  for (const entry of list) {
    const rec = asRecord(entry)
    if (!rec) continue
    const rawUrl = rec.media_url ?? rec.url ?? rec.tmp_url
    const safeUrl = toSafeShipmentMediaUrl(rawUrl)
    if (!safeUrl || seenUrls.has(safeUrl)) continue
    seenUrls.add(safeUrl)
    media.push({
      type: detectMediaType(rec, safeUrl),
      url: safeUrl,
    })
  }

  return media
}

function extractRawFeishuItems(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  const root = asRecord(raw)
  if (!root) return []
  const level1 = asRecord(root.data)
  const level2 = asRecord(level1?.data)
  if (Array.isArray(level2?.items)) return level2.items
  if (Array.isArray(level1?.items)) return level1.items
  if (Array.isArray(root.items)) return root.items
  return []
}

/**
 * Parses raw Feishu `feishu_daily_shipments` upstream JSON into a strictly
 * sanitized, PII-masked `DailyShipmentItem[]` contract.
 * Never retains raw `fields` or plaintext customer emails.
 */
export function parseFeishuDailyShipments(raw: unknown): DailyShipmentItem[] {
  const rawItems = extractRawFeishuItems(raw)
  if (rawItems.length === 0) return []

  const indexed: Array<{ item: DailyShipmentItem; index: number }> = []
  const usedAnchors = new Set<string>()
  const nextSuffix = new Map<string, number>()

  for (let i = 0; i < rawItems.length; i++) {
    const entry = asRecord(rawItems[i])
    if (!entry) continue
    const fields = asRecord(entry.fields) ?? entry

    const sku = extractTextField(fields['产品编号'])
    const id = sku || (typeof entry.record_id === 'string' ? entry.record_id.trim() : '')
    const customerMasked = extractMaskedEmail(fields['邮箱'])

    const timestampMs = extractTimestampMs(fields['时间'])
    const media = extractMediaItems(fields['每日出货素材'])

    if (!id && !customerMasked && timestampMs === 0 && media.length === 0) {
      continue
    }

    const displayId = id ? publicOrderId(id) : `ORDER-${i + 1}`
    const baseAnchor = toShipmentAnchorId(displayId, i)
    let anchorId = baseAnchor
    const baseKey = baseAnchor.toLowerCase()
    let suffix = nextSuffix.get(baseKey) ?? 2
    while (usedAnchors.has(anchorId.toLowerCase())) {
      const ending = '-' + suffix++
      anchorId = baseAnchor.slice(0, MAX_SHIPMENT_ANCHOR_LENGTH - ending.length) + ending
    }
    nextSuffix.set(baseKey, suffix)
    usedAnchors.add(anchorId.toLowerCase())

    const coverImage = media.find((m) => m.type === 'image')?.url ?? null
    const hasVideo = media.some((m) => m.type === 'video')

    indexed.push({
      index: i,
      item: {
        id: displayId,
        anchorId,
        timestampMs,
        status: media.length > 0 ? 'completed' : 'processing',
        customerMasked,
        coverImageUrl: coverImage,
        hasVideo,
        media,
      },
    })
  }

  // Stable sort descending by timestampMs so newest completions appear first
  indexed.sort((a, b) => {
    if (b.item.timestampMs !== a.item.timestampMs) {
      return b.item.timestampMs - a.item.timestampMs
    }
    return a.index - b.index
  })

  return indexed.map((entry) => entry.item).filter(isPublicShipmentSafe)
}

/**
 * Fetches and sanitizes daily shipments from Medusa `GET /store/legacy?action=feishu_daily_shipments`.
 * Uses short-TTL in-memory caching with in-flight deduplication and graceful empty fallback.
 */
export async function fetchDailyShipments(
  options: FetchDailyShipmentsOptions = {}
): Promise<DailyShipmentItem[]> {
  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) return []

  const shouldUseCache =
    options.useCache !== undefined ? options.useCache : !options.fetchImpl
  const cacheKey = `${config.backendUrl}|${config.publishableKey}`
  const now = options.nowMs ?? Date.now()
  const ttlMs = options.cacheTtlMs ?? DAILY_SHIPMENTS_CACHE_TTL_MS
  const negativeTtlMs =
    options.negativeCacheTtlMs ?? DAILY_SHIPMENTS_NEGATIVE_CACHE_TTL_MS

  if (shouldUseCache) {
    const cached = shipmentCache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
      return cached.items
    }
    const existingFlight = inFlightRequests.get(cacheKey)
    if (existingFlight) {
      return existingFlight
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 4000
  const maxBytes = options.maxResponseBytes ?? MAX_DAILY_SHIPMENTS_UPSTREAM_BYTES

  const runFetch = async (): Promise<DailyShipmentItem[]> => {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()

    let ok = false
    let items: DailyShipmentItem[] = []
    try {
      const response = await fetchImpl(
        `${config.backendUrl}${DAILY_SHIPMENTS_UPSTREAM_PATH}`,
        {
          method: 'GET',
          headers: {
            'x-publishable-api-key': config.publishableKey,
            Accept: 'application/json',
          },
          cache: 'no-store',
          signal: controller.signal,
        }
      )
      if (response.ok) {
        const raw = await readBoundedJson(response, maxBytes, {
          signal: controller.signal,
          isTimedOut: () => timedOut,
        })
        items = parseFeishuDailyShipments(raw)
        ok = true
      }
    } catch {
      items = []
    } finally {
      clearTimeout(timer)
    }

    if (shouldUseCache) {
      const completedAt = options.nowMs ?? Date.now()
      shipmentCache.set(cacheKey, {
        items,
        expiresAt:
          completedAt + (ok && items.length > 0 ? ttlMs : negativeTtlMs),
      })
    }

    return items
  }

  if (!shouldUseCache) {
    return runFetch()
  }

  const promise = runFetch().finally(() => {
    inFlightRequests.delete(cacheKey)
  })
  inFlightRequests.set(cacheKey, promise)
  return promise
}

export interface TimelineQueryInput {
  page?: string | number | null
  limit?: string | number | null
  filter?: string | null
  q?: string | null
  anchor?: string | null
}

function parseTimelinePositiveInt(
  raw: string | number | null | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  let value: number
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw)) return fallback
    value = raw
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!/^\d+$/.test(trimmed)) return fallback
    value = Number.parseInt(trimmed, 10)
  } else {
    return fallback
  }
  if (!Number.isFinite(value) || value < min) return fallback
  return Math.min(value, max)
}

function parseTimelineFilter(raw: string | null | undefined): DailyShipmentFilter {
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'video'
    ? 'video'
    : 'all'
}

function parseTimelineQueryText(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().slice(0, MAX_TIMELINE_QUERY_LENGTH)
}

/**
 * Paginates, filters, searches, and resolves deep anchors over already-sanitized
 * shipment items so `/timeline` initial SSR and `GET /api/timeline` share one
 * deterministic, zero-PII-leak contract.
 */
export function queryDailyShipmentsPage(
  allItems: readonly DailyShipmentItem[],
  input: TimelineQueryInput = {}
): TimelineApiPayload {
  const limit = parseTimelinePositiveInt(
    input.limit,
    DEFAULT_TIMELINE_PAGE_SIZE,
    1,
    MAX_TIMELINE_PAGE_SIZE
  )
  const requestedPage = parseTimelinePositiveInt(
    input.page,
    1,
    1,
    MAX_TIMELINE_PAGE_NUMBER
  )
  const filter = parseTimelineFilter(input.filter)
  const query = parseTimelineQueryText(input.q)
  const anchor = parseTimelineQueryText(input.anchor)

  const totalAll = allItems.length
  const totalVideoCount = allItems.reduce(
    (count, item) => (item.hasVideo ? count + 1 : count),
    0
  )

  const filtered =
    filter === 'all' && !query
      ? allItems
      : filterDailyShipments(allItems, { filter, query })

  const total = filtered.length
  const totalPages = Math.max(1, Math.ceil(total / limit))
  const page = Math.min(requestedPage, totalPages)
  const start = (page - 1) * limit
  const items = filtered.slice(start, start + limit)
  const hasMore = start + items.length < total

  let anchorItem: DailyShipmentItem | null = null
  let anchorPage: number | null = null
  if (anchor) {
    const matched = findShipmentByHash(allItems, anchor)
    if (matched) {
      anchorItem = matched
      const idx = allItems.indexOf(matched)
      anchorPage = idx >= 0 ? Math.floor(idx / limit) + 1 : null
    }
  }

  return {
    items,
    page,
    limit,
    total,
    totalAll,
    totalVideoCount,
    totalPages,
    hasMore,
    filter,
    query,
    anchorItem,
    anchorPage,
  }
}

// 24 cards at 9s each. Keep the shared, sorted timeline cache intact so
// anchors, pagination and the lightbox still have every original media item.
const TOAST_LIMIT = 24
const TOAST_MAX_BYTES = 24 * 1024

export function buildToastPayload(shipments: readonly DailyShipmentItem[], now: number): DailyShipmentsPayload {
  const items: DailyShipmentsPayload['items'] = []
  let bytes = Buffer.byteLength('{"items":[]}')
  for (const shipment of recentShipments(shipments, now)) {
    const { id, anchorId, timestampMs, status, customerMasked, coverImageUrl, hasVideo } = shipment
    const item = { id, anchorId, timestampMs, status, customerMasked, coverImageUrl, hasVideo }
    // A signed URL can be arbitrarily long. Never truncate a link or send a partial record.
    const size = Buffer.byteLength(JSON.stringify(item)) + (items.length ? 1 : 0)
    if (bytes + size > TOAST_MAX_BYTES) continue
    items.push(item)
    bytes += size
    if (items.length === TOAST_LIMIT) break
  }
  return { items }
}

/**
 * Read-only public BFF handler for `GET /shop/api/daily-shipments`.
 * Intentionally ignores incoming Cookie / Authorization headers and returns
 * strictly server-masked shipment items.
 */
export async function handleDailyShipmentsQuery(
  _request?: Request,
  options: FetchDailyShipmentsOptions = {}
): Promise<Response> {
  const items = await fetchDailyShipments(options)
  const payload = buildToastPayload(items, options.nowMs ?? Date.now())

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=180',
    },
  })
}

/**
 * Read-only paginated/search/anchor public API handler for `GET /api/timeline`.
 * Intentionally ignores incoming Cookie / Authorization headers and serves strictly
 * server-masked records from the same sanitized Feishu shipment cache.
 */
export async function handleTimelineApiQuery(
  request: Request,
  options: FetchDailyShipmentsOptions = {}
): Promise<Response> {
  const url = new URL(request.url, 'http://localhost')
  const allItems = await fetchDailyShipments(options)
  const payload = queryDailyShipmentsPage(allItems, {
    page: url.searchParams.get('page'),
    limit: url.searchParams.get('limit'),
    filter: url.searchParams.get('filter'),
    q: url.searchParams.get('q'),
    anchor: url.searchParams.get('anchor'),
  })

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=180',
    },
  })
}

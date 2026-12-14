import { readBoundedJson } from './bounded-json.ts'
import { resolveStorefrontUpstreamConfig } from './storefront-api.ts'

export interface DailyShipmentMediaItem {
  type: 'image' | 'video'
  url: string
}

export interface DailyShipmentItem {
  id: string
  anchorId: string
  timestampMs: number
  status: 'completed' | 'processing'
  customerMasked: string | null
  coverImageUrl: string | null
  hasVideo: boolean
  media: DailyShipmentMediaItem[]
}

export interface DailyShipmentsPayload {
  items: DailyShipmentItem[]
}

export interface DailyShipmentDateGroup {
  dayKey: string
  label: string
  items: DailyShipmentItem[]
}

export interface DailyShipmentsStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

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
export const DAILY_SHIPMENTS_API_PATH = '/shop/api/daily-shipments'
export const MAX_DAILY_SHIPMENTS_UPSTREAM_BYTES = 2 * 1024 * 1024 // 2 MiB
export const DAILY_SHIPMENTS_CACHE_TTL_MS = 60_000
export const DAILY_SHIPMENTS_NEGATIVE_CACHE_TTL_MS = 15_000
export const DAILY_SHIPMENTS_COLLAPSE_TTL_MS = 3 * 60 * 60 * 1000 // 3 hours
export const DAILY_SHIPMENTS_COLLAPSED_UNTIL_KEY =
  'd4u_daily_shipments_collapsed_until'
export const DAILY_SHIPMENTS_TOAST_ENTRANCE_DELAY_MS = 2500
export const DAILY_SHIPMENTS_TOAST_ROTATE_INTERVAL_MS = 9000

const VIDEO_EXT_PATTERN = /\.(mp4|mov|webm|m4v|m3u8)$/i
const PLACEHOLDER_EMAIL_TOKENS = new Set([
  'no email address',
  'none',
  'n/a',
  'na',
  'null',
  'undefined',
  '-',
])

const MIN_VALID_TIMESTAMP_MS = 946684800000 // 2000-01-01T00:00:00Z
const MAX_VALID_TIMESTAMP_MS = 4102444800000 // 2100-01-01T00:00:00Z

const SILENT_ROUTE_PREFIXES = [
  '/pay',
  '/payit',
  '/checkout',
  '/cart',
  '/account',
  '/timeline',
] as const

const LIFTED_ROUTE_PREFIXES = ['/product'] as const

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

function sanitizeDisplayText(raw: string, maxLen = 120): string {
  const cleaned = raw.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned
}

function normalizeEmailCandidate(raw: string): string {
  let s = raw.trim()
  if (/^mailto:/i.test(s)) {
    s = s.slice(7).trim()
  }
  const queryIdx = s.indexOf('?')
  if (queryIdx >= 0) {
    s = s.slice(0, queryIdx).trim()
  }
  return s
}

/**
 * Masks a customer email strictly on the server so plaintext customer emails
 * never cross the API/HTML boundary.
 *
 * Examples:
 * - `alex.chen@gmail.com` -> `al***n@gmail.com`
 * - `bob@gmail.com` -> `b***@gmail.com`
 * - `ab@gmail.com` -> `a***@gmail.com`
 * - `x@gmail.com` -> `***@gmail.com`
 * - empty / `no email address` -> `null`
 */
export function maskShipmentEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  const tokens = trimmed
    .split(/[,;]+/)
    .map((part) => normalizeEmailCandidate(part))
    .filter((part) => part.length > 0 && !PLACEHOLDER_EMAIL_TOKENS.has(part.toLowerCase()))

  const candidate = tokens[0]
  if (!candidate) return null

  const atIndex = candidate.indexOf('@')
  if (atIndex > 0) {
    const local = candidate.slice(0, atIndex).trim()
    const domain = candidate.slice(atIndex + 1).trim().toLowerCase()
    if (!local || !domain || domain.includes(' ')) return null

    if (local.length <= 1) {
      return `***@${domain}`
    }
    if (local.length <= 3) {
      return `${local.slice(0, 1)}***@${domain}`
    }
    return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`
  }

  // Non-email string fallback: still mask aggressively so no raw PII leaks
  if (candidate.startsWith('@')) return null
  if (candidate.length <= 2) return '***'
  return `${candidate.slice(0, 2)}***`
}

/**
 * Validates and normalizes shipment media URLs.
 * - Strips accidental backticks and outer whitespace from Feishu text/link records.
 * - Allows ONLY `https://` URLs with a valid hostname and non-root pathname.
 * - Rejects `http:`, `javascript:`, `data:`, `vbscript:`, `file:`, `blob:`,
 *   protocol-relative `//`, credentials, backslashes, and whitespace/control chars.
 */
export function toSafeShipmentMediaUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw.replace(/`+/g, '').trim()
  if (
    !cleaned ||
    cleaned.startsWith('//') ||
    !/^https:\/\/[^/\\\s]/i.test(cleaned) ||
    /[\s\\\x00-\x1f\x7f]/.test(cleaned)
  ) {
    return null
  }

  let parsed: URL
  try {
    parsed = new URL(cleaned)
  } catch {
    return null
  }

  if (parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null

  const hostname = parsed.hostname.toLowerCase()
  if (!hostname || !hostname.includes('.')) return null
  if (!parsed.pathname || parsed.pathname === '/') return null

  return parsed.href
}

/**
 * Generates a URL-safe anchor identifier for `/timeline#<anchorId>`.
 */
export function toShipmentAnchorId(rawId: string, fallbackIndex = 0): string {
  const withoutPrefix = rawId
    .trim()
    .replace(/^order\s*#?\s*/i, '')
    .replace(/^#+/, '')
  const sanitized = withoutPrefix
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)

  if (sanitized.length > 0) {
    return sanitized
  }
  return `order-${fallbackIndex + 1}`
}

function extractTextField(field: unknown): string {
  if (typeof field === 'string') return sanitizeDisplayText(field)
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
    return sanitizeDisplayText(parts.join(''))
  }

  if (Array.isArray(field)) return mapList(field)

  const rec = asRecord(field)
  if (!rec) return ''
  if (Array.isArray(rec.value)) return mapList(rec.value)
  if (typeof rec.text === 'string') return sanitizeDisplayText(rec.text)
  if (typeof rec.name === 'string') return sanitizeDisplayText(rec.name)
  return ''
}

function extractRawEmails(field: unknown): string[] {
  const out: string[] = []

  const pushSplit = (raw: string) => {
    for (const part of raw.split(/[,;]+/)) {
      const normalized = normalizeEmailCandidate(part)
      if (normalized) out.push(normalized)
    }
  }

  const visitEntry = (entry: unknown) => {
    if (typeof entry === 'string') {
      pushSplit(entry)
      return
    }
    const rec = asRecord(entry)
    if (!rec) return
    if (typeof rec.text === 'string' && rec.text.trim()) {
      pushSplit(rec.text)
    } else if (typeof rec.link === 'string' && rec.link.trim()) {
      pushSplit(rec.link)
    } else if (typeof rec.name === 'string' && rec.name.trim()) {
      pushSplit(rec.name)
    }
  }

  if (typeof field === 'string') {
    pushSplit(field)
    return out
  }

  if (Array.isArray(field)) {
    for (const entry of field) visitEntry(entry)
    return out
  }

  const rec = asRecord(field)
  if (!rec) return out

  if (Array.isArray(rec.value)) {
    for (const entry of rec.value) visitEntry(entry)
    return out
  }

  visitEntry(rec)
  return out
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

  for (let i = 0; i < rawItems.length; i++) {
    const entry = asRecord(rawItems[i])
    if (!entry) continue
    const fields = asRecord(entry.fields) ?? entry

    const sku = extractTextField(fields['产品编号'])
    const fallbackRecordId =
      typeof entry.record_id === 'string' ? sanitizeDisplayText(entry.record_id, 80) : ''
    const id = sku || fallbackRecordId

    const rawEmails = extractRawEmails(fields['邮箱'])
    const customerMasked =
      rawEmails.length > 0 ? maskShipmentEmail(rawEmails.join(',')) : null

    const timestampMs = extractTimestampMs(fields['时间'])
    const media = extractMediaItems(fields['每日出货素材'])

    if (!id && !customerMasked && timestampMs === 0 && media.length === 0) {
      continue
    }

    const displayId = id || `ORDER-${i + 1}`
    const baseAnchor = toShipmentAnchorId(displayId, i)
    let anchorId = baseAnchor
    let suffix = 2
    while (usedAnchors.has(anchorId.toLowerCase())) {
      anchorId = `${baseAnchor}-${suffix}`
      suffix += 1
    }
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

  return indexed.map((entry) => entry.item)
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
  const payload: DailyShipmentsPayload = { items }

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=180',
    },
  })
}

function getDateParts(
  timestampMs: number,
  timeZone?: string
): { year: number; month: number; day: number; dayKey: string } {
  const date = new Date(timestampMs)
  const formatter = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  })
  const parts = formatter.formatToParts(date)
  const year = Number(parts.find((p) => p.type === 'year')?.value ?? 0)
  const month = Number(parts.find((p) => p.type === 'month')?.value ?? 0)
  const day = Number(parts.find((p) => p.type === 'day')?.value ?? 0)
  const dayKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  return { year, month, day, dayKey }
}

/**
 * Formats a short calendar date such as `Dec 14` or `Dec 14, 2025`.
 */
export function formatShipmentShortDate(
  timestampMs: number,
  options: { nowMs?: number; timeZone?: string; includeYear?: boolean } = {}
): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return ''
  const nowMs = options.nowMs ?? Date.now()
  const targetParts = getDateParts(timestampMs, options.timeZone)
  const nowParts = getDateParts(nowMs, options.timeZone)
  const showYear = options.includeYear ?? targetParts.year !== nowParts.year

  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    ...(showYear ? { year: 'numeric' } : {}),
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
  }).format(new Date(timestampMs))
}

/**
 * Formats natural human-readable relative time without raw `(UTC+8)` suffixes.
 */
export function formatShipmentRelativeTime(
  timestampMs: number,
  options: { nowMs?: number; timeZone?: string } = {}
): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return ''
  const nowMs = options.nowMs ?? Date.now()
  const diffMs = Math.max(0, nowMs - timestampMs)
  const seconds = Math.floor(diffMs / 1000)

  if (seconds < 60) return 'Just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return minutes === 1 ? '1 min ago' : `${minutes} mins ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours === 1 ? '1 hour ago' : `${hours} hours ago`

  const targetDate = getDateParts(timestampMs, options.timeZone)
  const yesterdayDate = getDateParts(nowMs - 86_400_000, options.timeZone)
  if (targetDate.dayKey === yesterdayDate.dayKey) {
    return 'Yesterday'
  }

  const days = Math.floor(hours / 24)
  if (days === 1) return 'Yesterday'
  if (days < 7) return `${days} days ago`

  return formatShipmentShortDate(timestampMs, {
    nowMs,
    timeZone: options.timeZone,
  })
}

/**
 * Groups timeline entries by natural calendar date (`Today · Dec 14, 2026`,
 * `Yesterday · Dec 13, 2026`, or `Dec 12, 2026`).
 */
export function groupShipmentsByDate(
  items: readonly DailyShipmentItem[],
  options: { nowMs?: number; timeZone?: string } = {}
): DailyShipmentDateGroup[] {
  const nowMs = options.nowMs ?? Date.now()
  const todayKey = getDateParts(nowMs, options.timeZone).dayKey
  const yesterdayKey = getDateParts(nowMs - 86_400_000, options.timeZone).dayKey

  const groups: DailyShipmentDateGroup[] = []
  const byKey = new Map<string, DailyShipmentDateGroup>()

  for (const item of items) {
    let dayKey = 'recent'
    let label = 'Recent Dispatches'

    if (item.timestampMs > 0) {
      const parts = getDateParts(item.timestampMs, options.timeZone)
      dayKey = parts.dayKey
      const fullDate = formatShipmentShortDate(item.timestampMs, {
        nowMs,
        timeZone: options.timeZone,
        includeYear: true,
      })
      if (dayKey === todayKey) {
        label = `Today · ${fullDate}`
      } else if (dayKey === yesterdayKey) {
        label = `Yesterday · ${fullDate}`
      } else {
        label = fullDate
      }
    }

    let group = byKey.get(dayKey)
    if (!group) {
      group = { dayKey, label, items: [] }
      byKey.set(dayKey, group)
      groups.push(group)
    }
    group.items.push(item)
  }

  return groups
}

/**
 * Filters timeline items by media mode (`all` | `video`) and order/email query.
 */
export function filterDailyShipments(
  items: readonly DailyShipmentItem[],
  options: { filter: 'all' | 'video'; query: string }
): DailyShipmentItem[] {
  const rawQuery = options.query.trim().toLowerCase()
  const normalizedQuery = rawQuery.replace(/^order\s*#?\s*/i, '').replace(/^#+/, '')

  return items.filter((item) => {
    if (options.filter === 'video' && !item.hasVideo) {
      return false
    }
    if (!rawQuery) return true

    const idLower = item.id.toLowerCase()
    const anchorLower = item.anchorId.toLowerCase()
    const emailLower = (item.customerMasked ?? '').toLowerCase()

    return (
      idLower.includes(rawQuery) ||
      (normalizedQuery.length > 0 && idLower.includes(normalizedQuery)) ||
      anchorLower.includes(rawQuery) ||
      (normalizedQuery.length > 0 && anchorLower.includes(normalizedQuery)) ||
      emailLower.includes(rawQuery)
    )
  })
}

function normalizePathname(pathname: string | null | undefined): string {
  if (typeof pathname !== 'string') return ''
  const trimmed = pathname.trim().toLowerCase()
  if (!trimmed) return ''
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? ''
  if (withoutQuery === '/') return '/'
  return withoutQuery.replace(/\/+$/, '') || '/'
}

function matchesRoutePrefix(normalizedPath: string, prefix: string): boolean {
  return normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`)
}

/**
 * Returns `true` on checkout, payment, cart, account, and `/timeline` routes
 * where the global floating daily-shipments toast MUST remain completely silent
 * (no render and zero API fetches).
 */
export function isDailyShipmentsToastSilentPath(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizePathname(pathname)
  if (!normalized) return true
  return SILENT_ROUTE_PREFIXES.some((prefix) =>
    matchesRoutePrefix(normalized, prefix)
  )
}

/**
 * Returns `true` on routes that may display a sticky bottom action bar (e.g. PDP)
 * so the floating toast automatically lifts to avoid overlapping it.
 */
export function isDailyShipmentsToastLiftedPath(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizePathname(pathname)
  if (!normalized) return false
  return LIFTED_ROUTE_PREFIXES.some((prefix) =>
    matchesRoutePrefix(normalized, prefix)
  )
}

/**
 * Reads the 3-hour collapsed memory flag from storage.
 * Automatically clears expired entries and returns `false`.
 */
export function readDailyShipmentsCollapsed(
  storage: DailyShipmentsStorageLike | null | undefined,
  nowMs = Date.now()
): boolean {
  if (!storage) return false
  try {
    const raw = storage.getItem(DAILY_SHIPMENTS_COLLAPSED_UNTIL_KEY)
    if (!raw) return false
    const until = Number(raw)
    if (Number.isFinite(until) && until > nowMs) {
      return true
    }
    storage.removeItem(DAILY_SHIPMENTS_COLLAPSED_UNTIL_KEY)
    return false
  } catch {
    return false
  }
}

/**
 * Persists (for 3 hours) or clears the floating toast collapsed preference.
 */
export function writeDailyShipmentsCollapsed(
  storage: DailyShipmentsStorageLike | null | undefined,
  collapsed: boolean,
  nowMs = Date.now()
): void {
  if (!storage) return
  try {
    if (collapsed) {
      storage.setItem(
        DAILY_SHIPMENTS_COLLAPSED_UNTIL_KEY,
        String(nowMs + DAILY_SHIPMENTS_COLLAPSE_TTL_MS)
      )
    } else {
      storage.removeItem(DAILY_SHIPMENTS_COLLAPSED_UNTIL_KEY)
    }
  } catch {
    // Ignore storage quota or privacy-mode restrictions
  }
}

/**
 * Matches a URL hash (e.g. `#D4U-8842` or `D4U-8842`) against a list of shipment items.
 */
export function findShipmentByHash(
  items: readonly DailyShipmentItem[],
  rawHash: string
): DailyShipmentItem | null {
  const trimmed = rawHash.trim().replace(/^#+/, '')
  if (!trimmed) return null

  let decoded = trimmed
  try {
    decoded = decodeURIComponent(trimmed)
  } catch {
    // keep trimmed if malformed percent-encoding
  }

  const lower = decoded.toLowerCase()
  const normalizedAnchor = toShipmentAnchorId(decoded).toLowerCase()

  return (
    items.find(
      (item) =>
        item.anchorId.toLowerCase() === lower ||
        item.id.toLowerCase() === lower ||
        item.anchorId.toLowerCase() === normalizedAnchor
    ) ?? null
  )
}

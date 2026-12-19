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

export type DailyShipmentFilter = 'all' | 'video'

export interface DailyShipmentsPayload {
  items: DailyShipmentItem[]
}

export interface TimelineApiPayload {
  items: DailyShipmentItem[]
  page: number
  limit: number
  total: number
  totalAll: number
  totalVideoCount: number
  totalPages: number
  hasMore: boolean
  filter: DailyShipmentFilter
  query: string
  anchorItem: DailyShipmentItem | null
  anchorPage: number | null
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

export const DAILY_SHIPMENTS_API_PATH = '/shop/api/daily-shipments'
export const TIMELINE_API_PATH = '/api/timeline'
export const DEFAULT_TIMELINE_PAGE_SIZE = 24
export const MAX_TIMELINE_PAGE_SIZE = 60
export const MAX_TIMELINE_PAGE_NUMBER = 10_000
export const MAX_TIMELINE_QUERY_LENGTH = 120
export const DAILY_SHIPMENTS_CACHE_TTL_MS = 60_000
export const DAILY_SHIPMENTS_NEGATIVE_CACHE_TTL_MS = 15_000
export const DAILY_SHIPMENTS_COLLAPSE_TTL_MS = 3 * 60 * 60 * 1000 // 3 hours
export const DAILY_SHIPMENTS_COLLAPSED_UNTIL_KEY =
  'd4u_daily_shipments_collapsed_until'
export const DAILY_SHIPMENTS_TOAST_ENTRANCE_DELAY_MS = 2500
export const DAILY_SHIPMENTS_TOAST_ROTATE_INTERVAL_MS = 9000
export const DAILY_SHIPMENTS_LISTING_AUTO_COLLAPSE_MS = 6000
export const DAILY_SHIPMENTS_MOBILE_BREAKPOINT_PX = 768
export const MAX_SHIPMENT_ANCHOR_LENGTH = 80

const RESERVED_ANCHORS = new Set([
  'main-content', 'site-header', 'site-footer', '__next', '__next_data__',
  'newsletter-email-dark', 'newsletter-email-light',
])

const SILENT_ROUTE_PREFIXES = [
  '/product',
  '/pay',
  '/payit',
  '/checkout',
  '/cart',
  '/account',
  '/timeline',
] as const

const LISTING_ROUTE_PREFIXES = [
  '/shop',
  '/product-category',
  '/ready-to-ship',
  '/full-custom',
  '/semi-custom',
  '/search',
] as const

/**
 * Generates a URL-safe anchor identifier for `/timeline#<anchorId>`.
 */
export function toShipmentAnchorId(rawId: string, fallbackIndex = 0): string {
  const withoutPrefix = rawId
    .trim()
    .replace(/^order(?:\s+#?|\s*#)\s*/i, '')
    .replace(/^#+/, '')
  const sanitized = withoutPrefix
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SHIPMENT_ANCHOR_LENGTH)

  if (!sanitized) return `order-${fallbackIndex + 1}`
  return RESERVED_ANCHORS.has(sanitized.toLowerCase()) ? 'shipment-' + sanitized : sanitized
}

function getDateParts(timestampMs: number, timeZone?: string) {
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
  // Map local calendar dates to consecutive day numbers regardless of DST.
  const dayNumber = Date.UTC(year, month - 1, day) / 86_400_000
  return { year, dayNumber, dayKey }
}

/**
 * Formats a short calendar date such as `Dec 14` or `Dec 14, 2025`.
 */
export function formatShipmentShortDate(
  timestampMs: number,
  options: { nowMs?: number; timeZone?: string; includeYear?: boolean } = {}
): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return ''
  const showYear = options.includeYear ?? (
    getDateParts(timestampMs, options.timeZone).year !==
    getDateParts(options.nowMs ?? Date.now(), options.timeZone).year
  )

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
  const days = getDateParts(nowMs, options.timeZone).dayNumber -
    getDateParts(timestampMs, options.timeZone).dayNumber
  if (days === 1) return 'Yesterday'
  if (days >= 7) return formatShipmentShortDate(timestampMs, { nowMs, timeZone: options.timeZone })
  if (days > 1) return `${days} days ago`

  const diffMs = Math.max(0, nowMs - timestampMs)
  const seconds = Math.floor(diffMs / 1000)

  if (seconds < 60) return 'Just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return minutes === 1 ? '1 min ago' : `${minutes} mins ago`
  const hours = Math.floor(minutes / 60)
  return hours === 1 ? '1 hour ago' : `${hours} hours ago`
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
  const today = getDateParts(nowMs, options.timeZone).dayNumber

  const groups: DailyShipmentDateGroup[] = []
  const byKey = new Map<string, DailyShipmentDateGroup>()

  for (const item of items) {
    const parts = item.timestampMs > 0 ? getDateParts(item.timestampMs, options.timeZone) : null
    const dayKey = parts?.dayKey ?? 'recent'
    let group = byKey.get(dayKey)
    if (!group) {
      let label = 'Recent Dispatches'
      if (parts) {
        const days = today - parts.dayNumber
        const prefix = days === 0 ? 'Today · ' : days === 1 ? 'Yesterday · ' : ''
        label = prefix + formatShipmentShortDate(item.timestampMs, {
          timeZone: options.timeZone,
          includeYear: true,
        })
      }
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
  const normalizedQuery = rawQuery
    .replace(/^order(?:\s+#?|\s*#)\s*/i, '')
    .replace(/^#+/, '')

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
 * Returns `true` on storefront catalog listing routes that render a bottom
 * floating `Filter & Sort` button (hidden on mobile `< 768px`, and auto-collapsed
 * into a compact pill on desktop after 6 seconds so product prices stay unobstructed).
 */
export function isDailyShipmentsToastListingPath(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizePathname(pathname)
  if (!normalized) return false
  return LISTING_ROUTE_PREFIXES.some((prefix) =>
    matchesRoutePrefix(normalized, prefix)
  )
}

/**
 * Returns `true` on routes where the global floating daily-shipments toast
 * MUST remain completely silent (no render and zero API fetches):
 * - All viewports: `/product/*`, `/pay*`, `/payit*`, `/checkout*`, `/cart*`,
 *   `/account*`, and `/timeline*`.
 * - Mobile (`< 768px`): catalog listing routes with bottom floating `Filter & Sort`
 *   (`/shop`, `/product-category/*`, `/ready-to-ship`, `/full-custom`, `/semi-custom`, `/search`).
 */
export function isDailyShipmentsToastSilentPath(
  pathname: string | null | undefined,
  options: { isMobile?: boolean } = {}
): boolean {
  const normalized = normalizePathname(pathname)
  if (!normalized) return true
  if (
    SILENT_ROUTE_PREFIXES.some((prefix) =>
      matchesRoutePrefix(normalized, prefix)
    )
  ) {
    return true
  }
  if (options.isMobile && isDailyShipmentsToastListingPath(normalized)) {
    return true
  }
  return false
}

/**
 * Retained for compatibility; PDP routes (`/product/*`) are now fully silent
 * across desktop and mobile viewports so the toast never overlaps gallery thumbnails,
 * Q&A actions, or sticky purchase bars.
 */
export function isDailyShipmentsToastLiftedPath(
  _pathname: string | null | undefined
): boolean {
  return false
}

export function getSafeBrowserStorage(): DailyShipmentsStorageLike | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    try {
      return window.sessionStorage
    } catch {
      return null
    }
  }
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
    items.find((item) => item.anchorId === decoded) ??
    items.find((item) => item.anchorId.toLowerCase() === lower) ??
    items.find((item) => item.id.toLowerCase() === lower) ??
    items.find((item) => item.anchorId.toLowerCase() === normalizedAnchor) ??
    null
  )
}

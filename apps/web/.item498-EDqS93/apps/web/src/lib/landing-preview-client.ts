import {
  LANDING_SORTS,
  type CatalogProductSummary,
  type CatalogSelectionItem,
  type CatalogUnavailableItem,
  type LandingPreviewQuery,
  type LandingPreviewSnapshotResponse,
  type LandingSort,
} from '../../../../packages/contracts/src/landing.ts'
import {
  parseStoreCustomProductPricing,
  resolveCustomProductPricingDisplay,
} from './custom-product-pricing.ts'
import {
  toSafeCoverVideoUrl,
  toSafeImageUrl,
  toSafeInternalHref,
  toSafeVideoUrl,
} from './media-url.ts'
import type { CatalogProductCard } from './storefront-api.ts'

export const LANDING_PREVIEW_POLL_INTERVAL_MS = 2_000
export const LANDING_PREVIEW_MAX_BACKOFF_MS = 15_000
export const LANDING_RETURN_STATE_STORAGE_KEY = 'd4u.landing_preview.return_state.v1'
export const LANDING_RETURN_STATE_TTL_MS = 30 * 60 * 1000 // 30 min

export interface LandingReturnFilterState {
  category_id: string | null
  tag_id: string | null
}

export interface LandingPreviewReturnState {
  draft_id: string
  filter: LandingReturnFilterState
  sort: LandingSort
  loadedPages: number
  scrollY: number
  anchorProductId: string | null
  savedAt: number
}

export type LandingProductPriceView =
  | {
      kind: 'stale_hidden'
      primaryLabel: string
      secondaryLabel: null
      compareAtLabel: null
      showCta: false
    }
  | {
      kind: 'custom_quote'
      primaryLabel: string
      secondaryLabel: string | null
      compareAtLabel: null
      isDepositPrimary: boolean
      showCta: true
    }
  | {
      kind: 'standard'
      primaryLabel: string
      secondaryLabel: null
      compareAtLabel: string | null
      showCta: true
    }
  | {
      kind: 'missing_price'
      primaryLabel: string
      secondaryLabel: null
      compareAtLabel: null
      showCta: true
    }

const LANDING_SORT_SET: ReadonlySet<string> = new Set(LANDING_SORTS)

export function isCatalogProductSummary(
  item: CatalogSelectionItem
): item is CatalogProductSummary {
  return (
    Boolean(item) &&
    typeof item === 'object' &&
    'href' in item &&
    typeof item.href === 'string' &&
    item.href.length > 0 &&
    (item.availability_status === 'available' || item.availability_status === 'out_of_stock')
  )
}

export function formatUnavailableItemReason(item: CatalogUnavailableItem): string {
  const raw = item.unavailable_reason?.trim()
  switch (item.availability_status) {
    case 'unpublished':
      return '已下架，暂不对客展示'
    case 'channel_unavailable':
      return '当前销售渠道暂不可用'
    case 'not_found':
      return '未找到对应商品'
    case 'out_of_stock':
      return '当前暂时缺货'
    default:
      return raw || '当前暂不可展示'
  }
}

export function formatUnavailableItemIdentifier(item: CatalogUnavailableItem): string {
  return item.handle || item.id || '未命名商品'
}

export function formatLandingMoneyCents(
  cents: number,
  currencyCode = 'USD'
): string {
  const currency = /^[A-Z]{3}$/i.test(currencyCode)
    ? currencyCode.toUpperCase()
    : 'USD'
  const amount = cents / 100
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount)
  } catch {
    return `$${amount.toFixed(2)}`
  }
}

/**
 * Single honest price display resolver for Landing Stories & Story Player Modal:
 * - When `staleOver60s === true`, hides price & purchase CTA completely.
 * - For custom-quote products (`requires_quote === true`), delegates 100% to
 *   `resolveCustomProductPricingDisplay` so deposits are NEVER shown as full price.
 * - For standard products, NEVER renders `$0` or `$0.00` when price is missing/non-positive.
 */
export function resolveLandingProductPriceView(
  item: Pick<
    CatalogProductSummary,
    | 'price_cents'
    | 'compare_at_price_cents'
    | 'currency_code'
    | 'has_from_prefix'
    | 'requires_quote'
    | 'custom_pricing'
  >,
  options: { staleOver60s?: boolean } = {}
): LandingProductPriceView {
  if (options.staleOver60s) {
    return {
      kind: 'stale_hidden',
      primaryLabel: '商品信息更新中',
      secondaryLabel: null,
      compareAtLabel: null,
      showCta: false,
    }
  }

  if (item.requires_quote) {
    const parsedCustom = parseStoreCustomProductPricing(item.custom_pricing)
    const display = resolveCustomProductPricingDisplay(parsedCustom)
    if (display) {
      if (display.kind === 'deposit_only') {
        return {
          kind: 'custom_quote',
          primaryLabel: display.deposit_label || 'Request a quote',
          secondaryLabel: '定金起步 · 定制询价',
          compareAtLabel: null,
          isDepositPrimary: true,
          showCta: true,
        }
      }
      if (display.kind === 'quote_only') {
        return {
          kind: 'custom_quote',
          primaryLabel: 'Request a quote',
          secondaryLabel: 'Made to order',
          compareAtLabel: null,
          isDepositPrimary: false,
          showCta: true,
        }
      }
      return {
        kind: 'custom_quote',
        primaryLabel: display.primary_label,
        secondaryLabel: display.card_secondary_label,
        compareAtLabel: null,
        isDepositPrimary: false,
        showCta: true,
      }
    }
    return {
      kind: 'custom_quote',
      primaryLabel: 'Request a quote',
      secondaryLabel: 'Made to order',
      compareAtLabel: null,
      isDepositPrimary: false,
      showCta: true,
    }
  }

  if (
    typeof item.price_cents === 'number' &&
    Number.isFinite(item.price_cents) &&
    item.price_cents > 0
  ) {
    const formatted = formatLandingMoneyCents(item.price_cents, item.currency_code)
    const primaryLabel = item.has_from_prefix ? `From ${formatted}` : formatted
    const compareAtLabel =
      typeof item.compare_at_price_cents === 'number' &&
      Number.isFinite(item.compare_at_price_cents) &&
      item.compare_at_price_cents > item.price_cents
        ? formatLandingMoneyCents(item.compare_at_price_cents, item.currency_code)
        : null
    return {
      kind: 'standard',
      primaryLabel,
      secondaryLabel: null,
      compareAtLabel,
      showCta: true,
    }
  }

  return {
    kind: 'missing_price',
    primaryLabel: 'Unavailable',
    secondaryLabel: null,
    compareAtLabel: null,
    showCta: true,
  }
}

export function resolveStoryVideoUrl(item: CatalogProductSummary): string | null {
  return (
    toSafeCoverVideoUrl(item.detail_video_url) ??
    toSafeVideoUrl(item.detail_video_url) ??
    toSafeCoverVideoUrl(item.cover_video_url) ??
    toSafeVideoUrl(item.cover_video_url) ??
    null
  )
}

export function resolveStoryPosterUrl(item: CatalogProductSummary): string | null {
  const primary = toSafeImageUrl(item.image)
  if (primary) return primary
  if (Array.isArray(item.media)) {
    for (const m of item.media) {
      if (m && m.type === 'image') {
        const safe = toSafeImageUrl(m.url)
        if (safe) return safe
      }
    }
  }
  return null
}

export type StoryStripEntry =
  | {
      kind: 'playable'
      order: number
      playableIndex: number
      product: CatalogProductSummary
    }
  | {
      kind: 'unavailable'
      order: number
      item: CatalogUnavailableItem
      identifier: string
      reason: string
    }

/**
 * Projects a raw stories block's `items` into an exact-order display list while
 * keeping unavailable items explicitly marked (never substituting fake products).
 */
export function buildStoryStripEntries(
  items: readonly CatalogSelectionItem[]
): { entries: StoryStripEntry[]; playable: CatalogProductSummary[] } {
  const entries: StoryStripEntry[] = []
  const playable: CatalogProductSummary[] = []
  items.forEach((item, order) => {
    if (isCatalogProductSummary(item)) {
      const playableIndex = playable.length
      playable.push(item)
      entries.push({ kind: 'playable', order, playableIndex, product: item })
    } else {
      entries.push({
        kind: 'unavailable',
        order,
        item,
        identifier: formatUnavailableItemIdentifier(item),
        reason: formatUnavailableItemReason(item),
      })
    }
  })
  return { entries, playable }
}

/**
 * Pure Story player media resolver: returns video when a valid video URL exists
 * and has NOT failed, otherwise automatically falls back to high-res product image.
 */
export function resolveStoryPlayerMedia(
  item: CatalogProductSummary,
  failedVideoKeys: Readonly<Record<string, true>>
): {
  mode: 'video' | 'image'
  videoUrl: string | null
  videoKey: string | null
  posterUrl: string | null
} {
  const videoUrl = resolveStoryVideoUrl(item)
  const videoKey = videoUrl ? `${item.id}:${videoUrl}` : null
  const posterUrl = resolveStoryPosterUrl(item)
  const mode = videoUrl && videoKey && !failedVideoKeys[videoKey] ? 'video' : 'image'
  return { mode, videoUrl, videoKey, posterUrl }
}

export function stepStoryPlayerIndex(
  currentIndex: number,
  total: number,
  direction: 'prev' | 'next'
): { nextIndex: number; shouldClose: boolean } {
  if (total <= 0) return { nextIndex: 0, shouldClose: true }
  if (direction === 'prev') {
    return { nextIndex: Math.max(0, currentIndex - 1), shouldClose: false }
  }
  if (currentIndex + 1 >= total) {
    return { nextIndex: currentIndex, shouldClose: true }
  }
  return { nextIndex: currentIndex + 1, shouldClose: false }
}

export function getAdjacentStoryPosterUrls(
  stories: readonly CatalogProductSummary[],
  activeIndex: number
): string[] {
  const urls: string[] = []
  for (const idx of [activeIndex - 1, activeIndex + 1]) {
    const story = stories[idx]
    if (!story) continue
    const poster = resolveStoryPosterUrl(story)
    if (poster) urls.push(poster)
  }
  return urls
}

/**
 * Projects a `CatalogProductSummary` from the landing preview snapshot into a
 * `CatalogProductCard` compatible with `CategoryWaterfallGrid` & `WaterfallProductCard`.
 * Strictly enforces:
 * - Never converts missing/0/negative `price_cents` into `"0.00"` (returns `null` -> `Unavailable`).
 * - When `hidePrice === true` (`stale_over_60s`), forces `price: null`, `compareAtPrice: null`.
 * - Preserves `requiresQuote` & validated `customPricing` (deposits never masquerade as full price).
 */
export function mapLandingSummaryToWaterfallCard(
  item: CatalogProductSummary,
  options: { hidePrice?: boolean } = {}
): CatalogProductCard {
  const hidePrice = options.hidePrice === true
  const customPricing = item.requires_quote
    ? parseStoreCustomProductPricing(item.custom_pricing)
    : null

  const hasPositivePrice =
    !hidePrice &&
    !item.requires_quote &&
    typeof item.price_cents === 'number' &&
    Number.isFinite(item.price_cents) &&
    item.price_cents > 0

  const price = hasPositivePrice ? (item.price_cents! / 100).toFixed(2) : null

  const hasValidCompareAt =
    hasPositivePrice &&
    typeof item.compare_at_price_cents === 'number' &&
    Number.isFinite(item.compare_at_price_cents) &&
    item.compare_at_price_cents > item.price_cents!

  const compareAtPrice = hasValidCompareAt
    ? (item.compare_at_price_cents! / 100).toFixed(2)
    : null

  const safeImage = toSafeImageUrl(item.image)
  const coverVideo = toSafeCoverVideoUrl(item.cover_video_url)
  const detailVideo = toSafeVideoUrl(item.detail_video_url)
  const validDimPair = (
    width: unknown,
    height: unknown
  ): { width: number | null; height: number | null } => {
    const w = typeof width === 'number' && Number.isInteger(width) && width >= 1 && width <= 8192 ? width : null
    const h = typeof height === 'number' && Number.isInteger(height) && height >= 1 && height <= 8192 ? height : null
    return w !== null && h !== null ? { width: w, height: h } : { width: null, height: null }
  }
  const imageDims = safeImage
    ? validDimPair(item.image_width, item.image_height)
    : { width: null, height: null }
  const coverDims = coverVideo
    ? validDimPair(item.cover_video_width, item.cover_video_height)
    : { width: null, height: null }
  const detailDims = detailVideo
    ? (() => {
        const direct = validDimPair(item.detail_video_width, item.detail_video_height)
        if (direct.width !== null) return direct
        return validDimPair(item.video_width, item.video_height)
      })()
    : { width: null, height: null }
  const fallbackHref = `/product/${encodeURIComponent(item.handle)}`
  const safeHref = toSafeInternalHref(item.href, fallbackHref)

  return {
    id: item.id,
    handle: item.handle,
    title: item.title,
    subtitle: item.subtitle ?? null,
    href: safeHref,
    image: safeImage,
    image_width: imageDims.width,
    image_height: imageDims.height,
    hoverImage: toSafeImageUrl(item.hover_image),
    cover_video_url: coverVideo,
    cover_video_width: coverDims.width,
    cover_video_height: coverDims.height,
    // Landing preview waterfall cards only render cover_video_url or static image;
    // keep detail video URL unset and never overwrite video_width/height with cover dimensions.
    video: null,
    video_url: null,
    video_width: null,
    video_height: null,
    detail_video_width: detailDims.width,
    detail_video_height: detailDims.height,
    price,
    compareAtPrice,
    currencyCode: (item.currency_code || 'USD').toUpperCase(),
    hasFromPrefix: Boolean(item.has_from_prefix),
    requiresQuote: Boolean(item.requires_quote),
    customPricing,
    isReadyToShip: Boolean(item.is_ready_to_ship),
    inStock: Boolean(item.in_stock),
    discountPercent:
      hasValidCompareAt && item.price_cents! > 0
        ? Math.round(
            ((item.compare_at_price_cents! - item.price_cents!) /
              item.compare_at_price_cents!) *
              100
          )
        : null,
    badge: !item.in_stock ? 'Out of Stock' : null,
    primaryTag: item.tags?.[0]
      ? { name: item.tags[0].value, type: 0 }
      : null,
    sale: null,
    ratingAvg: null,
    reviewCount: 0,
    favoritesCount: 0,
    isFlashSale: false,
    flashEndTs: null,
    flashRemaining: null,
    flashSold: null,
    isSemiCustom: false,
  }
}

export function buildLandingPreviewApiUrl(
  draftId: string,
  query: LandingPreviewQuery = {}
): string {
  const qs = new URLSearchParams()
  if (typeof query.waterfall_page === 'number' && query.waterfall_page >= 1) {
    qs.set('waterfall_page', String(Math.floor(query.waterfall_page)))
  }
  if (typeof query.waterfall_limit === 'number' && query.waterfall_limit >= 4) {
    qs.set('waterfall_limit', String(Math.floor(query.waterfall_limit)))
  }
  if (query.waterfall_sort && LANDING_SORT_SET.has(query.waterfall_sort)) {
    qs.set('waterfall_sort', query.waterfall_sort)
  }
  if (query.waterfall_category_id) {
    qs.set('waterfall_category_id', query.waterfall_category_id)
  }
  if (query.waterfall_tag_id) {
    qs.set('waterfall_tag_id', query.waterfall_tag_id)
  }
  const suffix = qs.toString()
  return `/preview/landing/api/${encodeURIComponent(draftId)}${suffix ? `?${suffix}` : ''}`
}

export function saveLandingReturnState(
  state: Omit<LandingPreviewReturnState, 'savedAt'> & { savedAt?: number },
  storage?: Pick<Storage, 'setItem'> | null
): boolean {
  const store =
    storage ?? (typeof window !== 'undefined' ? window.sessionStorage : null)
  if (!store) return false
  try {
    const payload: LandingPreviewReturnState = {
      draft_id: state.draft_id,
      filter: {
        category_id: state.filter.category_id ?? null,
        tag_id: state.filter.tag_id ?? null,
      },
      sort: LANDING_SORT_SET.has(state.sort) ? state.sort : 'featured',
      loadedPages: Math.max(1, Math.min(100, Math.floor(state.loadedPages || 1))),
      scrollY: Math.max(0, Math.floor(state.scrollY || 0)),
      anchorProductId: state.anchorProductId ?? null,
      savedAt: state.savedAt ?? Date.now(),
    }
    store.setItem(LANDING_RETURN_STATE_STORAGE_KEY, JSON.stringify(payload))
    return true
  } catch {
    return false
  }
}

export function consumeLandingReturnState(
  draftId: string,
  options: {
    storage?: Pick<Storage, 'getItem' | 'removeItem'> | null
    nowMs?: number
  } = {}
): LandingPreviewReturnState | null {
  const store =
    options.storage ??
    (typeof window !== 'undefined' ? window.sessionStorage : null)
  if (!store) return null
  try {
    const raw = store.getItem(LANDING_RETURN_STATE_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<LandingPreviewReturnState>
    if (!parsed || typeof parsed !== 'object') {
      store.removeItem(LANDING_RETURN_STATE_STORAGE_KEY)
      return null
    }
    if (parsed.draft_id !== draftId) {
      return null
    }
    store.removeItem(LANDING_RETURN_STATE_STORAGE_KEY)
    const now = options.nowMs ?? Date.now()
    if (
      typeof parsed.savedAt !== 'number' ||
      !Number.isFinite(parsed.savedAt) ||
      now - parsed.savedAt > LANDING_RETURN_STATE_TTL_MS
    ) {
      return null
    }
    const sort =
      typeof parsed.sort === 'string' && LANDING_SORT_SET.has(parsed.sort)
        ? (parsed.sort as LandingSort)
        : 'featured'
    const loadedPages =
      typeof parsed.loadedPages === 'number' && Number.isFinite(parsed.loadedPages)
        ? Math.max(1, Math.min(100, Math.floor(parsed.loadedPages)))
        : 1
    const scrollY =
      typeof parsed.scrollY === 'number' && Number.isFinite(parsed.scrollY)
        ? Math.max(0, Math.floor(parsed.scrollY))
        : 0
    return {
      draft_id: draftId,
      filter: {
        category_id:
          typeof parsed.filter?.category_id === 'string' &&
          parsed.filter.category_id.trim()
            ? parsed.filter.category_id.trim()
            : null,
        tag_id:
          typeof parsed.filter?.tag_id === 'string' && parsed.filter.tag_id.trim()
            ? parsed.filter.tag_id.trim()
            : null,
      },
      sort,
      loadedPages,
      scrollY,
      anchorProductId:
        typeof parsed.anchorProductId === 'string' && parsed.anchorProductId.trim()
          ? parsed.anchorProductId.trim()
          : null,
      savedAt: parsed.savedAt,
    }
  } catch {
    return null
  }
}

export type LandingPollOutcome =
  | { kind: 'not_modified' }
  | { kind: 'updated'; snapshot: LandingPreviewSnapshotResponse }
  | { kind: 'unauthorized' }
  | { kind: 'blocked'; status: 403 | 410; code: string }
  | { kind: 'error'; message: string }

/**
 * Performs a single conditional poll against `/preview/landing/api/[id]`.
 * Automatically handles `304`, `200`, `409 SNAPSHOT_CHANGED` (one clean retry without ETag),
 * `401` (re-auth), and `403`/`410` (immediate stop & teardown).
 */
export async function pollLandingPreviewOnce(input: {
  draftId: string
  etag: string | null
  query?: LandingPreviewQuery
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}): Promise<LandingPollOutcome> {
  const fetchImpl = input.fetchImpl ?? fetch
  const url = buildLandingPreviewApiUrl(input.draftId, input.query)

  const runFetch = async (useEtag: boolean): Promise<Response> => {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'x-d4u-preview-mode': '1',
    }
    if (useEtag && input.etag) {
      headers['If-None-Match'] = input.etag
    }
    return fetchImpl(url, {
      method: 'GET',
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: input.signal,
    })
  }

  try {
    let response = await runFetch(true)
    if (response.status === 409) {
      response = await runFetch(false)
    }

    if (response.status === 304) {
      return { kind: 'not_modified' }
    }
    if (response.status === 401) {
      return { kind: 'unauthorized' }
    }
    if (response.status === 403 || response.status === 410) {
      let code = response.status === 410 ? 'DRAFT_GONE' : 'LANDING_FORBIDDEN'
      try {
        const body = (await response.json()) as { code?: unknown }
        if (typeof body?.code === 'string' && body.code.trim()) {
          code = body.code.trim()
        }
      } catch {
        // keep default
      }
      return { kind: 'blocked', status: response.status, code }
    }
    if (!response.ok) {
      return { kind: 'error', message: `HTTP ${response.status}` }
    }

    const snapshot = (await response.json()) as LandingPreviewSnapshotResponse
    if (!snapshot || typeof snapshot !== 'object' || !snapshot.draft || !Array.isArray(snapshot.blocks)) {
      return { kind: 'error', message: 'Invalid snapshot payload' }
    }
    return { kind: 'updated', snapshot }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { kind: 'not_modified' }
    }
    return { kind: 'error', message: 'Network error' }
  }
}

export function computeNextPollBackoffMs(consecutiveFailures: number): number {
  if (consecutiveFailures <= 0) return LANDING_PREVIEW_POLL_INTERVAL_MS
  const next = LANDING_PREVIEW_POLL_INTERVAL_MS * 2 ** Math.min(consecutiveFailures, 4)
  return Math.min(LANDING_PREVIEW_MAX_BACKOFF_MS, next)
}

export function formatLandingExpiryCountdown(
  expiresAtIso: string,
  nowMs = Date.now()
): string {
  const targetMs = Date.parse(expiresAtIso)
  if (!Number.isFinite(targetMs)) return '有效期计算中'
  const diffSec = Math.floor((targetMs - nowMs) / 1000)
  if (diffSec <= 0) return '已到期'
  const hours = Math.floor(diffSec / 3600)
  const minutes = Math.floor((diffSec % 3600) / 60)
  if (hours > 0) {
    return `剩余 ${hours} 小时 ${minutes} 分钟`
  }
  if (minutes > 0) {
    return `剩余 ${minutes} 分钟`
  }
  return `剩余 ${diffSec} 秒`
}

export function formatLandingUpdatedTime(iso: string): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return '刚刚'
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(ms))
  } catch {
    return iso.slice(11, 19)
  }
}

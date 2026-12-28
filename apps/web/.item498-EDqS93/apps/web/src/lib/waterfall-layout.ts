import {
  CARD_STYLE_PRESETS,
  type CategoryPageConfigV1,
} from '@d4u/contracts/category-page'

export const MIN_WATERFALL_ASPECT_RATIO = 0.5
export const MAX_WATERFALL_ASPECT_RATIO = 1.8
export const WATERFALL_FOOTER_FOOTPRINT = 0.36
export const WATERFALL_ASPECT_CACHE_MAX_ENTRIES = 1000

const ASPECT_RATIO_EPSILON = 1e-4

export type CardStylePresetName = keyof typeof CARD_STYLE_PRESETS
export type CardAspectRatioOption = 'natural' | '1:1' | '4:5' | '3:4'
export type CardSurfaceOption = 'frameless' | 'hairline'
export type CardRadiusOption = 'none' | 'sm' | 'md' | 'lg'
export type CardCoverVideoMode = 'autoplay_in_view' | 'hover_only' | 'poster_only'
export type CollectionLayoutMode = 'waterfall' | 'grid'
export type CollectionDensity = 'compact' | 'balanced' | 'airy'
export type CollectionPaginationMode = 'infinite_scroll' | 'load_more_button'

export interface CollectionColumns {
  mobile: 1 | 2
  tablet: 2 | 3
  desktop: 3 | 4 | 5
}

export interface ResolvedProductCardStyle {
  preset: CardStylePresetName
  aspect_ratio: CardAspectRatioOption
  surface: CardSurfaceOption
  radius: CardRadiusOption
  title_lines: 1 | 2
  media_behavior: {
    hover_secondary_image: boolean
    cover_video_mode: CardCoverVideoMode
  }
  visibility: {
    show_title: boolean
    show_price: boolean
    show_deposit_hint: boolean
    show_compare_at: boolean
    show_badges: boolean
    show_rating: boolean
    show_favorites: boolean
    show_quote_cta: boolean
  }
}

export type ProductCardStyleInput =
  | Partial<CategoryPageConfigV1['card_style']>
  | ResolvedProductCardStyle
  | null
  | undefined

export type CatalogCardStyleInput = ProductCardStyleInput

export const DEFAULT_COLLECTION_COLUMNS: Readonly<CollectionColumns> = Object.freeze({
  mobile: 2,
  tablet: 3,
  desktop: 4,
})

export function resolveProductCardStyle(
  input?: ProductCardStyleInput
): ResolvedProductCardStyle {
  const presetName: CardStylePresetName =
    input?.preset && Object.prototype.hasOwnProperty.call(CARD_STYLE_PRESETS, input.preset)
      ? input.preset
      : 'atelier_default'
  const base = CARD_STYLE_PRESETS[presetName]

  return {
    preset: presetName,
    aspect_ratio: input?.aspect_ratio ?? base.aspect_ratio,
    surface: input?.surface ?? base.surface,
    radius: input?.radius ?? base.radius,
    title_lines: input?.title_lines ?? base.title_lines,
    media_behavior: {
      hover_secondary_image:
        input?.media_behavior?.hover_secondary_image ??
        base.media_behavior.hover_secondary_image,
      cover_video_mode:
        input?.media_behavior?.cover_video_mode ??
        base.media_behavior.cover_video_mode,
    },
    visibility: {
      show_title: input?.visibility?.show_title ?? base.visibility.show_title,
      show_price: input?.visibility?.show_price ?? base.visibility.show_price,
      show_deposit_hint:
        input?.visibility?.show_deposit_hint ?? base.visibility.show_deposit_hint,
      show_compare_at:
        input?.visibility?.show_compare_at ?? base.visibility.show_compare_at,
      show_badges: input?.visibility?.show_badges ?? base.visibility.show_badges,
      show_rating: input?.visibility?.show_rating ?? base.visibility.show_rating,
      show_favorites:
        input?.visibility?.show_favorites ?? base.visibility.show_favorites,
      show_quote_cta:
        input?.visibility?.show_quote_cta ?? base.visibility.show_quote_cta,
    },
  }
}

/**
 * Deterministic fixed pixel footer height for every official preset and visibility
 * combination so virtual masonry coordinates match rendered DOM boxes with 0.00px CLS.
 */
export function computeWaterfallMetaHeightPx(
  cardStyle: ProductCardStyleInput,
  viewportWidth: number
): number {
  const resolved = resolveProductCardStyle(cardStyle)
  const isSmUp = Number.isFinite(viewportWidth) && viewportWidth >= 640
  const { show_title, show_price, show_deposit_hint, show_quote_cta } =
    resolved.visibility
  const hasPriceBlock = show_price || show_quote_cta
  const hasDepositRow = show_deposit_hint || show_quote_cta
  const surfacePadding = resolved.surface === 'hairline' ? (isSmUp ? 16 : 12) : 0

  if (!show_title && !hasPriceBlock) {
    return 0
  }

  if (show_title && !hasPriceBlock) {
    const base =
      resolved.title_lines === 2 ? (isSmUp ? 54 : 48) : isSmUp ? 34 : 30
    return base + surfacePadding
  }

  if (!show_title && hasPriceBlock) {
    const base = hasDepositRow ? (isSmUp ? 48 : 44) : isSmUp ? 32 : 28
    return base + surfacePadding
  }

  if (resolved.title_lines === 2) {
    const base = hasDepositRow ? (isSmUp ? 94 : 88) : isSmUp ? 82 : 76
    return base + surfacePadding
  }

  const base = hasDepositRow ? (isSmUp ? 78 : 74) : isSmUp ? 64 : 60
  return base + surfacePadding
}

export function getWaterfallDensityGapPx(
  density: CollectionDensity = 'balanced',
  viewportWidth = 1280
): number {
  const w = Number.isFinite(viewportWidth) ? viewportWidth : 1280
  if (density === 'compact') {
    if (w < 640) return 10
    if (w < 1024) return 12
    return 14
  }
  if (density === 'airy') {
    if (w < 640) return 18
    if (w < 1024) return 20
    return 24
  }
  if (w < 640) return 14
  if (w < 1024) return 16
  return 20
}

export function getCollectionColumnCount(
  viewportWidth: number,
  columns: Partial<CollectionColumns> = DEFAULT_COLLECTION_COLUMNS
): 1 | 2 | 3 | 4 | 5 {
  const mobile = columns.mobile ?? DEFAULT_COLLECTION_COLUMNS.mobile
  const tablet = columns.tablet ?? DEFAULT_COLLECTION_COLUMNS.tablet
  const desktop = columns.desktop ?? DEFAULT_COLLECTION_COLUMNS.desktop
  if (!Number.isFinite(viewportWidth) || viewportWidth < 768) return mobile
  if (viewportWidth < 1024) return tablet
  return desktop
}

export interface WaterfallMediaDimensions {
  id?: string
  image?: string | null
  thumbnail?: string | null
  image_width?: number | null
  image_height?: number | null
  cover_video_url?: string | null
  cover_video_width?: number | null
  cover_video_height?: number | null
  video_url?: string | null
  video?: string | null
  video_width?: number | null
  video_height?: number | null
  detail_video_width?: number | null
  detail_video_height?: number | null
}

export interface WaterfallAspectResolutionOptions {
  /**
   * When true (e.g. `cover_video_mode === 'poster_only'` or stale preview image-only cards),
   * videos are not displayed so the active media slot resolves strictly to `image` / `thumbnail`.
   */
  posterOnly?: boolean
  /**
   * When true (e.g. `ProductCard` grid or `previewMode` cards that only play `cover_video_url`
   * and never play `video_url`), unplayed detail videos are ignored so the active slot falls
   * through cleanly from `cover_video_url` to `image` / `thumbnail`.
   */
  ignoreDetailVideo?: boolean
}

export interface WaterfallLayoutItem extends WaterfallMediaDimensions {
  id: string
}

export interface WaterfallAspectRatio {
  ratio: number
  cssAspectRatio: string
}

export type WaterfallActiveMediaKind = 'cover_video' | 'video' | 'image' | 'none'

export interface WaterfallActiveMediaTarget {
  kind: WaterfallActiveMediaKind
  url: string | null
  aspectKey: string | null
  hasKnownServerDimensions: boolean
}

export type WaterfallMeasuredRatioLookup =
  | ReadonlyMap<string, number>
  | Readonly<Record<string, number>>

export interface MasonryColumnEntry<T extends WaterfallLayoutItem> {
  item: T
  index: number
  aspect: WaterfallAspectRatio
}

export interface MasonryLayoutState<T extends WaterfallLayoutItem> {
  columns: MasonryColumnEntry<T>[][]
  columnHeights: number[]
  itemCount: number
}

function isValidMediaDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8192
}

function normalizeMediaUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function isFixedAspectOverride(
  aspectOverride?: CardAspectRatioOption
): aspectOverride is '1:1' | '4:5' | '3:4' {
  return aspectOverride === '1:1' || aspectOverride === '4:5' || aspectOverride === '3:4'
}

function unpackAspectArgs(
  aspectOverrideOrMeasured?: CardAspectRatioOption | WaterfallMeasuredRatioLookup | null,
  measuredRatios?: WaterfallMeasuredRatioLookup | null
): {
  aspectOverride?: CardAspectRatioOption
  measuredRatios: WaterfallMeasuredRatioLookup | null | undefined
} {
  if (typeof aspectOverrideOrMeasured === 'string') {
    return {
      aspectOverride: aspectOverrideOrMeasured,
      measuredRatios,
    }
  }
  return {
    aspectOverride: undefined,
    measuredRatios: aspectOverrideOrMeasured ?? measuredRatios,
  }
}

export function buildWaterfallAspectKey(productId: string, mediaUrl: string): string {
  return `${productId}:${mediaUrl}`
}

export function clampWaterfallAspectRatioValue(rawRatio: number): number {
  if (typeof rawRatio !== 'number' || !Number.isFinite(rawRatio) || rawRatio <= 0) {
    return 1
  }
  return Math.min(
    MAX_WATERFALL_ASPECT_RATIO,
    Math.max(MIN_WATERFALL_ASPECT_RATIO, rawRatio)
  )
}

export function clampWaterfallAspectRatio(rawRatio: number): WaterfallAspectRatio {
  const clamped = clampWaterfallAspectRatioValue(rawRatio)
  if (Math.abs(clamped - 1) <= ASPECT_RATIO_EPSILON) {
    return {
      ratio: 1,
      cssAspectRatio: '1 / 1',
    }
  }
  return {
    ratio: clamped,
    cssAspectRatio: String(Number(clamped.toFixed(4))),
  }
}

function computeAspectFromIntegerDimensions(
  width: number,
  height: number
): WaterfallAspectRatio {
  const raw = width / height
  if (raw >= MIN_WATERFALL_ASPECT_RATIO && raw <= MAX_WATERFALL_ASPECT_RATIO) {
    return {
      ratio: raw,
      cssAspectRatio: `${width} / ${height}`,
    }
  }
  const clamped = clampWaterfallAspectRatioValue(raw)
  return {
    ratio: clamped,
    cssAspectRatio: String(Number(clamped.toFixed(4))),
  }
}

function resolvePairedDetailVideoDimensions(
  card: WaterfallMediaDimensions
): { width: number; height: number } | null {
  if (
    isValidMediaDimension(card.video_width) &&
    isValidMediaDimension(card.video_height)
  ) {
    return { width: card.video_width, height: card.video_height }
  }
  if (
    isValidMediaDimension(card.detail_video_width) &&
    isValidMediaDimension(card.detail_video_height)
  ) {
    return { width: card.detail_video_width, height: card.detail_video_height }
  }
  return null
}

/**
 * Resolves the active primary display media slot and URL for a card with strict slot isolation:
 * 1. `cover_video_url` (strictly reads `cover_video_width`/`cover_video_height` ONLY;
 *    never borrows `video_width`/`video_height` or poster `image_width`/`image_height`)
 * 2. `video_url` / `video` (reads `video_width`/`video_height` or `detail_video_width`/`detail_video_height`
 *    alias; skipped when `posterOnly` or `ignoreDetailVideo`)
 * 3. `image` / `thumbnail` (photo-only cards or `posterOnly` cards; reads `image_width`/`image_height`
 *    only, never stray video dimensions)
 */
export function resolveWaterfallActiveMediaTarget(
  card: WaterfallMediaDimensions,
  options?: WaterfallAspectResolutionOptions
): WaterfallActiveMediaTarget {
  const id = typeof card.id === 'string' && card.id.trim().length > 0 ? card.id.trim() : null
  const posterOnly = options?.posterOnly === true
  const ignoreDetailVideo = options?.ignoreDetailVideo === true

  if (!posterOnly) {
    const coverVideoUrl = normalizeMediaUrl(card.cover_video_url)
    if (coverVideoUrl) {
      return {
        kind: 'cover_video',
        url: coverVideoUrl,
        aspectKey: id ? buildWaterfallAspectKey(id, coverVideoUrl) : null,
        hasKnownServerDimensions:
          isValidMediaDimension(card.cover_video_width) &&
          isValidMediaDimension(card.cover_video_height),
      }
    }

    if (!ignoreDetailVideo) {
      const videoUrl = normalizeMediaUrl(card.video_url) ?? normalizeMediaUrl(card.video)
      if (videoUrl) {
        return {
          kind: 'video',
          url: videoUrl,
          aspectKey: id ? buildWaterfallAspectKey(id, videoUrl) : null,
          hasKnownServerDimensions: resolvePairedDetailVideoDimensions(card) !== null,
        }
      }
    }
  }

  const imageUrl = normalizeMediaUrl(card.image) ?? normalizeMediaUrl(card.thumbnail)
  if (imageUrl) {
    return {
      kind: 'image',
      url: imageUrl,
      aspectKey: id ? buildWaterfallAspectKey(id, imageUrl) : null,
      hasKnownServerDimensions:
        isValidMediaDimension(card.image_width) &&
        isValidMediaDimension(card.image_height),
    }
  }

  return {
    kind: 'none',
    url: null,
    aspectKey: null,
    hasKnownServerDimensions: false,
  }
}

export function lookupMeasuredWaterfallRatio(
  measuredRatios: WaterfallMeasuredRatioLookup | null | undefined,
  aspectKey: string | null
): number | null {
  if (!measuredRatios || !aspectKey) return null
  const value =
    measuredRatios instanceof Map
      ? measuredRatios.get(aspectKey)
      : (measuredRatios as Readonly<Record<string, number>>)[aspectKey]
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null
  }
  return clampWaterfallAspectRatioValue(value)
}

/**
 * Computes the waterfall or grid card aspect ratio:
 * - Fixed ratio overrides (`1:1`, `4:5`, `3:4`) lock every card cleanly.
 * - `natural` (default) resolves with strict per-slot isolation:
 *   1. Active media slot (`cover_video_url` -> `video_url`/`video` -> `image`/`thumbnail`)
 *   2. Paired integer server dimensions matching that exact active media slot
 *      (`cover_video_width/height` for cover videos, `video_width/height` or
 *      `detail_video_width/height` for detail videos, `image_width/height` for static image /
 *      `posterOnly` cards; never borrowing dimensions across slots)
 *   3. Verified runtime measured ratio keyed by `${product.id}:${activeMediaUrl}` (clamped `0.5–1.8`)
 *   4. Smooth `1 / 1` fallback while awaiting metadata.
 */
export function computeWaterfallAspectRatio(
  card: WaterfallMediaDimensions,
  aspectOverrideOrMeasured?: CardAspectRatioOption | WaterfallMeasuredRatioLookup | null,
  measuredRatiosArg?: WaterfallMeasuredRatioLookup | null,
  options?: WaterfallAspectResolutionOptions
): WaterfallAspectRatio {
  const { aspectOverride, measuredRatios } = unpackAspectArgs(
    aspectOverrideOrMeasured,
    measuredRatiosArg
  )

  if (aspectOverride === '1:1') {
    return { ratio: 1, cssAspectRatio: '1 / 1' }
  }
  if (aspectOverride === '4:5') {
    return { ratio: 0.8, cssAspectRatio: '4 / 5' }
  }
  if (aspectOverride === '3:4') {
    return { ratio: 0.75, cssAspectRatio: '3 / 4' }
  }

  const target = resolveWaterfallActiveMediaTarget(card, options)

  if (
    target.kind === 'cover_video' &&
    isValidMediaDimension(card.cover_video_width) &&
    isValidMediaDimension(card.cover_video_height)
  ) {
    return computeAspectFromIntegerDimensions(
      card.cover_video_width,
      card.cover_video_height
    )
  }

  if (target.kind === 'video') {
    const detailDims = resolvePairedDetailVideoDimensions(card)
    if (detailDims) {
      return computeAspectFromIntegerDimensions(detailDims.width, detailDims.height)
    }
  }

  if (
    target.kind === 'image' &&
    isValidMediaDimension(card.image_width) &&
    isValidMediaDimension(card.image_height)
  ) {
    return computeAspectFromIntegerDimensions(card.image_width, card.image_height)
  }

  const measuredRatio = lookupMeasuredWaterfallRatio(measuredRatios, target.aspectKey)
  if (measuredRatio !== null) {
    return clampWaterfallAspectRatio(measuredRatio)
  }

  return {
    ratio: 1,
    cssAspectRatio: '1 / 1',
  }
}

/**
 * Returns true when the card's active media slot is in `natural` aspect mode,
 * lacks server-provided dimensions for that exact slot, and has not yet been
 * resolved in `measuredRatios`.
 */
export function needsWaterfallAspectProbe(
  card: WaterfallMediaDimensions,
  measuredRatios?: WaterfallMeasuredRatioLookup | null,
  aspectOverride?: CardAspectRatioOption,
  options?: WaterfallAspectResolutionOptions
): boolean {
  if (isFixedAspectOverride(aspectOverride)) return false
  const target = resolveWaterfallActiveMediaTarget(card, options)
  if (target.kind === 'none' || !target.url) return false
  if (target.hasKnownServerDimensions) return false
  return lookupMeasuredWaterfallRatio(measuredRatios, target.aspectKey) === null
}

/**
 * Evaluates whether a runtime-measured media ratio (from `loadedmetadata` / `onLoad`)
 * should be accepted and trigger a layout reflow:
 * - Requires exact match between `mediaUrl` and the card's active media slot URL
 *   (dropping stale URLs, hover images, and poster measurements on active video cards).
 * - Rejects cards that already have valid server dimensions for their active slot.
 */
export function shouldAcceptRuntimeWaterfallAspectRatio(
  card: WaterfallMediaDimensions,
  mediaUrl: string,
  rawRatio: number,
  options?: WaterfallAspectResolutionOptions
): { aspectKey: string; clampedRatio: number } | null {
  if (!mediaUrl || typeof rawRatio !== 'number' || !Number.isFinite(rawRatio) || rawRatio <= 0) {
    return null
  }
  const target = resolveWaterfallActiveMediaTarget(card, options)
  if (target.kind === 'none' || !target.url || !target.aspectKey || target.url !== mediaUrl) {
    return null
  }
  if (target.hasKnownServerDimensions) {
    return null
  }

  return {
    aspectKey: target.aspectKey,
    clampedRatio: clampWaterfallAspectRatioValue(rawRatio),
  }
}

export interface WaterfallAspectRatioCache {
  readonly maxEntries: number
  readonly size: number
  get: (aspectKey: string) => number | undefined
  has: (aspectKey: string) => boolean
  set: (aspectKey: string, rawRatio: number) => number | null
  clear: () => void
  seedInto: (
    items: readonly WaterfallMediaDimensions[],
    target: Map<string, number>,
    options?: WaterfallAspectResolutionOptions
  ) => number
}

/**
 * Lightweight bounded LRU cache for runtime-measured media aspect ratios
 * (default cap 1,000 entries to prevent unbounded memory growth across long sessions).
 */
export function createWaterfallAspectCache(
  maxEntries = WATERFALL_ASPECT_CACHE_MAX_ENTRIES
): WaterfallAspectRatioCache {
  const cap = Math.max(1, Math.floor(maxEntries))
  const store = new Map<string, number>()

  return {
    get maxEntries() {
      return cap
    },
    get size() {
      return store.size
    },
    get(aspectKey: string): number | undefined {
      const value = store.get(aspectKey)
      if (value === undefined) return undefined
      // Refresh recency for LRU eviction
      store.delete(aspectKey)
      store.set(aspectKey, value)
      return value
    },
    has(aspectKey: string): boolean {
      return store.has(aspectKey)
    },
    set(aspectKey: string, rawRatio: number): number | null {
      if (
        !aspectKey ||
        typeof rawRatio !== 'number' ||
        !Number.isFinite(rawRatio) ||
        rawRatio <= 0
      ) {
        return null
      }
      const clamped = clampWaterfallAspectRatioValue(rawRatio)
      if (store.has(aspectKey)) {
        store.delete(aspectKey)
      }
      store.set(aspectKey, clamped)
      while (store.size > cap) {
        const oldestKey = store.keys().next().value
        if (oldestKey === undefined) break
        store.delete(oldestKey)
      }
      return clamped
    },
    clear(): void {
      store.clear()
    },
    seedInto(
      items: readonly WaterfallMediaDimensions[],
      target: Map<string, number>,
      options?: WaterfallAspectResolutionOptions
    ): number {
      let seeded = 0
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]
        if (!item) continue
        const mediaTarget = resolveWaterfallActiveMediaTarget(item, options)
        if (!mediaTarget.aspectKey || mediaTarget.hasKnownServerDimensions) {
          continue
        }
        const cached = this.get(mediaTarget.aspectKey)
        if (cached !== undefined && target.get(mediaTarget.aspectKey) !== cached) {
          target.set(mediaTarget.aspectKey, cached)
          seeded += 1
        }
      }
      return seeded
    },
  }
}

export const sharedWaterfallAspectCache = createWaterfallAspectCache(
  WATERFALL_ASPECT_CACHE_MAX_ENTRIES
)

export function clearSharedWaterfallAspectCache(): void {
  sharedWaterfallAspectCache.clear()
}

/**
 * Normalized vertical footprint of a waterfall card (`1 / aspectRatio + footerUnits`).
 */
export function estimateWaterfallCardHeight(
  card: WaterfallMediaDimensions,
  aspectOverrideOrMeasured?: CardAspectRatioOption | WaterfallMeasuredRatioLookup | null,
  measuredRatios?: WaterfallMeasuredRatioLookup | null
): number {
  const { ratio } = computeWaterfallAspectRatio(
    card,
    aspectOverrideOrMeasured,
    measuredRatios
  )
  return 1 / ratio + WATERFALL_FOOTER_FOOTPRINT
}

/**
 * Responsive waterfall column counts matching 365D4U visual rhythm:
 * - Mobile (`< 768px`): 2 columns
 * - Tablet (`768px–1023px`): 3 columns
 * - Desktop (`>= 1024px`): 4 columns
 */
export function getWaterfallColumnCount(viewportWidth: number): 2 | 3 | 4 {
  if (!Number.isFinite(viewportWidth) || viewportWidth < 768) return 2
  if (viewportWidth < 1024) return 3
  return 4
}

function findShortestColumnIndex(columnHeights: readonly number[]): number {
  let bestIndex = 0
  let bestHeight = columnHeights[0] ?? 0
  for (let i = 1; i < columnHeights.length; i += 1) {
    const h = columnHeights[i] ?? 0
    if (h < bestHeight - 1e-9) {
      bestHeight = h
      bestIndex = i
    }
  }
  return bestIndex
}

/**
 * Deterministically packs items into `columnCount` shortest-column bins.
 * Row 1 (`items[0..columnCount-1]`) always maps 1:1 to columns `0..columnCount-1`,
 * matching SSR flat CSS Grid coordinates for zero above-the-fold hydration jump.
 */
export function distributeMasonryColumns<T extends WaterfallLayoutItem>(
  items: readonly T[],
  columnCount: number,
  aspectOverrideOrMeasured?: CardAspectRatioOption | WaterfallMeasuredRatioLookup | null,
  measuredRatios?: WaterfallMeasuredRatioLookup | null
): MasonryLayoutState<T> {
  const cols = Math.max(1, Math.min(8, Math.floor(columnCount)))
  const columns: MasonryColumnEntry<T>[][] = Array.from({ length: cols }, () => [])
  const columnHeights = new Array<number>(cols).fill(0)
  const seenIds = new Set<string>()

  let itemCount = 0
  for (const item of items) {
    if (!item || seenIds.has(item.id)) continue
    seenIds.add(item.id)
    const aspect = computeWaterfallAspectRatio(
      item,
      aspectOverrideOrMeasured,
      measuredRatios
    )
    const targetCol = findShortestColumnIndex(columnHeights)
    columns[targetCol].push({ item, index: itemCount, aspect })
    columnHeights[targetCol] += 1 / aspect.ratio + WATERFALL_FOOTER_FOOTPRINT
    itemCount += 1
  }

  return { columns, columnHeights, itemCount }
}

/**
 * Appends newly loaded items onto the shortest existing columns WITHOUT moving or
 * reshuffling any previously rendered items. Deduplicates by `item.id`.
 */
export function appendMasonryColumns<T extends WaterfallLayoutItem>(
  previous: MasonryLayoutState<T>,
  newItems: readonly T[],
  aspectOverrideOrMeasured?: CardAspectRatioOption | WaterfallMeasuredRatioLookup | null,
  measuredRatios?: WaterfallMeasuredRatioLookup | null
): MasonryLayoutState<T> {
  const columns = previous.columns.map((col) => col.slice())
  const columnHeights = previous.columnHeights.slice()
  if (columns.length === 0) {
    return distributeMasonryColumns(
      newItems,
      1,
      aspectOverrideOrMeasured,
      measuredRatios
    )
  }

  const seenIds = new Set<string>()
  for (const col of columns) {
    for (const entry of col) {
      seenIds.add(entry.item.id)
    }
  }

  let itemCount = previous.itemCount
  for (const item of newItems) {
    if (!item || seenIds.has(item.id)) continue
    seenIds.add(item.id)
    const aspect = computeWaterfallAspectRatio(
      item,
      aspectOverrideOrMeasured,
      measuredRatios
    )
    const targetCol = findShortestColumnIndex(columnHeights)
    columns[targetCol].push({ item, index: itemCount, aspect })
    columnHeights[targetCol] += 1 / aspect.ratio + WATERFALL_FOOTER_FOOTPRINT
    itemCount += 1
  }

  return { columns, columnHeights, itemCount }
}

import {
  CARD_STYLE_PRESETS,
  type CategoryPageConfigV1,
} from '@d4u/contracts/category-page'

export const MIN_WATERFALL_ASPECT_RATIO = 0.5
export const MAX_WATERFALL_ASPECT_RATIO = 1.8
export const WATERFALL_FOOTER_FOOTPRINT = 0.36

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
  cover_video_url?: string | null
  video_url?: string | null
  video_width?: number | null
  video_height?: number | null
}

export interface WaterfallLayoutItem extends WaterfallMediaDimensions {
  id: string
}

export interface WaterfallAspectRatio {
  ratio: number
  cssAspectRatio: string
}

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

function isValidVideoDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8192
}

/**
 * Computes a deterministic, zero-CLS aspect ratio for a waterfall or grid card:
 * - Fixed ratio overrides (`1:1`, `4:5`, `3:4`) lock every card cleanly.
 * - `natural` (default) uses `video_width / video_height` clamped to `[0.5, 1.8]`
 *   for legacy display videos, and `1 / 1` for photos and cover-video cards.
 */
export function computeWaterfallAspectRatio(
  card: WaterfallMediaDimensions,
  aspectOverride?: CardAspectRatioOption
): WaterfallAspectRatio {
  if (aspectOverride === '1:1') {
    return { ratio: 1, cssAspectRatio: '1 / 1' }
  }
  if (aspectOverride === '4:5') {
    return { ratio: 0.8, cssAspectRatio: '4 / 5' }
  }
  if (aspectOverride === '3:4') {
    return { ratio: 0.75, cssAspectRatio: '3 / 4' }
  }

  // Cover videos do not carry independent dimensions; never apply legacy display video_width/video_height to them.
  const hasCoverVideo =
    typeof card.cover_video_url === 'string' && card.cover_video_url.trim().length > 0
  if (hasCoverVideo) {
    return {
      ratio: 1,
      cssAspectRatio: '1 / 1',
    }
  }

  const hasVideo = typeof card.video_url === 'string' && card.video_url.trim().length > 0
  if (
    hasVideo &&
    isValidVideoDimension(card.video_width) &&
    isValidVideoDimension(card.video_height)
  ) {
    const raw = card.video_width / card.video_height
    if (raw >= MIN_WATERFALL_ASPECT_RATIO && raw <= MAX_WATERFALL_ASPECT_RATIO) {
      return {
        ratio: raw,
        cssAspectRatio: `${card.video_width} / ${card.video_height}`,
      }
    }
    const clamped = Math.min(
      MAX_WATERFALL_ASPECT_RATIO,
      Math.max(MIN_WATERFALL_ASPECT_RATIO, raw)
    )
    return {
      ratio: clamped,
      cssAspectRatio: String(Number(clamped.toFixed(4))),
    }
  }

  return {
    ratio: 1,
    cssAspectRatio: '1 / 1',
  }
}

/**
 * Normalized vertical footprint of a waterfall card (`1 / aspectRatio + footerUnits`).
 */
export function estimateWaterfallCardHeight(card: WaterfallMediaDimensions): number {
  const { ratio } = computeWaterfallAspectRatio(card)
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
  aspectOverride?: CardAspectRatioOption
): MasonryLayoutState<T> {
  const cols = Math.max(1, Math.min(8, Math.floor(columnCount)))
  const columns: MasonryColumnEntry<T>[][] = Array.from({ length: cols }, () => [])
  const columnHeights = new Array<number>(cols).fill(0)
  const seenIds = new Set<string>()

  let itemCount = 0
  for (const item of items) {
    if (!item || seenIds.has(item.id)) continue
    seenIds.add(item.id)
    const aspect = computeWaterfallAspectRatio(item, aspectOverride)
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
  aspectOverride?: CardAspectRatioOption
): MasonryLayoutState<T> {
  const columns = previous.columns.map((col) => col.slice())
  const columnHeights = previous.columnHeights.slice()
  if (columns.length === 0) {
    return distributeMasonryColumns(newItems, 1, aspectOverride)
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
    const aspect = computeWaterfallAspectRatio(item, aspectOverride)
    const targetCol = findShortestColumnIndex(columnHeights)
    columns[targetCol].push({ item, index: itemCount, aspect })
    columnHeights[targetCol] += 1 / aspect.ratio + WATERFALL_FOOTER_FOOTPRINT
    itemCount += 1
  }

  return { columns, columnHeights, itemCount }
}

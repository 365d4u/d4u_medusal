export const MIN_WATERFALL_ASPECT_RATIO = 0.5
export const MAX_WATERFALL_ASPECT_RATIO = 1.8
export const WATERFALL_FOOTER_FOOTPRINT = 0.36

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
 * Computes a deterministic, zero-CLS aspect ratio for a waterfall card:
 * - Video cards with valid paired integer dimensions use `video_width / video_height`,
 *   clamped to `[0.5, 1.8]` (preserving 9:16 portrait `1080/1920 = 0.5625` and 1:1 `1080/1080 = 1.0`).
 * - Non-video cards or video cards missing dimensions fall back cleanly to `1 / 1`.
 */
export function computeWaterfallAspectRatio(
  card: WaterfallMediaDimensions
): WaterfallAspectRatio {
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
  columnCount: number
): MasonryLayoutState<T> {
  const cols = Math.max(1, Math.min(8, Math.floor(columnCount)))
  const columns: MasonryColumnEntry<T>[][] = Array.from({ length: cols }, () => [])
  const columnHeights = new Array<number>(cols).fill(0)
  const seenIds = new Set<string>()

  let itemCount = 0
  for (const item of items) {
    if (!item || seenIds.has(item.id)) continue
    seenIds.add(item.id)
    const aspect = computeWaterfallAspectRatio(item)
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
  newItems: readonly T[]
): MasonryLayoutState<T> {
  const columns = previous.columns.map((col) => col.slice())
  const columnHeights = previous.columnHeights.slice()
  if (columns.length === 0) {
    return distributeMasonryColumns(newItems, 1)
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
    const aspect = computeWaterfallAspectRatio(item)
    const targetCol = findShortestColumnIndex(columnHeights)
    columns[targetCol].push({ item, index: itemCount, aspect })
    columnHeights[targetCol] += 1 / aspect.ratio + WATERFALL_FOOTER_FOOTPRINT
    itemCount += 1
  }

  return { columns, columnHeights, itemCount }
}

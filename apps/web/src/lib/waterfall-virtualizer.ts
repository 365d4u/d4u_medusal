import {
  computeWaterfallAspectRatio,
  type CardAspectRatioOption,
  type WaterfallAspectRatio,
  type WaterfallAspectResolutionOptions,
  type WaterfallLayoutItem,
  type WaterfallMeasuredRatioLookup,
} from './waterfall-layout.ts'

export const DEFAULT_VIRTUAL_OVERSCAN_ABOVE_PX = 700
export const DEFAULT_VIRTUAL_OVERSCAN_BELOW_PX = 900
export const DEFAULT_ASPECT_REFLOW_BATCH_MS = 48

export interface VirtualMasonryMetrics {
  containerWidth: number
  colCount: number
  gapPx: number
  metaHeightPx: number
  aspectOverride?: CardAspectRatioOption
  posterOnly?: boolean
  ignoreDetailVideo?: boolean
}

export interface VirtualMasonryRect {
  index: number
  id: string
  column: number
  leftPx: number
  topPx: number
  bottomPx: number
  widthPx: number
  mediaHeightPx: number
  metaHeightPx: number
  heightPx: number
  aspect: WaterfallAspectRatio
}

export interface VirtualMasonryLayout {
  metrics: VirtualMasonryMetrics
  colWidth: number
  rects: VirtualMasonryRect[]
  columnBuckets: VirtualMasonryRect[][]
  columnHeights: number[]
  totalHeightPx: number
}

export interface VirtualOverscan {
  abovePx: number
  belowPx: number
}

export interface RecycledSlot {
  slotId: number
  itemIndex: number | null
}

/**
 * Matches Tailwind `gap-3.5 sm:gap-4 lg:gap-5` on the SSR waterfall grid.
 */
export function getWaterfallGapPx(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth < 640) return 14
  if (viewportWidth < 1024) return 16
  return 20
}

/**
 * Deterministic fixed card footer height (matching `h-[74px] sm:h-[78px]` in CSS)
 * so card heights never mutate after mount and scrolling back up has 0.00px jump.
 */
export function getWaterfallMetaHeightPx(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth < 640) return 74
  return 78
}

function normalizeMetrics(metrics: VirtualMasonryMetrics): VirtualMasonryMetrics {
  const colCount = Math.max(1, Math.min(8, Math.floor(metrics.colCount || 1)))
  const containerWidth =
    Number.isFinite(metrics.containerWidth) && metrics.containerWidth > 0
      ? metrics.containerWidth
      : 1
  const gapPx =
    Number.isFinite(metrics.gapPx) && metrics.gapPx >= 0 ? metrics.gapPx : 0
  const metaHeightPx =
    Number.isFinite(metrics.metaHeightPx) && metrics.metaHeightPx >= 0
      ? metrics.metaHeightPx
      : 0

  return {
    containerWidth,
    colCount,
    gapPx,
    metaHeightPx,
    ...(metrics.aspectOverride ? { aspectOverride: metrics.aspectOverride } : {}),
    ...(metrics.posterOnly ? { posterOnly: true } : {}),
    ...(metrics.ignoreDetailVideo ? { ignoreDetailVideo: true } : {}),
  }
}

function resolveMetricsAspectOptions(
  metrics: VirtualMasonryMetrics
): WaterfallAspectResolutionOptions | undefined {
  if (!metrics.posterOnly && !metrics.ignoreDetailVideo) return undefined
  return {
    ...(metrics.posterOnly ? { posterOnly: true } : {}),
    ...(metrics.ignoreDetailVideo ? { ignoreDetailVideo: true } : {}),
  }
}

function findShortestColumnIndex(columnHeights: readonly number[]): number {
  let bestCol = 0
  let bestHeight = columnHeights[0] ?? 0
  for (let c = 1; c < columnHeights.length; c += 1) {
    const h = columnHeights[c] ?? 0
    if (h < bestHeight - 1e-6) {
      bestHeight = h
      bestCol = c
    }
  }
  return bestCol
}

function placeItemsIntoLayout(
  items: readonly WaterfallLayoutItem[],
  startIndex: number,
  metrics: VirtualMasonryMetrics,
  colWidth: number,
  rects: VirtualMasonryRect[],
  columnBuckets: VirtualMasonryRect[][],
  columnHeights: number[],
  measuredRatios?: WaterfallMeasuredRatioLookup | null
): void {
  const { gapPx, metaHeightPx } = metrics

  for (let offset = 0; offset < items.length; offset += 1) {
    const item = items[offset]
    if (!item) continue

    const index = startIndex + offset
    const column = findShortestColumnIndex(columnBuckets.length > 0 ? columnHeights : [0])
    const bucket = columnBuckets[column]
    const topPx = bucket.length === 0 ? 0 : columnHeights[column] + gapPx
    const aspect = computeWaterfallAspectRatio(
      item,
      metrics.aspectOverride,
      measuredRatios,
      resolveMetricsAspectOptions(metrics)
    )
    const mediaHeightPx = Math.max(1, Math.round(colWidth / aspect.ratio))
    const heightPx = mediaHeightPx + metaHeightPx
    const bottomPx = topPx + heightPx
    const leftPx = column * (colWidth + gapPx)

    const rect: VirtualMasonryRect = {
      index,
      id: item.id,
      column,
      leftPx,
      topPx,
      bottomPx,
      widthPx: colWidth,
      mediaHeightPx,
      metaHeightPx,
      heightPx,
      aspect,
    }

    rects.push(rect)
    bucket.push(rect)
    columnHeights[column] = bottomPx
  }
}

/**
 * Deterministically computes absolute pixel coordinates for every item in a
 * shortest-column masonry waterfall.
 *
 * Guarantees:
 * - Row 1 (`items[0..colCount-1]`) maps 1:1 to columns `0..colCount-1` at `topPx = 0`.
 * - Each `columnBuckets[c]` is strictly monotonically increasing in both `topPx` and `bottomPx`.
 */
export function computeVirtualMasonryLayout(
  items: readonly WaterfallLayoutItem[],
  rawMetrics: VirtualMasonryMetrics,
  measuredRatios?: WaterfallMeasuredRatioLookup | null
): VirtualMasonryLayout {
  const metrics = normalizeMetrics(rawMetrics)
  const totalGapWidth = metrics.gapPx * (metrics.colCount - 1)
  const colWidth = Math.max(1, (metrics.containerWidth - totalGapWidth) / metrics.colCount)

  const rects: VirtualMasonryRect[] = []
  const columnBuckets: VirtualMasonryRect[][] = Array.from(
    { length: metrics.colCount },
    () => []
  )
  const columnHeights = new Array<number>(metrics.colCount).fill(0)

  placeItemsIntoLayout(
    items,
    0,
    metrics,
    colWidth,
    rects,
    columnBuckets,
    columnHeights,
    measuredRatios
  )

  const totalHeightPx =
    columnHeights.length > 0 ? Math.max(...columnHeights) : 0

  return {
    metrics,
    colWidth,
    rects,
    columnBuckets,
    columnHeights,
    totalHeightPx,
  }
}

/**
 * Append-stable incremental layout: positions ONLY `newItems` on top of existing
 * `columnHeights` & `columnBuckets` with ZERO recalculation or mutation of
 * previously positioned item rects (preserving object identity for React.memo).
 */
export function appendVirtualMasonryLayout(
  previous: VirtualMasonryLayout,
  newItems: readonly WaterfallLayoutItem[],
  measuredRatios?: WaterfallMeasuredRatioLookup | null
): VirtualMasonryLayout {
  if (newItems.length === 0) return previous
  if (previous.columnBuckets.length === 0) {
    return computeVirtualMasonryLayout(newItems, previous.metrics, measuredRatios)
  }

  const rects = previous.rects.slice()
  const columnBuckets = previous.columnBuckets.map((bucket) => bucket.slice())
  const columnHeights = previous.columnHeights.slice()

  placeItemsIntoLayout(
    newItems,
    previous.rects.length,
    previous.metrics,
    previous.colWidth,
    rects,
    columnBuckets,
    columnHeights,
    measuredRatios
  )

  const totalHeightPx =
    columnHeights.length > 0 ? Math.max(...columnHeights) : 0

  return {
    metrics: previous.metrics,
    colWidth: previous.colWidth,
    rects,
    columnBuckets,
    columnHeights,
    totalHeightPx,
  }
}

/**
 * Incremental safe reflow when one or more cards resolve runtime aspect ratios:
 * - Preserves exact rect coordinates & object identity for every item before the
 *   earliest changed card (`0 .. firstChangedIndex - 1`).
 * - Honors `previous.metrics` (`colCount`, `gapPx`, `metaHeightPx`, `aspectOverride`)
 *   consistently with Item 548 presets, density, columns, and card styles.
 * - Recomputes every column's `topPx`, `mediaHeightPx`, `heightPx`, `bottomPx`,
 *   monotonic `columnBuckets`, and `totalHeightPx` from `firstChangedIndex` onward,
 *   guaranteeing zero overlap and exact container height.
 * - Returns the exact `previous` reference when no item changed geometry.
 */
export function reflowVirtualMasonryLayout(
  previous: VirtualMasonryLayout,
  items: readonly WaterfallLayoutItem[],
  measuredRatios?: WaterfallMeasuredRatioLookup | null
): VirtualMasonryLayout {
  if (previous.columnBuckets.length === 0) {
    return computeVirtualMasonryLayout(items, previous.metrics, measuredRatios)
  }

  const sharedLength = Math.min(previous.rects.length, items.length)
  let firstChangedIndex = -1

  for (let i = 0; i < sharedLength; i += 1) {
    const prevRect = previous.rects[i]
    const item = items[i]
    if (!item || prevRect.id !== item.id) {
      firstChangedIndex = i
      break
    }
    const nextAspect = computeWaterfallAspectRatio(
      item,
      previous.metrics.aspectOverride,
      measuredRatios,
      resolveMetricsAspectOptions(previous.metrics)
    )
    const nextMediaHeightPx = Math.max(
      1,
      Math.round(previous.colWidth / nextAspect.ratio)
    )
    if (
      nextMediaHeightPx !== prevRect.mediaHeightPx ||
      Math.abs(nextAspect.ratio - prevRect.aspect.ratio) > 1e-4
    ) {
      firstChangedIndex = i
      break
    }
  }

  if (firstChangedIndex === -1) {
    if (items.length === previous.rects.length) {
      return previous
    }
    if (items.length > previous.rects.length) {
      return appendVirtualMasonryLayout(
        previous,
        items.slice(previous.rects.length),
        measuredRatios
      )
    }
    firstChangedIndex = items.length
  }

  if (firstChangedIndex === 0) {
    return computeVirtualMasonryLayout(items, previous.metrics, measuredRatios)
  }

  const rects = previous.rects.slice(0, firstChangedIndex)
  const columnBuckets: VirtualMasonryRect[][] = Array.from(
    { length: previous.metrics.colCount },
    () => []
  )
  const columnHeights = new Array<number>(previous.metrics.colCount).fill(0)

  for (let i = 0; i < rects.length; i += 1) {
    const rect = rects[i]
    columnBuckets[rect.column].push(rect)
    columnHeights[rect.column] = rect.bottomPx
  }

  if (firstChangedIndex < items.length) {
    placeItemsIntoLayout(
      items.slice(firstChangedIndex),
      firstChangedIndex,
      previous.metrics,
      previous.colWidth,
      rects,
      columnBuckets,
      columnHeights,
      measuredRatios
    )
  }

  const totalHeightPx =
    columnHeights.length > 0 ? Math.max(...columnHeights) : 0

  return {
    metrics: previous.metrics,
    colWidth: previous.colWidth,
    rects,
    columnBuckets,
    columnHeights,
    totalHeightPx,
  }
}

/**
 * Computes scroll-Y anchor compensation when an aspect-ratio reflow changes the
 * height of cards strictly above the current viewport (`prevRect.bottomPx < viewportTopPx`).
 * - Returns `0` when at/above the grid top (`viewportTopPx <= 0`) or when no card
 *   strictly above the viewport changed height.
 * - Anchors on the topmost visible card intersecting the viewport so the user's
 *   current reading position stays pinned without jumping.
 */
export function computeWaterfallScrollAnchorDelta(
  previous: VirtualMasonryLayout,
  next: VirtualMasonryLayout,
  viewportTopPx: number,
  viewportBottomPx: number
): number {
  if (
    previous === next ||
    !Number.isFinite(viewportTopPx) ||
    !Number.isFinite(viewportBottomPx) ||
    viewportTopPx <= 0
  ) {
    return 0
  }

  const nextRectById = new Map<string, VirtualMasonryRect>()
  for (let i = 0; i < next.rects.length; i += 1) {
    nextRectById.set(next.rects[i].id, next.rects[i])
  }

  let hasAboveViewportHeightChange = false
  let aboveHeightDeltaSum = 0

  for (let i = 0; i < previous.rects.length; i += 1) {
    const prevRect = previous.rects[i]
    if (prevRect.bottomPx >= viewportTopPx) continue
    const nextRect = nextRectById.get(prevRect.id)
    if (!nextRect) continue
    const heightDelta = nextRect.heightPx - prevRect.heightPx
    if (heightDelta !== 0) {
      hasAboveViewportHeightChange = true
      aboveHeightDeltaSum += heightDelta
    }
  }

  if (!hasAboveViewportHeightChange) {
    return 0
  }

  // Pick the topmost visible card in the viewport as the visual anchor
  let anchorPrev: VirtualMasonryRect | null = null
  let anchorNext: VirtualMasonryRect | null = null
  let anchorSameColumn = false

  for (let i = 0; i < previous.rects.length; i += 1) {
    const prevRect = previous.rects[i]
    if (prevRect.bottomPx < viewportTopPx || prevRect.topPx > viewportBottomPx) {
      continue
    }
    const nextRect = nextRectById.get(prevRect.id)
    if (!nextRect) continue
    const sameCol = nextRect.column === prevRect.column

    if (
      !anchorPrev ||
      prevRect.topPx < anchorPrev.topPx - 1e-6 ||
      (Math.abs(prevRect.topPx - anchorPrev.topPx) <= 1e-6 &&
        sameCol &&
        !anchorSameColumn)
    ) {
      anchorPrev = prevRect
      anchorNext = nextRect
      anchorSameColumn = sameCol
    }
  }

  const rawDelta =
    anchorPrev && anchorNext
      ? anchorNext.topPx - anchorPrev.topPx
      : aboveHeightDeltaSum / Math.max(1, previous.metrics.colCount)

  if (!Number.isFinite(rawDelta) || Math.abs(rawDelta) < 1) {
    return 0
  }

  return Math.round(rawDelta)
}

export interface WaterfallAspectBatcherOptions {
  windowMs?: number
  scheduleTimeout?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
  cancelTimeout?: (handle: ReturnType<typeof setTimeout>) => void
  scheduleFrame?: (callback: () => void) => number
  cancelFrame?: (handle: number) => void
}

export interface WaterfallAspectBatcher {
  enqueue: (aspectKey: string, ratio: number) => void
  flushNow: () => void
  cancel: () => void
  readonly pendingCount: number
}

/**
 * Coalesces rapid `loadedmetadata` / `onLoad` aspect-ratio notifications arriving
 * within a short window (`windowMs`, default 48ms) + animation frame into a single
 * layout reflow pass.
 */
export function createWaterfallAspectBatcher(
  onFlush: (batch: ReadonlyMap<string, number>) => void,
  options: WaterfallAspectBatcherOptions = {}
): WaterfallAspectBatcher {
  const windowMs = Math.max(0, options.windowMs ?? DEFAULT_ASPECT_REFLOW_BATCH_MS)
  const scheduleTimeout =
    options.scheduleTimeout ?? ((cb, ms) => setTimeout(cb, ms))
  const cancelTimeout =
    options.cancelTimeout ?? ((handle) => clearTimeout(handle))
  const scheduleFrame =
    options.scheduleFrame ??
    (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
      ? (cb) => window.requestAnimationFrame(cb)
      : undefined)
  const cancelFrame =
    options.cancelFrame ??
    (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function'
      ? (handle) => window.cancelAnimationFrame(handle)
      : undefined)

  const pending = new Map<string, number>()
  let timerHandle: ReturnType<typeof setTimeout> | null = null
  let frameHandle: number | null = null

  const clearScheduled = () => {
    if (timerHandle !== null) {
      cancelTimeout(timerHandle)
      timerHandle = null
    }
    if (frameHandle !== null && cancelFrame) {
      cancelFrame(frameHandle)
      frameHandle = null
    }
  }

  const flushNow = () => {
    clearScheduled()
    if (pending.size === 0) return
    const snapshot = new Map(pending)
    pending.clear()
    onFlush(snapshot)
  }

  return {
    get pendingCount() {
      return pending.size
    },
    enqueue(aspectKey: string, ratio: number) {
      if (!aspectKey || !Number.isFinite(ratio) || ratio <= 0) return
      pending.set(aspectKey, ratio)
      if (timerHandle !== null || frameHandle !== null) return

      timerHandle = scheduleTimeout(() => {
        timerHandle = null
        if (scheduleFrame) {
          frameHandle = scheduleFrame(() => {
            frameHandle = null
            flushNow()
          })
        } else {
          flushNow()
        }
      }, windowMs)
    },
    flushNow,
    cancel() {
      clearScheduled()
      pending.clear()
    },
  }
}

/**
 * O(C * log(N / C) + K) per-column binary search collecting every item whose
 * vertical interval `[topPx, bottomPx]` overlaps
 * `[viewportTopPx - abovePx, viewportBottomPx + belowPx]`.
 *
 * Returns item indices sorted ascending.
 */
export function queryVisibleVirtualIndices(
  layout: VirtualMasonryLayout,
  viewportTopPx: number,
  viewportBottomPx: number,
  overscan: number | VirtualOverscan = {
    abovePx: DEFAULT_VIRTUAL_OVERSCAN_ABOVE_PX,
    belowPx: DEFAULT_VIRTUAL_OVERSCAN_BELOW_PX,
  }
): number[] {
  if (layout.rects.length === 0) return []

  const abovePx =
    typeof overscan === 'number'
      ? Math.max(0, overscan)
      : Math.max(0, overscan.abovePx)
  const belowPx =
    typeof overscan === 'number'
      ? Math.max(0, overscan)
      : Math.max(0, overscan.belowPx)

  const rangeStart = viewportTopPx - abovePx
  const rangeEnd = viewportBottomPx + belowPx

  if (rangeEnd < 0 || rangeStart > layout.totalHeightPx) {
    return []
  }

  const visible: number[] = []

  for (let c = 0; c < layout.columnBuckets.length; c += 1) {
    const bucket = layout.columnBuckets[c]
    if (bucket.length === 0) continue

    // Find first item in monotonic column bucket with bottomPx >= rangeStart
    let lo = 0
    let hi = bucket.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (bucket[mid].bottomPx < rangeStart) {
        lo = mid + 1
      } else {
        hi = mid
      }
    }

    for (let i = lo; i < bucket.length; i += 1) {
      const rect = bucket[i]
      if (rect.topPx > rangeEnd) break
      if (rect.bottomPx >= rangeStart) {
        visible.push(rect.index)
      }
    }
  }

  visible.sort((a, b) => a - b)
  return visible
}

/**
 * True Fixed-Slot DOM Recycling Pool Allocator:
 *
 * - Sticky Retention: Any existing slot whose `itemIndex` remains in `visibleIndices`
 *   keeps its exact `slotId` and `itemIndex` (ZERO DOM mutation, ZERO image/video reload).
 * - True Reuse: Freed `slotId`s whose previous `itemIndex` left the visible window
 *   are immediately reassigned to newly entering `visibleIndices`.
 * - Bounded Pool Growth: Allocates new `slotId`s only when `visibleIndices.length`
 *   exceeds the current pool capacity.
 * - Clean Idle Parking: Leftover free slots receive `itemIndex: null` (parked offscreen
 *   with no media mounted, ready for instant reuse without DOM destruction).
 * - Referential Stability: Returns the exact `prevSlots` reference when no slot changed,
 *   eliminating unnecessary React renders during small scroll deltas.
 */
export function reconcileRecycledSlots(
  prevSlots: readonly RecycledSlot[],
  visibleIndices: readonly number[]
): RecycledSlot[] {
  const visibleSet = new Set<number>()
  const uniqueVisible: number[] = []
  for (let i = 0; i < visibleIndices.length; i += 1) {
    const idx = visibleIndices[i]
    if (!visibleSet.has(idx)) {
      visibleSet.add(idx)
      uniqueVisible.push(idx)
    }
  }

  const retained = new Set<number>()
  const nextSlots: RecycledSlot[] = new Array(prevSlots.length)
  const freePositions: number[] = []
  let maxSlotId = -1

  for (let i = 0; i < prevSlots.length; i += 1) {
    const slot = prevSlots[i]
    if (slot.slotId > maxSlotId) {
      maxSlotId = slot.slotId
    }
    if (
      slot.itemIndex !== null &&
      visibleSet.has(slot.itemIndex) &&
      !retained.has(slot.itemIndex)
    ) {
      retained.add(slot.itemIndex)
      nextSlots[i] = slot
    } else {
      freePositions.push(i)
      nextSlots[i] =
        slot.itemIndex === null ? slot : { slotId: slot.slotId, itemIndex: null }
    }
  }

  let freeCursor = 0
  let changed = false

  for (let i = 0; i < uniqueVisible.length; i += 1) {
    const itemIndex = uniqueVisible[i]
    if (retained.has(itemIndex)) continue

    if (freeCursor < freePositions.length) {
      const pos = freePositions[freeCursor]
      freeCursor += 1
      const reusedSlotId = prevSlots[pos].slotId
      nextSlots[pos] = { slotId: reusedSlotId, itemIndex }
      changed = true
    } else {
      maxSlotId += 1
      nextSlots.push({ slotId: maxSlotId, itemIndex })
      changed = true
    }
  }

  if (!changed) {
    // Check if any previously active slot became parked (itemIndex !== null -> null)
    for (let i = freeCursor; i < freePositions.length; i += 1) {
      const pos = freePositions[i]
      if (prevSlots[pos].itemIndex !== null) {
        changed = true
        break
      }
    }
  }

  if (!changed && nextSlots.length === prevSlots.length) {
    return prevSlots as RecycledSlot[]
  }

  return nextSlots
}

import {
  CHAT_VIDEO_BOX_HEIGHT,
  computeChatImageBox,
  getDateKey,
  shouldGroupChatMessages,
} from './guards'
import type { ClientChatMessage } from './types'

export const DEFAULT_VIRTUAL_OVERSCAN = 6
export const DEFAULT_VIRTUAL_VIEWPORT_HEIGHT = 600
export const VIRTUALIZATION_THRESHOLD = 0

// Match the 50% read threshold in WebViews without IntersectionObserver.
// Mounted rows include overscan and the scroller itself may be partly off screen.
export function visibleChatRows(
  rows: ReadonlyMap<string, Pick<HTMLElement, 'getBoundingClientRect'>>,
  box: DOMRectReadOnly,
  viewport: Pick<Window, 'innerWidth' | 'innerHeight'>
): Set<string> {
  const ids = new Set<string>()
  for (const [id, node] of rows) {
    const row = node.getBoundingClientRect()
    if (row.width <= 0 || row.height <= 0) continue
    const width = Math.min(row.right, box.right, viewport.innerWidth) - Math.max(row.left, box.left, 0)
    const height = Math.min(row.bottom, box.bottom, viewport.innerHeight) - Math.max(row.top, box.top, 0)
    if (width > 0 && height > 0 && width * height >= row.width * row.height * 0.5) ids.add(id)
  }
  return ids
}

export interface ChatRowLayoutMeta {
  index: number
  key: string
  showDateDivider: boolean
  isGroupStart: boolean
}

export interface VirtualWindowRange {
  totalHeight: number
  offsets: number[]
  heights: number[]
  startIndex: number
  endIndex: number
  topSpacerHeight: number
  bottomSpacerHeight: number
}

/**
 * Deterministic height estimator for a single Live Chat message row.
 * Uses exact locked pixel heights for image/video attachments so scrolling
 * and initial bottom-anchored placement stay smooth with minimal correction.
 */
export function estimateChatRowHeight(
  msg: ClientChatMessage,
  meta: Pick<ChatRowLayoutMeta, 'index' | 'showDateDivider' | 'isGroupStart'>
): number {
  let height = 0

  // Row top margin matching OmniLiveChat spacing classes.
  if (meta.index > 0) {
    height += meta.showDateDivider ? 16 : meta.isGroupStart ? 18 : 4
  }

  // Date divider header (`mb-3.5 py-1` + hairline text).
  if (meta.showDateDivider) {
    height += 36
  }

  // Sender/timestamp header row (`mb-1 text-[11px]`).
  if (meta.isGroupStart) {
    height += 18
  }

  if (msg.isDeleted) {
    // Recalled tombstone capsule (`py-2 text-[12.5px]`).
    height += 36
    return height
  }

  // Bubble vertical padding (`py-2.5` = 20px).
  let bubbleHeight = 20
  let sectionCount = 0

  if (msg.replyTo) {
    bubbleHeight += 52
    sectionCount += 1
  }

  if (msg.context || msg.localProductCard) {
    bubbleHeight += 60
    sectionCount += 1
  }

  if (msg.cards && msg.cards.length > 0) {
    bubbleHeight += msg.cards.length * 56
    sectionCount += msg.cards.length
  }

  if (msg.attachments.length > 0) {
    let attHeight = 0
    for (let i = 0; i < msg.attachments.length; i += 1) {
      const att = msg.attachments[i]
      if (i > 0) attHeight += 8
      if (att.type === 'video') {
        attHeight += CHAT_VIDEO_BOX_HEIGHT
      } else if (att.type === 'image') {
        const dims = att as { width?: number | null; height?: number | null }
        attHeight += computeChatImageBox(dims.width, dims.height).height
      } else {
        attHeight += 26
      }
    }
    bubbleHeight += attHeight
    sectionCount += 1
  }

  if (msg.text) {
    const paragraphs = msg.text.split('\n')
    let lines = 0
    for (const p of paragraphs) {
      lines += Math.max(1, Math.ceil(p.length / 32))
    }
    bubbleHeight += Math.max(21, lines * 21)
    sectionCount += 1
  }

  if (sectionCount > 1) {
    bubbleHeight += (sectionCount - 1) * 8
  }

  height += Math.max(40, bubbleHeight)

  // Overlapping reaction pill bar (`h-6` + white outer shell).
  if (msg.reactions && msg.reactions.length > 0) {
    height += 24
  }

  // Restrained "Edited" metadata label below bubble.
  if (msg.isEdited) {
    height += 14
  }

  return height
}

/**
 * Computes grouping & date-divider metadata once per messages array update.
 */
export function buildChatRowLayoutMetas(
  messages: readonly ClientChatMessage[]
): ChatRowLayoutMeta[] {
  const metas: ChatRowLayoutMeta[] = new Array(messages.length)
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]
    const prev = i > 0 ? messages[i - 1] : null
    const showDateDivider =
      !prev || getDateKey(prev.occurredAt) !== getDateKey(msg.occurredAt)
    const isGroupStart =
      showDateDivider || !shouldGroupChatMessages(prev, msg)
    metas[i] = {
      index: i,
      key: msg.clientMessageId ?? msg.id,
      showDateDivider,
      isGroupStart,
    }
  }
  return metas
}

/**
 * Computes prefix offsets and visible slice `[startIndex, endIndex]` using binary search.
 * Supports `anchorBottom` so initial mount of a large message list paints the newest
 * messages at the bottom on frame 1 without rendering index 0 first.
 */
export function computeVirtualWindow(options: {
  count: number
  getItemHeight: (index: number) => number
  scrollTop: number
  viewportHeight: number
  overscan?: number
  anchorBottom?: boolean
}): VirtualWindowRange {
  const { count, getItemHeight } = options
  if (count <= 0) {
    return {
      totalHeight: 0,
      offsets: [],
      heights: [],
      startIndex: 0,
      endIndex: -1,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
    }
  }

  const overscan = Math.max(1, options.overscan ?? DEFAULT_VIRTUAL_OVERSCAN)
  const viewportHeight =
    options.viewportHeight > 0
      ? options.viewportHeight
      : DEFAULT_VIRTUAL_VIEWPORT_HEIGHT

  const offsets = new Array<number>(count)
  const heights = new Array<number>(count)
  let running = 0
  for (let i = 0; i < count; i += 1) {
    offsets[i] = running
    const h = Math.max(24, Math.round(getItemHeight(i)))
    heights[i] = h
    running += h
  }
  const totalHeight = running

  const effectiveScrollTop = options.anchorBottom
    ? Math.max(0, totalHeight - viewportHeight)
    : Math.max(0, Math.min(options.scrollTop, Math.max(0, totalHeight - viewportHeight)))

  const visibleTop = effectiveScrollTop
  const visibleBottom = effectiveScrollTop + viewportHeight

  // Binary search for first item whose bottom edge > visibleTop.
  let lo = 0
  let hi = count - 1
  let firstVisible = count - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    if (offsets[mid] + heights[mid] > visibleTop) {
      firstVisible = mid
      hi = mid - 1
    } else {
      lo = mid + 1
    }
  }

  // Advance to last item whose top edge < visibleBottom.
  let lastVisible = firstVisible
  while (lastVisible + 1 < count && offsets[lastVisible + 1] < visibleBottom) {
    lastVisible += 1
  }

  const startIndex = Math.max(0, firstVisible - overscan)
  const endIndex = Math.min(count - 1, lastVisible + overscan)

  const topSpacerHeight = offsets[startIndex]
  const renderedBottom = offsets[endIndex] + heights[endIndex]
  const bottomSpacerHeight = Math.max(0, totalHeight - renderedBottom)

  return {
    totalHeight,
    offsets,
    heights,
    startIndex,
    endIndex,
    topSpacerHeight,
    bottomSpacerHeight,
  }
}

/**
 * Computes the centered scrollTop target for jumping to an arbitrary message index
 * (including messages currently unmounted outside the virtual viewport).
 */
export function computeScrollTopForIndex(
  windowData: Pick<VirtualWindowRange, 'offsets' | 'heights' | 'totalHeight'>,
  targetIndex: number,
  viewportHeight: number
): number {
  if (
    targetIndex < 0 ||
    targetIndex >= windowData.offsets.length ||
    windowData.totalHeight <= 0
  ) {
    return 0
  }
  const safeViewport =
    viewportHeight > 0 ? viewportHeight : DEFAULT_VIRTUAL_VIEWPORT_HEIGHT
  const itemTop = windowData.offsets[targetIndex]
  const itemHeight = windowData.heights[targetIndex]
  const centered = itemTop - Math.floor((safeViewport - itemHeight) / 2)
  const maxScroll = Math.max(0, windowData.totalHeight - safeViewport)
  return Math.max(0, Math.min(centered, maxScroll))
}

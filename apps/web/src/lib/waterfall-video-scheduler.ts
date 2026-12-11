export const DEFAULT_MIN_INTERSECTION_RATIO = 0.25

export interface VideoCandidate {
  id: string
  order: number
  mounted: boolean
  intersectionRatio: number
  distanceToViewportCenter: number
  hovered?: boolean
}

export interface VideoSelectionOptions {
  maxConcurrent: number
  minIntersectionRatio?: number
  pageHidden?: boolean
  reducedMotion?: boolean
  saveData?: boolean
}

/**
 * Concurrency caps for active decoding/playing waterfall videos:
 * - Desktop (`>= 1024px`): max 4
 * - Tablet (`768px–1023px`): max 3
 * - Mobile (`< 768px`): max 2
 */
export function getMaxConcurrentVideos(viewportWidth: number): 2 | 3 | 4 {
  if (!Number.isFinite(viewportWidth) || viewportWidth < 768) return 2
  if (viewportWidth < 1024) return 3
  return 4
}

/**
 * Pure, deterministic viewport-center priority video playback scheduler.
 *
 * Guarantees:
 * - Returns `[]` immediately when `pageHidden` or `saveData` is true.
 * - Under `reducedMotion`, disables autoplay and allows only an actively hovered visible card.
 * - Strictly caps active playback at `maxConcurrent`.
 * - Prioritizes hovered visible card, then closest distance to viewport vertical center,
 *   then highest intersectionRatio, then deterministic catalog order.
 */
export function selectActiveVideoIds(
  candidates: readonly VideoCandidate[],
  options: VideoSelectionOptions
): string[] {
  if (options.pageHidden || options.saveData) {
    return []
  }

  const maxConcurrent = Math.max(0, Math.floor(options.maxConcurrent))
  if (maxConcurrent === 0 || candidates.length === 0) {
    return []
  }

  const minRatio = options.minIntersectionRatio ?? DEFAULT_MIN_INTERSECTION_RATIO

  const eligible = candidates.filter((candidate) => {
    if (!candidate.mounted) return false
    const ratio = Number.isFinite(candidate.intersectionRatio)
      ? candidate.intersectionRatio
      : 0
    if (options.reducedMotion) {
      return candidate.hovered === true && ratio > 0
    }
    return ratio >= minRatio || (candidate.hovered === true && ratio > 0)
  })

  if (eligible.length === 0) {
    return []
  }

  eligible.sort((a, b) => {
    const hoverDiff = (b.hovered ? 1 : 0) - (a.hovered ? 1 : 0)
    if (hoverDiff !== 0) return hoverDiff

    const distA = Number.isFinite(a.distanceToViewportCenter)
      ? a.distanceToViewportCenter
      : Number.POSITIVE_INFINITY
    const distB = Number.isFinite(b.distanceToViewportCenter)
      ? b.distanceToViewportCenter
      : Number.POSITIVE_INFINITY
    if (Math.abs(distA - distB) > 1e-6) {
      return distA - distB
    }

    const ratioDiff = b.intersectionRatio - a.intersectionRatio
    if (Math.abs(ratioDiff) > 1e-6) {
      return ratioDiff
    }

    const orderDiff = a.order - b.order
    if (orderDiff !== 0) return orderDiff

    return a.id.localeCompare(b.id)
  })

  return eligible.slice(0, maxConcurrent).map((c) => c.id)
}

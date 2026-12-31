import type { HeroSlide } from './storefront-api.ts'

export const HERO_AUTOPLAY_INTERVAL_MS = 6000
export const HERO_SWIPE_THRESHOLD_PX = 40

/**
 * Maximum single `setTimeout` chunk to prevent 32-bit signed integer timer overflow
 * (~24.85 days) when scheduling far-future Banner transitions.
 */
export const MAX_HERO_TIMER_CHUNK_MS = 2_147_000_000

/**
 * Minimum interval between non-boundary calibration refreshes triggered by
 * `visibilitychange` or `online` events.
 */
export const HERO_REFRESH_THROTTLE_MS = 5_000

/**
 * Composes the ordered homepage hero carousel slides directly from CMS / Store API:
 * - During active Live Sales, filters strictly to slides opted into `showDuringLiveSale`.
 * - Otherwise returns the ordered active slides verbatim (zero hardcoded campaign injection,
 *   preserving stable backend IDs and pure-image / non-clickable banner semantics).
 */
export function composeHomepageHeroSlides(
  cmsSlides: readonly HeroSlide[],
  options: { hasLiveSaleProducts?: boolean } = {}
): HeroSlide[] {
  if (options.hasLiveSaleProducts) {
    return cmsSlides.filter((slide) => slide.showDuringLiveSale === true)
  }

  return [...cmsSlides]
}

/**
 * Computes the monotonic `performance.now()` target timestamp for the next scheduled
 * homepage banner transition using `delay = Date.parse(next_change_at) - Date.parse(server_now)`.
 * Using server-derived delta + monotonic clock eliminates client wall-clock skew issues.
 */
export function computeMonotonicTargetMs(
  serverNowIso: string | null | undefined,
  nextChangeAtIso: string | null | undefined,
  anchorPerfMs: number
): number | null {
  if (!serverNowIso || !nextChangeAtIso) return null
  const serverNowMs = Date.parse(serverNowIso)
  const nextChangeMs = Date.parse(nextChangeAtIso)
  if (!Number.isFinite(serverNowMs) || !Number.isFinite(nextChangeMs)) {
    return null
  }
  const delayMs = Math.max(0, nextChangeMs - serverNowMs)
  return anchorPerfMs + delayMs
}

/**
 * Splits a long monotonic wait into safe `setTimeout` chunks strictly below the
 * 32-bit signed integer limit (`2_147_483_647` ms).
 */
export function computeNextTimerChunkMs(
  targetPerfMs: number,
  currentPerfMs: number,
  maxChunkMs: number = MAX_HERO_TIMER_CHUNK_MS
): { delayMs: number; isFinal: boolean } {
  const safeMax = Math.max(1, Math.min(MAX_HERO_TIMER_CHUNK_MS, Math.floor(maxChunkMs)))
  const remaining = Math.max(0, Math.ceil(targetPerfMs - currentPerfMs))
  if (remaining <= safeMax) {
    return { delayMs: remaining, isFinal: true }
  }
  return { delayMs: safeMax, isFinal: false }
}

/**
 * Estimates the current authoritative server UTC timestamp using the last received
 * `server_now` plus monotonic elapsed time since that snapshot.
 */
export function estimateServerNowMs(
  serverNowIso: string | null | undefined,
  anchorPerfMs: number,
  currentPerfMs: number,
  fallbackWallMs: number = Date.now()
): number {
  if (serverNowIso) {
    const parsed = Date.parse(serverNowIso)
    if (Number.isFinite(parsed)) {
      return parsed + Math.max(0, currentPerfMs - anchorPerfMs)
    }
  }
  return fallbackWallMs
}

/**
 * Immediately drops slides whose `endsAt` has been reached (`serverNowMs >= endsAt`)
 * so expired banners vanish right on schedule even before the network refresh resolves.
 */
export function filterUnexpiredHeroSlides(
  slides: readonly HeroSlide[],
  serverNowMs: number
): HeroSlide[] {
  return slides.filter((slide) => {
    if (!slide.endsAt) return true
    const endsMs = Date.parse(slide.endsAt)
    if (!Number.isFinite(endsMs)) return true
    return serverNowMs < endsMs
  })
}

export function shouldThrottleHeroCalibrationRefresh(
  lastRefreshPerfMs: number | null,
  currentPerfMs: number,
  throttleMs: number = HERO_REFRESH_THROTTLE_MS
): boolean {
  if (lastRefreshPerfMs === null) return false
  return currentPerfMs - lastRefreshPerfMs < throttleMs
}

/**
 * Classifies a touch gesture delta into a horizontal carousel navigation action.
 * Requires horizontal displacement >= HERO_SWIPE_THRESHOLD_PX (40px) strictly larger
 * than vertical displacement so normal vertical page scrolling is never hijacked.
 */
export function resolveHeroSwipeDirection(
  dx: number,
  dy: number
): 'prev' | 'next' | null {
  if (
    Math.abs(dx) < HERO_SWIPE_THRESHOLD_PX ||
    Math.abs(dx) <= Math.abs(dy)
  ) {
    return null
  }
  return dx > 0 ? 'prev' : 'next'
}

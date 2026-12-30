export const LIVE_CHAT_MORE_CHANNELS_TOOLTIP_STORAGE_KEY =
  'd4u_live_chat_more_channels_tooltip_seen' as const
export const LIVE_CHAT_MORE_CHANNELS_TOOLTIP_PREVIEW_PARAM =
  'preview_more_channels_tip' as const
export const LIVE_CHAT_MORE_CHANNELS_TOOLTIP_DELAY_MS = 800 as const
export const LIVE_CHAT_MORE_CHANNELS_TOOLTIP_DURATION_MS = 5000 as const
export const LIVE_CHAT_MORE_CHANNELS_TOOLTIP_EXIT_MS = 220 as const
export const LIVE_CHAT_MORE_CHANNELS_TOOLTIP_SCROLL_THRESHOLD_PX = 40 as const

export type MoreChannelsTooltipPhase =
  | 'hidden'
  | 'entering'
  | 'visible'
  | 'exiting'

/**
 * Per-tab in-memory fallback when `sessionStorage` is unavailable or throws
 * (e.g. strict privacy modes or storage quota errors).
 */
let inMemoryMoreChannelsTooltipSeen = false

export function resetMoreChannelsTooltipMemoryState(): void {
  inMemoryMoreChannelsTooltipSeen = false
}

export function getInMemoryMoreChannelsTooltipSeen(): boolean {
  return inMemoryMoreChannelsTooltipSeen
}

/**
 * Detects `?preview_more_channels_tip=1` to force-preview the tooltip during
 * local QA/review without bypassing normal production once-per-session capping.
 */
export function hasPreviewMoreChannelsTooltipParam(
  search: string | null | undefined
): boolean {
  if (typeof search !== 'string' || !search.trim()) return false
  try {
    return (
      new URLSearchParams(search).get(
        LIVE_CHAT_MORE_CHANNELS_TOOLTIP_PREVIEW_PARAM
      ) === '1'
    )
  } catch {
    return false
  }
}

/**
 * Safely checks whether the Live Chat "Other Ways to Reach Us" tooltip has
 * already been shown or dismissed in the current tab session, falling back to
 * in-memory state if `sessionStorage` is unavailable or throws.
 */
export function hasSeenMoreChannelsTooltip(
  storage?: Pick<Storage, 'getItem'> | null
): boolean {
  const useDefaultStorage = storage === undefined
  const target = useDefaultStorage
    ? typeof window !== 'undefined'
      ? window.sessionStorage
      : null
    : storage

  if (useDefaultStorage && inMemoryMoreChannelsTooltipSeen) {
    return true
  }

  if (!target) {
    return inMemoryMoreChannelsTooltipSeen
  }

  try {
    if (target.getItem(LIVE_CHAT_MORE_CHANNELS_TOOLTIP_STORAGE_KEY) === '1') {
      return true
    }
    return useDefaultStorage ? inMemoryMoreChannelsTooltipSeen : false
  } catch {
    return inMemoryMoreChannelsTooltipSeen
  }
}

/**
 * Safely persists the once-per-session flag for the Live Chat more-channels
 * tooltip to `sessionStorage` and records the in-memory fallback.
 */
export function markMoreChannelsTooltipSeen(
  storage?: Pick<Storage, 'setItem'> | null
): void {
  inMemoryMoreChannelsTooltipSeen = true

  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.sessionStorage
        : null

  if (!target) return

  try {
    target.setItem(LIVE_CHAT_MORE_CHANNELS_TOOLTIP_STORAGE_KEY, '1')
  } catch {
    // In-memory fallback already recorded; ignore storage errors gracefully.
  }
}

export interface MoreChannelsTooltipEligibilityInput {
  chatVisible: boolean
  menuOpen: boolean
  seen: boolean
  preview?: boolean
  dismissedInCurrentView?: boolean
}

/**
 * Pure eligibility guard for triggering the Live Chat more-channels tooltip:
 * - Only triggers when the Live Chat view is actually visible
 * - Never triggers while the three-dots menu is already open
 * - Never triggers again in the current open view once dismissed
 * - Respects once-per-session seen state unless `?preview_more_channels_tip=1`
 */
export function shouldTriggerMoreChannelsTooltip(
  input: MoreChannelsTooltipEligibilityInput
): boolean {
  if (!input.chatVisible || input.menuOpen || input.dismissedInCurrentView) {
    return false
  }
  if (input.preview) {
    return true
  }
  return !input.seen
}

/**
 * Pure scroll-dismissal predicate: dismisses when the user scrolls the message
 * list by more than 40px in either direction from the baseline scroll offset.
 */
export function shouldDismissMoreChannelsTooltipOnScroll(
  baselineScrollTop: number,
  currentScrollTop: number,
  thresholdPx: number = LIVE_CHAT_MORE_CHANNELS_TOOLTIP_SCROLL_THRESHOLD_PX
): boolean {
  if (!Number.isFinite(baselineScrollTop) || !Number.isFinite(currentScrollTop)) {
    return false
  }
  return Math.abs(currentScrollTop - baselineScrollTop) > thresholdPx
}

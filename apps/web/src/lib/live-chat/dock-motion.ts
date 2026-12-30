export const LIVE_CHAT_DOCKED_EVENT = 'd4u:live-chat-docked'
export const LIVE_CHAT_DOCK_TARGET_SELECTOR = '[data-live-chat-dock-target]'

export const LIVE_CHAT_OPEN_DURATION_MS = 240
export const LIVE_CHAT_CLOSE_DURATION_MS = 320
export const LIVE_CHAT_DOCK_IMPACT_DELAY_MS = 270
export const LIVE_CHAT_BUTTON_BOUNCE_DURATION_MS = 340
export const LIVE_CHAT_BUTTON_HALO_DURATION_MS = 480
export const LIVE_CHAT_BUTTON_PULSE_RESET_MS = 520

export const LIVE_CHAT_FALLBACK_MOBILE_ORIGIN = '50% calc(100% - 44px)'
export const LIVE_CHAT_FALLBACK_DESKTOP_ORIGIN = 'calc(100% - 48px) calc(100% - 44px)'

export type LiveChatDockTargetKind = 'mobile' | 'desktop'
export type LiveChatDockSource = 'live-chat' | 'notice-chat'

export interface LiveChatDockedEventDetail {
  target: LiveChatDockTargetKind | 'fallback'
  source?: LiveChatDockSource
}

export interface LiveChatDockOriginResult {
  transformOrigin: string
  target: LiveChatDockTargetKind | 'fallback'
}

export interface RectLike {
  left: number
  top: number
  width: number
  height: number
}

interface DockTargetElementLike {
  getAttribute(name: string): string | null
  getBoundingClientRect(): RectLike
}

interface DockDocumentLike {
  querySelectorAll(selector: string): Iterable<DockTargetElementLike> | ArrayLike<DockTargetElementLike>
}

interface DockWindowLike {
  matchMedia?: (query: string) => { matches: boolean }
  addEventListener: (type: string, listener: EventListener) => void
  removeEventListener: (type: string, listener: EventListener) => void
  dispatchEvent: (event: Event) => boolean
}

function isValidRect(rect: RectLike | null | undefined): rect is RectLike {
  if (!rect) return false
  return (
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  )
}

function roundPx(value: number): number {
  return Math.round(value * 100) / 100
}

export function prefersReducedMotion(win?: Pick<DockWindowLike, 'matchMedia'> | null): boolean {
  const targetWin = win !== undefined ? win : typeof window !== 'undefined' ? window : null
  if (!targetWin || typeof targetWin.matchMedia !== 'function') {
    return false
  }
  try {
    return Boolean(targetWin.matchMedia('(prefers-reduced-motion: reduce)').matches)
  } catch {
    return false
  }
}

export function computeDockTransformOriginFromRects(
  drawerRect: RectLike,
  targetRect: RectLike
): string {
  const centerX = targetRect.left + targetRect.width / 2
  const centerY = targetRect.top + targetRect.height / 2
  const originX = roundPx(centerX - drawerRect.left)
  const originY = roundPx(centerY - drawerRect.top)
  return `${originX}px ${originY}px`
}

export function getFallbackDockTransformOrigin(isMobileViewport: boolean): string {
  return isMobileViewport
    ? LIVE_CHAT_FALLBACK_MOBILE_ORIGIN
    : LIVE_CHAT_FALLBACK_DESKTOP_ORIGIN
}

export function resolveLiveChatDockOrigin(options: {
  drawerElement?: { getBoundingClientRect(): RectLike } | null
  isMobileViewport: boolean
  doc?: DockDocumentLike | null
}): LiveChatDockOriginResult {
  const { drawerElement, isMobileViewport } = options
  const doc = options.doc !== undefined ? options.doc : typeof document !== 'undefined' ? document : null
  const fallback: LiveChatDockOriginResult = {
    transformOrigin: getFallbackDockTransformOrigin(isMobileViewport),
    target: 'fallback',
  }

  if (!doc || !drawerElement) {
    return fallback
  }

  const drawerRect = drawerElement.getBoundingClientRect()
  if (!isValidRect(drawerRect)) {
    return fallback
  }

  const preferredKind: LiveChatDockTargetKind = isMobileViewport ? 'mobile' : 'desktop'
  const rawNodes = doc.querySelectorAll(LIVE_CHAT_DOCK_TARGET_SELECTOR)
  const candidates = Array.from(rawNodes)

  let matchedEl: DockTargetElementLike | null = null
  let matchedRect: RectLike | null = null
  let matchedKind: LiveChatDockTargetKind = preferredKind

  for (const el of candidates) {
    const rect = el.getBoundingClientRect()
    if (!isValidRect(rect)) continue
    const rawKind = el.getAttribute('data-live-chat-dock-target')
    const kind: LiveChatDockTargetKind = rawKind === 'mobile' ? 'mobile' : 'desktop'

    if (kind === preferredKind) {
      matchedEl = el
      matchedRect = rect
      matchedKind = kind
      break
    }

    if (!matchedEl) {
      matchedEl = el
      matchedRect = rect
      matchedKind = kind
    }
  }

  if (!matchedEl || !matchedRect) {
    return fallback
  }

  return {
    transformOrigin: computeDockTransformOriginFromRects(drawerRect, matchedRect),
    target: matchedKind,
  }
}

export function dispatchLiveChatDocked(
  detail: LiveChatDockedEventDetail = { target: 'fallback' },
  win?: Pick<DockWindowLike, 'dispatchEvent'> | null
): void {
  const targetWin = win !== undefined ? win : typeof window !== 'undefined' ? window : null
  if (!targetWin || typeof targetWin.dispatchEvent !== 'function') return

  const event =
    typeof CustomEvent === 'function'
      ? new CustomEvent<LiveChatDockedEventDetail>(LIVE_CHAT_DOCKED_EVENT, { detail })
      : new Event(LIVE_CHAT_DOCKED_EVENT)
  targetWin.dispatchEvent(event)
}

export function subscribeLiveChatDocked(
  handler: (detail: LiveChatDockedEventDetail | undefined) => void,
  win?: Pick<DockWindowLike, 'addEventListener' | 'removeEventListener'> | null
): () => void {
  const targetWin = win !== undefined ? win : typeof window !== 'undefined' ? window : null
  if (!targetWin) return () => {}

  const listener: EventListener = (event) => {
    const detail =
      'detail' in event
        ? ((event as CustomEvent<LiveChatDockedEventDetail>).detail ?? undefined)
        : undefined
    handler(detail)
  }

  targetWin.addEventListener(LIVE_CHAT_DOCKED_EVENT, listener)
  return () => {
    targetWin.removeEventListener(LIVE_CHAT_DOCKED_EVENT, listener)
  }
}

export function scheduleLiveChatDockClose(options: {
  reducedMotion?: boolean
  onDockImpact: () => void
  onComplete: () => void
  impactDelayMs?: number
  closeDurationMs?: number
}): () => void {
  const {
    reducedMotion = false,
    onDockImpact,
    onComplete,
    impactDelayMs = LIVE_CHAT_DOCK_IMPACT_DELAY_MS,
    closeDurationMs = LIVE_CHAT_CLOSE_DURATION_MS,
  } = options

  if (reducedMotion) {
    onComplete()
    return () => {}
  }

  let cancelled = false
  let impactTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    impactTimer = null
    if (!cancelled) {
      onDockImpact()
    }
  }, impactDelayMs)

  let completeTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    completeTimer = null
    if (!cancelled) {
      onComplete()
    }
  }, closeDurationMs)

  return () => {
    cancelled = true
    if (impactTimer !== null) {
      clearTimeout(impactTimer)
      impactTimer = null
    }
    if (completeTimer !== null) {
      clearTimeout(completeTimer)
      completeTimer = null
    }
  }
}

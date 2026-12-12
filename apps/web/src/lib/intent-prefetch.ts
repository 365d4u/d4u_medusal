export const INTENT_PREFETCH_HOVER_DELAY_MS = 120
export const INTENT_PREFETCH_MAX_CONCURRENT = 2
export const INTENT_PREFETCH_SLOT_RELEASE_MS = 350
const DEFAULT_MAX_DEDUP_ENTRIES = 256
const DEFAULT_MAX_QUEUE_SIZE = 4

export interface NetworkInformationLike {
  saveData?: boolean
  effectiveType?: string
}

export interface NavigatorConnectionHost {
  connection?: NetworkInformationLike
  mozConnection?: NetworkInformationLike
  webkitConnection?: NetworkInformationLike
}

export type PrefetchInvoker = (href: string) => void | Promise<unknown>

export interface IntentPrefetchControllerOptions {
  hoverDelayMs?: number
  maxConcurrent?: number
  slotReleaseMs?: number
  maxDedupEntries?: number
  maxQueueSize?: number
  getNavigator?: () => NavigatorConnectionHost | undefined
}

export interface IntentPrefetchStats {
  prefetchedCount: number
  inFlightCount: number
  queuedCount: number
  pendingTimerCount: number
}

export interface IntentPrefetchController {
  scheduleHover: (href: string, prefetchFn: PrefetchInvoker) => () => void
  cancelHover: (href: string) => void
  triggerFocus: (href: string, prefetchFn: PrefetchInvoker) => boolean
  hasPrefetched: (href: string) => boolean
  getStats: () => IntentPrefetchStats
  reset: () => void
}

function getDefaultNavigator(): NavigatorConnectionHost | undefined {
  if (typeof navigator === 'undefined') return undefined
  return navigator as Navigator & NavigatorConnectionHost
}

function normalizePrefetchHref(rawHref: string): string | null {
  if (typeof rawHref !== 'string') return null
  const trimmed = rawHref.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null
  return trimmed
}

/**
 * Returns false when the user opted into Data Saver (`saveData: true`) or is on
 * a severely constrained cellular connection (`slow-2g` / `2g`).
 */
export function shouldAllowIntentPrefetch(
  nav: NavigatorConnectionHost | undefined = getDefaultNavigator()
): boolean {
  const conn = nav?.connection ?? nav?.mozConnection ?? nav?.webkitConnection
  if (!conn) return true
  if (conn.saveData === true) return false
  if (typeof conn.effectiveType === 'string') {
    const normalized = conn.effectiveType.trim().toLowerCase()
    if (normalized === 'slow-2g' || normalized === '2g') {
      return false
    }
  }
  return true
}

/**
 * Bounded intent-driven prefetch coordinator:
 * - Hover dwell timer (`120ms` default), cancelled immediately on mouse leave / unmount
 * - Keyboard focus triggers bounded prefetch immediately
 * - Global deduplication Set so identical `href` values are never prefetched twice
 * - Hard concurrency cap (`maxConcurrent = 2`) with tiny cancellable wait queue
 * - Automatically disabled under `saveData` or `slow-2g` / `2g` connections
 */
export function createIntentPrefetchController(
  options: IntentPrefetchControllerOptions = {}
): IntentPrefetchController {
  const hoverDelayMs = Math.max(
    0,
    options.hoverDelayMs ?? INTENT_PREFETCH_HOVER_DELAY_MS
  )
  const maxConcurrent = Math.max(
    1,
    options.maxConcurrent ?? INTENT_PREFETCH_MAX_CONCURRENT
  )
  const slotReleaseMs = Math.max(
    0,
    options.slotReleaseMs ?? INTENT_PREFETCH_SLOT_RELEASE_MS
  )
  const maxDedupEntries = Math.max(
    16,
    options.maxDedupEntries ?? DEFAULT_MAX_DEDUP_ENTRIES
  )
  const maxQueueSize = Math.max(0, options.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE)
  const getNavigator = options.getNavigator ?? getDefaultNavigator

  const prefetched = new Set<string>()
  const inFlight = new Set<string>()
  const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const releaseTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const queue: Array<{ href: string; prefetchFn: PrefetchInvoker }> = []

  const clearPendingTimer = (href: string): void => {
    const existing = pendingTimers.get(href)
    if (existing !== undefined) {
      clearTimeout(existing)
      pendingTimers.delete(href)
    }
  }

  const removeFromQueue = (href: string): void => {
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      if (queue[i].href === href) {
        queue.splice(i, 1)
      }
    }
  }

  const recordPrefetched = (href: string): void => {
    if (prefetched.size >= maxDedupEntries) {
      const oldest = prefetched.values().next().value
      if (oldest !== undefined) {
        prefetched.delete(oldest)
      }
    }
    prefetched.add(href)
  }

  const drainQueue = (): void => {
    while (inFlight.size < maxConcurrent && queue.length > 0) {
      const next = queue.shift()
      if (!next) break
      if (prefetched.has(next.href) || inFlight.has(next.href)) continue
      if (!shouldAllowIntentPrefetch(getNavigator())) {
        queue.length = 0
        break
      }
      startPrefetch(next.href, next.prefetchFn)
    }
  }

  const startPrefetch = (href: string, prefetchFn: PrefetchInvoker): boolean => {
    if (!shouldAllowIntentPrefetch(getNavigator())) return false
    if (prefetched.has(href) || inFlight.has(href)) return false

    if (inFlight.size >= maxConcurrent) {
      if (maxQueueSize > 0 && !queue.some((item) => item.href === href)) {
        if (queue.length >= maxQueueSize) {
          queue.shift()
        }
        queue.push({ href, prefetchFn })
      }
      return false
    }

    recordPrefetched(href)
    inFlight.add(href)

    const releaseSlot = () => {
      const existingRelease = releaseTimers.get(href)
      if (existingRelease !== undefined) {
        clearTimeout(existingRelease)
        releaseTimers.delete(href)
      }
      if (inFlight.delete(href)) {
        drainQueue()
      }
    }

    let result: void | Promise<unknown>
    try {
      result = prefetchFn(href)
    } catch {
      releaseSlot()
      return false
    }

    if (result && typeof (result as Promise<unknown>).then === 'function') {
      void Promise.resolve(result).then(releaseSlot, releaseSlot)
    } else if (slotReleaseMs === 0) {
      releaseSlot()
    } else {
      const timer = setTimeout(releaseSlot, slotReleaseMs)
      if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
        ;(timer as { unref?: () => void }).unref?.()
      }
      releaseTimers.set(href, timer)
    }

    return true
  }

  const cancelHover = (rawHref: string): void => {
    const href = normalizePrefetchHref(rawHref)
    if (!href) return
    clearPendingTimer(href)
    removeFromQueue(href)
  }

  const scheduleHover = (
    rawHref: string,
    prefetchFn: PrefetchInvoker
  ): (() => void) => {
    const href = normalizePrefetchHref(rawHref)
    if (!href) return () => {}
    if (!shouldAllowIntentPrefetch(getNavigator())) return () => {}
    if (prefetched.has(href) || inFlight.has(href)) return () => {}
    if (pendingTimers.has(href)) {
      return () => cancelHover(href)
    }

    const timer = setTimeout(() => {
      pendingTimers.delete(href)
      startPrefetch(href, prefetchFn)
    }, hoverDelayMs)
    if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
      ;(timer as { unref?: () => void }).unref?.()
    }
    pendingTimers.set(href, timer)

    return () => cancelHover(href)
  }

  const triggerFocus = (rawHref: string, prefetchFn: PrefetchInvoker): boolean => {
    const href = normalizePrefetchHref(rawHref)
    if (!href) return false
    clearPendingTimer(href)
    return startPrefetch(href, prefetchFn)
  }

  const reset = (): void => {
    for (const timer of pendingTimers.values()) {
      clearTimeout(timer)
    }
    for (const timer of releaseTimers.values()) {
      clearTimeout(timer)
    }
    pendingTimers.clear()
    releaseTimers.clear()
    queue.length = 0
    inFlight.clear()
    prefetched.clear()
  }

  return {
    scheduleHover,
    cancelHover,
    triggerFocus,
    hasPrefetched: (rawHref: string) => {
      const href = normalizePrefetchHref(rawHref)
      return href ? prefetched.has(href) : false
    },
    getStats: () => ({
      prefetchedCount: prefetched.size,
      inFlightCount: inFlight.size,
      queuedCount: queue.length,
      pendingTimerCount: pendingTimers.size,
    }),
    reset,
  }
}

let globalController: IntentPrefetchController | null = null

export function getGlobalIntentPrefetchController(): IntentPrefetchController {
  if (!globalController) {
    globalController = createIntentPrefetchController()
  }
  return globalController
}

export function resetGlobalIntentPrefetchControllerForTests(): void {
  globalController?.reset()
  globalController = null
}

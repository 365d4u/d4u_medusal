'use client'

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
} from 'react'
import {
  getMaxConcurrentVideos,
  selectActiveVideoIds,
  type VideoCandidate,
} from '@/lib/waterfall-video-scheduler'

export interface WaterfallCardVideoState {
  shouldMount: boolean
  shouldPlay: boolean
}

type CardStateListener = (state: WaterfallCardVideoState) => void

interface RegisteredCard {
  id: string
  element: HTMLElement
  order: number
  mounted: boolean
  intersectionRatio: number
  distanceToViewportCenter: number
  hovered: boolean
  listener: CardStateListener
  lastNotifiedMount: boolean
  lastNotifiedPlay: boolean
}

interface NetworkInformationLike {
  saveData?: boolean
  addEventListener?: (type: string, listener: () => void) => void
  removeEventListener?: (type: string, listener: () => void) => void
}

interface NavigatorWithConnection extends Navigator {
  connection?: NetworkInformationLike
}

export interface WaterfallVideoCoordinator {
  registerCard: (
    id: string,
    element: HTMLElement,
    order: number,
    listener: CardStateListener
  ) => () => void
  setCardHovered: (id: string, hovered: boolean) => void
  setHeroVideoActive?: (id: string, active: boolean) => void
}

const PROMOTE_DEBOUNCE_MS = 100

const WaterfallVideoContext = createContext<WaterfallVideoCoordinator | null>(null)

export function useWaterfallVideoCoordinator(): WaterfallVideoCoordinator | null {
  return useContext(WaterfallVideoContext)
}

function readViewportWidth(): number {
  if (typeof window === 'undefined') return 1280
  return window.innerWidth || 1280
}

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function readSaveData(): boolean {
  if (typeof navigator === 'undefined') return false
  const conn = (navigator as NavigatorWithConnection).connection
  return Boolean(conn?.saveData)
}

export interface WaterfallVideoProviderProps {
  children: ReactNode
  /** Optional hard upper bound for active videos (used by StorefrontMediaPlaybackProvider: desktop <= 2, mobile <= 1). */
  concurrencyCap?: { mobile: number; desktop: number }
  /** Temporarily pause all background waterfall videos (e.g. while a fullscreen Story player is open). */
  suspended?: boolean
}

function resolveCapForViewport(
  viewportWidth: number,
  concurrencyCap?: { mobile: number; desktop: number }
): number {
  if (concurrencyCap) {
    return !Number.isFinite(viewportWidth) || viewportWidth < 768
      ? Math.max(0, concurrencyCap.mobile)
      : Math.max(0, concurrencyCap.desktop)
  }
  return getMaxConcurrentVideos(viewportWidth)
}

export function WaterfallVideoProvider({
  children,
  concurrencyCap,
  suspended = false,
}: WaterfallVideoProviderProps) {
  const coordinatorRef = useRef<WaterfallVideoCoordinator | null>(null)
  const capRef = useRef(concurrencyCap)
  capRef.current = concurrencyCap

  const stateRef = useRef({
    recordsById: new Map<string, RegisteredCard>(),
    elementToId: new Map<Element, string>(),
    activeIds: new Set<string>(),
    activeHeroVideoIds: new Set<string>(),
    mountObserver: null as IntersectionObserver | null,
    playObserver: null as IntersectionObserver | null,
    promoteTimer: null as ReturnType<typeof setTimeout> | null,
    maxConcurrent: concurrencyCap ? concurrencyCap.desktop : 4,
    pageHidden: false,
    reducedMotion: false,
    saveData: false,
    suspended: Boolean(suspended),
  })

  const notifyCardIfChanged = (record: RegisteredCard) => {
    const shouldMount = !stateRef.current.suspended && record.mounted
    const shouldPlay =
      shouldMount && stateRef.current.activeIds.has(record.id)
    if (
      record.lastNotifiedMount !== shouldMount ||
      record.lastNotifiedPlay !== shouldPlay
    ) {
      record.lastNotifiedMount = shouldMount
      record.lastNotifiedPlay = shouldPlay
      record.listener({ shouldMount, shouldPlay })
    }
  }

  const refreshMountedGeometry = () => {
    if (typeof window === 'undefined') return
    const vh = window.innerHeight || 900
    const vw = window.innerWidth || 1280
    const viewportCenter = vh / 2
    for (const record of stateRef.current.recordsById.values()) {
      if (!record.mounted) continue
      const rect = record.element.getBoundingClientRect()
      const visibleHeight = Math.max(
        0,
        Math.min(rect.bottom, vh) - Math.max(rect.top, 0)
      )
      const visibleWidth = Math.max(
        0,
        Math.min(rect.right, vw) - Math.max(rect.left, 0)
      )
      record.intersectionRatio =
        rect.height > 0 && rect.width > 0
          ? Math.min(1, Math.max(0, (visibleWidth * visibleHeight) / (rect.width * rect.height)))
          : 0
      const cardCenter = rect.top + rect.height / 2
      record.distanceToViewportCenter = Math.abs(cardCenter - viewportCenter)
    }
  }

  const computeDesiredActiveSet = (): Set<string> => {
    const st = stateRef.current
    if (st.suspended) {
      return new Set()
    }
    const candidates: VideoCandidate[] = []
    for (const record of st.recordsById.values()) {
      if (!record.mounted) continue
      candidates.push({
        id: record.id,
        order: record.order,
        mounted: record.mounted,
        intersectionRatio: record.intersectionRatio,
        distanceToViewportCenter: record.distanceToViewportCenter,
        hovered: record.hovered,
      })
    }
    const effectiveMaxConcurrent = Math.max(
      0,
      st.maxConcurrent - st.activeHeroVideoIds.size
    )
    return new Set(
      selectActiveVideoIds(candidates, {
        maxConcurrent: effectiveMaxConcurrent,
        pageHidden: st.pageHidden,
        reducedMotion: st.reducedMotion,
        saveData: st.saveData,
      })
    )
  }

  const applyActiveSet = (nextActive: Set<string>, allowPromoteNow: boolean) => {
    const st = stateRef.current
    const affected = new Set<string>()

    // Immediate pause (0ms) for any card leaving the active set
    for (const activeId of Array.from(st.activeIds)) {
      if (!nextActive.has(activeId)) {
        st.activeIds.delete(activeId)
        affected.add(activeId)
      }
    }

    if (allowPromoteNow) {
      for (const id of nextActive) {
        if (!st.activeIds.has(id)) {
          st.activeIds.add(id)
          affected.add(id)
        }
      }
    }

    for (const id of affected) {
      const record = st.recordsById.get(id)
      if (record) notifyCardIfChanged(record)
    }
  }

  const clearPromoteTimer = () => {
    const st = stateRef.current
    if (st.promoteTimer !== null) {
      clearTimeout(st.promoteTimer)
      st.promoteTimer = null
    }
  }

  const scheduleRecompute = (options: { immediatePromote?: boolean } = {}) => {
    const st = stateRef.current
    const desired = computeDesiredActiveSet()

    if (options.immediatePromote || st.pageHidden || st.saveData) {
      clearPromoteTimer()
      applyActiveSet(desired, true)
      return
    }

    // Pause cards leaving the active set immediately (0ms)
    applyActiveSet(desired, false)

    // Coalesce new promotions across rapid scroll flings
    clearPromoteTimer()
    st.promoteTimer = setTimeout(() => {
      st.promoteTimer = null
      refreshMountedGeometry()
      const settled = computeDesiredActiveSet()
      applyActiveSet(settled, true)
    }, PROMOTE_DEBOUNCE_MS)
  }

  if (!coordinatorRef.current) {
    coordinatorRef.current = {
      registerCard(id, element, order, listener) {
        const st = stateRef.current

        // Defensive cleanup if a recycled DOM element still has a stale binding
        const prevIdOnElement = st.elementToId.get(element)
        if (prevIdOnElement && prevIdOnElement !== id) {
          const prevRecord = st.recordsById.get(prevIdOnElement)
          if (prevRecord && prevRecord.element === element) {
            st.recordsById.delete(prevIdOnElement)
            st.activeIds.delete(prevIdOnElement)
          }
          st.mountObserver?.unobserve(element)
          st.playObserver?.unobserve(element)
        }

        // Defensive cleanup if the same product ID moved to another element
        const prevRecordForId = st.recordsById.get(id)
        if (prevRecordForId && prevRecordForId.element !== element) {
          st.mountObserver?.unobserve(prevRecordForId.element)
          st.playObserver?.unobserve(prevRecordForId.element)
          if (st.elementToId.get(prevRecordForId.element) === id) {
            st.elementToId.delete(prevRecordForId.element)
          }
          st.activeIds.delete(id)
        }

        const record: RegisteredCard = {
          id,
          element,
          order,
          mounted: false,
          intersectionRatio: 0,
          distanceToViewportCenter: Number.POSITIVE_INFINITY,
          hovered: false,
          listener,
          lastNotifiedMount: false,
          lastNotifiedPlay: false,
        }
        st.recordsById.set(id, record)
        st.elementToId.set(element, id)
        st.mountObserver?.observe(element)
        st.playObserver?.observe(element)

        return () => {
          st.mountObserver?.unobserve(element)
          st.playObserver?.unobserve(element)
          if (st.elementToId.get(element) === id) {
            st.elementToId.delete(element)
          }
          const existing = st.recordsById.get(id)
          if (existing && existing.element === element) {
            st.recordsById.delete(id)
            if (st.activeIds.delete(id)) {
              scheduleRecompute()
            }
          }
        }
      },

      setCardHovered(id, hovered) {
        const st = stateRef.current
        const record = st.recordsById.get(id)
        if (!record || record.hovered === hovered) return
        record.hovered = hovered
        scheduleRecompute({ immediatePromote: hovered })
      },

      setHeroVideoActive(id, active) {
        const st = stateRef.current
        const had = st.activeHeroVideoIds.has(id)
        if (active && !had) {
          st.activeHeroVideoIds.add(id)
          scheduleRecompute({ immediatePromote: true })
        } else if (!active && had) {
          st.activeHeroVideoIds.delete(id)
          scheduleRecompute()
        }
      },
    }
  }

  useEffect(() => {
    const st = stateRef.current
    st.maxConcurrent = resolveCapForViewport(readViewportWidth(), capRef.current)
    st.pageHidden = typeof document !== 'undefined' ? document.hidden : false
    st.reducedMotion = readReducedMotion()
    st.saveData = readSaveData()

    if (typeof IntersectionObserver !== 'undefined') {
      // Zone A: Mount / Unmount observer (+-240px vertical buffer)
      st.mountObserver = new IntersectionObserver(
        (entries) => {
          let changed = false
          for (const entry of entries) {
            const id = st.elementToId.get(entry.target)
            if (!id) continue
            const record = st.recordsById.get(id)
            if (!record) continue
            const nextMounted = entry.isIntersecting
            if (record.mounted !== nextMounted) {
              record.mounted = nextMounted
              if (!nextMounted) {
                record.intersectionRatio = 0
                record.distanceToViewportCenter = Number.POSITIVE_INFINITY
                st.activeIds.delete(id)
              }
              notifyCardIfChanged(record)
              changed = true
            }
          }
          if (changed) {
            scheduleRecompute()
          }
        },
        { rootMargin: '240px 0px', threshold: 0 }
      )

      // Zone B: Visibility / Viewport-center play priority observer
      st.playObserver = new IntersectionObserver(
        (entries) => {
          const fallbackVh = typeof window !== 'undefined' ? window.innerHeight || 900 : 900
          let changed = false
          for (const entry of entries) {
            const id = st.elementToId.get(entry.target)
            if (!id) continue
            const record = st.recordsById.get(id)
            if (!record) continue
            const vh = entry.rootBounds?.height || fallbackVh
            const rect = entry.boundingClientRect
            const cardCenter = rect.top + rect.height / 2
            record.intersectionRatio = entry.isIntersecting ? entry.intersectionRatio : 0
            record.distanceToViewportCenter = entry.isIntersecting
              ? Math.abs(cardCenter - vh / 2)
              : Number.POSITIVE_INFINITY
            changed = true
          }
          if (changed) {
            scheduleRecompute()
          }
        },
        { rootMargin: '0px', threshold: [0, 0.25, 0.5, 0.75, 1] }
      )

      // Observe any cards that registered before observers were constructed
      for (const record of st.recordsById.values()) {
        st.mountObserver.observe(record.element)
        st.playObserver.observe(record.element)
      }
    }

    const handleVisibilityChange = () => {
      st.pageHidden = document.hidden
      if (st.pageHidden) {
        clearPromoteTimer()
        applyActiveSet(new Set(), true)
      } else {
        refreshMountedGeometry()
        scheduleRecompute()
      }
    }

    // Single shared passive scroll listener only resets the 100ms settle timer
    const handleScroll = () => {
      if (st.pageHidden || st.saveData) return
      clearPromoteTimer()
      st.promoteTimer = setTimeout(() => {
        st.promoteTimer = null
        refreshMountedGeometry()
        const settled = computeDesiredActiveSet()
        applyActiveSet(settled, true)
      }, PROMOTE_DEBOUNCE_MS)
    }

    const handleBreakpointChange = () => {
      const nextCap = resolveCapForViewport(readViewportWidth(), capRef.current)
      if (st.maxConcurrent !== nextCap) {
        st.maxConcurrent = nextCap
        scheduleRecompute()
      }
    }

    const desktopMq =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(min-width: 1024px)')
        : null
    const tabletMq =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(min-width: 768px)')
        : null
    const motionMq =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null

    const handleMotionChange = () => {
      st.reducedMotion = motionMq ? motionMq.matches : false
      scheduleRecompute()
    }

    const conn = (navigator as NavigatorWithConnection).connection
    const handleConnectionChange = () => {
      st.saveData = Boolean(conn?.saveData)
      scheduleRecompute()
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('scroll', handleScroll, { passive: true })
    desktopMq?.addEventListener?.('change', handleBreakpointChange)
    tabletMq?.addEventListener?.('change', handleBreakpointChange)
    motionMq?.addEventListener?.('change', handleMotionChange)
    conn?.addEventListener?.('change', handleConnectionChange)

    return () => {
      clearPromoteTimer()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('scroll', handleScroll)
      desktopMq?.removeEventListener?.('change', handleBreakpointChange)
      tabletMq?.removeEventListener?.('change', handleBreakpointChange)
      motionMq?.removeEventListener?.('change', handleMotionChange)
      conn?.removeEventListener?.('change', handleConnectionChange)
      st.mountObserver?.disconnect()
      st.playObserver?.disconnect()
      st.mountObserver = null
      st.playObserver = null
      st.activeIds.clear()
    }
  }, [])

  // Suspend or resume all background waterfall videos cleanly when a fullscreen overlay (e.g. Story player) toggles.
  // Unmounting background <video> tags (`shouldMount = false`) immediately calls `removeAttribute('src'); load()`,
  // releasing Chromium's per-origin media stream pool on img.3654u.top for the active Story video.
  useEffect(() => {
    const st = stateRef.current
    st.suspended = Boolean(suspended)
    if (st.suspended) {
      clearPromoteTimer()
      st.activeIds.clear()
      for (const record of st.recordsById.values()) {
        notifyCardIfChanged(record)
      }
    } else if (!st.pageHidden && !st.saveData) {
      refreshMountedGeometry()
      for (const record of st.recordsById.values()) {
        notifyCardIfChanged(record)
      }
      scheduleRecompute({ immediatePromote: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suspended])

  return (
    <WaterfallVideoContext.Provider value={coordinatorRef.current}>
      {children}
    </WaterfallVideoContext.Provider>
  )
}

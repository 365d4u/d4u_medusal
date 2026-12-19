'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import * as Dialog from '@radix-ui/react-dialog'
import { ChevronLeft, ChevronRight, Loader2, Play, Search, X } from 'lucide-react'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import {
  DEFAULT_TIMELINE_PAGE_SIZE,
  TIMELINE_API_PATH,
  filterDailyShipments,
  findShipmentByHash,
  formatShipmentRelativeTime,
  formatShipmentShortDate,
  groupShipmentsByDate,
  type DailyShipmentFilter,
  type DailyShipmentItem,
  type TimelineApiPayload,
} from '@/lib/daily-shipments-shared'

export interface TimelinePageClientProps {
  initialItems: DailyShipmentItem[]
  initialNowMs: number
  initialPage?: number
  initialLimit?: number
  initialTotal?: number
  initialTotalAll?: number
  initialTotalVideoCount?: number
  initialHasMore?: boolean
  initialFilter?: DailyShipmentFilter
  initialQuery?: string
}

interface LightboxState {
  item: DailyShipmentItem
  mediaIndex: number
  trigger: HTMLButtonElement
}

interface BrowseSnapshot {
  items: DailyShipmentItem[]
  page: number
  startPage: number
  total: number
  hasMore: boolean
}

const SEARCH_DEBOUNCE_MS = 220

function buildTimelineApiUrl(params: {
  page?: number
  limit?: number
  filter?: DailyShipmentFilter
  q?: string
  anchor?: string
}): string {
  const search = new URLSearchParams()
  if (params.page && params.page > 1) search.set('page', String(params.page))
  else if (params.page === 1) search.set('page', '1')
  if (params.limit) search.set('limit', String(params.limit))
  if (params.filter && params.filter !== 'all') search.set('filter', params.filter)
  if (params.q && params.q.trim()) search.set('q', params.q.trim())
  if (params.anchor && params.anchor.trim()) search.set('anchor', params.anchor.trim())
  const qs = search.toString()
  return qs ? `${TIMELINE_API_PATH}?${qs}` : TIMELINE_API_PATH
}

function mergeUniqueShipments(
  existing: readonly DailyShipmentItem[],
  incoming: readonly DailyShipmentItem[]
): DailyShipmentItem[] {
  const seen = new Set(existing.map((item) => item.anchorId))
  const merged = [...existing]
  for (const item of incoming) {
    if (!seen.has(item.anchorId)) {
      seen.add(item.anchorId)
      merged.push(item)
    }
  }
  return merged
}

interface TimelineOrderCardProps {
  item: DailyShipmentItem
  isLatest: boolean
  isHighlighted: boolean
  isPinnedAnchor?: boolean
  nowMs: number
  timeZone: string | undefined
  onOpenLightbox: (
    item: DailyShipmentItem,
    mediaIndex: number,
    trigger: HTMLButtonElement
  ) => void
}

function TimelineOrderCard({
  item,
  isLatest,
  isHighlighted,
  isPinnedAnchor = false,
  nowMs,
  timeZone,
  onOpenLightbox,
}: TimelineOrderCardProps) {
  const relativeLabel = formatShipmentRelativeTime(item.timestampMs, {
    nowMs,
    timeZone,
  })
  const shortDate = formatShipmentShortDate(item.timestampMs, {
    nowMs,
    timeZone,
  })
  const timeSummary =
    relativeLabel && shortDate && relativeLabel !== shortDate
      ? `${relativeLabel} · ${shortDate}`
      : relativeLabel || shortDate

  return (
    <article
      id={item.anchorId}
      data-testid="timeline-entry"
      data-order-id={item.id}
      data-anchor-id={item.anchorId}
      data-shipment-anchor={item.anchorId}
      data-has-video={item.hasVideo ? 'true' : 'false'}
      data-highlighted={isHighlighted ? 'true' : 'false'}
      data-pinned-anchor={isPinnedAnchor ? 'true' : 'false'}
      className="relative mb-4 sm:mb-[18px] last:mb-0 scroll-mt-[calc(var(--d4u-header-height,158px)+20px)]"
    >
      {/* Solid Obsidian Timeline Node */}
      <span
        aria-hidden="true"
        className={`absolute left-[-20px] sm:left-[-28px] top-[17px] sm:top-[20px] block h-[9px] w-[9px] sm:h-[11px] sm:w-[11px] rounded-full border-2 border-white bg-[#111111] ${
          isLatest || isPinnedAnchor
            ? 'shadow-[0_0_0_4px_#E5E2DC,0_0_0_5px_#111111]'
            : 'shadow-[0_0_0_1px_#111111]'
        }`}
      />

      {/* Solid Rounded Order Card */}
      <div
        className={`rounded-[12px] border p-3 sm:px-[18px] sm:py-[16px] transition-[border-color,box-shadow,background-color] duration-200 ${
          isHighlighted
            ? 'border-[#111111] bg-[#FDFCFA] ring-2 ring-[#111111] ring-offset-2'
            : 'border-[#E5E2DC] bg-white hover:border-[#111111]'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 pb-2.5 border-b border-[#F2EFE9]">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
            <h2 className="m-0 min-w-0 [overflow-wrap:anywhere] text-[13.5px] sm:text-[14.5px] font-bold text-[#0B0B0B] tabular-nums">
              Order #{item.id}
            </h2>
            {item.customerMasked ? (
              <span
                data-testid="timeline-masked-email"
                className="text-[12px] font-medium text-[#666666] truncate max-w-[220px]"
              >
                {item.customerMasked}
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {timeSummary ? (
              <span
                data-testid="timeline-order-time"
                className="text-[11.5px] text-[#737373] tabular-nums"
              >
                {timeSummary}
              </span>
            ) : null}

            {item.status === 'completed' ? (
              <span className="inline-flex items-center rounded-full bg-[#DCFCE7] px-2.5 py-0.5 text-[11px] font-semibold text-[#166534]">
                ✓ Completed
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full border border-[#DEDAD2] bg-[#F3F2EE] px-2.5 py-0.5 text-[11px] font-semibold text-[#404040]">
                Processing
              </span>
            )}
          </div>
        </div>

        {/* Media Square Grid */}
        {item.media.length > 0 ? (
          <div
            data-testid="timeline-media-grid"
            className="mt-3 grid grid-cols-3 sm:grid-cols-[repeat(auto-fill,minmax(126px,1fr))] gap-[7px] sm:gap-[10px]"
          >
            {item.media.map((mediaItem, idx) => (
              <button
                key={`${item.anchorId}-${idx}-${mediaItem.url}`}
                type="button"
                data-testid="timeline-media-thumb"
                data-media-type={mediaItem.type}
                aria-label={`Inspect ${
                  mediaItem.type === 'video' ? 'video' : 'photo'
                } ${idx + 1} of ${item.media.length} for Order #${item.id}`}
                onClick={(event) => onOpenLightbox(item, idx, event.currentTarget)}
                className={`group relative aspect-square w-full overflow-hidden rounded-[10px] border border-[#E5E2DC] transition-[transform,border-color] duration-150 hover:-translate-y-0.5 hover:border-[#111111] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] cursor-pointer p-0 ${
                  mediaItem.type === 'video' ? 'bg-[#111111]' : 'bg-[#F7F6F3]'
                }`}
              >
                {mediaItem.type === 'video' ? (
                  <>
                    <video
                      src={mediaItem.url}
                      preload="metadata"
                      muted
                      playsInline
                      tabIndex={-1}
                      aria-hidden="true"
                      className="pointer-events-none h-full w-full object-cover opacity-85"
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 flex items-center justify-center"
                    >
                      <span className="inline-flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-full border border-white/25 bg-[#0B0B0D]/85 text-white transition-transform duration-150 group-hover:scale-105">
                        <Play
                          className="h-3.5 w-3.5 sm:h-4 sm:w-4 fill-white translate-x-[1px]"
                          strokeWidth={1.75}
                        />
                      </span>
                    </span>
                    <span className="pointer-events-none absolute bottom-[6px] left-[6px] inline-flex items-center gap-1 rounded-full border border-[#3F3F46] bg-[#0B0B0D] px-2 py-0.5 text-[10px] font-semibold leading-none text-white">
                      ▶ Video
                    </span>
                  </>
                ) : (
                  <SafeMediaImage
                    src={mediaItem.url}
                    alt={`Order #${item.id} completed piece photo ${idx + 1}`}
                    loading="lazy"
                    className="h-full w-full object-cover block"
                  />
                )}
              </button>
            ))}
          </div>
        ) : (
          <p className="m-0 mt-2.5 text-[12px] text-[#737373]">
            Final quality inspection in progress — studio photos will appear
            shortly.
          </p>
        )}
      </div>
    </article>
  )
}

export function TimelinePageClient({
  initialItems,
  initialNowMs,
  initialPage = 1,
  initialLimit = DEFAULT_TIMELINE_PAGE_SIZE,
  initialTotal = initialItems.length,
  initialTotalAll = initialTotal,
  initialTotalVideoCount,
  initialHasMore = false,
  initialFilter = 'all',
  initialQuery = '',
}: TimelinePageClientProps) {
  const [items, setItems] = useState<DailyShipmentItem[]>(initialItems)
  const [page, setPage] = useState<number>(initialPage)
  const [startPage, setStartPage] = useState<number>(initialPage)
  const [total, setTotal] = useState<number>(initialTotal)
  const [totalAll, setTotalAll] = useState<number>(initialTotalAll)
  const [videoOrderCount, setVideoOrderCount] = useState<number>(
    initialTotalVideoCount ?? initialItems.filter((item) => item.hasVideo).length
  )
  const [hasMore, setHasMore] = useState<boolean>(initialHasMore)

  const [filter, setFilter] = useState<DailyShipmentFilter>(initialFilter)
  const [query, setQuery] = useState<string>(initialQuery)
  const [activeQuery, setActiveQuery] = useState<string>(initialQuery.trim())
  const [isQueryLoading, setIsQueryLoading] = useState(false)
  const [queryError, setQueryError] = useState<string | null>(null)
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)

  const [nowMs, setNowMs] = useState<number>(initialNowMs)
  const [useLocalTimeZone, setUseLocalTimeZone] = useState(false)
  const [highlightedAnchorId, setHighlightedAnchorId] = useState<string | null>(
    null
  )
  const [pinnedAnchorItem, setPinnedAnchorItem] =
    useState<DailyShipmentItem | null>(null)
  const [lightbox, setLightbox] = useState<LightboxState | null>(null)
  const [pendingScrollAnchor, setPendingScrollAnchor] = useState<string | null>(
    null
  )

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const itemsRef = useRef<DailyShipmentItem[]>(items)
  itemsRef.current = items

  const querySeqRef = useRef(0)
  const queryAbortRef = useRef<AbortController | null>(null)
  const loadMoreAbortRef = useRef<AbortController | null>(null)
  const anchorSeqRef = useRef(0)
  const anchorAbortRef = useRef<AbortController | null>(null)
  const searchDebounceRef = useRef<number | null>(null)

  const browseSnapshotRef = useRef<BrowseSnapshot | null>(
    initialFilter === 'all' && !initialQuery.trim()
      ? {
          items: initialItems,
          page: initialPage,
          startPage: initialPage,
          total: initialTotal,
          hasMore: initialHasMore,
        }
      : null
  )

  // Clean up any in-flight requests and debounce timers on unmount
  useEffect(() => {
    return () => {
      if (searchDebounceRef.current !== null) {
        window.clearTimeout(searchDebounceRef.current)
      }
      queryAbortRef.current?.abort()
      loadMoreAbortRef.current?.abort()
      anchorAbortRef.current?.abort()
    }
  }, [])

  // Switch to user's local timezone after hydration so SSR and client initial HTML match 100%
  useEffect(() => {
    const syncTime = () => {
      if (!document.hidden) setNowMs(Date.now())
    }
    syncTime()
    setUseLocalTimeZone(true)
    const timer = window.setInterval(syncTime, 60_000)
    document.addEventListener('visibilitychange', syncTime)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', syncTime)
    }
  }, [])

  const timeZone = useLocalTimeZone ? undefined : 'UTC'

  const fetchTimelineQuery = useCallback(
    async (
      nextFilter: DailyShipmentFilter,
      nextQueryRaw: string,
      options: { allowSnapshotRestore?: boolean } = {}
    ) => {
      const normalizedQuery = nextQueryRaw.trim()
      const seq = ++querySeqRef.current
      queryAbortRef.current?.abort()
      loadMoreAbortRef.current?.abort()
      setIsLoadingMore(false)
      setLoadMoreError(null)

      if (
        options.allowSnapshotRestore !== false &&
        nextFilter === 'all' &&
        !normalizedQuery &&
        browseSnapshotRef.current
      ) {
        const snap = browseSnapshotRef.current
        setItems(snap.items)
        setPage(snap.page)
        setStartPage(snap.startPage)
        setTotal(snap.total)
        setHasMore(snap.hasMore)
        setActiveQuery('')
        setIsQueryLoading(false)
        setQueryError(null)
        return
      }

      const controller = new AbortController()
      queryAbortRef.current = controller
      setIsQueryLoading(true)
      setQueryError(null)

      try {
        const url = buildTimelineApiUrl({
          page: 1,
          limit: initialLimit,
          filter: nextFilter,
          q: normalizedQuery,
        })
        const response = await fetch(url, {
          method: 'GET',
          credentials: 'omit',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        })
        if (!response.ok) {
          throw new Error(`Timeline API returned ${response.status}`)
        }
        const data = (await response.json()) as TimelineApiPayload
        if (seq !== querySeqRef.current) return

        const nextItems = Array.isArray(data.items) ? data.items : []
        setItems(nextItems)
        setPage(typeof data.page === 'number' ? data.page : 1)
        setStartPage(1)
        setTotal(typeof data.total === 'number' ? data.total : nextItems.length)
        if (typeof data.totalAll === 'number') setTotalAll(data.totalAll)
        if (typeof data.totalVideoCount === 'number') {
          setVideoOrderCount(data.totalVideoCount)
        }
        setHasMore(Boolean(data.hasMore))
        setActiveQuery(normalizedQuery)
        setIsQueryLoading(false)
        setQueryError(null)

        if (nextFilter === 'all' && !normalizedQuery) {
          browseSnapshotRef.current = {
            items: nextItems,
            page: typeof data.page === 'number' ? data.page : 1,
            startPage: 1,
            total: typeof data.total === 'number' ? data.total : nextItems.length,
            hasMore: Boolean(data.hasMore),
          }
        }
      } catch (error) {
        if (controller.signal.aborted || seq !== querySeqRef.current) return
        setIsQueryLoading(false)
        setQueryError(
          error instanceof Error
            ? 'Unable to load matching shipments. Please try again.'
            : 'Unable to load matching shipments.'
        )
      }
    },
    [initialLimit]
  )

  const handleQueryChange = (nextValue: string) => {
    setQuery(nextValue)
    if (searchDebounceRef.current !== null) {
      window.clearTimeout(searchDebounceRef.current)
      searchDebounceRef.current = null
    }

    if (!nextValue.trim() && filter === 'all' && browseSnapshotRef.current) {
      void fetchTimelineQuery('all', '', { allowSnapshotRestore: true })
      return
    }

    searchDebounceRef.current = window.setTimeout(() => {
      searchDebounceRef.current = null
      void fetchTimelineQuery(filter, nextValue)
    }, SEARCH_DEBOUNCE_MS)
  }

  const handleFilterChange = (nextFilter: DailyShipmentFilter) => {
    if (nextFilter === filter && !queryError) return
    setFilter(nextFilter)
    if (searchDebounceRef.current !== null) {
      window.clearTimeout(searchDebounceRef.current)
      searchDebounceRef.current = null
    }
    void fetchTimelineQuery(nextFilter, query)
  }

  const handleResetFilters = () => {
    setFilter('all')
    setQuery('')
    if (searchDebounceRef.current !== null) {
      window.clearTimeout(searchDebounceRef.current)
      searchDebounceRef.current = null
    }
    void fetchTimelineQuery('all', '', { allowSnapshotRestore: true })
  }

  const handleLoadMore = async () => {
    if (isLoadingMore || isQueryLoading || !hasMore) return

    const nextPage = page + 1
    const seqAtStart = querySeqRef.current
    const filterAtStart = filter
    const queryAtStart = activeQuery

    loadMoreAbortRef.current?.abort()
    const controller = new AbortController()
    loadMoreAbortRef.current = controller

    setIsLoadingMore(true)
    setLoadMoreError(null)

    try {
      const url = buildTimelineApiUrl({
        page: nextPage,
        limit: initialLimit,
        filter: filterAtStart,
        q: queryAtStart,
      })
      const response = await fetch(url, {
        method: 'GET',
        credentials: 'omit',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      })
      if (!response.ok) {
        throw new Error(`Timeline API returned ${response.status}`)
      }
      const data = (await response.json()) as TimelineApiPayload
      if (seqAtStart !== querySeqRef.current) return

      const incoming = Array.isArray(data.items) ? data.items : []
      const merged = mergeUniqueShipments(itemsRef.current, incoming)
      const resolvedPage = typeof data.page === 'number' ? data.page : nextPage
      const resolvedTotal =
        typeof data.total === 'number' ? data.total : merged.length
      const resolvedHasMore = Boolean(data.hasMore)

      setItems(merged)
      setPage(resolvedPage)
      setTotal(resolvedTotal)
      if (typeof data.totalAll === 'number') setTotalAll(data.totalAll)
      if (typeof data.totalVideoCount === 'number') {
        setVideoOrderCount(data.totalVideoCount)
      }
      setHasMore(resolvedHasMore)
      setIsLoadingMore(false)
      setLoadMoreError(null)

      if (filterAtStart === 'all' && !queryAtStart) {
        browseSnapshotRef.current = {
          items: merged,
          page: resolvedPage,
          startPage,
          total: resolvedTotal,
          hasMore: resolvedHasMore,
        }
      }
    } catch {
      if (controller.signal.aborted || seqAtStart !== querySeqRef.current) return
      setIsLoadingMore(false)
      setLoadMoreError('Could not load additional shipments. Please try again.')
    }
  }

  const visiblePinnedAnchor = useMemo(() => {
    if (!pinnedAnchorItem) return null
    if (items.some((item) => item.anchorId === pinnedAnchorItem.anchorId)) {
      return null
    }
    return pinnedAnchorItem
  }, [pinnedAnchorItem, items])

  const groups = useMemo(
    () => groupShipmentsByDate(items, { nowMs, timeZone }),
    [items, nowMs, timeZone]
  )

  const focusHashTarget = useCallback(
    (rawHash: string) => {
      const cleaned = rawHash.trim().replace(/^#+/, '')
      if (!cleaned) return

      // 1. Fast path: already present in loaded items (zero extra network requests)
      const localMatch = findShipmentByHash(itemsRef.current, cleaned)
      if (localMatch) {
        anchorAbortRef.current?.abort()
        setPinnedAnchorItem(null)
        setHighlightedAnchorId(localMatch.anchorId)
        setPendingScrollAnchor(localMatch.anchorId)
        return
      }

      // 2. Also check currently pinned anchor item
      if (pinnedAnchorItem) {
        const pinnedMatch = findShipmentByHash([pinnedAnchorItem], cleaned)
        if (pinnedMatch) {
          setHighlightedAnchorId(pinnedMatch.anchorId)
          setPendingScrollAnchor(pinnedMatch.anchorId)
          return
        }
      }

      // 3. Deep anchor outside the currently loaded page -> resolve via server API
      const seq = ++anchorSeqRef.current
      anchorAbortRef.current?.abort()
      const controller = new AbortController()
      anchorAbortRef.current = controller

      void (async () => {
        try {
          const url = buildTimelineApiUrl({ anchor: cleaned, limit: 1 })
          const response = await fetch(url, {
            method: 'GET',
            credentials: 'omit',
            headers: { Accept: 'application/json' },
            signal: controller.signal,
          })
          if (!response.ok) return
          const data = (await response.json()) as TimelineApiPayload
          if (seq !== anchorSeqRef.current || !data.anchorItem) return

          const matched = data.anchorItem
          setPinnedAnchorItem(matched)
          setHighlightedAnchorId(matched.anchorId)
          setPendingScrollAnchor(matched.anchorId)

          // If active search/filter would hide a locally loaded match, keep pinned card visible
          if (
            filter === 'video' &&
            !matched.hasVideo &&
            itemsRef.current.some((i) => i.anchorId === matched.anchorId)
          ) {
            setFilter('all')
          }
          if (
            activeQuery &&
            filterDailyShipments([matched], {
              filter: 'all',
              query: activeQuery,
            }).length === 0 &&
            itemsRef.current.some((i) => i.anchorId === matched.anchorId)
          ) {
            setQuery('')
            void fetchTimelineQuery('all', '', { allowSnapshotRestore: true })
          }
        } catch {
          // Ignore aborted or transient deep-anchor lookup errors
        }
      })()
    },
    [activeQuery, fetchTimelineQuery, filter, pinnedAnchorItem]
  )

  // Handle initial URL hash & hashchange navigation
  useEffect(() => {
    const handleHashChange = () => focusHashTarget(window.location.hash)
    handleHashChange()
    window.addEventListener('hashchange', handleHashChange)
    return () => window.removeEventListener('hashchange', handleHashChange)
  }, [focusHashTarget])

  // Complete deferred scroll once target card is rendered in DOM
  useEffect(() => {
    if (!pendingScrollAnchor) return
    const raf = requestAnimationFrame(() => {
      const selector = `[data-shipment-anchor="${CSS.escape(pendingScrollAnchor)}"]`
      const targetEl = document.querySelector(selector)
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' })
        setPendingScrollAnchor(null)
      }
    })
    return () => cancelAnimationFrame(raf)
  }, [groups, visiblePinnedAnchor, pendingScrollAnchor])

  const stopActiveVideo = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    try {
      video.pause()
      video.currentTime = 0
      video.removeAttribute('src')
      video.load()
    } catch {
      // Ignore media teardown errors in headless browsers
    }
  }, [])

  const closeLightbox = useCallback(() => {
    stopActiveVideo()
    setLightbox(null)
  }, [stopActiveVideo])

  const openLightbox = useCallback(
    (item: DailyShipmentItem, mediaIndex: number, trigger: HTMLButtonElement) => {
      if (item.media.length === 0) return
      const clampedIndex = Math.max(
        0,
        Math.min(mediaIndex, item.media.length - 1)
      )
      setLightbox({ item, mediaIndex: clampedIndex, trigger })
    },
    []
  )

  const stepLightbox = (delta: -1 | 1) => {
    if (!lightbox || lightbox.item.media.length <= 1) return
    const len = lightbox.item.media.length
    const mediaIndex = (lightbox.mediaIndex + delta + len) % len
    if (mediaIndex === lightbox.mediaIndex) return
    stopActiveVideo()
    setLightbox({ ...lightbox, mediaIndex })
  }

  const firstItemAnchor = items[0]?.anchorId ?? null
  const activeMedia =
    lightbox ? lightbox.item.media[lightbox.mediaIndex] ?? null : null
  const hasMultipleSlides = Boolean(lightbox && lightbox.item.media.length > 1)
  const isFiltered = filter === 'video' || activeQuery.length > 0

  const rangeStart = (startPage - 1) * initialLimit + 1
  const rangeEnd = Math.min(total, rangeStart + items.length - 1)
  const paginationSummary =
    startPage > 1
      ? `Showing ${rangeStart}–${rangeEnd} of ${total} ${
          isFiltered ? 'matching' : 'completed'
        } orders`
      : `Showing ${items.length} of ${total} ${
          isFiltered ? 'matching' : 'completed'
        } orders`

  return (
    <main id="main-content" className="w-full flex-1 bg-white text-[#111111]">
      <div className="mx-auto max-w-[860px] px-4 sm:px-6 pt-6 pb-20 sm:pt-9">
        {/* Page Header + Lightweight Toolbar */}
        <header className="flex flex-col gap-4 pb-5 mb-6 border-b border-[#ECE9E2] md:flex-row md:items-end md:justify-between">
          <div className="min-w-0">
            <p className="m-0 text-[10.5px] font-bold uppercase tracking-[0.14em] text-[#737373]">
              STUDIO DISPATCH · REAL DAILY FOOTAGE
            </p>
            <h1 className="m-0 mt-1 text-[24px] sm:text-[28px] font-bold tracking-[-0.02em] leading-[1.15] text-[#0B0B0B]">
              Daily Completed Customs
            </h1>
            <p className="m-0 mt-1.5 text-[13px] sm:text-[13.5px] leading-[1.55] text-[#595959] max-w-[500px]">
              Every bespoke piece photographed and inspected before insured
              dispatch. Tap any photo or video to enlarge.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="timeline-filter-all"
              aria-pressed={filter === 'all'}
              onClick={() => handleFilterChange('all')}
              className={`rounded-full border px-3 py-1.5 text-[12px] font-semibold transition-colors cursor-pointer ${
                filter === 'all'
                  ? 'border-[#111111] bg-[#111111] text-white'
                  : 'border-[#E5E2DC] bg-white text-[#333333] hover:border-[#111111]'
              }`}
            >
              All
            </button>
            <button
              type="button"
              data-testid="timeline-filter-video"
              aria-pressed={filter === 'video'}
              onClick={() => handleFilterChange('video')}
              className={`rounded-full border px-3 py-1.5 text-[12px] font-semibold transition-colors cursor-pointer ${
                filter === 'video'
                  ? 'border-[#111111] bg-[#111111] text-white'
                  : 'border-[#E5E2DC] bg-white text-[#333333] hover:border-[#111111]'
              }`}
            >
              With Video
              {videoOrderCount > 0 ? (
                <span
                  className={`ml-1.5 text-[11px] tabular-nums ${
                    filter === 'video' ? 'text-white/75' : 'text-[#737373]'
                  }`}
                >
                  ({videoOrderCount})
                </span>
              ) : null}
            </button>

            <div className="relative flex-1 sm:flex-none min-w-[160px] sm:w-[184px]">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#737373]"
                strokeWidth={2}
              />
              <input
                type="search"
                value={query}
                onChange={(e) => handleQueryChange(e.target.value)}
                placeholder="Search Order #..."
                aria-label="Search order number"
                data-testid="timeline-search-input"
                className="w-full rounded-full border border-[#E5E2DC] bg-white py-1.5 pl-8 pr-7 text-[12px] text-[#111111] placeholder:text-[#8C8880] outline-none transition-colors focus:border-[#111111]"
              />
              {query.length > 0 ? (
                <button
                  type="button"
                  onClick={() => handleQueryChange('')}
                  aria-label="Clear search"
                  data-testid="timeline-search-clear"
                  className="absolute right-2 top-1/2 inline-flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded-full bg-[#F3F2EE] text-[#525252] hover:bg-[#111111] hover:text-white cursor-pointer"
                >
                  <X className="h-2.5 w-2.5" strokeWidth={2.5} />
                </button>
              ) : null}
            </div>
          </div>
        </header>

        {/* Subtle Search / Filter Status Banner */}
        {isQueryLoading ? (
          <div
            data-testid="timeline-search-loading"
            role="status"
            aria-live="polite"
            className="mb-5 inline-flex items-center gap-2 rounded-full border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-1 text-[12px] font-medium text-[#525252]"
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
            <span>Searching completed orders...</span>
          </div>
        ) : null}

        {queryError ? (
          <div
            data-testid="timeline-query-error"
            role="alert"
            className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-3 text-[12.5px] text-[#333333]"
          >
            <span>{queryError}</span>
            <button
              type="button"
              onClick={() => void fetchTimelineQuery(filter, query, { allowSnapshotRestore: false })}
              className="rounded-full border border-[#111111] bg-[#111111] px-3.5 py-1 text-[12px] font-semibold text-white hover:bg-[#27272A] cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : null}

        {/* Deep-Linked Anchor Order (resolved from full archive when outside loaded page) */}
        {visiblePinnedAnchor ? (
          <section
            aria-label="Linked completed order"
            data-testid="timeline-pinned-anchor-section"
            className="mb-7"
          >
            <div className="mb-3.5 flex items-center justify-between gap-2 pl-[22px] sm:pl-[34px]">
              <span className="inline-flex items-center rounded-full border border-[#111111] bg-[#111111] px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.08em] text-white">
                Linked Order
              </span>
              <button
                type="button"
                onClick={() => {
                  setPinnedAnchorItem(null)
                  setHighlightedAnchorId(null)
                }}
                className="text-[11.5px] font-medium text-[#595959] hover:text-[#111111] cursor-pointer"
              >
                Dismiss highlight
              </button>
            </div>
            <div className="relative pl-[22px] sm:pl-[34px] before:content-[''] before:absolute before:left-[6px] sm:before:left-[11px] before:top-2 before:bottom-2 before:w-px before:bg-[#DEDAD2]">
              <TimelineOrderCard
                item={visiblePinnedAnchor}
                isLatest={false}
                isHighlighted={highlightedAnchorId === visiblePinnedAnchor.anchorId}
                isPinnedAnchor
                nowMs={nowMs}
                timeZone={timeZone}
                onOpenLightbox={openLightbox}
              />
            </div>
          </section>
        ) : null}

        {/* Empty State (No Upstream Records) */}
        {totalAll === 0 && items.length === 0 ? (
          <section
            data-testid="timeline-empty-state"
            className="rounded-[12px] border border-[#E5E2DC] bg-[#F7F6F3] px-6 py-12 text-center"
          >
            <p className="m-0 text-[11px] font-bold uppercase tracking-[0.14em] text-[#737373]">
              STUDIO DISPATCH LOG
            </p>
            <h2 className="m-0 mt-2 text-[19px] font-semibold text-[#0B0B0B]">
              Daily Completed Pieces Update Continuously
            </h2>
            <p className="m-0 mt-2 mx-auto max-w-[440px] text-[13.5px] leading-[1.6] text-[#595959]">
              Our bench jewelers photograph and film newly finished custom orders
              before every insured shipment. Check back shortly or browse our
              current collection.
            </p>
            <div className="mt-5">
              <Link
                href="/shop"
                className="inline-flex items-center justify-center rounded-full bg-[#111111] px-5 py-2.5 text-[13px] font-semibold text-white no-underline hover:bg-[#27272A] transition-colors"
              >
                Explore Collection
              </Link>
            </div>
          </section>
        ) : items.length === 0 && !isQueryLoading ? (
          /* Filtered Empty State */
          <section
            data-testid="timeline-no-results"
            className="rounded-[12px] border border-[#E5E2DC] bg-[#F7F6F3] px-6 py-10 text-center"
          >
            <h2 className="m-0 text-[17px] font-semibold text-[#0B0B0B]">
              No matching completed orders
            </h2>
            <p className="m-0 mt-1.5 text-[13px] text-[#595959]">
              {activeQuery
                ? `No completed custom orders matched "${activeQuery}"${
                    filter === 'video' ? ' with video' : ''
                  }.`
                : 'No completed orders currently have video footage.'}
            </p>
            <button
              type="button"
              onClick={handleResetFilters}
              data-testid="timeline-reset-filters"
              className="mt-4 inline-flex items-center justify-center rounded-full bg-[#111111] px-4 py-2 text-[12.5px] font-semibold text-white hover:bg-[#27272A] transition-colors cursor-pointer"
            >
              Reset Filters
            </button>
          </section>
        ) : (
          /* Natural Date Groups + Refined Vertical Timeline Axis */
          <>
            <div className="space-y-7" data-testid="timeline-groups">
              {groups.map((group) => (
                <section key={group.dayKey} aria-label={group.label}>
                  <div className="mb-3.5 pl-[22px] sm:pl-[34px]">
                    <span
                      data-testid="timeline-day-label"
                      className="inline-flex items-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.08em] text-[#525252]"
                    >
                      {group.label}
                    </span>
                  </div>

                  <div className="relative pl-[22px] sm:pl-[34px] before:content-[''] before:absolute before:left-[6px] sm:before:left-[11px] before:top-2 before:bottom-2 before:w-px before:bg-[#DEDAD2]">
                    {group.items.map((item) => (
                      <TimelineOrderCard
                        key={item.anchorId}
                        item={item}
                        isLatest={startPage === 1 && item.anchorId === firstItemAnchor}
                        isHighlighted={highlightedAnchorId === item.anchorId}
                        nowMs={nowMs}
                        timeZone={timeZone}
                        onOpenLightbox={openLightbox}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>

            {/* Pagination Progress & Incremental Load More Footer */}
            {total > 0 ? (
              <div
                data-testid="timeline-pagination-footer"
                className="mt-9 flex flex-col items-center gap-3 border-t border-[#ECE9E2] pt-6 text-center"
              >
                <p
                  data-testid="timeline-pagination-status"
                  className="m-0 text-[12.5px] font-medium text-[#595959] tabular-nums"
                >
                  {paginationSummary}
                </p>

                {loadMoreError ? (
                  <div
                    data-testid="timeline-load-more-error"
                    role="alert"
                    className="flex flex-wrap items-center justify-center gap-2.5 rounded-[12px] border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-2.5 text-[12.5px] text-[#333333]"
                  >
                    <span>{loadMoreError}</span>
                    <button
                      type="button"
                      data-testid="timeline-load-more-retry"
                      onClick={() => void handleLoadMore()}
                      className="rounded-full border border-[#111111] bg-[#111111] px-3.5 py-1 text-[12px] font-semibold text-white hover:bg-[#27272A] cursor-pointer"
                    >
                      Retry
                    </button>
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  {startPage > 1 ? (
                    <Link
                      href="/timeline"
                      data-testid="timeline-back-to-latest"
                      className="inline-flex items-center justify-center rounded-full border border-[#E5E2DC] bg-white px-4 py-2.5 text-[12.5px] font-semibold text-[#111111] no-underline transition-colors hover:border-[#111111]"
                    >
                      Back to Latest
                    </Link>
                  ) : null}

                  {hasMore ? (
                    <button
                      type="button"
                      onClick={() => void handleLoadMore()}
                      disabled={isLoadingMore || isQueryLoading}
                      aria-busy={isLoadingMore}
                      data-testid="timeline-load-more"
                      className="inline-flex items-center justify-center gap-2 rounded-full border border-[#111111] bg-[#111111] px-6 py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#27272A] disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                    >
                      {isLoadingMore ? (
                        <>
                          <Loader2
                            className="h-3.5 w-3.5 animate-spin"
                            strokeWidth={2.2}
                          />
                          <span>Loading more shipments...</span>
                        </>
                      ) : (
                        <span>Load More Shipments</span>
                      )}
                    </button>
                  ) : total > initialLimit ? (
                    <span
                      data-testid="timeline-all-loaded"
                      className="text-[12px] text-[#737373]"
                    >
                      All {total} {isFiltered ? 'matching' : 'completed'} orders
                      loaded
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* Pure-Black Solid Lightbox (Strictly solid scrim, zero glassmorphism) */}
      {lightbox && activeMedia ? (
        <Dialog.Root
          open
          onOpenChange={(open) => {
            if (!open) closeLightbox()
          }}
        >
          <Dialog.Overlay>
            <Dialog.Content
              onCloseAutoFocus={(event) => {
                event.preventDefault()
                lightbox.trigger.focus({ preventScroll: true })
              }}
              onKeyDown={(event) => {
                if (event.defaultPrevented || !hasMultipleSlides) return
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                if (
                  event.target instanceof Element &&
                  event.target.closest(
                    'input, textarea, select, [contenteditable], video, audio'
                  )
                ) {
                  return
                }
                event.preventDefault()
                stepLightbox(event.key === 'ArrowLeft' ? -1 : 1)
              }}
              aria-modal="true"
              aria-label={`Order #${lightbox.item.id} media preview`}
              data-testid="timeline-lightbox"
              onClick={(e) => {
                if (e.target === e.currentTarget) {
                  closeLightbox()
                }
              }}
              className="fixed inset-0 z-[80] flex items-center justify-center bg-[#0B0B0D]/90 p-3 sm:p-5 d4u-overlay-animate"
            >
              <div className="flex w-full max-w-[780px] flex-col overflow-hidden rounded-[14px] border border-[#2E2E33] bg-[#0B0B0D] text-white shadow-2xl">
                {/* Lightbox Header */}
                <div className="flex items-center justify-between gap-3 border-b border-[#27272A] px-4 py-3">
                  <div className="flex flex-wrap items-baseline gap-2 min-w-0">
                    <Dialog.Title asChild>
                      <strong
                        data-testid="timeline-lightbox-order"
                        className="min-w-0 [overflow-wrap:anywhere] text-[13.5px] font-semibold text-white tabular-nums"
                      >
                        Order #{lightbox.item.id}
                      </strong>
                    </Dialog.Title>
                    {lightbox.item.customerMasked ? (
                      <span className="text-[12px] text-[#A1A1AA] truncate">
                        {lightbox.item.customerMasked}
                      </span>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    onClick={closeLightbox}
                    aria-label="Close media preview"
                    data-testid="timeline-lightbox-close"
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#3F3F46] bg-[#18181B] text-white hover:bg-white hover:text-[#0B0B0D] transition-colors cursor-pointer"
                  >
                    <X className="h-4 w-4" strokeWidth={2} />
                  </button>
                </div>

                {/* Pure Black Media Stage */}
                <div className="flex min-h-[260px] sm:min-h-[400px] max-h-[72vh] items-center justify-center bg-[#000000] p-2 sm:p-4">
                  {activeMedia.type === 'video' ? (
                    <video
                      key={activeMedia.url}
                      ref={videoRef}
                      src={activeMedia.url}
                      controls
                      autoPlay
                      playsInline
                      data-testid="timeline-lightbox-video"
                      className="max-h-[68vh] max-w-full w-auto h-auto object-contain block"
                    />
                  ) : (
                    <SafeMediaImage
                      key={activeMedia.url}
                      src={activeMedia.url}
                      alt={`Order #${lightbox.item.id} preview ${lightbox.mediaIndex + 1}`}
                      loading="eager"
                      className="max-h-[68vh] max-w-full w-auto h-auto object-contain block"
                    />
                  )}
                </div>

                {/* Bottom Controls & Counter */}
                <div className="flex items-center justify-between gap-3 border-t border-[#27272A] bg-[#141416] px-4 py-2.5">
                  <button
                    type="button"
                    disabled={!hasMultipleSlides}
                    onClick={() => stepLightbox(-1)}
                    data-testid="timeline-lightbox-prev"
                    className="inline-flex items-center gap-1 rounded-full border border-[#3F3F46] bg-[#18181B] px-3 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-white hover:text-[#0B0B0D] disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" strokeWidth={2.2} />
                    <span>Prev</span>
                  </button>

                  <span
                    data-testid="timeline-lightbox-counter"
                    className="text-[12px] font-medium text-[#A1A1AA] tabular-nums"
                  >
                    {lightbox.mediaIndex + 1} / {lightbox.item.media.length}
                  </span>

                  <button
                    type="button"
                    disabled={!hasMultipleSlides}
                    onClick={() => stepLightbox(1)}
                    data-testid="timeline-lightbox-next"
                    className="inline-flex items-center gap-1 rounded-full border border-[#3F3F46] bg-[#18181B] px-3 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-white hover:text-[#0B0B0D] disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
                  >
                    <span>Next</span>
                    <ChevronRight className="h-3.5 w-3.5" strokeWidth={2.2} />
                  </button>
                </div>
              </div>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Root>
      ) : null}
    </main>
  )
}

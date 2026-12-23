'use client'

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import Link from 'next/link'
import { ArrowUp, Loader2 } from 'lucide-react'
import {
  buildCatalogHref,
  type ShopBrowseParams,
} from '@/lib/catalog-api'
import type { CatalogProductCard } from '@/lib/storefront-api'
import {
  computeWaterfallAspectRatio,
  getWaterfallColumnCount,
} from '@/lib/waterfall-layout'
import {
  appendVirtualMasonryLayout,
  computeVirtualMasonryLayout,
  DEFAULT_VIRTUAL_OVERSCAN_ABOVE_PX,
  DEFAULT_VIRTUAL_OVERSCAN_BELOW_PX,
  getWaterfallGapPx,
  getWaterfallMetaHeightPx,
  queryVisibleVirtualIndices,
  reconcileRecycledSlots,
  type RecycledSlot,
  type VirtualMasonryLayout,
  type VirtualMasonryRect,
} from '@/lib/waterfall-virtualizer'
import { WaterfallProductCard } from './WaterfallProductCard'
import { WaterfallVideoProvider } from './WaterfallVideoContext'

export interface CategoryWaterfallGridProps {
  categoryId?: string | null
  basePath: string
  params: ShopBrowseParams
  initialProducts: CatalogProductCard[]
  initialPage: number
  pageSize: number
  totalCount: number
  previewMode?: boolean
  hidePriceAndCta?: boolean
  onProductNavigate?: (product: CatalogProductCard) => void
  onLoadedPageCountChange?: (loadedPages: number) => void
  fetchPage?: (input: {
    page: number
    limit: number
    offset: number
    signal: AbortSignal
  }) => Promise<{ products: CatalogProductCard[]; count: number }>
  syncKey?: string
}

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

const SENTINEL_PREFETCH_MARGIN_PX = 900

function detectClientViewportWidth(): number {
  if (typeof window === 'undefined') return 1280
  return window.innerWidth || 1280
}

function detectClientColumnCount(): 2 | 3 | 4 {
  if (typeof window === 'undefined') return 4
  if (typeof window.matchMedia === 'function') {
    if (window.matchMedia('(min-width: 1024px)').matches) return 4
    if (window.matchMedia('(min-width: 768px)').matches) return 3
    return 2
  }
  return getWaterfallColumnCount(detectClientViewportWidth())
}

interface RecycledWaterfallSlotProps {
  slotId: number
  item: CatalogProductCard | null
  rect: VirtualMasonryRect | null
  previewMode?: boolean
  hidePriceAndCta?: boolean
  onProductNavigate?: (product: CatalogProductCard) => void
}

/**
 * Persistent DOM slot keyed strictly by `slotId` (NEVER `item.id`).
 * - When active: positioned with GPU-composited `translate3d` and exact deterministic size.
 * - When idle/parked: kept mounted offscreen with `visibility: hidden`, `aria-hidden="true"`,
 *   and zero media/video children so scroll-up reuses the exact DOM node immediately.
 * - Wrapped in `React.memo`: retained slots skip reconciliation completely during scroll!
 */
const RecycledWaterfallSlot = memo(function RecycledWaterfallSlot({
  slotId,
  item,
  rect,
  previewMode = false,
  hidePriceAndCta = false,
  onProductNavigate,
}: RecycledWaterfallSlotProps) {
  const isAssigned = item !== null && rect !== null

  if (!isAssigned) {
    return (
      <div
        data-waterfall-slot={slotId}
        data-waterfall-active="false"
        data-product-id=""
        data-waterfall-col=""
        aria-hidden="true"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: 0,
          height: 0,
          transform: 'translate3d(-9999px, 0, 0)',
          visibility: 'hidden',
          pointerEvents: 'none',
        }}
      />
    )
  }

  return (
    <div
      data-waterfall-slot={slotId}
      data-waterfall-active="true"
      data-product-id={item.id}
      data-waterfall-col={rect.column}
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: `${rect.widthPx}px`,
        height: `${rect.heightPx}px`,
        transform: `translate3d(${rect.leftPx}px, ${rect.topPx}px, 0)`,
        willChange: 'transform',
      }}
    >
      <WaterfallProductCard
        product={item}
        index={rect.index}
        aspect={rect.aspect}
        mediaHeightPx={rect.mediaHeightPx}
        metaHeightPx={rect.metaHeightPx}
        previewMode={previewMode}
        hidePriceAndCta={hidePriceAndCta}
        onProductNavigate={onProductNavigate}
      />
    </div>
  )
})

/**
 * True fixed-pool DOM-recycling virtual masonry waterfall with seamless infinite scroll
 * shared across `/shop`, `/product-category/[...slug]`, and `/search`:
 * - SSR renders a semantic flat CSS Grid with deterministic aspect-ratio & fixed footer height
 *   so crawlers index every initial link and Row 1 aligns cleanly with hydrated coordinates.
 * - Client measures container width via `ResizeObserver`, computes deterministic pixel rects,
 *   and renders a bounded pool of recycled DOM slots (`key={slot.slotId}`).
 * - Passive `scroll` + `rAF` coalescing commits React state ONLY when slot assignments change.
 * - Bottom `IntersectionObserver` sentinel (`rootMargin: '900px 0px'`) prefetches upcoming
 *   pages seamlessly via read-only `GET /shop/api/catalog-products` with single-flight lock,
 *   `AbortController`, deduplication, and accessible error retry / completion UX.
 */
export function CategoryWaterfallGrid({
  categoryId = null,
  basePath,
  params,
  initialProducts,
  initialPage,
  pageSize,
  totalCount: initialTotalCount,
  previewMode = false,
  hidePriceAndCta = false,
  onProductNavigate,
  onLoadedPageCountChange,
  fetchPage,
  syncKey,
}: CategoryWaterfallGridProps) {
  const initialOffset = (Math.max(1, initialPage) - 1) * pageSize
  const normalizedCategoryId = categoryId?.trim() || ''
  const queryKey = `${basePath}|${normalizedCategoryId}|${params.sort}|${params.tag ?? ''}|${params.collection ?? ''}|${params.feed ?? ''}|${params.q ?? ''}|${initialPage}|${syncKey ?? ''}`

  const [products, setProducts] = useState<CatalogProductCard[]>(initialProducts)
  const [totalCount, setTotalCount] = useState<number>(initialTotalCount)
  const [loadedEndOffset, setLoadedEndOffset] = useState<number>(
    initialOffset + initialProducts.length
  )
  const [columnCount, setColumnCount] = useState<2 | 3 | 4>(4)
  const [layout, setLayout] = useState<VirtualMasonryLayout | null>(null)
  const [slots, setSlots] = useState<RecycledSlot[]>([])
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  const measureRef = useRef<HTMLDivElement | null>(null)
  const sentinelRef = useRef<HTMLDivElement | null>(null)

  const productsRef = useRef(products)
  productsRef.current = products
  const totalCountRef = useRef(totalCount)
  totalCountRef.current = totalCount
  const loadedEndOffsetRef = useRef(loadedEndOffset)
  loadedEndOffsetRef.current = loadedEndOffset
  const layoutRef = useRef<VirtualMasonryLayout | null>(layout)
  layoutRef.current = layout
  const slotsRef = useRef<RecycledSlot[]>(slots)
  slotsRef.current = slots
  const loadErrorRef = useRef<string | null>(loadError)
  loadErrorRef.current = loadError

  const loadingRef = useRef(false)
  const abortControllerRef = useRef<AbortController | null>(null)
  const rafIdRef = useRef<number | null>(null)
  const prevQueryKeyRef = useRef(queryKey)

  const hasMore = loadedEndOffset < totalCount
  const nextPageNumber = Math.floor(loadedEndOffset / pageSize) + 1
  const nextPageHref = buildCatalogHref(basePath, params, { page: nextPageNumber })

  const syncVisibleSlotsForLayout = useCallback(
    (activeLayout: VirtualMasonryLayout | null) => {
      const measureEl = measureRef.current
      if (!activeLayout || !measureEl || typeof window === 'undefined') return

      const canvasTopInViewport = measureEl.getBoundingClientRect().top
      const viewportHeight = window.innerHeight || 900
      const viewportTopPx = -canvasTopInViewport
      const viewportBottomPx = viewportHeight - canvasTopInViewport

      const visibleIndices = queryVisibleVirtualIndices(
        activeLayout,
        viewportTopPx,
        viewportBottomPx,
        {
          abovePx: DEFAULT_VIRTUAL_OVERSCAN_ABOVE_PX,
          belowPx: DEFAULT_VIRTUAL_OVERSCAN_BELOW_PX,
        }
      )

      const nextSlots = reconcileRecycledSlots(slotsRef.current, visibleIndices)
      if (nextSlots !== slotsRef.current) {
        slotsRef.current = nextSlots
        setSlots(nextSlots)
      }
    },
    []
  )

  const recomputeLayoutFromMeasure = useCallback(
    (items: readonly CatalogProductCard[], forceRecompute = false) => {
      const measureEl = measureRef.current
      if (!measureEl || typeof window === 'undefined') return

      const measuredWidth = Math.floor(measureEl.getBoundingClientRect().width)
      if (measuredWidth <= 0) return

      const viewportWidth = detectClientViewportWidth()
      const nextCols = detectClientColumnCount()
      const nextGapPx = getWaterfallGapPx(viewportWidth)
      const nextMetaHeightPx = getWaterfallMetaHeightPx(viewportWidth)

      const prevLayout = layoutRef.current
      if (
        !forceRecompute &&
        prevLayout &&
        prevLayout.rects.length === items.length &&
        Math.abs(prevLayout.metrics.containerWidth - measuredWidth) < 1 &&
        prevLayout.metrics.colCount === nextCols &&
        prevLayout.metrics.gapPx === nextGapPx &&
        prevLayout.metrics.metaHeightPx === nextMetaHeightPx
      ) {
        syncVisibleSlotsForLayout(prevLayout)
        return
      }

      const nextLayout = computeVirtualMasonryLayout(items, {
        containerWidth: measuredWidth,
        colCount: nextCols,
        gapPx: nextGapPx,
        metaHeightPx: nextMetaHeightPx,
      })

      layoutRef.current = nextLayout
      setColumnCount(nextCols)
      setLayout(nextLayout)
      syncVisibleSlotsForLayout(nextLayout)
    },
    [syncVisibleSlotsForLayout]
  )

  // Cleanly abort and reset state if category/sort/filter props change without remount
  useEffect(() => {
    if (prevQueryKeyRef.current === queryKey) return
    prevQueryKeyRef.current = queryKey

    abortControllerRef.current?.abort()
    abortControllerRef.current = null
    loadingRef.current = false

    const resetOffset = initialOffset + initialProducts.length
    productsRef.current = initialProducts
    totalCountRef.current = initialTotalCount
    loadedEndOffsetRef.current = resetOffset
    loadErrorRef.current = null
    slotsRef.current = []

    setProducts(initialProducts)
    setTotalCount(initialTotalCount)
    setLoadedEndOffset(resetOffset)
    setLoadingMore(false)
    setLoadError(null)
    setSlots([])

    recomputeLayoutFromMeasure(initialProducts, true)
  }, [
    queryKey,
    initialOffset,
    initialProducts,
    initialTotalCount,
    recomputeLayoutFromMeasure,
  ])

  // Abort any in-flight request on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort()
      abortControllerRef.current = null
      loadingRef.current = false
    }
  }, [])

  // Measure container width before first paint & subscribe to ResizeObserver + passive scroll
  useIsomorphicLayoutEffect(() => {
    const measureEl = measureRef.current
    if (!measureEl || typeof window === 'undefined') return

    recomputeLayoutFromMeasure(productsRef.current, true)

    const scheduleScrollSync = () => {
      if (rafIdRef.current !== null) return
      rafIdRef.current = window.requestAnimationFrame(() => {
        rafIdRef.current = null
        syncVisibleSlotsForLayout(layoutRef.current)
      })
    }

    const handleResize = () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = null
      }
      rafIdRef.current = window.requestAnimationFrame(() => {
        rafIdRef.current = null
        recomputeLayoutFromMeasure(productsRef.current, false)
      })
    }

    let resizeObserver: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        handleResize()
      })
      resizeObserver.observe(measureEl)
    }

    window.addEventListener('scroll', scheduleScrollSync, { passive: true })
    window.addEventListener('resize', handleResize, { passive: true })

    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = null
      }
      resizeObserver?.disconnect()
      window.removeEventListener('scroll', scheduleScrollSync)
      window.removeEventListener('resize', handleResize)
    }
  }, [recomputeLayoutFromMeasure, syncVisibleSlotsForLayout])

  const fetchNextPage = useCallback(async () => {
    if (loadingRef.current) return
    if (loadedEndOffsetRef.current >= totalCountRef.current) return

    loadingRef.current = true
    setLoadingMore(true)
    setLoadError(null)
    loadErrorRef.current = null

    const controller = new AbortController()
    abortControllerRef.current = controller
    const requestOffset = loadedEndOffsetRef.current
    let shouldCheckSentinelAfterCommit = false

    try {
      let payload: { products?: CatalogProductCard[]; count?: number }

      if (fetchPage) {
        const requestPage = Math.floor(requestOffset / pageSize) + 1
        payload = await fetchPage({
          page: requestPage,
          limit: pageSize,
          offset: requestOffset,
          signal: controller.signal,
        })
      } else {
        const qs = new URLSearchParams()
        if (normalizedCategoryId) {
          qs.set('category_id', normalizedCategoryId)
        }
        if (params.sort && params.sort !== 'menu_order') {
          qs.set('sort', params.sort)
        }
        if (params.tag) qs.set('tag', params.tag)
        if (params.collection) qs.set('collection', params.collection)
        if (params.feed) qs.set('feed', params.feed)
        if (params.q) qs.set('q', params.q)
        qs.set('limit', String(pageSize))
        qs.set('offset', String(requestOffset))

        const response = await fetch(`/shop/api/catalog-products?${qs.toString()}`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        })

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`)
        }

        payload = (await response.json()) as {
          products?: CatalogProductCard[]
          count?: number
        }
      }

      if (controller.signal.aborted) return

      const incoming = Array.isArray(payload.products) ? payload.products : []
      const nextTotal =
        typeof payload.count === 'number' && Number.isFinite(payload.count)
          ? payload.count
          : totalCountRef.current

      if (incoming.length > 0) {
        const nextEndOffset = requestOffset + incoming.length
        loadedEndOffsetRef.current = nextEndOffset
        setLoadedEndOffset(nextEndOffset)
        onLoadedPageCountChange?.(Math.max(1, Math.ceil(nextEndOffset / pageSize)))

        totalCountRef.current = nextTotal
        setTotalCount(nextTotal)

        const existingIds = new Set(productsRef.current.map((p) => p.id))
        const uniqueIncoming = incoming.filter((item) => !existingIds.has(item.id))

        if (uniqueIncoming.length > 0) {
          const nextProducts = [...productsRef.current, ...uniqueIncoming]
          productsRef.current = nextProducts
          setProducts(nextProducts)

          if (layoutRef.current) {
            // Append-stable incremental layout: ZERO recalculation of prior cards!
            const appendedLayout = appendVirtualMasonryLayout(
              layoutRef.current,
              uniqueIncoming
            )
            layoutRef.current = appendedLayout
            setLayout(appendedLayout)
            syncVisibleSlotsForLayout(appendedLayout)
          }
        }

        if (nextEndOffset < nextTotal) {
          shouldCheckSentinelAfterCommit = true
        }
      } else {
        // Upstream returned empty batch; cap totalCount so infinite scroll ends cleanly
        totalCountRef.current = requestOffset
        setTotalCount(requestOffset)
      }
    } catch (error) {
      if (
        controller.signal.aborted ||
        (error instanceof DOMException && error.name === 'AbortError')
      ) {
        return
      }
      const message = "Couldn't load more pieces"
      loadErrorRef.current = message
      setLoadError(message)
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null
      }
      loadingRef.current = false
      setLoadingMore(false)

      // If viewport/scroll position is still inside the prefetch buffer after layout
      // grows, trigger the next batch seamlessly without waiting for another scroll tick.
      if (shouldCheckSentinelAfterCommit && typeof window !== 'undefined') {
        window.requestAnimationFrame(() => {
          const sentinelEl = sentinelRef.current
          if (
            !sentinelEl ||
            loadingRef.current ||
            loadErrorRef.current !== null ||
            loadedEndOffsetRef.current >= totalCountRef.current
          ) {
            return
          }
          const rect = sentinelEl.getBoundingClientRect()
          if (rect.top <= (window.innerHeight || 900) + SENTINEL_PREFETCH_MARGIN_PX) {
            void fetchNextPage()
          }
        })
      }
    }
  }, [
    fetchPage,
    normalizedCategoryId,
    onLoadedPageCountChange,
    pageSize,
    params.collection,
    params.feed,
    params.q,
    params.sort,
    params.tag,
    syncVisibleSlotsForLayout,
  ])

  // Bottom IntersectionObserver sentinel with 900px prefetch buffer
  useEffect(() => {
    const sentinelEl = sentinelRef.current
    if (!sentinelEl || !hasMore || loadError !== null) return
    if (typeof IntersectionObserver === 'undefined') return

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (
            entry.isIntersecting &&
            !loadingRef.current &&
            loadErrorRef.current === null &&
            loadedEndOffsetRef.current < totalCountRef.current
          ) {
            void fetchNextPage()
            break
          }
        }
      },
      {
        rootMargin: `${SENTINEL_PREFETCH_MARGIN_PX}px 0px`,
        threshold: 0,
      }
    )

    observer.observe(sentinelEl)
    return () => {
      observer.disconnect()
    }
  }, [fetchNextPage, hasMore, loadError, layout?.totalHeightPx])

  const handleBackToTop = useCallback(() => {
    if (typeof window === 'undefined') return
    const prefersReducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    window.scrollTo({
      top: 0,
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    })
  }, [])

  const shownCount = Math.min(loadedEndOffset, totalCount)
  const shownRangeText =
    initialPage > 1
      ? `Showing ${initialOffset + 1}–${shownCount.toLocaleString('en-US')} of ${totalCount.toLocaleString('en-US')}`
      : `Showing ${products.length.toLocaleString('en-US')} of ${totalCount.toLocaleString('en-US')}`

  const isVirtualized = layout !== null

  return (
    <WaterfallVideoProvider>
      <div
        data-waterfall-grid="true"
        data-waterfall-hydrated={isVirtualized ? 'true' : 'false'}
        data-waterfall-virtualized={isVirtualized ? 'true' : 'false'}
        data-waterfall-columns={columnCount}
        data-waterfall-loaded-count={products.length}
      >
        {/* Persistent measurement wrapper for ResizeObserver */}
        <div ref={measureRef} className="relative w-full">
          {!isVirtualized ? (
            /* Zero-jump semantic SSR grid: SEO-indexable links & identical Row 1 geometry */
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-4 lg:gap-5 items-start">
              {products.map((product, index) => (
                <div key={product.id} className="min-w-0">
                  <WaterfallProductCard
                    product={product}
                    index={index}
                    aspect={computeWaterfallAspectRatio(product)}
                    previewMode={previewMode}
                    hidePriceAndCta={hidePriceAndCta}
                    onProductNavigate={onProductNavigate}
                  />
                </div>
              ))}
            </div>
          ) : (
            /* True fixed-pool DOM-recycling virtual canvas (keys = slot.slotId) */
            <div
              data-waterfall-canvas="true"
              data-waterfall-slot-count={slots.length}
              style={{
                position: 'relative',
                width: '100%',
                height: `${layout.totalHeightPx}px`,
              }}
            >
              {slots.map((slot) => {
                const item =
                  slot.itemIndex !== null
                    ? (products[slot.itemIndex] ?? null)
                    : null
                const rect =
                  slot.itemIndex !== null
                    ? (layout.rects[slot.itemIndex] ?? null)
                    : null
                return (
                  <RecycledWaterfallSlot
                    key={slot.slotId}
                    slotId={slot.slotId}
                    item={item}
                    rect={rect}
                    previewMode={previewMode}
                    hidePriceAndCta={hidePriceAndCta}
                    onProductNavigate={onProductNavigate}
                  />
                )
              })}
            </div>
          )}
        </div>

        {/* Bottom infinite-scroll prefetch sentinel (900px rootMargin) */}
        <div
          ref={sentinelRef}
          data-waterfall-sentinel="true"
          aria-hidden="true"
          className="h-px w-full pointer-events-none"
        />

        {/* Seamless infinite-scroll status, error retry, completion footer & progressive SEO link */}
        <div className="mt-10 pt-6 border-t border-[#ececec] flex flex-col items-center gap-3 text-center">
          {loadError ? (
            <div role="alert" className="flex flex-col items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setLoadError(null)
                  loadErrorRef.current = null
                  void fetchNextPage()
                }}
                data-waterfall-retry="true"
                className="inline-flex items-center justify-center rounded-full border border-[#111111] bg-[#111111] px-5 py-2.5 text-[13px] font-medium text-white hover:bg-[#2a2a2a] transition-colors cursor-pointer"
              >
                Couldn&apos;t load more pieces — Retry
              </button>
              <p className="m-0 text-[12px] text-[#737373] tabular-nums">
                {shownRangeText}
              </p>
            </div>
          ) : hasMore ? (
            <div className="flex flex-col items-center gap-2">
              {loadingMore ? (
                <div
                  role="status"
                  aria-live="polite"
                  data-waterfall-loading="true"
                  className="inline-flex items-center gap-2.5 text-[13px] font-medium text-[#444444] tabular-nums"
                >
                  <Loader2
                    className="h-4 w-4 animate-spin text-[#111111]"
                    strokeWidth={1.75}
                  />
                  <span>
                    Loading more pieces… · {shownRangeText}
                  </span>
                </div>
              ) : (
                <p
                  data-waterfall-progress="true"
                  className="m-0 text-[12.5px] text-[#737373] tabular-nums"
                >
                  {shownRangeText}
                </p>
              )}

              {/* Progressive SEO / no-JS pagination fallback */}
              <a
                href={nextPageHref}
                data-waterfall-next-page-link="true"
                className="sr-only focus:not-sr-only focus:inline-flex focus:items-center focus:rounded-full focus:border focus:border-[#111111] focus:px-4 focus:py-1.5 focus:text-[12.5px] focus:font-medium focus:text-[#111111] focus:no-underline"
              >
                Load next page ({nextPageNumber})
              </a>
            </div>
          ) : totalCount > 0 ? (
            <div
              data-waterfall-complete="true"
              className="flex flex-col items-center gap-3"
            >
              <p className="m-0 text-[13px] text-[#737373] tabular-nums">
                {initialPage > 1
                  ? `${shownRangeText} pieces`
                  : `All ${totalCount.toLocaleString('en-US')} pieces shown`}
              </p>
              <button
                type="button"
                onClick={handleBackToTop}
                data-waterfall-back-to-top="true"
                className="inline-flex items-center gap-1.5 rounded-full border border-[#d4d4d4] bg-white px-4 py-1.5 text-[12.5px] font-medium text-[#222222] hover:border-[#111111] hover:text-[#111111] transition-colors cursor-pointer"
              >
                <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Back to top</span>
              </button>
            </div>
          ) : null}

          {initialPage > 1 ? (
            <Link
              href={buildCatalogHref(basePath, params, { page: 1 })}
              prefetch={false}
              className="text-[12.5px] font-medium text-[#595959] hover:text-[#111111] underline underline-offset-2"
            >
              Back to Page 1
            </Link>
          ) : null}
        </div>
      </div>
    </WaterfallVideoProvider>
  )
}

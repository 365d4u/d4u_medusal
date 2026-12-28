'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { Loader2, RotateCcw, X } from 'lucide-react'
import {
  HOT_STORY_VIDEOS,
  distributeCatalogMasonryColumns,
  filterVisibleSubcategories,
  resolveHotColumnCount,
  type HotStoryVideoItem,
} from '@/content/pages/hot'
import type { BreadcrumbItem } from '@/components/catalog/CatalogBrowseView'
import {
  CATALOG_SORT_OPTIONS,
  CatalogFilterList,
} from '@/components/catalog/CatalogControlsClient'
import { WaterfallVideoProvider } from '@/components/catalog/WaterfallVideoContext'
import {
  buildCatalogHref,
  pruneFacetsForFilterDrawer,
  serializeJsonLd,
  type CatalogBrowseResult,
  type CategoryNode,
  type ShopBrowseParams,
  type ShopFacets,
} from '@/lib/catalog-api'
import { buildBreadcrumbListJsonLd } from '@/lib/seo-metadata'
import type { CatalogProductCard } from '@/lib/storefront-api'
import { getWaterfallFilterState } from '@/lib/waterfall-floating-filter'
import {
  needsWaterfallAspectProbe,
  sharedWaterfallAspectCache,
  shouldAcceptRuntimeWaterfallAspectRatio,
} from '@/lib/waterfall-layout'
import {
  createWaterfallAspectBatcher,
  DEFAULT_ASPECT_REFLOW_BATCH_MS,
  type WaterfallAspectBatcher,
} from '@/lib/waterfall-virtualizer'
import { HighCustomHotStoriesRail } from './HighCustomHotStoriesRail'
import { HighCustomProductCard } from './HighCustomProductCard'
import { HotCloseIcon, HotOutIcon, HotTuneIcon } from './HotIcons'
import './hot-stories.css'

export interface HighCustomHotCatalogViewProps {
  basePath: string
  categoryId: string
  breadcrumbs: BreadcrumbItem[]
  params: ShopBrowseParams
  result: CatalogBrowseResult
  facets: ShopFacets
  subcategories: CategoryNode[]
  initialSubcategoryHandle?: string | null
  stories?: readonly HotStoryVideoItem[]
}

function buildCatalogQueryString(input: {
  categoryId: string
  params: ShopBrowseParams
  limit: number
  offset: number
}): string {
  const qs = new URLSearchParams()
  if (input.categoryId) qs.set('category_id', input.categoryId)
  if (input.params.sort && input.params.sort !== 'menu_order') {
    qs.set('sort', input.params.sort)
  }
  if (input.params.tag) qs.set('tag', input.params.tag)
  if (input.params.collection) qs.set('collection', input.params.collection)
  if (input.params.feed) qs.set('feed', input.params.feed)
  if (input.params.q) qs.set('q', input.params.q)
  qs.set('limit', String(input.limit))
  qs.set('offset', String(input.offset))
  return qs.toString()
}

export function HighCustomHotCatalogView({
  basePath,
  categoryId,
  breadcrumbs,
  params,
  result,
  facets,
  subcategories,
  initialSubcategoryHandle = null,
  stories,
}: HighCustomHotCatalogViewProps) {
  const resolvedStories = stories ?? HOT_STORY_VIDEOS
  const hasStories = resolvedStories.length > 0
  const visibleSubcategories = useMemo(
    () => filterVisibleSubcategories(subcategories),
    [subcategories]
  )

  const [selectedSubHandle, setSelectedSubHandle] = useState<string | null>(
    initialSubcategoryHandle
  )
  const [products, setProducts] = useState<CatalogProductCard[]>(
    result.products
  )
  const [totalCount, setTotalCount] = useState<number>(result.count)
  const [loadedOffset, setLoadedOffset] = useState<number>(
    result.products.length
  )
  const [switchingCategory, setSwitchingCategory] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [storyOpen, setStoryOpen] = useState(false)
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false)
  const [portalReady, setPortalReady] = useState(false)
  const [viewportWidth, setViewportWidth] = useState(1280)
  const [feedWidth, setFeedWidth] = useState(1240)
  const [measuredRatios, setMeasuredRatios] = useState<ReadonlyMap<string, number>>(
    () => new Map()
  )

  const feedRef = useRef<HTMLDivElement | null>(null)
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const switchAbortRef = useRef<AbortController | null>(null)
  const moreAbortRef = useRef<AbortController | null>(null)
  const loadingMoreRef = useRef(false)
  const productByIdRef = useRef<Map<string, CatalogProductCard>>(new Map())
  const measuredRatiosRef = useRef<Map<string, number>>(new Map())

  // Keep product lookup map synchronously in sync with current list
  productByIdRef.current = new Map(products.map((item) => [item.id, item]))

  const flushAspectBatchRef = useRef<(batch: ReadonlyMap<string, number>) => void>(
    () => {}
  )
  flushAspectBatchRef.current = (batch) => {
    let changed = false
    for (const [key, ratio] of batch) {
      const prev = measuredRatiosRef.current.get(key)
      if (prev === undefined || Math.abs(prev - ratio) > 1e-4) {
        measuredRatiosRef.current.set(key, ratio)
        changed = true
      }
    }
    if (changed) {
      setMeasuredRatios(new Map(measuredRatiosRef.current))
    }
  }

  const aspectBatcherRef = useRef<WaterfallAspectBatcher | null>(null)
  if (!aspectBatcherRef.current) {
    aspectBatcherRef.current = createWaterfallAspectBatcher(
      (batch) => flushAspectBatchRef.current(batch),
      { windowMs: DEFAULT_ASPECT_REFLOW_BATCH_MS }
    )
  }

  useEffect(() => {
    return () => {
      aspectBatcherRef.current?.cancel()
    }
  }, [])

  // Seed previously measured ratios AFTER hydration so SSR and initial hydration stay identical
  useEffect(() => {
    const seeded = sharedWaterfallAspectCache.seedInto(
      products,
      measuredRatiosRef.current
    )
    if (seeded > 0) {
      setMeasuredRatios(new Map(measuredRatiosRef.current))
    }
  }, [products])

  const handleMediaAspectResolved = useCallback(
    (productId: string, mediaUrl: string, rawRatio: number) => {
      if (
        !productId ||
        !mediaUrl ||
        !Number.isFinite(rawRatio) ||
        rawRatio <= 0
      ) {
        return
      }
      const product = productByIdRef.current.get(productId)
      if (!product) return

      const accepted = shouldAcceptRuntimeWaterfallAspectRatio(
        product,
        mediaUrl,
        rawRatio
      )
      if (!accepted) return

      const clamped = sharedWaterfallAspectCache.set(
        accepted.aspectKey,
        accepted.clampedRatio
      )
      if (clamped === null) return

      const prevMeasured = measuredRatiosRef.current.get(accepted.aspectKey)
      if (prevMeasured !== undefined && Math.abs(prevMeasured - clamped) <= 1e-4) {
        return
      }

      aspectBatcherRef.current?.enqueue(accepted.aspectKey, clamped)
    },
    []
  )

  const activeSubcategory = useMemo(
    () =>
      selectedSubHandle
        ? visibleSubcategories.find((c) => c.handle === selectedSubHandle) ??
          null
        : null,
    [selectedSubHandle, visibleSubcategories]
  )
  const activeCategoryId = activeSubcategory?.id ?? categoryId
  const pageSize = Math.max(12, result.limit || 24)
  const hasMore = loadedOffset < totalCount && products.length < totalCount

  // Sync when server-rendered props change (e.g. sort/tag/collection change from Filters drawer)
  useEffect(() => {
    setSelectedSubHandle(initialSubcategoryHandle)
    setProducts(result.products)
    setTotalCount(result.count)
    setLoadedOffset(result.products.length)
    setLoadError(null)
    setSwitchingCategory(false)
    setLoadingMore(false)
    loadingMoreRef.current = false
  }, [initialSubcategoryHandle, result.count, result.products])

  useEffect(() => {
    setPortalReady(true)
  }, [])

  // Measure viewport & masonry container width
  useEffect(() => {
    const sync = () => {
      setViewportWidth(window.innerWidth || 1280)
      if (feedRef.current) {
        setFeedWidth(feedRef.current.clientWidth || window.innerWidth || 1240)
      }
    }
    sync()
    window.addEventListener('resize', sync, { passive: true })
    return () => window.removeEventListener('resize', sync)
  }, [])

  // Lock body scroll & Escape dismiss when Filters drawer is open
  useEffect(() => {
    if (!filterDrawerOpen || typeof document === 'undefined') return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setFilterDrawerOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [filterDrawerOpen])

  // Switch subcategory pill seamlessly via read-only GET /shop/api/catalog-products
  const handleSelectSubcategory = useCallback(
    async (nextHandle: string | null) => {
      if (nextHandle === selectedSubHandle && !loadError) return
      switchAbortRef.current?.abort()
      moreAbortRef.current?.abort()
      aspectBatcherRef.current?.cancel()
      loadingMoreRef.current = false
      setLoadingMore(false)
      setLoadError(null)
      setSelectedSubHandle(nextHandle)

      // Update URL ?sub= cleanly without full-page navigation
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href)
        if (nextHandle) url.searchParams.set('sub', nextHandle)
        else url.searchParams.delete('sub')
        window.history.replaceState(null, '', url.pathname + url.search)
      }

      // Restore initial SSR batch immediately when returning to the initial state
      if (nextHandle === initialSubcategoryHandle) {
        setSwitchingCategory(false)
        setProducts(result.products)
        setTotalCount(result.count)
        setLoadedOffset(result.products.length)
        return
      }

      const targetChild = nextHandle
        ? visibleSubcategories.find((c) => c.handle === nextHandle) ?? null
        : null
      const targetCategoryId = targetChild?.id ?? categoryId
      const controller = new AbortController()
      switchAbortRef.current = controller
      setSwitchingCategory(true)

      try {
        const qs = buildCatalogQueryString({
          categoryId: targetCategoryId,
          params,
          limit: pageSize,
          offset: 0,
        })
        const response = await fetch(`/shop/api/catalog-products?${qs}`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const payload = (await response.json()) as {
          products?: CatalogProductCard[]
          count?: number
        }
        if (controller.signal.aborted) return
        const incoming = Array.isArray(payload.products) ? payload.products : []
        const nextTotal =
          typeof payload.count === 'number' && Number.isFinite(payload.count)
            ? payload.count
            : incoming.length
        setProducts(incoming)
        setTotalCount(nextTotal)
        setLoadedOffset(incoming.length)
      } catch (err) {
        if (controller.signal.aborted) return
        setLoadError(
          err instanceof Error ? err.message : 'Unable to load products.'
        )
      } finally {
        if (!controller.signal.aborted) {
          setSwitchingCategory(false)
        }
      }
    },
    [
      categoryId,
      initialSubcategoryHandle,
      loadError,
      pageSize,
      params,
      result.count,
      result.products,
      selectedSubHandle,
      visibleSubcategories,
    ]
  )

  // Load next page of real products via GET /shop/api/catalog-products
  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || switchingCategory || !hasMore) return
    loadingMoreRef.current = true
    setLoadingMore(true)
    setLoadError(null)
    const controller = new AbortController()
    moreAbortRef.current = controller

    try {
      const qs = buildCatalogQueryString({
        categoryId: activeCategoryId,
        params,
        limit: pageSize,
        offset: loadedOffset,
      })
      const response = await fetch(`/shop/api/catalog-products?${qs}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = (await response.json()) as {
        products?: CatalogProductCard[]
        count?: number
      }
      if (controller.signal.aborted) return
      const incoming = Array.isArray(payload.products) ? payload.products : []
      const nextTotal =
        typeof payload.count === 'number' && Number.isFinite(payload.count)
          ? payload.count
          : totalCount
      setTotalCount(nextTotal)
      setLoadedOffset((prev) => prev + incoming.length)
      if (incoming.length > 0) {
        setProducts((prev) => {
          const seen = new Set(prev.map((item) => item.id))
          const fresh = incoming.filter((item) => !seen.has(item.id))
          return fresh.length > 0 ? [...prev, ...fresh] : prev
        })
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setLoadError(
          err instanceof Error ? err.message : 'Unable to load more pieces.'
        )
      }
    } finally {
      if (!controller.signal.aborted) {
        loadingMoreRef.current = false
        setLoadingMore(false)
      }
    }
  }, [
    activeCategoryId,
    hasMore,
    loadedOffset,
    pageSize,
    params,
    switchingCategory,
    totalCount,
  ])

  // Infinite scroll trigger near bottom of masonry feed
  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel || !hasMore || typeof IntersectionObserver === 'undefined') {
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void loadMore()
        }
      },
      { rootMargin: '700px 0px' }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, loadMore])

  const columnCount = resolveHotColumnCount(viewportWidth)
  const isMobile = viewportWidth < 768
  const gapPx =
    viewportWidth <= 380
      ? 10
      : viewportWidth < 768
        ? 12
        : viewportWidth < 1024
          ? 16
          : 20
  const estimatedColWidth =
    (Math.max(300, feedWidth) - (columnCount - 1) * gapPx) / columnCount

  const masonryColumns = useMemo(
    () =>
      distributeCatalogMasonryColumns(
        products,
        columnCount,
        estimatedColWidth,
        isMobile,
        measuredRatios
      ),
    [columnCount, estimatedColWidth, isMobile, measuredRatios, products]
  )

  const filterState = getWaterfallFilterState(basePath, params)
  const drawerFacets = useMemo(
    () => pruneFacetsForFilterDrawer(facets, params.tag),
    [facets, params.tag]
  )
  const breadcrumbJsonLd = useMemo(
    () => buildBreadcrumbListJsonLd(breadcrumbs, basePath),
    [basePath, breadcrumbs]
  )

  const activeChips: Array<{ key: string; label: string; clearHref: string }> =
    []
  if (params.sort && params.sort !== 'menu_order') {
    const sortLabel =
      CATALOG_SORT_OPTIONS.find((opt) => opt.value === params.sort)?.label ??
      params.sort
    activeChips.push({
      key: 'sort',
      label: `Sort: ${sortLabel}`,
      clearHref: buildCatalogHref(basePath, params, {
        sort: undefined,
        page: undefined,
      }),
    })
  }
  if (params.tag) {
    const matchedTag =
      facets.hotTags.find(
        (t) => t.slug.toLowerCase() === params.tag?.toLowerCase()
      ) ??
      facets.allTags.find(
        (t) => t.slug.toLowerCase() === params.tag?.toLowerCase()
      )
    activeChips.push({
      key: 'tag',
      label: `Tag: ${matchedTag?.name ?? params.tag}`,
      clearHref: buildCatalogHref(basePath, params, {
        tag: undefined,
        page: undefined,
      }),
    })
  }
  if (params.collection) {
    const matchedCol = facets.collections.find(
      (c) => c.slug.toLowerCase() === params.collection?.toLowerCase()
    )
    activeChips.push({
      key: 'collection',
      label: `Collection: ${matchedCol?.name ?? params.collection}`,
      clearHref: buildCatalogHref(basePath, params, {
        collection: undefined,
        page: undefined,
      }),
    })
  }
  if (params.q) {
    activeChips.push({
      key: 'q',
      label: `Search: “${params.q}”`,
      clearHref: buildCatalogHref(basePath, params, {
        q: undefined,
        page: undefined,
      }),
    })
  }

  return (
    <main
      id="main-content"
      className="hc-page"
      data-testid="high-custom-hot-catalog-view"
    >
      {breadcrumbJsonLd ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: serializeJsonLd(breadcrumbJsonLd),
          }}
        />
      ) : null}

      <div className="hc-wrap">
        {hasStories ? (
          <HighCustomHotStoriesRail
            videos={resolvedStories}
            onStoryOpenChange={setStoryOpen}
          />
        ) : (
          <h1 className="sr-only">
            {breadcrumbs[breadcrumbs.length - 1]?.label || 'Custom'}
          </h1>
        )}

        <section
          id="recommend"
          className={hasStories ? 'hc-recommend' : 'hc-recommend hc-recommend-flush'}
          aria-labelledby="hc-foryou-title"
        >
          <div className="hc-filterline">
            <h2 id="hc-foryou-title" className="hc-heading">
              For You
            </h2>

            <div
              className="hc-pills"
              role="group"
              aria-label="Custom jewelry category"
              data-testid="high-custom-subcategory-pills"
            >
              <button
                type="button"
                className="hc-pill"
                aria-pressed={selectedSubHandle === null}
                onClick={(event) => {
                  event.currentTarget.scrollIntoView({
                    inline: 'nearest',
                    block: 'nearest',
                  })
                  void handleSelectSubcategory(null)
                }}
              >
                All
              </button>
              {visibleSubcategories.map((child) => (
                <button
                  key={child.id}
                  type="button"
                  className="hc-pill"
                  aria-pressed={selectedSubHandle === child.handle}
                  onClick={(event) => {
                    event.currentTarget.scrollIntoView({
                      inline: 'nearest',
                      block: 'nearest',
                    })
                    void handleSelectSubcategory(child.handle)
                  }}
                >
                  {child.name}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="hc-filter-btn"
              aria-label={
                filterState.activeCount > 0
                  ? `Filters, ${filterState.activeCount} active`
                  : 'Filters'
              }
              aria-expanded={filterDrawerOpen}
              aria-haspopup="dialog"
              data-testid="high-custom-filter-trigger"
              onClick={() => setFilterDrawerOpen(true)}
            >
              <HotTuneIcon className="hc-icon-svg" />
              <span>
                {filterState.activeCount > 0
                  ? `Filters (${filterState.activeCount})`
                  : 'Filters'}
              </span>
            </button>
          </div>

          {activeChips.length > 0 ? (
            <div className="hc-selection">
              {activeChips.map((chip) => (
                <Link
                  key={chip.key}
                  href={chip.clearHref}
                  prefetch={false}
                  className="hc-chip"
                >
                  <span>{chip.label}</span>
                  <X className="h-3 w-3 text-[#555555]" strokeWidth={2} />
                </Link>
              ))}
              {activeChips.length > 1 ? (
                <Link
                  href={basePath}
                  prefetch={false}
                  className="hc-clear-link"
                >
                  Clear filters
                </Link>
              ) : null}
            </div>
          ) : null}

          <WaterfallVideoProvider suspended={storyOpen}>
            {products.length > 0 ? (
              <div
                ref={feedRef}
                className={`hc-feed${switchingCategory ? ' hc-feed-loading' : ''}`}
                style={{ ['--hc-cols' as string]: String(columnCount) }}
                data-testid="high-custom-masonry-feed"
              >
                {masonryColumns.map((colItems, colIdx) => (
                  <div key={`hc-col-${colIdx}`} className="hc-col">
                    {colItems.map(({ product, index, ratio, cssAspectRatio }) => (
                      <HighCustomProductCard
                        key={product.id}
                        product={product}
                        index={index}
                        ratio={ratio}
                        cssAspectRatio={cssAspectRatio}
                        needsAspectProbe={needsWaterfallAspectProbe(
                          product,
                          measuredRatios
                        )}
                        onMediaAspectResolved={handleMediaAspectResolved}
                      />
                    ))}
                  </div>
                ))}
              </div>
            ) : (
              <div className="hc-empty">
                <h3 className="m-0 text-[18px] font-semibold text-[#111111]">
                  No matching custom pieces found
                </h3>
                <p className="mt-2 mb-5 text-[14px] text-[#595959]">
                  Try another category or reset your filters to explore all
                  bespoke designs.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  {selectedSubHandle ? (
                    <button
                      key="show-all"
                      type="button"
                      className="hc-cta"
                      onClick={() => void handleSelectSubcategory(null)}
                    >
                      <span>Show all custom pieces</span>
                    </button>
                  ) : (
                    <Link
                      key="explore-empty"
                      href="/shop"
                      prefetch={false}
                      className="hc-cta"
                    >
                      <span>Explore the shop</span>
                      <HotOutIcon className="hc-icon-svg" />
                    </Link>
                  )}
                </div>
              </div>
            )}
          </WaterfallVideoProvider>

          <div ref={sentinelRef} aria-hidden="true" className="h-1 w-full" />

          <div className="hc-footer-actions">
            {totalCount > 0 ? (
              <p className="hc-count-note">
                <span key={`${products.length}-${totalCount}`}>
                  {`Showing ${products.length} of ${totalCount} custom pieces`}
                </span>
              </p>
            ) : null}

            {loadError ? (
              <button
                key="retry"
                type="button"
                className="hc-cta"
                onClick={() => void loadMore()}
              >
                <span>Retry loading more</span>
              </button>
            ) : hasMore ? (
              <button
                key="load-more"
                type="button"
                className="hc-cta"
                disabled={loadingMore}
                data-testid="high-custom-load-more"
                onClick={() => void loadMore()}
              >
                {loadingMore ? (
                  <span
                    key="loading"
                    className="inline-flex items-center gap-[10px]"
                  >
                    <Loader2
                      aria-hidden="true"
                      className="h-4 w-4 animate-spin"
                    />
                    <span>Loading more…</span>
                  </span>
                ) : (
                  <span key="idle">Load more designs</span>
                )}
              </button>
            ) : (
              <Link
                key="explore-shop"
                href="/shop"
                prefetch={false}
                className="hc-cta"
              >
                <span>Explore the shop</span>
                <HotOutIcon className="hc-icon-svg" />
              </Link>
            )}
          </div>
        </section>
      </div>

      {portalReady && filterDrawerOpen && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="hc-overlay-root hc-drawer-backdrop"
              role="dialog"
              aria-modal="true"
              aria-label="Filter and sort"
              data-testid="high-custom-filter-drawer"
              onClick={(event) => {
                if (event.target === event.currentTarget) {
                  setFilterDrawerOpen(false)
                }
              }}
            >
              <div className="hc-drawer-panel">
                <div className="flex items-center justify-between gap-4 border-b border-[#e8e8e8] px-5 py-4">
                  <div className="min-w-0">
                    <h2 className="m-0 text-sm font-semibold uppercase tracking-[0.06em] text-[#0b0b0b]">
                      Filter &amp; Sort
                    </h2>
                    <p className="mt-0.5 mb-0 text-xs text-[#737373]">
                      Explore categories, drops &amp; offers, and sort order.
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close Filter and Sort"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[#111111] hover:bg-[#f5f5f5] transition-colors"
                    onClick={() => setFilterDrawerOpen(false)}
                  >
                    <HotCloseIcon className="hc-icon-svg" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto px-5 py-5 space-y-7">
                  <div>
                    <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373] mb-3">
                      Sort By
                    </h3>
                    <ul
                      role="list"
                      className="grid grid-cols-1 gap-1.5 list-none m-0 p-0"
                    >
                      {CATALOG_SORT_OPTIONS.map((opt) => {
                        const isSelected = params.sort === opt.value
                        const href = buildCatalogHref(basePath, params, {
                          sort: opt.value,
                          page: undefined,
                        })
                        return (
                          <li key={opt.value}>
                            <Link
                              href={href}
                              prefetch={false}
                              onClick={() => setFilterDrawerOpen(false)}
                              aria-current={isSelected ? 'true' : undefined}
                              className={`flex items-center justify-between gap-2 rounded-[10px] border px-3 py-2 text-[13.5px] no-underline transition-colors ${
                                isSelected
                                  ? 'border-[#111111] bg-[#111111] text-white font-medium'
                                  : 'border-[#ebebeb] bg-white text-[#333333] hover:border-[#111111] hover:text-[#111111]'
                              }`}
                            >
                              <span>{opt.label}</span>
                              <span
                                aria-hidden="true"
                                className={`inline-flex h-4 w-4 items-center justify-center rounded-full border ${
                                  isSelected
                                    ? 'border-white bg-white'
                                    : 'border-[#cccccc] bg-transparent'
                                }`}
                              >
                                {isSelected ? (
                                  <span className="h-1.5 w-1.5 rounded-full bg-[#111111]" />
                                ) : null}
                              </span>
                            </Link>
                          </li>
                        )
                      })}
                    </ul>
                  </div>

                  <div className="border-t border-[#efefef]" />

                  <CatalogFilterList
                    basePath={basePath}
                    params={params}
                    facets={drawerFacets}
                    activeCategoryHandle={selectedSubHandle ?? 'high-custom'}
                    onNavigate={() => setFilterDrawerOpen(false)}
                  />
                </div>

                <div className="border-t border-[#e8e8e8] bg-white px-5 py-4">
                  {filterState.hasResettableQueryFilters ? (
                    <div className="grid grid-cols-2 gap-2.5">
                      <Link
                        href={basePath}
                        prefetch={false}
                        onClick={() => setFilterDrawerOpen(false)}
                        className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#d4d4d4] bg-white px-4 py-2.5 text-[13px] font-medium text-[#111111] no-underline hover:border-[#111111] transition-colors"
                      >
                        <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                        <span>Reset</span>
                      </Link>
                      <Link
                        href="/shop"
                        prefetch={false}
                        onClick={() => setFilterDrawerOpen(false)}
                        className="inline-flex items-center justify-center rounded-full bg-[#111111] px-4 py-2.5 text-[13px] font-medium text-white no-underline hover:bg-[#2a2a2a] transition-colors"
                      >
                        All Categories
                      </Link>
                    </div>
                  ) : (
                    <Link
                      href="/shop"
                      prefetch={false}
                      onClick={() => setFilterDrawerOpen(false)}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-[#111111] bg-white px-4 py-2.5 text-[13px] font-medium text-[#111111] no-underline hover:bg-[#111111] hover:text-white transition-colors"
                    >
                      <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span>All Categories / Reset</span>
                    </Link>
                  )}
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </main>
  )
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, Loader2, Play, SlidersHorizontal, X } from 'lucide-react'
import {
  buildHighCustomFilterHref,
  capExcludeProductIdsForQuery,
  pruneFacetsForFilterDrawer,
  type BreadcrumbItem,
  type CatalogBrowseResult,
  type CatalogProductItem,
  type CategoryNode,
  type HighCustomPinItem,
  type HighCustomPinnedDailyStoryFull,
  type HighCustomPinsResult,
  type ShopBrowseParams,
  type ShopFacets,
} from '../../kit/catalog-shared'
import { canQuerySameOriginStorefrontApi } from '../../kit/contact-channels'
import type { HotStoryVideoItem } from '../../kit/homepage-api'
import { StoryPlayerModal } from '../home/HomepageStoriesSection'
import { CATALOG_SORT_OPTIONS, CatalogFloatingFilter } from './CatalogControls'
import { CatalogDailyStoryCard } from './CatalogDailyStoryCard'
import { CatalogProductCard } from './CatalogProductCard'
import {
  buildHighCustomFeedItems,
  computeCardAspectRatio,
  distributeIntoMasonryColumns,
  getWaterfallFilterState,
  type HighCustomFeedItem,
} from './catalog-layout'

export interface HighCustomHotCatalogViewProps {
  basePath: string
  categoryId: string
  breadcrumbs: readonly BreadcrumbItem[]
  params: ShopBrowseParams
  result: CatalogBrowseResult
  facets: ShopFacets
  subcategories: readonly CategoryNode[]
  initialSubcategoryHandle?: string | null
  stories: readonly HotStoryVideoItem[]
  initialPins: HighCustomPinsResult | null
}

function resolveHotColumnCount(width: number): number {
  if (width >= 1200) return 4
  if (width >= 768) return 3
  return 2
}

function isPinsEligible(params: ShopBrowseParams): boolean {
  return (
    !params.q &&
    !params.tag &&
    !params.collection &&
    !params.feed &&
    params.sort === 'menu_order' &&
    params.page === 1
  )
}

function dailyStoryAspectRatio(story: HighCustomPinnedDailyStoryFull): number {
  const w = story.cover_video_width ?? story.cover_image_width ?? story.full_video_width
  const h = story.cover_video_height ?? story.cover_image_height ?? story.full_video_height
  if (w && h && w > 0 && h > 0) {
    return Math.max(0.56, Math.min(1.5, w / h))
  }
  return 0.75
}

export default function HighCustomHotCatalogView({
  basePath,
  categoryId,
  params,
  result,
  facets,
  subcategories,
  initialSubcategoryHandle = null,
  stories,
  initialPins,
}: HighCustomHotCatalogViewProps) {
  const pinsEligible = isPinsEligible(params)
  const visibleSubcategories = useMemo(
    () =>
      subcategories.filter(
        (c) => c.handle !== 'group-product' && c.handle !== 'uncategorized',
      ),
    [subcategories],
  )

  const [selectedSubHandle, setSelectedSubHandle] = useState<string | null>(
    initialSubcategoryHandle,
  )
  const [pinnedItems, setPinnedItems] = useState<HighCustomPinItem[]>(() =>
    pinsEligible && initialPins?.enabled ? initialPins.items : [],
  )
  const [pinnedProductIds, setPinnedProductIds] = useState<string[]>(() =>
    pinsEligible && initialPins?.enabled && !initialPins.degraded
      ? initialPins.pinned_product_ids
      : [],
  )
  const [products, setProducts] = useState<CatalogProductItem[]>(() => {
    const pinnedSet = new Set(
      pinsEligible && initialPins?.enabled ? initialPins.pinned_product_ids : [],
    )
    return result.products.filter((p) => !pinnedSet.has(p.id))
  })
  const [totalCount, setTotalCount] = useState<number>(result.count)
  const [loadedOffset, setLoadedOffset] = useState<number>(result.products.length)
  const [switching, setSwitching] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false)
  const [viewportWidth, setViewportWidth] = useState(1280)

  // Story Rail state
  const storiesTrackRef = useRef<HTMLDivElement | null>(null)
  const [canStoriesPrev, setCanStoriesPrev] = useState(false)
  const [canStoriesNext, setCanStoriesNext] = useState(stories.length > 1)
  const [activeRailStoryIdx, setActiveRailStoryIdx] = useState<number | null>(null)
  const [seenStoryIds, setSeenStoryIds] = useState<ReadonlySet<string>>(() => new Set())
  const [activeDailyStoryId, setActiveDailyStoryId] = useState<string | null>(null)

  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const loadingMoreRef = useRef(false)

  useEffect(() => {
    if (typeof window === 'undefined') return
    const sync = () => setViewportWidth(window.innerWidth)
    sync()
    window.addEventListener('resize', sync, { passive: true })
    return () => window.removeEventListener('resize', sync)
  }, [])

  const syncStoriesArrows = useCallback(() => {
    const el = storiesTrackRef.current
    if (!el) return
    setCanStoriesPrev(el.scrollLeft >= 2)
    setCanStoriesNext(el.scrollLeft + el.clientWidth < el.scrollWidth - 2)
  }, [])

  useEffect(() => {
    syncStoriesArrows()
    window.addEventListener('resize', syncStoriesArrows, { passive: true })
    return () => window.removeEventListener('resize', syncStoriesArrows)
  }, [syncStoriesArrows, stories.length])

  const activeSubcategory = useMemo(
    () =>
      selectedSubHandle
        ? visibleSubcategories.find((c) => c.handle === selectedSubHandle) ?? null
        : null,
    [selectedSubHandle, visibleSubcategories],
  )
  const activeCategoryId = activeSubcategory?.id ?? categoryId
  const pageSize = Math.max(12, result.limit || 24)

  const feedItems = useMemo<HighCustomFeedItem[]>(
    () => buildHighCustomFeedItems(pinsEligible ? pinnedItems : [], products),
    [pinsEligible, pinnedItems, products],
  )

  const dailyStories = useMemo<HighCustomPinnedDailyStoryFull[]>(
    () =>
      (pinsEligible ? pinnedItems : []).filter(
        (entry): entry is HighCustomPinnedDailyStoryFull => entry.kind === 'daily_story',
      ),
    [pinsEligible, pinnedItems],
  )

  const dailyStoryPlayerItems = useMemo<HotStoryVideoItem[]>(
    () =>
      dailyStories.map((story) => ({
        id: story.id,
        name: story.title || 'Custom Jewelry',
        shortTitle: story.title || 'Custom Jewelry',
        category: story.category || 'Custom',
        categoryUrl: '/product-category/high-custom',
        tones: ['Gold'],
        primaryTone: 'Gold',
        videoUrl: story.full_video_url || story.cover_video_url || '',
        posterUrl: story.cover_image_url || '/_site/images/pendant-crest.svg',
        width: story.full_video_width ?? 720,
        height: story.full_video_height ?? 1280,
        ratio: dailyStoryAspectRatio(story),
        durationSec: story.duration_sec ?? 15,
        durationText: '0:15',
      })),
    [dailyStories],
  )

  const activeDailyStoryIndex = activeDailyStoryId
    ? dailyStories.findIndex((s) => s.id === activeDailyStoryId)
    : -1

  const handleSelectSubcategory = useCallback(
    async (nextSubHandle: string | null) => {
      if (nextSubHandle === selectedSubHandle && !loadMoreError) return

      // On preview hosts without same-origin BFF, cleanly navigate via URL query so SSR renders live data
      if (!canQuerySameOriginStorefrontApi()) {
        const targetHref = buildHighCustomFilterHref(basePath, params, { page: undefined }, nextSubHandle)
        window.location.assign(targetHref)
        return
      }

      setSelectedSubHandle(nextSubHandle)
      setSwitching(true)
      setLoadMoreError(null)

      const nextUrl = buildHighCustomFilterHref(basePath, params, { page: undefined }, nextSubHandle)
      window.history.replaceState(null, '', nextUrl)

      try {
        const subCat = nextSubHandle
          ? visibleSubcategories.find((c) => c.handle === nextSubHandle) ?? null
          : null
        const targetCatId = subCat?.id ?? categoryId

        let nextPins: HighCustomPinItem[] = []
        let nextPinnedIds: string[] = []
        if (pinsEligible) {
          const pinsQs = nextSubHandle ? `?category=${encodeURIComponent(nextSubHandle)}` : ''
          const pinsRes = await fetch(`/shop/api/high-custom-pins${pinsQs}`, {
            headers: { Accept: 'application/json' },
          })
          if (pinsRes.ok) {
            const pinsJson = (await pinsRes.json().catch(() => null)) as HighCustomPinsResult | null
            if (pinsJson?.enabled && Array.isArray(pinsJson.items)) {
              nextPins = pinsJson.items
              nextPinnedIds = Array.isArray(pinsJson.pinned_product_ids)
                ? pinsJson.pinned_product_ids
                : []
            }
          }
        }

        const prodQs = new URLSearchParams()
        prodQs.set('category_id', targetCatId)
        prodQs.set('limit', String(pageSize))
        prodQs.set('offset', '0')
        if (params.sort && params.sort !== 'menu_order') prodQs.set('sort', params.sort)
        if (params.tag) prodQs.set('tag', params.tag)
        if (params.collection) prodQs.set('collection', params.collection)
        if (params.feed) prodQs.set('feed', params.feed)
        if (params.q) prodQs.set('q', params.q)
        const cappedEx = capExcludeProductIdsForQuery(nextPinnedIds)
        if (cappedEx.length > 0) prodQs.set('exclude_product_ids', cappedEx.join(','))

        const prodRes = await fetch(`/shop/api/catalog-products?${prodQs.toString()}`, {
          headers: { Accept: 'application/json' },
        })
        if (!prodRes.ok) throw new Error('Unable to load pieces')
        const prodJson = (await prodRes.json()) as {
          products?: CatalogProductItem[]
          count?: number
        }
        const incoming = Array.isArray(prodJson.products) ? prodJson.products : []
        const pinnedSet = new Set(nextPinnedIds)
        setPinnedItems(nextPins)
        setPinnedProductIds(nextPinnedIds)
        setProducts(incoming.filter((p) => !pinnedSet.has(p.id)))
        setLoadedOffset(incoming.length)
        setTotalCount(
          typeof prodJson.count === 'number' && Number.isFinite(prodJson.count)
            ? prodJson.count
            : incoming.length,
        )
      } catch {
        setLoadMoreError('Unable to load pieces for this category right now.')
      } finally {
        setSwitching(false)
      }
    },
    [
      basePath,
      categoryId,
      loadMoreError,
      pageSize,
      params,
      pinsEligible,
      selectedSubHandle,
      visibleSubcategories,
    ],
  )

  const hasMore = !switching && loadedOffset < totalCount

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || switching || !hasMore || !canQuerySameOriginStorefrontApi()) {
      return
    }
    loadingMoreRef.current = true
    setLoadingMore(true)
    setLoadMoreError(null)
    try {
      const qs = new URLSearchParams()
      qs.set('category_id', activeCategoryId)
      qs.set('limit', String(pageSize))
      qs.set('offset', String(loadedOffset))
      if (params.sort && params.sort !== 'menu_order') qs.set('sort', params.sort)
      if (params.tag) qs.set('tag', params.tag)
      if (params.collection) qs.set('collection', params.collection)
      if (params.feed) qs.set('feed', params.feed)
      if (params.q) qs.set('q', params.q)
      const cappedEx = capExcludeProductIdsForQuery(pinnedProductIds)
      if (cappedEx.length > 0) qs.set('exclude_product_ids', cappedEx.join(','))

      const res = await fetch(`/shop/api/catalog-products?${qs.toString()}`, {
        headers: { Accept: 'application/json' },
      })
      if (!res.ok) throw new Error('Unable to load more pieces.')
      const payload = (await res.json()) as {
        products?: CatalogProductItem[]
        count?: number
      }
      const incoming = Array.isArray(payload.products) ? payload.products : []
      if (typeof payload.count === 'number' && Number.isFinite(payload.count)) {
        setTotalCount(payload.count)
      }
      setLoadedOffset((prev) => prev + incoming.length)
      if (incoming.length > 0) {
        setProducts((prev) => {
          const seen = new Set(prev.map((p) => p.id))
          for (const id of pinnedProductIds) seen.add(id)
          const fresh = incoming.filter((p) => !seen.has(p.id))
          return fresh.length > 0 ? [...prev, ...fresh] : prev
        })
      }
    } catch {
      setLoadMoreError('Unable to load more pieces.')
    } finally {
      loadingMoreRef.current = false
      setLoadingMore(false)
    }
  }, [activeCategoryId, hasMore, loadedOffset, pageSize, params, pinnedProductIds, switching])

  useEffect(() => {
    if (
      !hasMore ||
      loadMoreError ||
      !canQuerySameOriginStorefrontApi() ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return
    }
    const sentinel = sentinelRef.current
    if (!sentinel) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void loadMore()
        }
      },
      { rootMargin: '650px 0px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, loadMore, loadMoreError])

  const columnCount = resolveHotColumnCount(viewportWidth)
  const masonryColumns = useMemo(
    () =>
      distributeIntoMasonryColumns(feedItems, columnCount, (entry) =>
        entry.kind === 'product'
          ? computeCardAspectRatio(entry.product, 'natural').ratio
          : dailyStoryAspectRatio(entry.story),
      ),
    [columnCount, feedItems],
  )

  const gridColsClass =
    columnCount === 2 ? 'grid-cols-2' : columnCount === 3 ? 'grid-cols-3' : 'grid-cols-4'

  const filterState = getWaterfallFilterState(basePath, params)
  const drawerFacets = useMemo(
    () => pruneFacetsForFilterDrawer(facets, params.tag),
    [facets, params.tag],
  )

  const activeChips: Array<{ key: string; label: string; clearHref: string }> = []
  if (params.sort && params.sort !== 'menu_order') {
    const sortLabel =
      CATALOG_SORT_OPTIONS.find((opt) => opt.value === params.sort)?.label ?? params.sort
    activeChips.push({
      key: 'sort',
      label: `Sort: ${sortLabel}`,
      clearHref: buildHighCustomFilterHref(
        basePath,
        params,
        { sort: undefined, page: undefined },
        selectedSubHandle,
      ),
    })
  }
  if (params.tag) {
    const matchedTag =
      facets.hotTags.find((t) => t.slug.toLowerCase() === params.tag?.toLowerCase()) ??
      facets.allTags.find((t) => t.slug.toLowerCase() === params.tag?.toLowerCase())
    activeChips.push({
      key: 'tag',
      label: `Tag: ${matchedTag?.name ?? params.tag}`,
      clearHref: buildHighCustomFilterHref(
        basePath,
        params,
        { tag: undefined, page: undefined },
        selectedSubHandle,
      ),
    })
  }
  if (params.collection) {
    const matchedCol = facets.collections.find(
      (c) => c.slug.toLowerCase() === params.collection?.toLowerCase(),
    )
    activeChips.push({
      key: 'collection',
      label: `Collection: ${matchedCol?.name ?? params.collection}`,
      clearHref: buildHighCustomFilterHref(
        basePath,
        params,
        { collection: undefined, page: undefined },
        selectedSubHandle,
      ),
    })
  }
  if (params.q) {
    activeChips.push({
      key: 'q',
      label: `Search: “${params.q}”`,
      clearHref: buildHighCustomFilterHref(
        basePath,
        params,
        { q: undefined, page: undefined },
        selectedSubHandle,
      ),
    })
  }

  const displayTotal = Math.max(feedItems.length, totalCount + (pinsEligible ? dailyStories.length : 0))
  const nextPageHref = buildHighCustomFilterHref(
    basePath,
    params,
    { page: (params.page || 1) + 1 },
    selectedSubHandle,
  )

  const scrollStories = (dir: -1 | 1) => {
    const track = storiesTrackRef.current
    if (!track) return
    const first = track.children[0] as HTMLElement | undefined
    const step = first ? first.offsetWidth + 14 : 210
    const count = window.innerWidth >= 1024 ? 3 : 2
    track.scrollBy({ left: dir * step * count, behavior: 'smooth' })
  }

  const openRailStory = (idx: number) => {
    const item = stories[idx]
    if (!item) return
    setActiveRailStoryIdx(idx)
    setSeenStoryIds((prev) => {
      if (prev.has(item.id)) return prev
      const next = new Set(prev)
      next.add(item.id)
      return next
    })
  }

  return (
    <div
      className="w-full bg-white text-[#111111] overflow-x-clip"
      data-testid="high-custom-hot-catalog-view"
    >
      <div className="mx-auto max-w-[1340px] px-4 sm:px-5 pt-5 pb-[calc(112px+env(safe-area-inset-bottom,0px))] md:pb-24">
        {/* 1. Trending Now Stories Rail */}
        {stories.length > 0 ? (
          <section
            aria-labelledby="hc-stories-heading"
            data-testid="high-custom-stories-rail"
            data-track-id="case_gallery"
            className="mb-8 sm:mb-10"
          >
            <div className="flex items-center justify-between gap-4 mb-4">
              <h1
                id="hc-stories-heading"
                className="m-0 text-[24px] sm:text-[30px] font-bold tracking-[-0.03em] leading-[1.2] text-[#0B0B0B]"
              >
                Trending Now
              </h1>
              <div className="hidden sm:flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  aria-label="Previous stories"
                  disabled={!canStoriesPrev}
                  onClick={() => scrollStories(-1)}
                  className="grid place-items-center h-9 w-9 rounded-full border border-[#dddddd] bg-white text-[#111111] hover:border-[#0B0B0B] disabled:opacity-35 cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4" strokeWidth={2} />
                </button>
                <button
                  type="button"
                  aria-label="Next stories"
                  disabled={!canStoriesNext}
                  onClick={() => scrollStories(1)}
                  className="grid place-items-center h-9 w-9 rounded-full border border-[#dddddd] bg-white text-[#111111] hover:border-[#0B0B0B] disabled:opacity-35 cursor-pointer"
                >
                  <ChevronRight className="h-4 w-4" strokeWidth={2} />
                </button>
              </div>
            </div>

            <div
              ref={storiesTrackRef}
              onScroll={syncStoriesArrows}
              aria-label="Trending custom jewelry stories"
              className="flex gap-3 sm:gap-3.5 overflow-x-auto no-scrollbar snap-x snap-mandatory overscroll-x-contain"
            >
              {stories.map((video, index) => {
                const isSeen = seenStoryIds.has(video.id)
                return (
                  <button
                    key={video.id}
                    type="button"
                    aria-label={`Watch ${video.name}`}
                    data-testid="hot-story-card"
                    data-track-id="case_item"
                    data-video-id={video.id}
                    onClick={() => openRailStory(index)}
                    className="group relative isolate shrink-0 snap-start w-[44vw] min-w-[152px] max-w-[196px] sm:w-[196px] lg:w-[214px] aspect-[2/3] overflow-hidden rounded-[17px] border-0 p-0 bg-[#161616] text-left text-white cursor-pointer"
                  >
                    <img
                      src={video.posterUrl}
                      alt=""
                      draggable={false}
                      loading={index < 6 ? 'eager' : 'lazy'}
                      decoding="async"
                      className="absolute inset-0 h-full w-full object-cover object-center transition-transform duration-500 ease-out group-hover:scale-105"
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 z-[1] bg-gradient-to-t from-black/75 via-transparent to-black/25"
                    />
                    <span className="absolute inset-x-3 bottom-3.5 z-[2] flex items-center gap-2 text-[14px] font-bold leading-tight tracking-[-0.02em]">
                      <span
                        aria-hidden="true"
                        className={`grid shrink-0 rounded-full p-[2px] ${
                          isSeen
                            ? 'bg-white/45'
                            : 'bg-[linear-gradient(38deg,#ffcb44_5%,#ff5c36_30%,#fc1976_61%,#9736db_90%)]'
                        }`}
                      >
                        <span className="grid h-[26px] w-[26px] place-items-center rounded-full border-[1.4px] border-white bg-[#151515]">
                          <Play className="h-3 w-3 fill-white text-white translate-x-[0.5px]" />
                        </span>
                      </span>
                      <span className="min-w-0 line-clamp-2">{video.shortTitle}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </section>
        ) : (
          <h1 className="sr-only">Custom Fine Jewelry</h1>
        )}

        {/* 2. For You Filter Line & Masonry Feed */}
        <section id="recommend" aria-labelledby="hc-foryou-title" aria-busy={switching}>
          <div className="flex flex-wrap items-center gap-3 sm:gap-5 mb-5">
            <h2
              id="hc-foryou-title"
              className="m-0 text-[22px] sm:text-[28px] font-bold tracking-[-0.03em] leading-[1.2] text-[#0B0B0B] shrink-0"
            >
              For You
            </h2>

            <div
              role="group"
              aria-label="Custom jewelry category"
              data-testid="high-custom-subcategory-pills"
              data-track-id="collection_filter"
              className="flex flex-1 min-w-0 items-center gap-2 overflow-x-auto no-scrollbar py-0.5"
            >
              <button
                type="button"
                data-sub-handle="all"
                aria-pressed={selectedSubHandle === null}
                onClick={() => void handleSelectSubcategory(null)}
                className={`inline-flex h-[36px] shrink-0 items-center justify-center rounded-full px-4 text-[13.5px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  selectedSubHandle === null
                    ? 'bg-[#0B0B0B] text-white'
                    : 'bg-[#f4f4f4] text-[#333333] hover:bg-[#eaeaea]'
                }`}
              >
                All
              </button>
              {visibleSubcategories.map((child) => {
                const active = selectedSubHandle === child.handle
                return (
                  <button
                    key={child.id}
                    type="button"
                    data-sub-handle={child.handle}
                    aria-pressed={active}
                    onClick={() => void handleSelectSubcategory(child.handle)}
                    className={`inline-flex h-[36px] shrink-0 items-center justify-center rounded-full px-4 text-[13.5px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#0B0B0B] text-white'
                        : 'bg-[#f4f4f4] text-[#333333] hover:bg-[#eaeaea]'
                    }`}
                  >
                    {child.name}
                  </button>
                )
              })}
            </div>

            <button
              type="button"
              aria-label={
                filterState.activeCount > 0 ? `Filters, ${filterState.activeCount} active` : 'Filters'
              }
              aria-expanded={filterDrawerOpen}
              aria-haspopup="dialog"
              data-testid="high-custom-filter-trigger"
              data-track-id="collection_filter"
              onClick={() => setFilterDrawerOpen(true)}
              className="ml-auto inline-flex h-[36px] shrink-0 items-center gap-2 rounded-full border border-[#dddddd] bg-white px-4 text-[13.5px] font-medium text-[#111111] hover:border-[#0B0B0B] transition-colors cursor-pointer"
            >
              <SlidersHorizontal className="h-4 w-4" strokeWidth={1.75} />
              <span>
                {filterState.activeCount > 0 ? `Filters (${filterState.activeCount})` : 'Filters'}
              </span>
            </button>
          </div>

          {activeChips.length > 0 ? (
            <div className="mb-4 flex flex-wrap items-center gap-2">
              {activeChips.map((chip) => (
                <a
                  key={chip.key}
                  href={chip.clearHref}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#f4f4f5] border border-[#e5e5e5] px-3 py-1 text-[12.5px] font-medium text-[#111111] no-underline hover:bg-[#e5e5e5]"
                >
                  <span>{chip.label}</span>
                  <X className="h-3 w-3 text-[#555555]" strokeWidth={2} />
                </a>
              ))}
              {activeChips.length > 1 ? (
                <a
                  href={buildHighCustomFilterHref(basePath, {}, {}, selectedSubHandle)}
                  className="text-[12.5px] font-medium text-[#666666] hover:text-[#111111] underline underline-offset-2 ml-1"
                >
                  Clear filters
                </a>
              ) : null}
            </div>
          ) : null}

          {/* Mixed Masonry Feed */}
          <div
            data-testid="high-custom-feed-region"
            data-track-id="case_gallery"
            className={switching ? 'opacity-55 transition-opacity' : 'transition-opacity'}
          >
            {feedItems.length > 0 ? (
              <div
                data-testid="high-custom-masonry-feed"
                className={`grid ${gridColsClass} gap-3 sm:gap-4 lg:gap-5 items-start`}
              >
                {masonryColumns.map((col, colIdx) => (
                  <div key={`hc-col-${colIdx}`} className="flex flex-col gap-6 min-w-0">
                    {col.map(({ item, index, ratio }) =>
                      item.kind === 'product' ? (
                        <CatalogProductCard
                          key={item.key}
                          product={item.product}
                          index={index}
                          variant="high-custom"
                        />
                      ) : (
                        <CatalogDailyStoryCard
                          key={item.key}
                          story={item.story}
                          index={index}
                          ratio={ratio}
                          onOpenStory={setActiveDailyStoryId}
                        />
                      ),
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-[16px] border border-[#e5e5e5] bg-[#f7f6f3] px-6 py-14 text-center space-y-4">
                <h3 className="m-0 text-[18px] font-semibold text-[#111111]">
                  No matching custom pieces found
                </h3>
                <p className="m-0 text-[14px] text-[#595959]">
                  Try another category or reset your filters to explore all bespoke designs.
                </p>
                <div className="pt-1 flex justify-center">
                  {selectedSubHandle ? (
                    <button
                      type="button"
                      onClick={() => void handleSelectSubcategory(null)}
                      className="rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-semibold text-white cursor-pointer"
                    >
                      Show all custom pieces
                    </button>
                  ) : (
                    <a
                      href="/shop"
                      className="inline-flex items-center gap-1.5 rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-semibold text-white no-underline"
                    >
                      <span>Explore the shop</span>
                      <ArrowUpRight className="h-4 w-4" />
                    </a>
                  )}
                </div>
              </div>
            )}
          </div>

          <div ref={sentinelRef} aria-hidden="true" className="h-1 w-full" />

          {/* Footer Count & CTA */}
          <div className="mt-8 flex flex-col items-center justify-center gap-3 text-center">
            {displayTotal > 0 ? (
              <p className="m-0 text-[12.5px] text-[#737373] tabular-nums">
                Showing {feedItems.length.toLocaleString('en-US')} of{' '}
                {displayTotal.toLocaleString('en-US')} custom pieces
              </p>
            ) : null}

            {loadMoreError ? (
              <button
                type="button"
                onClick={() => void loadMore()}
                className="inline-flex h-[44px] items-center justify-center rounded-full bg-[#0B0B0B] px-6 text-[14px] font-semibold text-white hover:bg-[#2a2a2a] cursor-pointer"
              >
                Retry loading more
              </button>
            ) : hasMore ? (
              canQuerySameOriginStorefrontApi() ? (
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                  data-testid="high-custom-load-more"
                  className="inline-flex h-[44px] items-center justify-center gap-2 rounded-full bg-[#0B0B0B] px-6 text-[14px] font-semibold text-white hover:bg-[#2a2a2a] disabled:opacity-50 cursor-pointer"
                >
                  {loadingMore ? (
                    <>
                      <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                      <span>Loading more…</span>
                    </>
                  ) : (
                    <span>Load more designs</span>
                  )}
                </button>
              ) : (
                <a
                  href={nextPageHref}
                  data-testid="high-custom-load-more"
                  className="inline-flex h-[44px] items-center justify-center gap-2 rounded-full bg-[#0B0B0B] px-6 text-[14px] font-semibold text-white no-underline hover:bg-[#2a2a2a]"
                >
                  <span>Load more designs</span>
                </a>
              )
            ) : (
              <a
                href="/shop"
                className="inline-flex h-[44px] items-center justify-center gap-2 rounded-full bg-[#0B0B0B] px-6 text-[14px] font-semibold text-white no-underline hover:bg-[#2a2a2a]"
              >
                <span>Explore the shop</span>
                <ArrowUpRight className="h-4 w-4" />
              </a>
            )}
          </div>
        </section>
      </div>

      {/* Left Slide-Over Filter Drawer (triggered by top-right Filters button; no duplicate floating pill) */}
      <CatalogFloatingFilter
        basePath={basePath}
        params={params}
        facets={drawerFacets}
        activeCategoryHandle={selectedSubHandle ?? 'high-custom'}
        preserveSubHandle={selectedSubHandle}
        open={filterDrawerOpen}
        onOpenChange={setFilterDrawerOpen}
        hideFloatingPill={true}
      />

      {/* Rail Story Full-Screen Modal */}
      {activeRailStoryIdx !== null && stories.length > 0 ? (
        <StoryPlayerModal
          videos={stories}
          activeIndex={activeRailStoryIdx}
          onSelect={openRailStory}
          onClose={() => setActiveRailStoryIdx(null)}
        />
      ) : null}

      {/* Pinned Daily Story Full-Screen Modal */}
      {activeDailyStoryIndex >= 0 && dailyStoryPlayerItems.length > 0 ? (
        <StoryPlayerModal
          videos={dailyStoryPlayerItems}
          activeIndex={activeDailyStoryIndex}
          onSelect={(idx) => {
            const target = dailyStories[idx]
            setActiveDailyStoryId(target ? target.id : null)
          }}
          onClose={() => setActiveDailyStoryId(null)}
        />
      ) : null}
    </div>
  )
}

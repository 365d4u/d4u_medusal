'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { Loader2, RotateCcw, X } from 'lucide-react'
import {
  HOT_STORY_VIDEOS,
  MAX_DEDUP_BACKFILL_ATTEMPTS,
  buildHighCustomFeedItems,
  buildHighCustomFilterHref,
  computeHighCustomDisplayTotal,
  computePillContainerScrollLeft,
  distributeHighCustomFeedColumns,
  fetchCatalogProductsWithBackfill,
  filterVisibleSubcategories,
  isHighCustomPinsEligibleParams,
  resolveHotColumnCount,
  toDailyStoryPlayerItem,
  toDailyStoryWaterfallMediaDimensions,
  type HotStoryVideoItem,
} from '@/content/pages/hot'
import type { BreadcrumbItem } from '@/components/catalog/CatalogBrowseView'
import {
  CATALOG_SORT_OPTIONS,
  CatalogFilterList,
} from '@/components/catalog/CatalogControlsClient'
import { WaterfallVideoProvider } from '@/components/catalog/WaterfallVideoContext'
import {
  capExcludeProductIdsForQuery,
  pruneFacetsForFilterDrawer,
  serializeJsonLd,
  type CatalogBrowseResult,
  type CategoryNode,
  type ShopBrowseParams,
  type ShopFacets,
} from '@/lib/catalog-api'
import type {
  HighCustomPinItem,
  HighCustomPinnedDailyStoryItem,
  HighCustomPinsResult,
} from '@/lib/high-custom-pins-api'
import { buildBreadcrumbListJsonLd } from '@/lib/seo-metadata'
import type { CatalogProductCard } from '@/lib/storefront-api'
import { getWaterfallFilterState } from '@/lib/waterfall-floating-filter'
import {
  needsWaterfallAspectProbe,
  sharedWaterfallAspectCache,
  shouldAcceptRuntimeWaterfallAspectRatio,
  type WaterfallMediaDimensions,
} from '@/lib/waterfall-layout'
import {
  createWaterfallAspectBatcher,
  DEFAULT_ASPECT_REFLOW_BATCH_MS,
  type WaterfallAspectBatcher,
} from '@/lib/waterfall-virtualizer'
import { HighCustomDailyStoryCard } from './HighCustomDailyStoryCard'
import { HighCustomHotStoriesRail } from './HighCustomHotStoriesRail'
import { HighCustomProductCard } from './HighCustomProductCard'
import { HotCloseIcon, HotOutIcon, HotTuneIcon } from './HotIcons'
import { HotStoryPlayer } from './HotStoryPlayer'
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
  initialPins?: HighCustomPinsResult | null
}

const SKELETON_ASPECT_RATIOS = ['4 / 5', '1 / 1', '3 / 4', '5 / 6'] as const

function buildCatalogQueryString(input: {
  categoryId: string
  params: ShopBrowseParams
  excludeProductIds?: readonly string[]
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
  const cappedExcludeIds = capExcludeProductIdsForQuery(input.excludeProductIds)
  if (cappedExcludeIds.length > 0) {
    qs.set('exclude_product_ids', cappedExcludeIds.join(','))
  }
  qs.set('limit', String(input.limit))
  qs.set('offset', String(input.offset))
  return qs.toString()
}

function scrollPillIntoHorizontalView(
  container: HTMLElement | null,
  pill: HTMLElement | null,
  behavior: ScrollBehavior = 'smooth'
): void {
  if (!container || !pill) return
  const cRect = container.getBoundingClientRect()
  const pRect = pill.getBoundingClientRect()
  const nextLeft = computePillContainerScrollLeft({
    containerScrollLeft: container.scrollLeft,
    containerClientWidth: container.clientWidth,
    containerScrollWidth: container.scrollWidth,
    containerLeft: cRect.left,
    pillLeft: pRect.left,
    pillRight: pRect.right,
  })
  if (nextLeft === null || Math.abs(nextLeft - container.scrollLeft) < 1) return
  const resolvedBehavior: ScrollBehavior =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 'auto'
      : behavior
  if (typeof container.scrollTo === 'function') {
    container.scrollTo({ left: nextLeft, behavior: resolvedBehavior })
  } else {
    container.scrollLeft = nextLeft
  }
}

function extractInitialPinState(
  initialPins: HighCustomPinsResult | null | undefined,
  pinsEligible: boolean
): {
  items: HighCustomPinItem[]
  allPinnedProductIds: string[]
  queryExcludedProductIds: string[]
  degraded: boolean
} {
  if (!pinsEligible || !initialPins) {
    return {
      items: [],
      allPinnedProductIds: [],
      queryExcludedProductIds: [],
      degraded: false,
    }
  }
  const degraded = initialPins.degraded === true
  if (!initialPins.enabled) {
    return {
      items: [],
      allPinnedProductIds: [],
      queryExcludedProductIds: [],
      degraded,
    }
  }
  const items = Array.isArray(initialPins.items) ? initialPins.items : []
  const allPinnedProductIds =
    !degraded &&
    items.length > 0 &&
    Array.isArray(initialPins.pinned_product_ids)
      ? initialPins.pinned_product_ids
      : []
  const queryExcludedProductIds =
    capExcludeProductIdsForQuery(allPinnedProductIds)
  return { items, allPinnedProductIds, queryExcludedProductIds, degraded }
}

function filterProductsAgainstPinnedIds(
  products: readonly CatalogProductCard[],
  pinnedProductIds: readonly string[]
): { filtered: CatalogProductCard[]; filteredCount: number } {
  if (pinnedProductIds.length === 0 || products.length === 0) {
    return { filtered: [...products], filteredCount: 0 }
  }
  const pinnedSet = new Set(pinnedProductIds)
  const filtered: CatalogProductCard[] = []
  let filteredCount = 0
  for (const product of products) {
    if (pinnedSet.has(product.id)) {
      filteredCount += 1
      continue
    }
    filtered.push(product)
  }
  return { filtered, filteredCount }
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
  initialPins = null,
}: HighCustomHotCatalogViewProps) {
  const resolvedStories = stories ?? HOT_STORY_VIDEOS
  const hasStories = resolvedStories.length > 0
  const pinsEligible = isHighCustomPinsEligibleParams(params)
  const initialPinState = useMemo(
    () => extractInitialPinState(initialPins, pinsEligible),
    [initialPins, pinsEligible]
  )
  const initialProductPartition = useMemo(
    () =>
      filterProductsAgainstPinnedIds(
        result.products,
        initialPinState.allPinnedProductIds
      ),
    [initialPinState.allPinnedProductIds, result.products]
  )
  const visibleSubcategories = useMemo(
    () => filterVisibleSubcategories(subcategories),
    [subcategories]
  )

  const [selectedSubHandle, setSelectedSubHandle] = useState<string | null>(
    initialSubcategoryHandle
  )
  const [pinnedItems, setPinnedItems] = useState<HighCustomPinItem[]>(
    () => initialPinState.items
  )
  const [allPinnedProductIds, setAllPinnedProductIds] = useState<string[]>(
    () => initialPinState.allPinnedProductIds
  )
  const [queryExcludedProductIds, setQueryExcludedProductIds] = useState<
    string[]
  >(() => initialPinState.queryExcludedProductIds)
  const [pinsDegraded, setPinsDegraded] = useState<boolean>(
    () => initialPinState.degraded
  )
  const [products, setProducts] = useState<CatalogProductCard[]>(
    () => initialProductPartition.filtered
  )
  const [totalCount, setTotalCount] = useState<number>(result.count)
  const [loadedOffset, setLoadedOffset] = useState<number>(
    result.products.length
  )
  const [clientFilteredDuplicates, setClientFilteredDuplicates] =
    useState<number>(() => initialProductPartition.filteredCount)
  const [serverExhausted, setServerExhausted] = useState<boolean>(
    () => result.products.length >= result.count
  )
  const [switchingCategory, setSwitchingCategory] = useState(false)
  const [loadingCatalogProducts, setLoadingCatalogProducts] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [switchError, setSwitchError] = useState<string | null>(null)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  const [railStoryOpen, setRailStoryOpen] = useState(false)
  const [activeDailyStoryId, setActiveDailyStoryId] = useState<string | null>(
    null
  )
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false)
  const [portalReady, setPortalReady] = useState(false)
  const [viewportWidth, setViewportWidth] = useState(1280)
  const [feedWidth, setFeedWidth] = useState(1240)
  const [measuredRatios, setMeasuredRatios] = useState<ReadonlyMap<string, number>>(
    () => new Map()
  )

  const pillsContainerRef = useRef<HTMLDivElement | null>(null)
  const feedRef = useRef<HTMLDivElement | null>(null)
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const switchAbortRef = useRef<AbortController | null>(null)
  const moreAbortRef = useRef<AbortController | null>(null)
  const switchRequestIdRef = useRef(0)
  const moreRequestIdRef = useRef(0)
  const loadingMoreRef = useRef(false)
  const mediaItemByIdRef = useRef<Map<string, WaterfallMediaDimensions>>(
    new Map()
  )
  const measuredRatiosRef = useRef<Map<string, number>>(new Map())

  const activePinnedItems = useMemo(
    () => (pinsEligible ? pinnedItems : []),
    [pinnedItems, pinsEligible]
  )
  const activeAllPinnedProductIds = useMemo(
    () => (pinsEligible ? allPinnedProductIds : []),
    [allPinnedProductIds, pinsEligible]
  )
  const activeQueryExcludedProductIds = useMemo(
    () => (pinsEligible ? queryExcludedProductIds : []),
    [pinsEligible, queryExcludedProductIds]
  )
  const feedItems = useMemo(
    () => buildHighCustomFeedItems(activePinnedItems, products),
    [activePinnedItems, products]
  )
  const dailyStories = useMemo(
    () =>
      activePinnedItems.filter(
        (entry): entry is HighCustomPinnedDailyStoryItem =>
          entry.kind === 'daily_story'
      ),
    [activePinnedItems]
  )
  const dailyStoryPlayerItems = useMemo(
    () => dailyStories.map(toDailyStoryPlayerItem),
    [dailyStories]
  )
  const activeDailyStoryIndex = useMemo(() => {
    if (!activeDailyStoryId) return -1
    return dailyStories.findIndex((story) => story.id === activeDailyStoryId)
  }, [activeDailyStoryId, dailyStories])
  const storyOpen = railStoryOpen || activeDailyStoryIndex >= 0

  // Keep media target lookup map synchronously in sync with current feed items
  mediaItemByIdRef.current = new Map<string, WaterfallMediaDimensions>(
    feedItems.map((entry): [string, WaterfallMediaDimensions] =>
      entry.kind === 'product'
        ? [entry.product.id, entry.product]
        : [entry.story.id, toDailyStoryWaterfallMediaDimensions(entry.story)]
    )
  )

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
    const targets: WaterfallMediaDimensions[] = feedItems.map((entry) =>
      entry.kind === 'product'
        ? entry.product
        : toDailyStoryWaterfallMediaDimensions(entry.story)
    )
    const seeded = sharedWaterfallAspectCache.seedInto(
      targets,
      measuredRatiosRef.current
    )
    if (seeded > 0) {
      setMeasuredRatios(new Map(measuredRatiosRef.current))
    }
  }, [feedItems])

  const handleMediaAspectResolved = useCallback(
    (itemId: string, mediaUrl: string, rawRatio: number) => {
      if (
        !itemId ||
        !mediaUrl ||
        !Number.isFinite(rawRatio) ||
        rawRatio <= 0
      ) {
        return
      }
      const mediaTarget = mediaItemByIdRef.current.get(itemId)
      if (!mediaTarget) return

      const accepted = shouldAcceptRuntimeWaterfallAspectRatio(
        mediaTarget,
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
  const isFeedBusy = switchingCategory || loadingCatalogProducts
  const hasMore =
    !serverExhausted &&
    !switchingCategory &&
    !loadingCatalogProducts &&
    !switchError &&
    loadedOffset < totalCount
  const displayTotalCount = useMemo(
    () =>
      computeHighCustomDisplayTotal({
        feedItemCount: feedItems.length,
        pinnedItemCount: activePinnedItems.length,
        serverTotalCount: totalCount,
        allPinnedProductCount: activeAllPinnedProductIds.length,
        queryExcludedProductCount: activeQueryExcludedProductIds.length,
        clientFilteredDuplicateCount: clientFilteredDuplicates,
        hasMore,
      }),
    [
      activeAllPinnedProductIds.length,
      activePinnedItems.length,
      activeQueryExcludedProductIds.length,
      clientFilteredDuplicates,
      feedItems.length,
      hasMore,
      totalCount,
    ]
  )

  // Sync when server-rendered props change (e.g. sort/tag/collection change from Filters drawer)
  useEffect(() => {
    switchRequestIdRef.current += 1
    moreRequestIdRef.current += 1
    switchAbortRef.current?.abort()
    moreAbortRef.current?.abort()
    setSelectedSubHandle(initialSubcategoryHandle)
    setPinnedItems(initialPinState.items)
    setAllPinnedProductIds(initialPinState.allPinnedProductIds)
    setQueryExcludedProductIds(initialPinState.queryExcludedProductIds)
    setPinsDegraded(initialPinState.degraded)
    setProducts(initialProductPartition.filtered)
    setTotalCount(result.count)
    setLoadedOffset(result.products.length)
    setClientFilteredDuplicates(initialProductPartition.filteredCount)
    setServerExhausted(result.products.length >= result.count)
    setActiveDailyStoryId(null)
    setSwitchError(null)
    setLoadMoreError(null)
    setSwitchingCategory(false)
    setLoadingCatalogProducts(false)
    setLoadingMore(false)
    loadingMoreRef.current = false
  }, [
    initialPinState.allPinnedProductIds,
    initialPinState.degraded,
    initialPinState.items,
    initialPinState.queryExcludedProductIds,
    initialProductPartition.filtered,
    initialProductPartition.filteredCount,
    initialSubcategoryHandle,
    result.count,
    result.products.length,
  ])

  useEffect(() => {
    setPortalReady(true)
  }, [])

  // Deep-link `?sub=<handle>`: scroll active pill into horizontal view inside `.hc-pills` only
  useEffect(() => {
    if (!initialSubcategoryHandle) return
    const container = pillsContainerRef.current
    if (!container) return
    const buttons = Array.from(
      container.querySelectorAll<HTMLElement>('button[data-sub-handle]')
    )
    const activePill =
      buttons.find(
        (btn) => btn.getAttribute('data-sub-handle') === initialSubcategoryHandle
      ) ?? null
    scrollPillIntoHorizontalView(container, activePill, 'auto')
  }, [initialSubcategoryHandle])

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

  // Switch subcategory pill seamlessly via decoupled GET /shop/api/high-custom-pins & /shop/api/catalog-products
  const handleSelectSubcategory = useCallback(
    async (
      nextHandle: string | null,
      options?: { forceFresh?: boolean }
    ) => {
      const hasRecoveryState =
        Boolean(options?.forceFresh) || Boolean(switchError) || pinsDegraded
      if (
        nextHandle === selectedSubHandle &&
        !hasRecoveryState &&
        !switchingCategory &&
        !loadingCatalogProducts
      ) {
        return
      }

      const requestId = ++switchRequestIdRef.current
      moreRequestIdRef.current += 1
      switchAbortRef.current?.abort()
      moreAbortRef.current?.abort()
      aspectBatcherRef.current?.cancel()
      loadingMoreRef.current = false
      setLoadingMore(false)
      setSwitchError(null)
      setLoadMoreError(null)
      setActiveDailyStoryId(null)
      setSelectedSubHandle(nextHandle)

      // Update URL ?sub= cleanly without full-page navigation
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href)
        if (nextHandle) url.searchParams.set('sub', nextHandle)
        else url.searchParams.delete('sub')
        window.history.replaceState(null, '', url.pathname + url.search)
      }

      // Restore initial SSR snapshot ONLY when returning cleanly with zero error/degradation
      const canRestoreInitialSnapshot =
        nextHandle === initialSubcategoryHandle &&
        !hasRecoveryState &&
        !initialPinState.degraded
      if (canRestoreInitialSnapshot) {
        setSwitchingCategory(false)
        setLoadingCatalogProducts(false)
        setPinnedItems(initialPinState.items)
        setAllPinnedProductIds(initialPinState.allPinnedProductIds)
        setQueryExcludedProductIds(initialPinState.queryExcludedProductIds)
        setPinsDegraded(false)
        setProducts(initialProductPartition.filtered)
        setTotalCount(result.count)
        setLoadedOffset(result.products.length)
        setClientFilteredDuplicates(initialProductPartition.filteredCount)
        setServerExhausted(result.products.length >= result.count)
        return
      }

      const forceFresh =
        hasRecoveryState ||
        (nextHandle === initialSubcategoryHandle && initialPinState.degraded)

      const targetChild = nextHandle
        ? visibleSubcategories.find((c) => c.handle === nextHandle) ?? null
        : null
      const targetCategoryId = targetChild?.id ?? categoryId
      const controller = new AbortController()
      switchAbortRef.current = controller
      const isStale = () =>
        controller.signal.aborted || switchRequestIdRef.current !== requestId

      // Immediately clear previous category list & show solid skeleton placeholder
      setPinnedItems([])
      setAllPinnedProductIds([])
      setQueryExcludedProductIds([])
      setPinsDegraded(false)
      setProducts([])
      setTotalCount(0)
      setLoadedOffset(0)
      setClientFilteredDuplicates(0)
      setServerExhausted(false)
      setSwitchingCategory(true)
      setLoadingCatalogProducts(true)

      try {
        let nextPins: HighCustomPinItem[] = []
        let nextAllPinnedIds: string[] = []
        let nextQueryExcludedIds: string[] = []
        let nextPinsDegraded = false

        if (pinsEligible) {
          try {
            const pinsQs = new URLSearchParams()
            if (nextHandle) pinsQs.set('category', nextHandle)
            if (forceFresh) pinsQs.set('fresh', '1')
            const pinsUrl = pinsQs.toString()
              ? `/shop/api/high-custom-pins?${pinsQs.toString()}`
              : '/shop/api/high-custom-pins'
            const pinsRes = await fetch(pinsUrl, {
              method: 'GET',
              headers: { Accept: 'application/json' },
              ...(forceFresh ? { cache: 'no-store' as const } : {}),
              signal: controller.signal,
            })
            if (isStale()) return
            if (pinsRes.ok) {
              const pinsPayload =
                (await pinsRes.json()) as Partial<HighCustomPinsResult>
              if (isStale()) return
              nextPinsDegraded = pinsPayload?.degraded === true
              if (pinsPayload && pinsPayload.enabled === true) {
                nextPins = Array.isArray(pinsPayload.items)
                  ? pinsPayload.items
                  : []
                nextAllPinnedIds =
                  !nextPinsDegraded &&
                  nextPins.length > 0 &&
                  Array.isArray(pinsPayload.pinned_product_ids)
                    ? pinsPayload.pinned_product_ids
                    : []
                nextQueryExcludedIds =
                  capExcludeProductIdsForQuery(nextAllPinnedIds)
              }
            } else {
              nextPinsDegraded = true
            }
          } catch {
            if (isStale()) return
            nextPins = []
            nextAllPinnedIds = []
            nextQueryExcludedIds = []
            nextPinsDegraded = true
          }
        }

        if (isStale()) return

        // Decoupled render: commit pins immediately without waiting for catalog-products
        setPinnedItems(nextPins)
        setAllPinnedProductIds(nextAllPinnedIds)
        setQueryExcludedProductIds(nextQueryExcludedIds)
        setPinsDegraded(nextPinsDegraded)
        if (nextPins.length > 0) {
          setSwitchingCategory(false)
        }

        const fullPinnedSet = new Set(nextAllPinnedIds)
        const backfillResult = await fetchCatalogProductsWithBackfill({
          startOffset: 0,
          limit: pageSize,
          seenProductIds: fullPinnedSet,
          isStale,
          maxBackfillAttempts: MAX_DEDUP_BACKFILL_ATTEMPTS,
          fetchPage: async (offset, limit) => {
            const qs = buildCatalogQueryString({
              categoryId: targetCategoryId,
              params,
              excludeProductIds: nextQueryExcludedIds,
              limit,
              offset,
            })
            const response = await fetch(`/shop/api/catalog-products?${qs}`, {
              method: 'GET',
              headers: { Accept: 'application/json' },
              ...(forceFresh ? { cache: 'no-store' as const } : {}),
              signal: controller.signal,
            })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const payload = (await response.json()) as {
              products?: CatalogProductCard[]
              count?: number
            }
            return {
              products: Array.isArray(payload.products) ? payload.products : [],
              count:
                typeof payload.count === 'number' &&
                Number.isFinite(payload.count)
                  ? payload.count
                  : offset +
                    (Array.isArray(payload.products)
                      ? payload.products.length
                      : 0),
            }
          },
        })

        if (backfillResult.aborted || isStale()) return
        setProducts(backfillResult.freshProducts)
        setTotalCount(backfillResult.totalCount)
        setLoadedOffset(backfillResult.nextOffset)
        setClientFilteredDuplicates(backfillResult.filteredDuplicateCount)
        setServerExhausted(backfillResult.exhausted)
        setSwitchError(null)
      } catch (err) {
        if (isStale()) return
        // Preserve already-rendered pins; record switchError separately from loadMoreError
        setProducts([])
        setTotalCount(0)
        setLoadedOffset(0)
        setClientFilteredDuplicates(0)
        setServerExhausted(false)
        setSwitchError(
          err instanceof Error ? err.message : 'Unable to load products.'
        )
      } finally {
        if (!isStale()) {
          setSwitchingCategory(false)
          setLoadingCatalogProducts(false)
        }
      }
    },
    [
      categoryId,
      initialPinState.allPinnedProductIds,
      initialPinState.degraded,
      initialPinState.items,
      initialPinState.queryExcludedProductIds,
      initialProductPartition.filtered,
      initialProductPartition.filteredCount,
      initialSubcategoryHandle,
      loadingCatalogProducts,
      pageSize,
      params,
      pinsDegraded,
      pinsEligible,
      result.count,
      result.products.length,
      selectedSubHandle,
      switchError,
      switchingCategory,
      visibleSubcategories,
    ]
  )

  // Load next page of real products via GET /shop/api/catalog-products using fixed capped exclusion snapshot
  const loadMore = useCallback(async () => {
    if (
      loadingMoreRef.current ||
      switchingCategory ||
      loadingCatalogProducts ||
      switchError ||
      !hasMore
    ) {
      return
    }
    const activeSwitchId = switchRequestIdRef.current
    const moreId = ++moreRequestIdRef.current
    loadingMoreRef.current = true
    setLoadingMore(true)
    setLoadMoreError(null)
    const controller = new AbortController()
    moreAbortRef.current = controller
    const isStale = () =>
      controller.signal.aborted ||
      switchRequestIdRef.current !== activeSwitchId ||
      moreRequestIdRef.current !== moreId

    try {
      const seenProductIds = new Set<string>(activeAllPinnedProductIds)
      for (const existing of products) {
        seenProductIds.add(existing.id)
      }

      const backfillResult = await fetchCatalogProductsWithBackfill({
        startOffset: loadedOffset,
        limit: pageSize,
        seenProductIds,
        isStale,
        maxBackfillAttempts: MAX_DEDUP_BACKFILL_ATTEMPTS,
        fetchPage: async (offset, limit) => {
          const qs = buildCatalogQueryString({
            categoryId: activeCategoryId,
            params,
            excludeProductIds: activeQueryExcludedProductIds,
            limit,
            offset,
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
          return {
            products: Array.isArray(payload.products) ? payload.products : [],
            count:
              typeof payload.count === 'number' &&
              Number.isFinite(payload.count)
                ? payload.count
                : totalCount,
          }
        },
      })

      if (backfillResult.aborted || isStale()) return
      setTotalCount(backfillResult.totalCount)
      setLoadedOffset(backfillResult.nextOffset)
      setServerExhausted(backfillResult.exhausted)
      if (backfillResult.filteredDuplicateCount > 0) {
        setClientFilteredDuplicates(
          (prev) => prev + backfillResult.filteredDuplicateCount
        )
      }
      if (backfillResult.freshProducts.length > 0) {
        setProducts((prev) => {
          const seen = new Set(prev.map((item) => item.id))
          for (const pinnedId of activeAllPinnedProductIds) {
            seen.add(pinnedId)
          }
          const fresh = backfillResult.freshProducts.filter(
            (item) => !seen.has(item.id)
          )
          return fresh.length > 0 ? [...prev, ...fresh] : prev
        })
      }
    } catch (err) {
      if (!isStale()) {
        setLoadMoreError(
          err instanceof Error ? err.message : 'Unable to load more pieces.'
        )
      }
    } finally {
      if (!isStale()) {
        loadingMoreRef.current = false
        setLoadingMore(false)
      }
    }
  }, [
    activeAllPinnedProductIds,
    activeCategoryId,
    activeQueryExcludedProductIds,
    hasMore,
    loadedOffset,
    loadingCatalogProducts,
    pageSize,
    params,
    products,
    switchError,
    switchingCategory,
    totalCount,
  ])

  // Infinite scroll trigger near bottom of masonry feed (frozen during switchError/loadMoreError/loading)
  useEffect(() => {
    const sentinel = sentinelRef.current
    if (
      !sentinel ||
      !hasMore ||
      switchError ||
      loadMoreError ||
      typeof IntersectionObserver === 'undefined'
    ) {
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
  }, [hasMore, loadMore, loadMoreError, switchError])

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
      distributeHighCustomFeedColumns(
        feedItems,
        columnCount,
        estimatedColWidth,
        isMobile,
        measuredRatios
      ),
    [columnCount, estimatedColWidth, feedItems, isMobile, measuredRatios]
  )

  const handleOpenDailyStory = useCallback((storyId: string) => {
    setActiveDailyStoryId(storyId)
  }, [])

  const handleSelectDailyStoryIndex = useCallback(
    (nextIndex: number) => {
      const target = dailyStories[nextIndex]
      setActiveDailyStoryId(target ? target.id : null)
    },
    [dailyStories]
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
      clearHref: buildHighCustomFilterHref(
        basePath,
        params,
        { sort: undefined, page: undefined },
        selectedSubHandle
      ),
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
      clearHref: buildHighCustomFilterHref(
        basePath,
        params,
        { tag: undefined, page: undefined },
        selectedSubHandle
      ),
    })
  }
  if (params.collection) {
    const matchedCol = facets.collections.find(
      (c) => c.slug.toLowerCase() === params.collection?.toLowerCase()
    )
    activeChips.push({
      key: 'collection',
      label: `Collection: ${matchedCol?.name ?? params.collection}`,
      clearHref: buildHighCustomFilterHref(
        basePath,
        params,
        { collection: undefined, page: undefined },
        selectedSubHandle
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
        selectedSubHandle
      ),
    })
  }
  const clearFiltersHref = buildHighCustomFilterHref(
    basePath,
    {},
    {},
    selectedSubHandle
  )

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
          <div data-behavior-module="first_screen">
            <HighCustomHotStoriesRail
              videos={resolvedStories}
              onStoryOpenChange={setRailStoryOpen}
            />
          </div>
        ) : (
          <h1 className="sr-only">
            {breadcrumbs[breadcrumbs.length - 1]?.label || 'Custom'}
          </h1>
        )}

        <section
          id="recommend"
          className={hasStories ? 'hc-recommend' : 'hc-recommend hc-recommend-flush'}
          aria-labelledby="hc-foryou-title"
          aria-busy={isFeedBusy}
        >
          <div
            className="hc-filterline"
            data-behavior-module={hasStories ? 'high_custom_filter_bar' : 'first_screen'}
          >
            <h2 id="hc-foryou-title" className="hc-heading">
              For You
            </h2>

            <div
              ref={pillsContainerRef}
              className="hc-pills"
              role="group"
              aria-label="Custom jewelry category"
              data-testid="high-custom-subcategory-pills"
              data-track-id="collection_filter"
            >
              <button
                type="button"
                className="hc-pill"
                data-sub-handle="all"
                aria-pressed={selectedSubHandle === null}
                onClick={(event) => {
                  scrollPillIntoHorizontalView(
                    pillsContainerRef.current,
                    event.currentTarget,
                    'smooth'
                  )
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
                  data-sub-handle={child.handle}
                  aria-pressed={selectedSubHandle === child.handle}
                  onClick={(event) => {
                    scrollPillIntoHorizontalView(
                      pillsContainerRef.current,
                      event.currentTarget,
                      'smooth'
                    )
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
              data-track-id="collection_filter"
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
                  href={clearFiltersHref}
                  prefetch={false}
                  className="hc-clear-link"
                >
                  Clear filters
                </Link>
              ) : null}
            </div>
          ) : null}

          {pinsDegraded && !isFeedBusy && !switchError ? (
            <div
              className="hc-featured-notice"
              role="status"
              data-testid="high-custom-featured-notice"
            >
              <span className="hc-featured-notice-text">
                Featured highlights couldn’t load right now. Showing all pieces
                below.
              </span>
              <button
                type="button"
                className="hc-featured-retry-btn"
                data-testid="high-custom-featured-retry"
                onClick={() =>
                  void handleSelectSubcategory(selectedSubHandle, {
                    forceFresh: true,
                  })
                }
              >
                <span>Refresh</span>
              </button>
            </div>
          ) : null}

          <div
            data-testid="high-custom-feed-region"
            data-track-id="case_gallery"
            data-behavior-module="high_custom_feed"
            aria-busy={isFeedBusy}
          >
            <WaterfallVideoProvider suspended={storyOpen}>
              {isFeedBusy && feedItems.length === 0 ? (
                <div
                  ref={feedRef}
                  className="hc-feed hc-skeleton-feed"
                  style={{ ['--hc-cols' as string]: String(columnCount) }}
                  role="status"
                  aria-label="Loading custom pieces"
                  data-testid="high-custom-skeleton-grid"
                >
                  <span className="sr-only">Loading custom pieces…</span>
                  {Array.from({ length: columnCount }, (_, colIdx) => (
                    <div key={`hc-skel-col-${colIdx}`} className="hc-col">
                      {[0, 1].map((slotIdx) => {
                        const aspect =
                          SKELETON_ASPECT_RATIOS[
                            (colIdx + slotIdx * 2) %
                              SKELETON_ASPECT_RATIOS.length
                          ]
                        return (
                          <div
                            key={`hc-skel-${colIdx}-${slotIdx}`}
                            className="hc-tile hc-skeleton-card"
                            aria-hidden="true"
                          >
                            <div
                              className="hc-skeleton-photo"
                              style={{ aspectRatio: aspect }}
                            />
                            <div className="hc-skeleton-line hc-skeleton-line-title" />
                            <div className="hc-skeleton-line hc-skeleton-line-sub" />
                          </div>
                        )
                      })}
                    </div>
                  ))}
                </div>
              ) : feedItems.length > 0 ? (
                <div
                  ref={feedRef}
                  className="hc-feed"
                  style={{ ['--hc-cols' as string]: String(columnCount) }}
                  data-testid="high-custom-masonry-feed"
                >
                  {masonryColumns.map((colItems, colIdx) => (
                    <div key={`hc-col-${colIdx}`} className="hc-col">
                      {colItems.map(({ item, index, ratio, cssAspectRatio }) =>
                        item.kind === 'product' ? (
                          <HighCustomProductCard
                            key={item.key}
                            product={item.product}
                            index={index}
                            ratio={ratio}
                            cssAspectRatio={cssAspectRatio}
                            needsAspectProbe={needsWaterfallAspectProbe(
                              item.product,
                              measuredRatios
                            )}
                            onMediaAspectResolved={handleMediaAspectResolved}
                          />
                        ) : (
                          <HighCustomDailyStoryCard
                            key={item.key}
                            story={item.story}
                            index={index}
                            ratio={ratio}
                            cssAspectRatio={cssAspectRatio}
                            needsAspectProbe={needsWaterfallAspectProbe(
                              toDailyStoryWaterfallMediaDimensions(item.story),
                              measuredRatios
                            )}
                            onMediaAspectResolved={handleMediaAspectResolved}
                            onOpenStory={handleOpenDailyStory}
                          />
                        )
                      )}
                    </div>
                  ))}
                </div>
              ) : switchError ? (
                <div
                  className="hc-switch-error hc-switch-error-standalone"
                  role="alert"
                  data-testid="high-custom-switch-error"
                >
                  <h3 className="m-0 text-[18px] font-semibold text-[#111111]">
                    <span>Couldn’t load pieces right now</span>
                  </h3>
                  <p className="mt-2 mb-5 text-[14px] text-[#595959]">
                    <span>
                      Please try again or choose another category to continue
                      browsing.
                    </span>
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      key="retry-switch-empty"
                      type="button"
                      className="hc-cta"
                      data-testid="high-custom-retry-switch"
                      onClick={() =>
                        void handleSelectSubcategory(selectedSubHandle, {
                          forceFresh: true,
                        })
                      }
                    >
                      <span>Retry</span>
                    </button>
                  </div>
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

            {loadingCatalogProducts && feedItems.length > 0 ? (
              <div
                className="hc-products-loading"
                role="status"
                data-testid="high-custom-products-loading"
              >
                <Loader2
                  aria-hidden="true"
                  className="h-4 w-4 animate-spin text-[#44403c]"
                />
                <span>Loading more custom pieces…</span>
              </div>
            ) : null}

            {switchError && feedItems.length > 0 ? (
              <div
                className="hc-switch-error"
                role="alert"
                data-testid="high-custom-switch-error"
              >
                <p className="m-0 text-[14px] text-[#44403c]">
                  <span>
                    Couldn’t load more pieces for this category right now.
                  </span>
                </p>
                <button
                  key="retry-switch-inline"
                  type="button"
                  className="hc-cta"
                  data-testid="high-custom-retry-switch"
                  onClick={() =>
                    void handleSelectSubcategory(selectedSubHandle, {
                      forceFresh: true,
                    })
                  }
                >
                  <span>Retry</span>
                </button>
              </div>
            ) : null}
          </div>

          <div ref={sentinelRef} aria-hidden="true" className="h-1 w-full" />

          <div
            className="hc-footer-actions"
            data-behavior-module="high_custom_footer_actions"
          >
            {!isFeedBusy &&
            !switchError &&
            (totalCount > 0 || activePinnedItems.length > 0) ? (
              <p className="hc-count-note">
                <span key={`${feedItems.length}-${displayTotalCount}`}>
                  {`Showing ${feedItems.length} of ${displayTotalCount} custom pieces`}
                </span>
              </p>
            ) : null}

            {switchError || isFeedBusy ? null : loadMoreError ? (
              <button
                key="retry"
                type="button"
                className="hc-cta"
                data-testid="high-custom-retry-load-more"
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
                        const href = buildHighCustomFilterHref(
                          basePath,
                          params,
                          { sort: opt.value, page: undefined },
                          selectedSubHandle
                        )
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
                    preserveSubHandle={selectedSubHandle}
                    onNavigate={() => setFilterDrawerOpen(false)}
                  />
                </div>

                <div className="border-t border-[#e8e8e8] bg-white px-5 py-4">
                  {filterState.hasResettableQueryFilters ? (
                    <div className="grid grid-cols-2 gap-2.5">
                      <Link
                        href={clearFiltersHref}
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
      {activeDailyStoryIndex >= 0 && dailyStoryPlayerItems.length > 0 ? (
        <HotStoryPlayer
          videos={dailyStoryPlayerItems}
          activeIndex={activeDailyStoryIndex}
          defaultMuted={false}
          onSelect={handleSelectDailyStoryIndex}
          onClose={() => setActiveDailyStoryId(null)}
        />
      ) : null}
    </main>
  )
}

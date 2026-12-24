'use client'

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { AlertTriangle, Clock, RefreshCw, ShieldAlert } from 'lucide-react'
import type {
  CatalogProductSummary,
  LandingPreviewQuery,
  LandingPreviewSnapshotResponse,
  LandingResolvedBlock,
  LandingSort,
} from '../../../../../packages/contracts/src/landing.ts'
import { CategoryWaterfallGrid } from '@/components/catalog/CategoryWaterfallGrid'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { SiteHeader } from '@/components/layout/SiteHeader'
import type { ShopBrowseParams } from '@/lib/catalog-api'
import {
  buildLandingPreviewApiUrl,
  computeNextPollBackoffMs,
  consumeLandingReturnState,
  formatLandingExpiryCountdown,
  formatLandingUpdatedTime,
  LANDING_PREVIEW_POLL_INTERVAL_MS,
  mapLandingSummaryToWaterfallCard,
  pollLandingPreviewOnce,
  saveLandingReturnState,
} from '@/lib/landing-preview-client'
import type {
  CatalogProductCard,
  NavMenuItem,
  TopAnnouncement,
} from '@/lib/storefront-api'
import { LandingStoriesSection } from './LandingStoriesSection'

export interface LandingPreviewClientProps {
  initialSnapshot: LandingPreviewSnapshotResponse
  adminHandoffUrl: string
  navItems: NavMenuItem[]
  announcements: TopAnnouncement[]
}

const SORT_LABELS: Record<LandingSort, string> = {
  featured: '默认推荐',
  date: '最新上架',
  price_asc: '价格从低到高',
  price_desc: '价格从高到低',
}

type WaterfallBlock = Extract<LandingResolvedBlock, { type: 'waterfall' }>

function findFirstWaterfallBlock(
  blocks: readonly LandingResolvedBlock[]
): WaterfallBlock | null {
  for (const block of blocks) {
    if (block.type === 'waterfall') return block
  }
  return null
}

function mapLandingSortToShopSort(sort: LandingSort): ShopBrowseParams['sort'] {
  if (sort === 'date') return 'date'
  if (sort === 'price_asc') return 'price'
  if (sort === 'price_desc') return 'price-desc'
  return 'menu_order'
}

export function LandingPreviewClient({
  initialSnapshot,
  adminHandoffUrl,
  navItems,
  announcements,
}: LandingPreviewClientProps) {
  const initialWaterfall = findFirstWaterfallBlock(initialSnapshot.blocks)

  const [snapshot, setSnapshot] = useState<LandingPreviewSnapshotResponse>(initialSnapshot)
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null)
  const [selectedTagId, setSelectedTagId] = useState<string | null>(null)
  const [selectedSort, setSelectedSort] = useState<LandingSort>(
    initialWaterfall?.sort ?? 'featured'
  )
  const [restoredProducts, setRestoredProducts] = useState<CatalogProductCard[] | null>(null)
  const [restoredTotalCount, setRestoredTotalCount] = useState<number | null>(null)
  const [isFilterLoading, setIsFilterLoading] = useState(false)
  const [networkWarning, setNetworkWarning] = useState<string | null>(null)
  const [countdownText, setCountdownText] = useState(() =>
    formatLandingExpiryCountdown(initialSnapshot.draft.expires_at)
  )
  const [blockedState, setBlockedState] = useState<{
    status: 403 | 410
    code: string
  } | null>(null)

  const loadedPagesRef = useRef(1)
  const etagRef = useRef<string | null>(initialSnapshot.etag || null)
  const queryRef = useRef<LandingPreviewQuery>({
    waterfall_page: 1,
    waterfall_limit: initialWaterfall?.limit ?? 24,
    waterfall_sort: initialWaterfall?.sort ?? 'featured',
  })
  const consecutiveErrorsRef = useRef(0)
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pollAbortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  const draftId = snapshot.draft.draft_id
  const activeWaterfall = useMemo(
    () => findFirstWaterfallBlock(snapshot.blocks),
    [snapshot.blocks]
  )
  const waterfallLimit = activeWaterfall?.limit ?? 24

  // Keep queryRef in sync with active filter/sort state
  useEffect(() => {
    queryRef.current = {
      waterfall_page: 1,
      waterfall_limit: waterfallLimit,
      waterfall_sort: selectedSort,
      ...(selectedCategoryId ? { waterfall_category_id: selectedCategoryId } : {}),
      ...(selectedTagId ? { waterfall_tag_id: selectedTagId } : {}),
    }
  }, [selectedCategoryId, selectedSort, selectedTagId, waterfallLimit])

  // Update expiry countdown every 30 seconds
  useEffect(() => {
    setCountdownText(formatLandingExpiryCountdown(snapshot.draft.expires_at))
    const timer = window.setInterval(() => {
      setCountdownText(formatLandingExpiryCountdown(snapshot.draft.expires_at))
    }, 30_000)
    return () => window.clearInterval(timer)
  }, [snapshot.draft.expires_at])

  // Persist return state before full-page navigation to public PDP
  const persistReturnState = useCallback(
    (anchorProductId: string | null) => {
      saveLandingReturnState({
        draft_id: draftId,
        filter: {
          category_id: selectedCategoryId,
          tag_id: selectedTagId,
        },
        sort: selectedSort,
        loadedPages: loadedPagesRef.current,
        scrollY: typeof window !== 'undefined' ? window.scrollY : 0,
        anchorProductId,
      })
    },
    [draftId, selectedCategoryId, selectedSort, selectedTagId]
  )

  const handleStoryBeforeNavigate = useCallback(
    (product: CatalogProductSummary) => {
      persistReturnState(product.id)
    },
    [persistReturnState]
  )

  const handleWaterfallProductNavigate = useCallback(
    (product: CatalogProductCard) => {
      persistReturnState(product.id)
    },
    [persistReturnState]
  )

  // Restore saved filter, sort, loaded pages, and scroll position when returning from PDP
  useEffect(() => {
    const saved = consumeLandingReturnState(draftId)
    if (!saved) return

    let cancelled = false
    const restore = async () => {
      setSelectedCategoryId(saved.filter.category_id)
      setSelectedTagId(saved.filter.tag_id)
      setSelectedSort(saved.sort)
      loadedPagesRef.current = saved.loadedPages

      const baseQuery: LandingPreviewQuery = {
        waterfall_limit: waterfallLimit,
        waterfall_sort: saved.sort,
        ...(saved.filter.category_id
          ? { waterfall_category_id: saved.filter.category_id }
          : {}),
        ...(saved.filter.tag_id ? { waterfall_tag_id: saved.filter.tag_id } : {}),
      }

      const needsFetch =
        saved.loadedPages > 1 ||
        saved.filter.category_id !== null ||
        saved.filter.tag_id !== null ||
        saved.sort !== (initialWaterfall?.sort ?? 'featured')

      if (needsFetch) {
        setIsFilterLoading(true)
        try {
          const allProducts: CatalogProductCard[] = []
          const seenIds = new Set<string>()
          let latestSnapshot: LandingPreviewSnapshotResponse | null = null
          let latestTotal = 0

          for (let page = 1; page <= saved.loadedPages; page += 1) {
            const url = buildLandingPreviewApiUrl(draftId, {
              ...baseQuery,
              waterfall_page: page,
            })
            const res = await fetch(url, {
              method: 'GET',
              headers: {
                Accept: 'application/json',
                'x-d4u-preview-mode': '1',
              },
              credentials: 'same-origin',
              cache: 'no-store',
            })
            if (cancelled) return
            if (res.status === 401) {
              window.location.replace(adminHandoffUrl)
              return
            }
            if (res.status === 403 || res.status === 410) {
              setBlockedState({
                status: res.status,
                code: res.status === 410 ? 'DRAFT_GONE' : 'LANDING_FORBIDDEN',
              })
              return
            }
            if (!res.ok) break
            const data = (await res.json()) as LandingPreviewSnapshotResponse
            latestSnapshot = data
            const wf = findFirstWaterfallBlock(data.blocks)
            if (wf) {
              latestTotal = wf.total_count
              for (const item of wf.products) {
                if (seenIds.has(item.id)) continue
                seenIds.add(item.id)
                allProducts.push(
                  mapLandingSummaryToWaterfallCard(item, {
                    hidePrice: data.stale_over_60s,
                  })
                )
              }
            }
          }

          if (!cancelled && latestSnapshot) {
            etagRef.current = latestSnapshot.etag || null
            setSnapshot(latestSnapshot)
            setRestoredProducts(allProducts)
            setRestoredTotalCount(latestTotal)
          }
        } catch {
          // Keep initial snapshot on restore error
        } finally {
          if (!cancelled) setIsFilterLoading(false)
        }
      }

      if (!cancelled && saved.scrollY > 0) {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            window.scrollTo({ top: saved.scrollY, behavior: 'auto' })
          })
        })
      }
    }

    void restore()
    return () => {
      cancelled = true
    }
  }, [adminHandoffUrl, draftId, initialWaterfall?.sort, waterfallLimit])

  // Fetch page 1 when filter or sort changes interactively
  const applyWaterfallQuery = useCallback(
    async (next: {
      categoryId: string | null
      tagId: string | null
      sort: LandingSort
    }) => {
      setSelectedCategoryId(next.categoryId)
      setSelectedTagId(next.tagId)
      setSelectedSort(next.sort)
      loadedPagesRef.current = 1
      setIsFilterLoading(true)

      const query: LandingPreviewQuery = {
        waterfall_page: 1,
        waterfall_limit: waterfallLimit,
        waterfall_sort: next.sort,
        ...(next.categoryId ? { waterfall_category_id: next.categoryId } : {}),
        ...(next.tagId ? { waterfall_tag_id: next.tagId } : {}),
      }

      const outcome = await pollLandingPreviewOnce({
        draftId,
        etag: null,
        query,
      })

      if (!mountedRef.current) return
      setIsFilterLoading(false)

      if (outcome.kind === 'unauthorized') {
        window.location.replace(adminHandoffUrl)
        return
      }
      if (outcome.kind === 'blocked') {
        setBlockedState({ status: outcome.status, code: outcome.code })
        return
      }
      if (outcome.kind === 'updated') {
        etagRef.current = outcome.snapshot.etag || null
        setRestoredProducts(null)
        setRestoredTotalCount(null)
        setSnapshot(outcome.snapshot)
        setNetworkWarning(null)
      } else if (outcome.kind === 'error') {
        setNetworkWarning('网络波动，已保留上个版本')
      }
    },
    [adminHandoffUrl, draftId, waterfallLimit]
  )

  // Protected paginated loader injected into CategoryWaterfallGrid
  const fetchProtectedWaterfallPage = useCallback(
    async (input: {
      page: number
      limit: number
      offset: number
      signal: AbortSignal
    }): Promise<{ products: CatalogProductCard[]; count: number }> => {
      const url = buildLandingPreviewApiUrl(draftId, {
        waterfall_page: input.page,
        waterfall_limit: input.limit,
        waterfall_sort: selectedSort,
        ...(selectedCategoryId ? { waterfall_category_id: selectedCategoryId } : {}),
        ...(selectedTagId ? { waterfall_tag_id: selectedTagId } : {}),
      })

      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'x-d4u-preview-mode': '1',
        },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: input.signal,
      })

      if (response.status === 401) {
        window.location.replace(adminHandoffUrl)
        throw new Error('Unauthorized')
      }
      if (response.status === 403 || response.status === 410) {
        setBlockedState({
          status: response.status,
          code: response.status === 410 ? 'DRAFT_GONE' : 'LANDING_FORBIDDEN',
        })
        throw new Error('Blocked')
      }
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }

      const data = (await response.json()) as LandingPreviewSnapshotResponse
      const wf = findFirstWaterfallBlock(data.blocks)
      if (!wf) {
        return { products: [], count: 0 }
      }
      return {
        products: wf.products.map((item) =>
          mapLandingSummaryToWaterfallCard(item, {
            hidePrice: data.stale_over_60s,
          })
        ),
        count: wf.total_count,
      }
    },
    [adminHandoffUrl, draftId, selectedCategoryId, selectedSort, selectedTagId]
  )

  // 2-second visible-tab conditional polling with ETag, backoff, instant resume, and 410/403 teardown
  useEffect(() => {
    mountedRef.current = true
    if (blockedState !== null) return

    let stopped = false

    const clearScheduled = () => {
      if (pollTimerRef.current !== null) {
        clearTimeout(pollTimerRef.current)
        pollTimerRef.current = null
      }
      pollAbortRef.current?.abort()
      pollAbortRef.current = null
    }

    const scheduleNext = (delayMs: number) => {
      if (stopped || (typeof document !== 'undefined' && document.hidden)) return
      if (pollTimerRef.current !== null) clearTimeout(pollTimerRef.current)
      pollTimerRef.current = setTimeout(() => {
        pollTimerRef.current = null
        void runPollTick()
      }, delayMs)
    }

    const runPollTick = async () => {
      if (stopped || (typeof document !== 'undefined' && document.hidden)) return
      const controller = new AbortController()
      pollAbortRef.current = controller

      const outcome = await pollLandingPreviewOnce({
        draftId,
        etag: etagRef.current,
        query: queryRef.current,
        signal: controller.signal,
      })

      if (stopped || !mountedRef.current) return

      if (outcome.kind === 'not_modified') {
        consecutiveErrorsRef.current = 0
        setNetworkWarning(null)
        scheduleNext(LANDING_PREVIEW_POLL_INTERVAL_MS)
        return
      }

      if (outcome.kind === 'updated') {
        consecutiveErrorsRef.current = 0
        setNetworkWarning(null)
        etagRef.current = outcome.snapshot.etag || null
        setRestoredProducts(null)
        setRestoredTotalCount(null)
        setSnapshot(outcome.snapshot)
        scheduleNext(LANDING_PREVIEW_POLL_INTERVAL_MS)
        return
      }

      if (outcome.kind === 'unauthorized') {
        stopped = true
        clearScheduled()
        window.location.replace(adminHandoffUrl)
        return
      }

      if (outcome.kind === 'blocked') {
        stopped = true
        clearScheduled()
        setBlockedState({ status: outcome.status, code: outcome.code })
        return
      }

      consecutiveErrorsRef.current += 1
      setNetworkWarning('网络波动，已保留上个版本')
      scheduleNext(computeNextPollBackoffMs(consecutiveErrorsRef.current))
    }

    const handleVisibilityChange = () => {
      if (stopped) return
      if (document.hidden) {
        clearScheduled()
      } else {
        clearScheduled()
        void runPollTick()
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    if (!document.hidden) {
      scheduleNext(LANDING_PREVIEW_POLL_INTERVAL_MS)
    }

    return () => {
      stopped = true
      mountedRef.current = false
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      clearScheduled()
    }
  }, [adminHandoffUrl, blockedState, draftId])

  // Immediate full-page teardown when revoked (410) or forbidden (403)
  if (blockedState) {
    const isForbidden = blockedState.status === 403
    return (
      <main
        data-testid="landing-preview-blocked"
        data-blocked-status={blockedState.status}
        className="min-h-screen bg-[#FFFFFF] text-[#111111] flex items-center justify-center px-4 py-12"
      >
        <div className="w-full max-w-[440px] rounded-xl border border-[#E5E5E5] bg-[#FFFFFF] p-7 sm:p-8 space-y-4">
          <div className="flex items-center justify-between border-b border-[#E5E5E5] pb-4">
            <span className="text-[15px] font-semibold tracking-[0.08em] uppercase text-[#0B0B0B]">
              365D4U
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#F6F6F6] border border-[#E5E5E5] px-3 py-1 text-[11px] font-medium text-[#111111]">
              <ShieldAlert className="h-3.5 w-3.5" strokeWidth={1.75} />
              受保护预览
            </span>
          </div>
          <h1 className="m-0 text-[20px] font-semibold tracking-[-0.01em] text-[#0B0B0B]">
            {isForbidden ? '访问权限已变更' : '此预览链接已失效'}
          </h1>
          <p className="m-0 text-[14px] leading-relaxed text-[#444444]">
            {isForbidden
              ? '当前账号已不再具备查看该落地页预览的权限，页面内容已停止展示。'
              : '该落地页预览链接已被撤销或已超过有效期，页面内容已停止展示。'}
          </p>
        </div>
      </main>
    )
  }

  const resolvedAnnouncements: TopAnnouncement[] =
    announcements.length > 0
      ? announcements
      : snapshot.config.navigation.announcements.map((a) => ({
          text: a.text,
          href: a.href,
        }))

  const displayTitle = snapshot.title || snapshot.draft.page_key
  const updatedTimeLabel = formatLandingUpdatedTime(snapshot.data_as_of)

  return (
    <div
      data-testid="landing-preview-shell"
      data-draft-id={draftId}
      data-revision={snapshot.draft.revision}
      data-product-revision={snapshot.draft.product_revision}
      className="min-h-screen flex flex-col bg-[#FFFFFF] text-[#111111]"
    >
      {/* Compact solid monochrome preview status bar */}
      <div
        role="region"
        aria-label="预览状态栏"
        data-testid="landing-preview-status-bar"
        className="w-full bg-[#0B0B0B] text-[#FFFFFF] border-b border-[#222222]"
      >
        <div className="mx-auto max-w-[1340px] px-4 sm:px-5 lg:px-6 py-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-[12px]">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FFFFFF] text-[#0B0B0B] px-2.5 py-0.5 text-[11px] font-semibold leading-none shrink-0">
              草稿预览
            </span>
            <span className="font-medium text-[#FFFFFF] truncate max-w-[200px] sm:max-w-[320px]">
              {displayTitle}
            </span>
            <span
              data-testid="landing-preview-version"
              className="inline-flex items-center rounded-full border border-[#333333] bg-[#1A1A1A] px-2 py-0.5 text-[11px] font-medium text-[#E5E5E5] tabular-nums"
            >
              v{snapshot.draft.revision}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[#CCCCCC] tabular-nums">
            <span className="inline-flex items-center gap-1">
              <RefreshCw className="h-3 w-3 text-[#A3A3A3]" strokeWidth={1.75} />
              <span>更新于 {updatedTimeLabel}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3 w-3 text-[#A3A3A3]" strokeWidth={1.75} />
              <span>{countdownText}</span>
            </span>
            {networkWarning ? (
              <span
                role="status"
                data-testid="landing-preview-network-warning"
                className="inline-flex items-center gap-1 rounded-full bg-[#2A2210] border border-[#785A1A] px-2.5 py-0.5 text-[11px] font-medium text-[#FDE68A]"
              >
                <AlertTriangle className="h-3 w-3" strokeWidth={1.75} />
                {networkWarning}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-[11px] text-[#E5E5E5]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#FFFFFF]" />
                实时同步中
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Prominent stale_over_60s alert banner */}
      {snapshot.stale_over_60s ? (
        <div
          role="alert"
          data-testid="landing-preview-stale-banner"
          className="w-full bg-[#F6F6F6] border-b border-[#111111] text-[#111111]"
        >
          <div className="mx-auto max-w-[1340px] px-4 sm:px-5 lg:px-6 py-2.5 flex items-center gap-2 text-[13px] font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0 text-[#111111]" strokeWidth={1.75} />
            <span>商品信息更新中，暂隐实时价格与购买入口</span>
          </div>
        </div>
      ) : null}

      {/* Authentic Storefront Header in read-only preview mode */}
      <SiteHeader
        announcement={resolvedAnnouncements[0]}
        announcements={resolvedAnnouncements}
        navItems={navItems}
        previewMode
      />

      {/* Main landing page blocks */}
      <main className="flex-1 flex flex-col bg-[#FFFFFF]" data-clarity-mask="true">
        {snapshot.title || snapshot.description ? (
          <header className="mx-auto w-full max-w-[1340px] px-4 sm:px-5 lg:px-6 pt-7 sm:pt-9 pb-2">
            {snapshot.title ? (
              <h1 className="m-0 text-[26px] sm:text-[34px] font-semibold tracking-[-0.025em] text-[#0B0B0B] leading-tight">
                {snapshot.title}
              </h1>
            ) : null}
            {snapshot.description ? (
              <p className="m-0 mt-2 max-w-[680px] text-[14.5px] sm:text-[15.5px] leading-relaxed text-[#555555]">
                {snapshot.description}
              </p>
            ) : null}
          </header>
        ) : null}

        {snapshot.blocks.map((block, blockIndex) => {
          if (block.type === 'stories') {
            return (
              <LandingStoriesSection
                key={`stories-${blockIndex}`}
                title={block.title}
                items={block.items}
                staleOver60s={snapshot.stale_over_60s}
                onBeforeNavigate={handleStoryBeforeNavigate}
              />
            )
          }

          const mappedProducts =
            restoredProducts ??
            block.products.map((item) =>
              mapLandingSummaryToWaterfallCard(item, {
                hidePrice: snapshot.stale_over_60s,
              })
            )
          const effectiveTotalCount = restoredTotalCount ?? block.total_count
          const browseParams: ShopBrowseParams = {
            page: 1,
            limit: block.limit,
            sort: mapLandingSortToShopSort(selectedSort),
            tag: selectedTagId ?? undefined,
          }
          const hasActiveFilter =
            selectedCategoryId !== null ||
            selectedTagId !== null ||
            selectedSort !== (initialWaterfall?.sort ?? 'featured')
          const syncKey = `r${snapshot.draft.revision}-p${snapshot.draft.product_revision}-${snapshot.stale_over_60s ? 'stale' : 'fresh'}-${selectedCategoryId ?? 'all'}-${selectedTagId ?? 'all'}-${selectedSort}-${restoredProducts ? restoredProducts.length : block.products.length}`

          return (
            <section
              key={`waterfall-${blockIndex}`}
              aria-label={block.title || '推荐商品'}
              data-testid="landing-waterfall-section"
              className="mx-auto w-full max-w-[1340px] px-4 sm:px-5 lg:px-6 pt-6 sm:pt-8 pb-14"
            >
              <div className="flex flex-col gap-4 mb-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-baseline gap-2.5">
                    <h2 className="m-0 text-[20px] sm:text-[24px] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
                      {block.title || '推荐单品'}
                    </h2>
                    <span className="text-[12.5px] text-[#737373] tabular-nums">
                      共 {effectiveTotalCount.toLocaleString('en-US')} 件
                    </span>
                  </div>

                  {block.enable_filters && block.filters.sorts.length > 0 ? (
                    <div className="flex items-center gap-2">
                      <label
                        htmlFor={`landing-sort-${blockIndex}`}
                        className="text-[12px] text-[#595959]"
                      >
                        排序
                      </label>
                      <select
                        id={`landing-sort-${blockIndex}`}
                        data-testid="landing-waterfall-sort"
                        value={selectedSort}
                        disabled={isFilterLoading}
                        onChange={(e) => {
                          const nextSort = e.target.value as LandingSort
                          void applyWaterfallQuery({
                            categoryId: selectedCategoryId,
                            tagId: selectedTagId,
                            sort: nextSort,
                          })
                        }}
                        className="rounded-full border border-[#E5E5E5] bg-[#FFFFFF] px-3.5 py-1.5 text-[12.5px] font-medium text-[#111111] focus:border-[#111111] focus:outline-none cursor-pointer"
                      >
                        {block.filters.sorts.map((sortOption) => (
                          <option key={sortOption} value={sortOption}>
                            {SORT_LABELS[sortOption] || sortOption}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null}
                </div>

                {block.enable_filters &&
                (block.filters.categories.length > 0 ||
                  block.filters.tags.length > 0) ? (
                  <div className="flex flex-col gap-2.5">
                    {block.filters.categories.length > 0 ? (
                      <div
                        data-testid="landing-category-filters"
                        className="flex flex-wrap items-center gap-2"
                      >
                        <button
                          type="button"
                          disabled={isFilterLoading}
                          onClick={() =>
                            void applyWaterfallQuery({
                              categoryId: null,
                              tagId: selectedTagId,
                              sort: selectedSort,
                            })
                          }
                          className={`rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors cursor-pointer ${
                            selectedCategoryId === null
                              ? 'bg-[#111111] text-[#FFFFFF] border border-[#111111]'
                              : 'bg-[#FFFFFF] text-[#111111] border border-[#E5E5E5] hover:border-[#111111]'
                          }`}
                        >
                          全部类目
                        </button>
                        {block.filters.categories.map((cat) => {
                          const active = selectedCategoryId === cat.id
                          return (
                            <button
                              key={cat.id}
                              type="button"
                              disabled={isFilterLoading}
                              onClick={() =>
                                void applyWaterfallQuery({
                                  categoryId: active ? null : cat.id,
                                  tagId: selectedTagId,
                                  sort: selectedSort,
                                })
                              }
                              className={`rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors cursor-pointer ${
                                active
                                  ? 'bg-[#111111] text-[#FFFFFF] border border-[#111111]'
                                  : 'bg-[#FFFFFF] text-[#111111] border border-[#E5E5E5] hover:border-[#111111]'
                              }`}
                            >
                              {cat.name}
                            </button>
                          )
                        })}
                      </div>
                    ) : null}

                    {block.filters.tags.length > 0 ? (
                      <div
                        data-testid="landing-tag-filters"
                        className="flex flex-wrap items-center gap-1.5"
                      >
                        {block.filters.tags.map((tag) => {
                          const active = selectedTagId === tag.id
                          return (
                            <button
                              key={tag.id}
                              type="button"
                              disabled={isFilterLoading}
                              onClick={() =>
                                void applyWaterfallQuery({
                                  categoryId: selectedCategoryId,
                                  tagId: active ? null : tag.id,
                                  sort: selectedSort,
                                })
                              }
                              className={`rounded-full px-3 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                                active
                                  ? 'bg-[#111111] text-[#FFFFFF] border border-[#111111]'
                                  : 'bg-[#F6F6F6] text-[#333333] border border-[#E5E5E5] hover:border-[#111111]'
                              }`}
                            >
                              #{tag.value}
                            </button>
                          )
                        })}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {mappedProducts.length === 0 ? (
                <div
                  data-testid="landing-waterfall-empty"
                  className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] px-6 py-14 text-center space-y-3"
                >
                  <p className="m-0 text-[15px] font-medium text-[#111111]">
                    当前筛选条件下暂无可展示商品
                  </p>
                  <p className="m-0 text-[13px] text-[#595959]">
                    可切换其他类目、标签或重置筛选条件查看全部推荐商品。
                  </p>
                  {hasActiveFilter ? (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() =>
                          void applyWaterfallQuery({
                            categoryId: null,
                            tagId: null,
                            sort: initialWaterfall?.sort ?? 'featured',
                          })
                        }
                        className="inline-flex items-center justify-center rounded-full bg-[#111111] px-5 py-2 text-[12.5px] font-medium text-[#FFFFFF] hover:bg-[#2B2B2B] transition-colors cursor-pointer"
                      >
                        重置筛选
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : (
                <CategoryWaterfallGrid
                  categoryId={selectedCategoryId}
                  basePath={`/preview/landing/${encodeURIComponent(draftId)}`}
                  params={browseParams}
                  initialProducts={mappedProducts}
                  initialPage={1}
                  pageSize={block.limit}
                  totalCount={effectiveTotalCount}
                  previewMode
                  hidePriceAndCta={snapshot.stale_over_60s}
                  onProductNavigate={handleWaterfallProductNavigate}
                  onLoadedPageCountChange={(pages) => {
                    loadedPagesRef.current = pages
                  }}
                  fetchPage={fetchProtectedWaterfallPage}
                  syncKey={syncKey}
                />
              )}
            </section>
          )
        })}
      </main>

      <SiteFooter previewMode />
    </div>
  )
}

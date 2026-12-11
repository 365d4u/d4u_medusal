'use client'

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import Link from 'next/link'
import { Loader2 } from 'lucide-react'
import {
  buildCatalogHref,
  type ShopBrowseParams,
} from '@/lib/catalog-api'
import type { CatalogProductCard } from '@/lib/storefront-api'
import {
  appendMasonryColumns,
  computeWaterfallAspectRatio,
  distributeMasonryColumns,
  getWaterfallColumnCount,
  type MasonryLayoutState,
} from '@/lib/waterfall-layout'
import { WaterfallProductCard } from './WaterfallProductCard'
import { WaterfallVideoProvider } from './WaterfallVideoContext'

export interface CategoryWaterfallGridProps {
  categoryId: string
  basePath: string
  params: ShopBrowseParams
  initialProducts: CatalogProductCard[]
  initialPage: number
  pageSize: number
  totalCount: number
}

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

function detectClientColumnCount(): 2 | 3 | 4 {
  if (typeof window === 'undefined') return 4
  if (typeof window.matchMedia === 'function') {
    if (window.matchMedia('(min-width: 1024px)').matches) return 4
    if (window.matchMedia('(min-width: 768px)').matches) return 3
    return 2
  }
  return getWaterfallColumnCount(window.innerWidth)
}

/**
 * Multi-column shortest-bin masonry waterfall for `/product-category/[...slug]`:
 * - SSR renders flat CSS grid with exact `aspect-ratio` matching Row 1 coordinates (0 jump)
 * - Client hydrates via `useLayoutEffect` + `matchMedia` into 2 / 3 / 4 flex-column bins
 * - Append-stable "Load More" fetches `/shop/api/catalog-products` and appends onto shortest
 *   columns without ever reshuffling already-rendered cards above
 * - Progressive `<a href="?page=...">` fallback preserved for crawlers and `?page=N` bookmarks
 */
export function CategoryWaterfallGrid({
  categoryId,
  basePath,
  params,
  initialProducts,
  initialPage,
  pageSize,
  totalCount: initialTotalCount,
}: CategoryWaterfallGridProps) {
  const [hydrated, setHydrated] = useState(false)
  const [columnCount, setColumnCount] = useState<2 | 3 | 4>(4)
  const [products, setProducts] = useState<CatalogProductCard[]>(initialProducts)
  const [totalCount, setTotalCount] = useState<number>(initialTotalCount)
  const [layoutState, setLayoutState] = useState<MasonryLayoutState<CatalogProductCard>>(
    () => distributeMasonryColumns(initialProducts, 4)
  )
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  const productsRef = useRef(products)
  productsRef.current = products
  const loadingRef = useRef(false)

  // Synchronize column count cleanly before first paint on hydration and on breakpoint changes
  useIsomorphicLayoutEffect(() => {
    const syncColumns = () => {
      const nextCols = detectClientColumnCount()
      setColumnCount((prev) => {
        if (prev !== nextCols) {
          setLayoutState(distributeMasonryColumns(productsRef.current, nextCols))
          return nextCols
        }
        return prev
      })
    }

    syncColumns()
    setHydrated(true)

    if (typeof window.matchMedia !== 'function') return
    const desktopMq = window.matchMedia('(min-width: 1024px)')
    const tabletMq = window.matchMedia('(min-width: 768px)')
    desktopMq.addEventListener?.('change', syncColumns)
    tabletMq.addEventListener?.('change', syncColumns)
    return () => {
      desktopMq.removeEventListener?.('change', syncColumns)
      tabletMq.removeEventListener?.('change', syncColumns)
    }
  }, [])

  const initialOffset = (Math.max(1, initialPage) - 1) * pageSize
  const loadedEndOffset = initialOffset + products.length
  const hasMore = loadedEndOffset < totalCount
  const nextPageNumber = Math.floor(loadedEndOffset / pageSize) + 1
  const nextPageHref = buildCatalogHref(basePath, params, { page: nextPageNumber })

  const handleLoadMore = async (event: MouseEvent<HTMLAnchorElement>) => {
    // Allow modifier clicks (open in new tab) to follow the progressive href natively
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return
    }
    event.preventDefault()
    if (loadingRef.current || !hasMore) return

    loadingRef.current = true
    setLoadingMore(true)
    setLoadError(null)

    try {
      const qs = new URLSearchParams()
      qs.set('category_id', categoryId)
      if (params.sort && params.sort !== 'menu_order') {
        qs.set('sort', params.sort)
      }
      if (params.tag) qs.set('tag', params.tag)
      if (params.collection) qs.set('collection', params.collection)
      if (params.feed) qs.set('feed', params.feed)
      if (params.q) qs.set('q', params.q)
      qs.set('limit', String(pageSize))
      qs.set('offset', String(loadedEndOffset))

      const response = await fetch(`/shop/api/catalog-products?${qs.toString()}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }

      const payload = (await response.json()) as {
        products?: CatalogProductCard[]
        count?: number
      }

      const incoming = Array.isArray(payload.products) ? payload.products : []
      const nextTotal =
        typeof payload.count === 'number' && Number.isFinite(payload.count)
          ? payload.count
          : totalCount

      setTotalCount(nextTotal)

      if (incoming.length > 0) {
        const existingIds = new Set(productsRef.current.map((p) => p.id))
        const uniqueIncoming = incoming.filter((item) => !existingIds.has(item.id))
        if (uniqueIncoming.length > 0) {
          setProducts((prev) => [...prev, ...uniqueIncoming])
          setLayoutState((prev) => appendMasonryColumns(prev, uniqueIncoming))
        }
      } else {
        // Upstream returned empty batch; cap totalCount so button stops cleanly
        setTotalCount(loadedEndOffset)
      }
    } catch {
      setLoadError('Unable to load additional pieces right now. Please try again.')
    } finally {
      loadingRef.current = false
      setLoadingMore(false)
    }
  }

  const shownRangeText =
    initialPage > 1
      ? `Showing ${initialOffset + 1}–${loadedEndOffset} of ${totalCount.toLocaleString('en-US')}`
      : `Showing ${products.length.toLocaleString('en-US')} of ${totalCount.toLocaleString('en-US')}`

  return (
    <WaterfallVideoProvider>
      <div
        data-waterfall-grid="true"
        data-waterfall-hydrated={hydrated ? 'true' : 'false'}
        data-waterfall-columns={columnCount}
      >
        {!hydrated ? (
          /* Zero-jump SSR grid: Row 1 matches hydrated shortest-column bins identically */
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-4 lg:gap-5 items-start">
            {products.map((product, index) => (
              <div key={product.id} className="min-w-0">
                <WaterfallProductCard
                  product={product}
                  index={index}
                  aspect={computeWaterfallAspectRatio(product)}
                  priority={index < 4}
                />
              </div>
            ))}
          </div>
        ) : (
          /* Hydrated multi-column masonry bins (append-stable, zero CSS column-count glitches) */
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-4 lg:gap-5 items-start">
            {layoutState.columns.map((columnEntries, colIdx) => (
              <div
                key={`col-${colIdx}`}
                data-waterfall-column={colIdx}
                className="flex flex-col gap-3.5 sm:gap-4 lg:gap-5 min-w-0"
              >
                {columnEntries.map((entry) => (
                  <WaterfallProductCard
                    key={entry.item.id}
                    product={entry.item}
                    index={entry.index}
                    aspect={entry.aspect}
                    priority={entry.index < 4}
                  />
                ))}
              </div>
            ))}
          </div>
        )}

        {/* Load More Footer with progressive SEO fallback link */}
        <div className="mt-10 pt-6 border-t border-[#ececec] flex flex-col items-center gap-3 text-center">
          {loadError ? (
            <p role="alert" className="m-0 text-[13px] text-[#b91c1c]">
              {loadError}
            </p>
          ) : null}

          {hasMore ? (
            <a
              href={nextPageHref}
              onClick={handleLoadMore}
              data-waterfall-load-more="true"
              aria-busy={loadingMore}
              className={`inline-flex items-center justify-center gap-2.5 rounded-full border px-6 py-2.5 text-[13.5px] font-medium no-underline transition-colors ${
                loadingMore
                  ? 'border-[#d4d4d4] bg-[#f8f9fa] text-[#555555] cursor-wait'
                  : 'border-[#111111] bg-[#111111] text-white hover:bg-[#2a2a2a]'
              }`}
            >
              {loadingMore ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
                  <span>Loading More Pieces…</span>
                </>
              ) : (
                <>
                  <span>Load More Pieces</span>
                  <span className="text-[12px] opacity-80 tabular-nums">
                    · {shownRangeText}
                  </span>
                </>
              )}
            </a>
          ) : totalCount > 0 ? (
            <p className="m-0 text-[13px] text-[#737373] tabular-nums">
              {shownRangeText} pieces
            </p>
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

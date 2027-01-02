import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import {
  buildCatalogHref,
  type CatalogProductItem,
  type ShopBrowseParams,
} from '../../kit/catalog-shared'
import { canQuerySameOriginStorefrontApi } from '../../kit/contact-channels'
import { CatalogProductCard } from './CatalogProductCard'
import {
  computeCardAspectRatio,
  distributeIntoMasonryColumns,
  getWaterfallColumnCount,
  getWaterfallGapClass,
  resolveProductCardStyle,
  type CollectionColumns,
  type CollectionDensity,
  type CollectionLayoutMode,
  type CollectionPaginationMode,
  type ProductCardStyleInput,
} from './catalog-layout'

export interface CatalogProductGridProps {
  basePath: string
  categoryId?: string | null
  params: ShopBrowseParams
  initialProducts: readonly CatalogProductItem[]
  initialPage: number
  pageSize: number
  totalCount: number
  layoutMode?: CollectionLayoutMode
  columns?: Partial<CollectionColumns>
  density?: CollectionDensity
  paginationMode?: CollectionPaginationMode
  cardStyle?: ProductCardStyleInput
  excludedProductIds?: readonly string[]
}

export function CatalogProductGrid({
  basePath,
  categoryId = null,
  params,
  initialProducts,
  initialPage,
  pageSize,
  totalCount,
  layoutMode = 'waterfall',
  columns,
  density = 'balanced',
  paginationMode = 'infinite_scroll',
  cardStyle,
  excludedProductIds = [],
}: CatalogProductGridProps) {
  const excludedSet = useMemo(() => new Set(excludedProductIds), [excludedProductIds])
  const [products, setProducts] = useState<CatalogProductItem[]>(() =>
    initialProducts.filter((p) => !excludedSet.has(p.id)),
  )
  const [count, setCount] = useState<number>(totalCount)
  const [loadedOffset, setLoadedOffset] = useState<number>(
    (Math.max(1, initialPage) - 1) * pageSize + initialProducts.length,
  )
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [viewportWidth, setViewportWidth] = useState(1280)
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const loadingRef = useRef(false)

  useEffect(() => {
    setProducts(initialProducts.filter((p) => !excludedSet.has(p.id)))
    setCount(totalCount)
    setLoadedOffset((Math.max(1, initialPage) - 1) * pageSize + initialProducts.length)
    setLoadError(null)
  }, [initialProducts, totalCount, initialPage, pageSize, excludedSet])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const sync = () => setViewportWidth(window.innerWidth)
    sync()
    window.addEventListener('resize', sync, { passive: true })
    return () => window.removeEventListener('resize', sync)
  }, [])

  const resolvedStyle = useMemo(() => resolveProductCardStyle(cardStyle), [cardStyle])
  const colCount = getWaterfallColumnCount(viewportWidth, columns)
  const gapClass = getWaterfallGapClass(density)
  const hasMore = loadedOffset < count
  const nextPageNumber = Math.floor(loadedOffset / Math.max(1, pageSize)) + 1
  const nextPageHref = buildCatalogHref(basePath, params, { page: nextPageNumber })
  const prevPageHref =
    initialPage > 1
      ? buildCatalogHref(basePath, params, { page: initialPage - 1 > 1 ? initialPage - 1 : undefined })
      : null

  const loadMoreLive = useCallback(async () => {
    if (loadingRef.current || !hasMore || !canQuerySameOriginStorefrontApi()) return
    loadingRef.current = true
    setLoadingMore(true)
    setLoadError(null)

    try {
      const qs = new URLSearchParams()
      if (categoryId) qs.set('category_id', categoryId)
      if (params.sort && params.sort !== 'menu_order') qs.set('sort', params.sort)
      if (params.tag) qs.set('tag', params.tag)
      if (params.collection) qs.set('collection', params.collection)
      if (params.feed) qs.set('feed', params.feed)
      if (params.q) qs.set('q', params.q)
      qs.set('limit', String(pageSize))
      qs.set('offset', String(loadedOffset))

      const res = await fetch(`/shop/api/catalog-products?${qs.toString()}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
      if (!res.ok) throw new Error('Unable to load more pieces right now.')
      const payload = (await res.json()) as {
        products?: CatalogProductItem[]
        count?: number
      }
      const incoming = Array.isArray(payload.products) ? payload.products : []
      if (typeof payload.count === 'number' && Number.isFinite(payload.count)) {
        setCount(payload.count)
      }
      setLoadedOffset((prev) => prev + incoming.length)
      if (incoming.length > 0) {
        setProducts((prev) => {
          const seen = new Set(prev.map((item) => item.id))
          for (const ex of excludedSet) seen.add(ex)
          const fresh = incoming.filter((item) => item && !seen.has(item.id))
          return fresh.length > 0 ? [...prev, ...fresh] : prev
        })
      }
    } catch {
      setLoadError('Unable to load more pieces right now.')
    } finally {
      loadingRef.current = false
      setLoadingMore(false)
    }
  }, [categoryId, excludedSet, hasMore, loadedOffset, pageSize, params])

  // Seamless infinite scroll on production origin when enabled
  useEffect(() => {
    if (
      paginationMode !== 'infinite_scroll' ||
      !hasMore ||
      loadError ||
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
          void loadMoreLive()
        }
      },
      { rootMargin: '600px 0px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, loadError, loadMoreLive, paginationMode])

  const masonryColumns = useMemo(() => {
    if (layoutMode === 'grid') return null
    return distributeIntoMasonryColumns(
      products,
      colCount,
      (product) => computeCardAspectRatio(product, resolvedStyle.aspect_ratio).ratio,
    )
  }, [colCount, layoutMode, products, resolvedStyle.aspect_ratio])

  const gridColsClass =
    colCount === 1
      ? 'grid-cols-1'
      : colCount === 2
        ? 'grid-cols-2'
        : colCount === 3
          ? 'grid-cols-3'
          : colCount === 5
            ? 'grid-cols-5'
            : 'grid-cols-4'

  if (products.length === 0) {
    return (
      <div className="rounded-[16px] border border-[#e5e5e5] bg-[#f8f9fa] px-6 py-14 text-center space-y-4">
        <h2 className="m-0 text-[20px] font-semibold text-[#111111]">
          No matching jewelry found
        </h2>
        <p className="m-0 mx-auto max-w-md text-[14px] text-[#595959] leading-[1.6]">
          Try adjusting your filters or explore our signature custom pendants, iced chains, and
          ready-to-ship drops.
        </p>
        <div className="pt-2 flex flex-wrap items-center justify-center gap-2.5">
          <a
            href="/shop"
            className="rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-medium text-white no-underline hover:bg-[#2a2a2a] transition-colors"
          >
            Browse Full Catalog
          </a>
          <a
            href="/contact"
            className="rounded-full border border-[#d4d4d4] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#111111] no-underline hover:border-[#0B0B0B] transition-colors"
          >
            Request Custom Piece
          </a>
        </div>
      </div>
    )
  }

  return (
    <div className="w-full min-w-0">
      {layoutMode === 'grid' || !masonryColumns ? (
        <div
          data-testid="catalog-product-grid"
          className={`grid ${gridColsClass} ${gapClass} items-start`}
        >
          {products.map((product, index) => (
            <CatalogProductCard
              key={product.id}
              product={product}
              index={index}
              cardStyle={resolvedStyle}
            />
          ))}
        </div>
      ) : (
        <div
          data-testid="catalog-product-grid"
          className={`grid ${gridColsClass} ${gapClass} items-start`}
        >
          {masonryColumns.map((col, colIdx) => (
            <div key={`col-${colIdx}`} className="flex flex-col gap-5 sm:gap-6 min-w-0">
              {col.map(({ item, index }) => (
                <CatalogProductCard
                  key={item.id}
                  product={item}
                  index={index}
                  cardStyle={resolvedStyle}
                />
              ))}
            </div>
          ))}
        </div>
      )}

      <div ref={sentinelRef} aria-hidden="true" className="h-1 w-full" />

      {/* Pagination / Load More Footer */}
      <div className="mt-8 flex flex-col items-center justify-center gap-3 text-center">
        {count > 0 ? (
          <p className="m-0 text-[12.5px] text-[#737373] tabular-nums">
            Showing {products.length.toLocaleString('en-US')} of {count.toLocaleString('en-US')}{' '}
            {count === 1 ? 'piece' : 'pieces'}
          </p>
        ) : null}

        {loadError ? (
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <span className="text-[13px] text-[#595959]">{loadError}</span>
            <button
              type="button"
              onClick={() => void loadMoreLive()}
              className="rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13px] font-medium text-white hover:bg-[#2a2a2a] transition-colors cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : hasMore ? (
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {prevPageHref ? (
              <a
                href={prevPageHref}
                className="rounded-full border border-[#d4cdc2] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#111111] no-underline hover:border-[#0B0B0B] transition-colors"
              >
                Previous Page
              </a>
            ) : null}
            {canQuerySameOriginStorefrontApi() ? (
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadMoreLive()}
                className="inline-flex items-center gap-2 rounded-full bg-[#0B0B0B] px-6 py-2.5 text-[13.5px] font-semibold text-white hover:bg-[#2a2a2a] disabled:opacity-50 transition-colors cursor-pointer"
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
                className="inline-flex items-center gap-2 rounded-full bg-[#0B0B0B] px-6 py-2.5 text-[13.5px] font-semibold text-white no-underline hover:bg-[#2a2a2a] transition-colors"
              >
                Next Page →
              </a>
            )}
          </div>
        ) : prevPageHref ? (
          <a
            href={prevPageHref}
            className="rounded-full border border-[#d4cdc2] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#111111] no-underline hover:border-[#0B0B0B] transition-colors"
          >
            ← Previous Page
          </a>
        ) : null}
      </div>
    </div>
  )
}

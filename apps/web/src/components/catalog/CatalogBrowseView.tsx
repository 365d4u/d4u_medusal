import Link from 'next/link'
import { X } from 'lucide-react'
import { StorefrontMediaPlaybackProvider } from '@/components/storefront/StorefrontMediaPlaybackProvider'
import { CatalogSearchTracker } from '@/components/tracking/CatalogSearchTracker'
import { CategoryWaterfallGrid } from './CategoryWaterfallGrid'
import { WaterfallFloatingFilterClient } from './WaterfallFloatingFilterClient'
import { CatalogToolbarClient, type CatalogFilterConfig } from './CatalogControlsClient'
import type {
  CatalogCardStyleInput,
  CollectionColumns,
  CollectionDensity,
  CollectionLayoutMode,
  CollectionPaginationMode,
} from '@/lib/waterfall-layout'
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

export interface BreadcrumbItem {
  label: string
  href?: string
}

export interface CatalogBrowseViewProps {
  basePath: string
  title: string
  breadcrumbs: BreadcrumbItem[]
  params: ShopBrowseParams
  result: CatalogBrowseResult
  facets: ShopFacets
  subcategories?: CategoryNode[]
  activeCategoryHandle?: string | null
  topSlot?: React.ReactNode
  categoryId?: string | null
  layoutMode?: CollectionLayoutMode
  columns?: Partial<CollectionColumns>
  density?: CollectionDensity
  paginationMode?: CollectionPaginationMode
  cardStyle?: CatalogCardStyleInput
  filterConfig?: CatalogFilterConfig
  excludedProductIds?: readonly string[]
  previewMode?: boolean
}

/**
 * Single unified full-width masonry waterfall presentation & interaction engine
 * shared across `/shop`, `/product-category/[...slug]`, and `/search`:
 * - Full-width 1300px canvas (`max-w-[1340px] px-4 sm:px-5`), zero desktop sidebar
 * - Compact header, optional search bar / subcategory pills, slim count + Sort bar
 * - Virtualized fixed-slot DOM-recycling masonry waterfall + seamless infinite scroll
 * - Always-reachable bottom-center floating `Filter & Sort` pill & Radix slide-over drawer
 */
export function CatalogBrowseView({
  basePath,
  title,
  breadcrumbs,
  params,
  result,
  facets,
  subcategories = [],
  activeCategoryHandle = null,
  topSlot,
  categoryId = null,
  layoutMode,
  columns,
  density,
  paginationMode,
  cardStyle,
  filterConfig,
  excludedProductIds,
  previewMode = false,
}: CatalogBrowseViewProps) {
  const activeChips: Array<{ key: string; label: string; clearHref: string }> = []

  if (params.q) {
    activeChips.push({
      key: 'q',
      label: `Search: “${params.q}”`,
      clearHref: buildCatalogHref(basePath, params, { q: undefined, page: undefined }),
    })
  }
  if (params.feed) {
    const feedNames = {
      fresh: 'Fresh Drops',
      flash: 'Flash Sale',
      live: 'Live Sale',
    } as const
    activeChips.push({
      key: 'feed',
      label: feedNames[params.feed],
      clearHref: buildCatalogHref(basePath, params, {
        feed: undefined,
        page: undefined,
      }),
    })
  }
  if (params.category && !basePath.startsWith('/product-category/')) {
    activeChips.push({
      key: 'category',
      label: `Category: ${result.resolvedCategory?.name ?? params.category}`,
      clearHref: buildCatalogHref(basePath, params, {
        category: undefined,
        page: undefined,
      }),
    })
  }
  if (params.tag) {
    const matchedTag =
      facets.hotTags.find((t) => t.slug.toLowerCase() === params.tag?.toLowerCase()) ??
      facets.allTags.find((t) => t.slug.toLowerCase() === params.tag?.toLowerCase())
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

  const drawerFacets = pruneFacetsForFilterDrawer(facets, params.tag)
  const breadcrumbJsonLd = buildBreadcrumbListJsonLd(breadcrumbs, basePath)

  return (
    <StorefrontMediaPlaybackProvider>
      <main id="main-content" className="w-full bg-white text-[#111111]">
      {breadcrumbJsonLd ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbJsonLd) }}
        />
      ) : null}
      <div className="mx-auto max-w-[1340px] px-4 sm:px-5 pt-3 pb-[calc(112px+env(safe-area-inset-bottom,0px))] sm:pt-5 md:pb-28">
        {params.q ? (
          <CatalogSearchTracker
            query={params.q}
            pageType={basePath === '/shop' ? 'shop_search' : 'search_results'}
          />
        ) : null}

        <div data-behavior-module={previewMode ? undefined : 'first_screen'}>
          {/* Minimalist Compact Page Header */}
          <header className="mb-2.5 sm:mb-4">
            <h1 className="m-0 text-[24px] sm:text-[32px] font-semibold tracking-[-0.02em] leading-[1.15] text-[#111111] min-w-0 truncate">
              {title}
            </h1>
          </header>

          {topSlot ? <div className="mb-3 sm:mb-4">{topSlot}</div> : null}

          {/* Subcategory Quick-Pills (Category Pages) */}
          {subcategories.length > 0 ? (
            <div className="mb-2.5 sm:mb-3.5 flex flex-wrap items-center gap-1.5 sm:gap-2">
              {subcategories.map((child) => (
                <Link
                  key={child.id}
                  href={child.href}
                  prefetch={false}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#e5e5e5] bg-[#f8f9fa] px-3.5 py-1 sm:px-4 sm:py-1.5 text-[12.5px] sm:text-[13px] font-medium text-[#111111] no-underline hover:border-[#111111] hover:bg-white transition-colors"
                >
                  <span>{child.name}</span>
                  {child.count !== null && child.count > 0 ? (
                    <span className="text-[11.5px] text-[#737373] tabular-nums">
                      ({child.count})
                    </span>
                  ) : null}
                </Link>
              ))}
            </div>
          ) : null}

          {/* Slim Piece-Count + Sort Utility Bar */}
          <CatalogToolbarClient
            basePath={basePath}
            params={params}
            totalCount={result.count}
            showPieceCount={filterConfig?.show_piece_count ?? true}
            showSortDropdown={filterConfig?.show_sort_dropdown ?? true}
            allowedSorts={filterConfig?.allowed_sorts}
          />
        </div>

        {/* Active Filter Chips */}
        {activeChips.length > 0 ? (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {activeChips.map((chip) => (
              <Link
                key={chip.key}
                href={chip.clearHref}
                prefetch={false}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#f4f4f5] border border-[#e5e5e5] px-3 py-1 text-[12.5px] font-medium text-[#111111] no-underline hover:bg-[#e5e5e5] transition-colors"
              >
                <span>{chip.label}</span>
                <X className="h-3 w-3 text-[#555555]" strokeWidth={2} />
              </Link>
            ))}
            {activeChips.length > 1 ? (
              <Link
                href={basePath}
                prefetch={false}
                className="text-[12.5px] font-medium text-[#666666] hover:text-[#111111] underline underline-offset-2 ml-1"
              >
                Clear all
              </Link>
            ) : null}
          </div>
        ) : null}

        {/* Full-Width Masonry Waterfall Canvas */}
        <div
          data-behavior-module={previewMode ? undefined : 'category_product_grid'}
          className="mt-3.5 sm:mt-5 min-w-0"
        >
          {result.products.length > 0 ? (
            <CategoryWaterfallGrid
              key={`${basePath}:${categoryId ?? ''}:${params.sort}:${params.tag ?? ''}:${params.collection ?? ''}:${params.feed ?? ''}:${params.q ?? ''}:${result.page}`}
              categoryId={categoryId}
              basePath={basePath}
              params={params}
              initialProducts={result.products}
              initialPage={result.page}
              pageSize={result.limit}
              totalCount={result.count}
              layoutMode={layoutMode}
              columns={columns}
              density={density}
              paginationMode={paginationMode}
              cardStyle={cardStyle}
              excludedProductIds={excludedProductIds}
              previewMode={previewMode}
            />
          ) : (
            <div className="rounded-[16px] border border-[#e5e5e5] bg-[#f8f9fa] px-6 py-14 text-center space-y-4">
              <h2 className="m-0 text-[20px] font-semibold text-[#111111]">
                No matching jewelry found
              </h2>
              <p className="m-0 mx-auto max-w-md text-[14px] text-[#595959] leading-[1.6]">
                Try adjusting your filters or explore our signature custom pendants, iced
                chains, and ready-to-ship drops.
              </p>
              <div className="pt-2 flex flex-wrap items-center justify-center gap-2.5">
                <Link
                  href="/shop"
                  prefetch={false}
                  className="rounded-full bg-[#111111] px-5 py-2.5 text-[13.5px] font-medium text-white no-underline hover:bg-[#333333] transition-colors"
                >
                  Browse Full Catalog
                </Link>
                <Link
                  href="/contact"
                  prefetch={false}
                  className="rounded-full border border-[#d4d4d4] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#111111] no-underline hover:border-[#111111] transition-colors"
                >
                  Request Custom Piece
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Always-reachable Bottom-Center Floating Filter & Sort Pill + Slide-Over Drawer */}
      <WaterfallFloatingFilterClient
        basePath={basePath}
        params={params}
        facets={drawerFacets}
        activeCategoryHandle={activeCategoryHandle}
        filterConfig={filterConfig}
      />
      </main>
    </StorefrontMediaPlaybackProvider>
  )
}

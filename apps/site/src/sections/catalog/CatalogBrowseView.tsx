import { useState } from 'react'
import { X } from 'lucide-react'
import type { CategoryFilterConfig } from '../../kit/contracts/category-page'
import {
  buildCatalogHref,
  pruneFacetsForFilterDrawer,
  type BreadcrumbItem,
  type CatalogBrowseResult,
  type CategoryNode,
  type ShopBrowseParams,
  type ShopFacets,
} from '../../kit/catalog-shared'
import { CatalogFloatingFilter, CatalogToolbar } from './CatalogControls'
import { CatalogProductGrid } from './CatalogProductGrid'
import CatalogSearchBar from './CatalogSearchBar'
import {
  getWaterfallFilterState,
  type CollectionColumns,
  type CollectionDensity,
  type CollectionLayoutMode,
  type CollectionPaginationMode,
  type ProductCardStyleInput,
} from './catalog-layout'

export interface CatalogBrowseViewProps {
  basePath: string
  title: string
  breadcrumbs: readonly BreadcrumbItem[]
  params: ShopBrowseParams
  result: CatalogBrowseResult
  facets: ShopFacets
  subcategories?: readonly CategoryNode[]
  activeCategoryHandle?: string | null
  showSearchBar?: boolean
  categoryId?: string | null
  layoutMode?: CollectionLayoutMode
  columns?: Partial<CollectionColumns>
  density?: CollectionDensity
  paginationMode?: CollectionPaginationMode
  cardStyle?: ProductCardStyleInput
  filterConfig?: CategoryFilterConfig
  excludedProductIds?: readonly string[]
}

export default function CatalogBrowseView({
  basePath,
  title,
  params,
  result,
  facets,
  subcategories = [],
  activeCategoryHandle = null,
  showSearchBar = false,
  categoryId = null,
  layoutMode,
  columns,
  density,
  paginationMode,
  cardStyle,
  filterConfig,
  excludedProductIds,
}: CatalogBrowseViewProps) {
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false)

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
      clearHref: buildCatalogHref(basePath, params, { feed: undefined, page: undefined }),
    })
  }
  if (params.category && !basePath.startsWith('/product-category/')) {
    activeChips.push({
      key: 'category',
      label: `Category: ${result.resolvedCategory?.name ?? params.category}`,
      clearHref: buildCatalogHref(basePath, params, { category: undefined, page: undefined }),
    })
  }
  if (params.tag) {
    const matchedTag =
      facets.hotTags.find((t) => t.slug.toLowerCase() === params.tag?.toLowerCase()) ??
      facets.allTags.find((t) => t.slug.toLowerCase() === params.tag?.toLowerCase())
    activeChips.push({
      key: 'tag',
      label: `Tag: ${matchedTag?.name ?? params.tag}`,
      clearHref: buildCatalogHref(basePath, params, { tag: undefined, page: undefined }),
    })
  }
  if (params.collection) {
    const matchedCol = facets.collections.find(
      (c) => c.slug.toLowerCase() === params.collection?.toLowerCase(),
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
  const filterState = getWaterfallFilterState(basePath, params)

  return (
    <div className="w-full bg-white text-[#111111]" data-testid="catalog-browse-view">
      <div className="mx-auto max-w-[1340px] px-4 sm:px-5 pt-3 pb-[calc(112px+env(safe-area-inset-bottom,0px))] sm:pt-5 md:pb-28">
        {/* Minimalist Compact Page Header */}
        <header className="mb-2.5 sm:mb-4">
          <h1 className="m-0 text-[24px] sm:text-[32px] font-semibold tracking-[-0.02em] leading-[1.15] text-[#0B0B0B] min-w-0 truncate">
            {title}
          </h1>
        </header>

        {showSearchBar ? (
          <div className="mb-3 sm:mb-4">
            <CatalogSearchBar initialQuery={params.q ?? ''} />
          </div>
        ) : null}

        {/* Subcategory Quick-Pills */}
        {subcategories.length > 0 ? (
          <div className="mb-2.5 sm:mb-3.5 flex flex-wrap items-center gap-1.5 sm:gap-2">
            {subcategories.map((child) => (
              <a
                key={child.id}
                href={child.href}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#e5e5e5] bg-[#f8f9fa] px-3.5 py-1 sm:px-4 sm:py-1.5 text-[12.5px] sm:text-[13px] font-medium text-[#111111] no-underline hover:border-[#0B0B0B] hover:bg-white transition-colors"
              >
                <span>{child.name}</span>
                {child.count !== null && child.count > 0 ? (
                  <span className="text-[11.5px] text-[#737373] tabular-nums">({child.count})</span>
                ) : null}
              </a>
            ))}
          </div>
        ) : null}

        {/* Slim Piece-Count + Sort Utility Bar */}
        <CatalogToolbar
          basePath={basePath}
          params={params}
          totalCount={result.count}
          showPieceCount={filterConfig?.show_piece_count ?? true}
          showSortDropdown={filterConfig?.show_sort_dropdown ?? true}
          allowedSorts={filterConfig?.allowed_sorts}
          activeFilterCount={filterState.activeCount}
        />

        {/* Active Filter Chips */}
        {activeChips.length > 0 ? (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {activeChips.map((chip) => (
              <a
                key={chip.key}
                href={chip.clearHref}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#f4f4f5] border border-[#e5e5e5] px-3 py-1 text-[12.5px] font-medium text-[#111111] no-underline hover:bg-[#e5e5e5] transition-colors"
              >
                <span>{chip.label}</span>
                <X className="h-3 w-3 text-[#555555]" strokeWidth={2} />
              </a>
            ))}
            {activeChips.length > 1 ? (
              <a
                href={basePath}
                className="text-[12.5px] font-medium text-[#666666] hover:text-[#111111] underline underline-offset-2 ml-1"
              >
                Clear all
              </a>
            ) : null}
          </div>
        ) : null}

        {/* Full-Width Product Masonry / Grid Canvas */}
        <div className="mt-3.5 sm:mt-5 min-w-0">
          <CatalogProductGrid
            basePath={basePath}
            categoryId={categoryId}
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
          />
        </div>
      </div>

      {/* Bottom-Center Floating Filter & Sort Pill + Slide-Over Solid Drawer */}
      <CatalogFloatingFilter
        basePath={basePath}
        params={params}
        facets={drawerFacets}
        activeCategoryHandle={activeCategoryHandle}
        filterConfig={filterConfig}
        open={filterDrawerOpen}
        onOpenChange={setFilterDrawerOpen}
      />
    </div>
  )
}

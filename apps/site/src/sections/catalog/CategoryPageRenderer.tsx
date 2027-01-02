import { Fragment, useState } from 'react'
import { X } from 'lucide-react'
import type { CategoryPageConfigV1 } from '../../kit/contracts/category-page'
import {
  buildCatalogHref,
  pruneFacetsForFilterDrawer,
  type BreadcrumbItem,
  type CatalogBrowseResult,
  type CatalogProductItem,
  type CategoryNode,
  type ShopBrowseParams,
  type ShopFacets,
} from '../../kit/catalog-shared'
import type { HotStoryVideoItem } from '../../kit/homepage-api'
import HomepageStoriesSection from '../home/HomepageStoriesSection'
import { CatalogFloatingFilter, CatalogToolbar } from './CatalogControls'
import { CatalogFeaturedCarousel } from './CatalogFeaturedCarousel'
import { CatalogHeroBanner } from './CatalogHeroBanner'
import { CatalogProductGrid } from './CatalogProductGrid'
import { getWaterfallFilterState } from './catalog-layout'

export interface CategoryPageRendererProps {
  config: CategoryPageConfigV1
  basePath: string
  categoryName: string
  breadcrumbs: readonly BreadcrumbItem[]
  params: ShopBrowseParams
  result: CatalogBrowseResult
  facets: ShopFacets
  subcategories?: readonly CategoryNode[]
  activeCategoryHandle?: string | null
  categoryId?: string | null
  featuredCarousels?: Record<string, CatalogProductItem[]>
  stories?: readonly HotStoryVideoItem[]
}

function getFeaturedCarouselProducts(
  map: Record<string, CatalogProductItem[]> | null | undefined,
  sectionId: string,
): CatalogProductItem[] {
  if (!map || !Object.prototype.hasOwnProperty.call(map, sectionId)) {
    return []
  }
  const items = map[sectionId]
  return Array.isArray(items) ? items : []
}

function orderSubcategories(
  subcategories: readonly CategoryNode[],
  pinnedHandles?: readonly string[],
  hideEmpty?: boolean,
): CategoryNode[] {
  const filtered = hideEmpty
    ? subcategories.filter((c) => c.count === null || c.count > 0)
    : [...subcategories]

  if (!pinnedHandles?.length) return filtered
  const order = new Map(pinnedHandles.map((h, i) => [h.toLowerCase(), i]))
  return filtered.sort((a, b) => {
    const ia = order.get(a.handle.toLowerCase()) ?? Number.MAX_SAFE_INTEGER
    const ib = order.get(b.handle.toLowerCase()) ?? Number.MAX_SAFE_INTEGER
    return ia - ib
  })
}

export default function CategoryPageRenderer({
  config,
  basePath,
  categoryName,
  params,
  result,
  facets,
  subcategories = [],
  activeCategoryHandle = null,
  categoryId = null,
  featuredCarousels = {},
  stories,
}: CategoryPageRendererProps) {
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false)

  const drawerFacets = pruneFacetsForFilterDrawer(facets, params.tag)
  const filterState = getWaterfallFilterState(basePath, params)

  const displayTitle = config.header.display_title?.trim() || categoryName
  const headerVisible = config.header.visible !== false
  const headerAlignClass = config.header.alignment === 'center' ? 'text-center' : 'text-left'

  const excludedIdsSet = new Set<string>()
  for (const section of config.sections) {
    if (section.type === 'featured_carousel' && section.deduplicate_in_main_grid) {
      for (const product of getFeaturedCarouselProducts(featuredCarousels, section.id)) {
        excludedIdsSet.add(product.id)
      }
    }
  }
  const excludedProductIds = [...excludedIdsSet]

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

  const showToolbarFilterButton =
    config.filters.enabled &&
    (config.filters.entry_mode === 'toolbar_button' || config.filters.entry_mode === 'both')

  const firstHeroIndex = config.sections.findIndex((s) => s.type === 'hero_banner')
  const hasStories = Array.isArray(stories) && stories.length > 0

  return (
    <div
      data-category-page-renderer="true"
      data-card-preset={config.card_style.preset}
      className="w-full bg-white text-[#111111]"
    >
      {!headerVisible ? <h1 className="sr-only">{displayTitle}</h1> : null}

      <div className="pt-3 pb-[calc(112px+env(safe-area-inset-bottom,0px))] sm:pt-5 md:pb-28 space-y-5 sm:space-y-6">
        {headerVisible ? (
          <header className={`mx-auto max-w-[1340px] px-4 sm:px-5 ${headerAlignClass}`}>
            <h1 className="m-0 text-[24px] sm:text-[32px] font-semibold tracking-[-0.02em] leading-[1.15] text-[#0B0B0B] min-w-0 truncate">
              {displayTitle}
            </h1>
          </header>
        ) : null}

        {firstHeroIndex !== 0 && hasStories && stories ? (
          <HomepageStoriesSection videos={stories} />
        ) : null}

        {config.sections.map((section, idx) => {
          if (section.type === 'hero_banner') {
            const bannerEl = (
              <CatalogHeroBanner section={section} priority={idx === firstHeroIndex} />
            )
            const wrappedBanner =
              section.width_mode === 'full_bleed' ? (
                <div className="w-full">{bannerEl}</div>
              ) : (
                <div className="mx-auto max-w-[1340px] px-4 sm:px-5">{bannerEl}</div>
              )
            if (idx === 0 && hasStories && stories) {
              return (
                <Fragment key={section.id}>
                  {wrappedBanner}
                  <HomepageStoriesSection videos={stories} />
                </Fragment>
              )
            }
            return <Fragment key={section.id}>{wrappedBanner}</Fragment>
          }

          if (section.type === 'sub_category_pills') {
            const ordered = orderSubcategories(
              subcategories,
              section.pinned_handles,
              section.hide_empty,
            )
            if (ordered.length === 0) return null
            const isHorizontal = section.layout === 'horizontal_scroll'
            return (
              <div
                key={section.id}
                data-category-sub-pills={section.id}
                className="mx-auto max-w-[1340px] px-4 sm:px-5"
              >
                <div
                  className={
                    isHorizontal
                      ? 'flex items-center gap-1.5 sm:gap-2 overflow-x-auto no-scrollbar pb-0.5'
                      : 'flex flex-wrap items-center gap-1.5 sm:gap-2'
                  }
                >
                  {ordered.map((child) => (
                    <a
                      key={child.id}
                      href={child.href}
                      className="shrink-0 inline-flex items-center gap-1.5 rounded-full border border-[#e5e5e5] bg-[#f8f9fa] px-3.5 py-1 sm:px-4 sm:py-1.5 text-[12.5px] sm:text-[13px] font-medium text-[#111111] no-underline hover:border-[#0B0B0B] hover:bg-white transition-colors"
                    >
                      <span>{child.name}</span>
                      {section.show_counts && child.count !== null && child.count > 0 ? (
                        <span className="text-[11.5px] text-[#737373] tabular-nums">
                          ({child.count})
                        </span>
                      ) : null}
                    </a>
                  ))}
                </div>
              </div>
            )
          }

          if (section.type === 'featured_carousel') {
            const items = getFeaturedCarouselProducts(featuredCarousels, section.id)
            if (items.length === 0) return null
            return (
              <div key={section.id} className="mx-auto max-w-[1340px] px-4 sm:px-5">
                <CatalogFeaturedCarousel
                  section={section}
                  products={items}
                  baseCardStyle={config.card_style}
                />
              </div>
            )
          }

          // Main product_collection section
          return (
            <div
              key={section.id}
              data-category-collection={section.id}
              className="mx-auto max-w-[1340px] px-4 sm:px-5"
            >
              <CatalogToolbar
                basePath={basePath}
                params={params}
                totalCount={result.count}
                showPieceCount={config.filters.show_piece_count}
                showSortDropdown={config.filters.show_sort_dropdown}
                allowedSorts={config.filters.allowed_sorts}
                onOpenFilterDrawer={
                  showToolbarFilterButton ? () => setFilterDrawerOpen(true) : undefined
                }
                activeFilterCount={filterState.activeCount}
              />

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

              <div className="mt-3.5 sm:mt-5 min-w-0">
                <CatalogProductGrid
                  basePath={basePath}
                  categoryId={categoryId}
                  params={params}
                  initialProducts={result.products}
                  initialPage={result.page}
                  pageSize={section.page_size}
                  totalCount={result.count}
                  layoutMode={section.layout_mode}
                  columns={section.columns}
                  density={section.density}
                  paginationMode={section.pagination_mode}
                  cardStyle={config.card_style}
                  excludedProductIds={excludedProductIds}
                />
              </div>
            </div>
          )
        })}
      </div>

      {config.filters.enabled ? (
        <CatalogFloatingFilter
          basePath={basePath}
          params={params}
          facets={drawerFacets}
          activeCategoryHandle={activeCategoryHandle}
          filterConfig={config.filters}
          open={filterDrawerOpen}
          onOpenChange={setFilterDrawerOpen}
        />
      ) : null}
    </div>
  )
}

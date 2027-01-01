'use client'

import { Fragment, useState } from 'react'
import Link from 'next/link'
import { X } from 'lucide-react'
import type { CategoryPageConfigV1 } from '@d4u/contracts/category-page'
import { HighCustomHotStoriesRail } from '@/components/hot/HighCustomHotStoriesRail'
import { StorefrontMediaPlaybackProvider } from '@/components/storefront/StorefrontMediaPlaybackProvider'
import { CatalogSearchTracker } from '@/components/tracking/CatalogSearchTracker'
import type { HotStoryVideoItem } from '@/content/pages/hot'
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
import type { BreadcrumbItem } from './CatalogBrowseView'
import { CatalogToolbarClient } from './CatalogControlsClient'
import { CategoryFeaturedCarousel } from './CategoryFeaturedCarousel'
import { CategoryHeroBanner } from './CategoryHeroBanner'
import { CategoryWaterfallGrid } from './CategoryWaterfallGrid'
import { WaterfallFloatingFilterClient } from './WaterfallFloatingFilterClient'

export interface CategoryPageRendererProps {
  config: CategoryPageConfigV1
  basePath: string
  categoryName: string
  breadcrumbs: BreadcrumbItem[]
  params: ShopBrowseParams
  result: CatalogBrowseResult
  facets: ShopFacets
  subcategories?: CategoryNode[]
  activeCategoryHandle?: string | null
  categoryId?: string | null
  featuredCarousels?: Record<string, CatalogProductCard[]>
  stories?: readonly HotStoryVideoItem[]
  previewMode?: boolean
}

export function getFeaturedCarouselProducts(
  map: Record<string, CatalogProductCard[]> | null | undefined,
  sectionId: string
): CatalogProductCard[] {
  if (!map || !Object.prototype.hasOwnProperty.call(map, sectionId)) {
    return []
  }
  const items = map[sectionId]
  return Array.isArray(items) ? items : []
}

function orderSubcategories(
  subcategories: readonly CategoryNode[],
  pinnedHandles?: readonly string[],
  hideEmpty?: boolean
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

export function CategoryPageRenderer({
  config,
  basePath,
  categoryName,
  breadcrumbs,
  params,
  result,
  facets,
  subcategories = [],
  activeCategoryHandle = null,
  categoryId = null,
  featuredCarousels = {},
  stories,
  previewMode = false,
}: CategoryPageRendererProps) {
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false)

  const drawerFacets = pruneFacetsForFilterDrawer(facets, params.tag)
  const breadcrumbJsonLd = buildBreadcrumbListJsonLd(breadcrumbs, basePath)
  const filterState = getWaterfallFilterState(basePath, params)

  const displayTitle = config.header.display_title?.trim() || categoryName
  const headerVisible = config.header.visible !== false
  const headerAlignClass =
    config.header.alignment === 'center' ? 'text-center' : 'text-left'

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

  const showToolbarFilterButton =
    config.filters.enabled &&
    (config.filters.entry_mode === 'toolbar_button' ||
      config.filters.entry_mode === 'both')

  const firstHeroIndex = config.sections.findIndex((s) => s.type === 'hero_banner')
  const hasStories = Array.isArray(stories) && stories.length > 0
  const firstScreenTarget = headerVisible
    ? 'header'
    : firstHeroIndex === 0
      ? 'hero'
      : hasStories
        ? 'stories'
        : 'collection'
  const storiesRailBlock = hasStories ? (
    <div
      data-category-stories-rail="true"
      data-behavior-module={
        previewMode
          ? undefined
          : firstScreenTarget === 'stories'
            ? 'first_screen'
            : 'category_stories_rail'
      }
      className="mx-auto max-w-[1340px] px-4 sm:px-5"
    >
      <HighCustomHotStoriesRail
        videos={stories}
        heading="Trending Now"
        headingLevel="h2"
      />
    </div>
  ) : null

  return (
    <StorefrontMediaPlaybackProvider>
      <main
        id="main-content"
        data-category-page-renderer="true"
        data-card-preset={config.card_style.preset}
        className="w-full bg-white text-[#111111]"
      >
        {breadcrumbJsonLd ? (
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbJsonLd) }}
          />
        ) : null}

        {params.q && !previewMode ? (
          <CatalogSearchTracker query={params.q} pageType="search_results" />
        ) : null}

        {!headerVisible ? (
          <h1 className="sr-only">{displayTitle}</h1>
        ) : null}

        <div className="pt-3 pb-[calc(112px+env(safe-area-inset-bottom,0px))] sm:pt-5 md:pb-28 space-y-5 sm:space-y-6">
          {headerVisible ? (
            <header
              data-behavior-module={
                previewMode || firstScreenTarget !== 'header'
                  ? undefined
                  : 'first_screen'
              }
              className={`mx-auto max-w-[1340px] px-4 sm:px-5 ${headerAlignClass}`}
            >
              <h1 className="m-0 text-[24px] sm:text-[32px] font-semibold tracking-[-0.02em] leading-[1.15] text-[#111111] min-w-0 truncate">
                {displayTitle}
              </h1>
            </header>
          ) : null}

          {firstHeroIndex !== 0 ? storiesRailBlock : null}

          {config.sections.map((section, idx) => {
            if (section.type === 'hero_banner') {
              const bannerEl = (
                <CategoryHeroBanner
                  section={section}
                  priority={idx === firstHeroIndex}
                  previewMode={previewMode}
                />
              )
              const heroBehaviorModule =
                previewMode
                  ? undefined
                  : idx === firstHeroIndex && firstScreenTarget === 'hero'
                    ? 'first_screen'
                    : `category_hero_${idx}`
              const wrappedBanner =
                section.width_mode === 'full_bleed' ? (
                  <div className="w-full" data-behavior-module={heroBehaviorModule}>
                    {bannerEl}
                  </div>
                ) : (
                  <div
                    className="mx-auto max-w-[1340px] px-4 sm:px-5"
                    data-behavior-module={heroBehaviorModule}
                  >
                    {bannerEl}
                  </div>
                )
              if (idx === 0 && storiesRailBlock) {
                return (
                  <Fragment key={section.id}>
                    {wrappedBanner}
                    {storiesRailBlock}
                  </Fragment>
                )
              }
              return <Fragment key={section.id}>{wrappedBanner}</Fragment>
            }

            if (section.type === 'sub_category_pills') {
              const ordered = orderSubcategories(
                subcategories,
                section.pinned_handles,
                section.hide_empty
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
                      <Link
                        key={child.id}
                        href={previewMode ? '#' : child.href}
                        prefetch={false}
                        onClick={previewMode ? (e) => e.preventDefault() : undefined}
                        className="shrink-0 inline-flex items-center gap-1.5 rounded-full border border-[#e5e5e5] bg-[#f8f9fa] px-3.5 py-1 sm:px-4 sm:py-1.5 text-[12.5px] sm:text-[13px] font-medium text-[#111111] no-underline hover:border-[#111111] hover:bg-white transition-colors"
                      >
                        <span>{child.name}</span>
                        {section.show_counts &&
                        child.count !== null &&
                        child.count > 0 ? (
                          <span className="text-[11.5px] text-[#737373] tabular-nums">
                            ({child.count})
                          </span>
                        ) : null}
                      </Link>
                    ))}
                  </div>
                </div>
              )
            }

            if (section.type === 'featured_carousel') {
              const items = getFeaturedCarouselProducts(featuredCarousels, section.id)
              if (items.length === 0) return null
              return (
                <div
                  key={section.id}
                  data-behavior-module={
                    previewMode ? undefined : `category_featured_${idx}`
                  }
                  className="mx-auto max-w-[1340px] px-4 sm:px-5"
                >
                  <CategoryFeaturedCarousel
                    section={section}
                    products={items}
                    baseCardStyle={config.card_style}
                    previewMode={previewMode}
                  />
                </div>
              )
            }

            // Main product_collection section
            return (
              <div
                key={section.id}
                data-category-collection={section.id}
                data-behavior-module={
                  previewMode
                    ? undefined
                    : firstScreenTarget === 'collection'
                      ? 'first_screen'
                      : 'category_product_grid'
                }
                className="mx-auto max-w-[1340px] px-4 sm:px-5"
              >
                <CatalogToolbarClient
                  basePath={basePath}
                  params={params}
                  totalCount={result.count}
                  showPieceCount={config.filters.show_piece_count}
                  showSortDropdown={config.filters.show_sort_dropdown}
                  allowedSorts={config.filters.allowed_sorts}
                  onOpenFilterDrawer={
                    showToolbarFilterButton
                      ? () => setFilterDrawerOpen(true)
                      : undefined
                  }
                  activeFilterCount={filterState.activeCount}
                />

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

                <div className="mt-3.5 sm:mt-5 min-w-0">
                  {result.products.length > 0 ? (
                    <CategoryWaterfallGrid
                      key={`${basePath}:${categoryId ?? ''}:${params.sort}:${params.tag ?? ''}:${params.collection ?? ''}:${params.feed ?? ''}:${params.q ?? ''}:${result.page}:${section.layout_mode}:${config.card_style.preset}`}
                      categoryId={categoryId}
                      basePath={basePath}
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
                      previewMode={previewMode}
                    />
                  ) : (
                    <div className="rounded-[16px] border border-[#e5e5e5] bg-[#f8f9fa] px-6 py-14 text-center space-y-4">
                      <h2 className="m-0 text-[20px] font-semibold text-[#111111]">
                        No matching jewelry found
                      </h2>
                      <p className="m-0 mx-auto max-w-md text-[14px] text-[#595959] leading-[1.6]">
                        Try adjusting your filters or explore our signature custom pendants,
                        iced chains, and ready-to-ship drops.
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
            )
          })}
        </div>

        {config.filters.enabled ? (
          <WaterfallFloatingFilterClient
            basePath={basePath}
            params={params}
            facets={drawerFacets}
            activeCategoryHandle={activeCategoryHandle}
            filterConfig={config.filters}
            open={filterDrawerOpen}
            onOpenChange={setFilterDrawerOpen}
          />
        ) : null}
      </main>
    </StorefrontMediaPlaybackProvider>
  )
}

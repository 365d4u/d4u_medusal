import Link from 'next/link'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { ProductCard } from '@/components/storefront/ProductCard'
import { CategoryWaterfallGrid } from './CategoryWaterfallGrid'
import { WaterfallFloatingFilterClient } from './WaterfallFloatingFilterClient'
import {
  CatalogFilterList,
  CatalogToolbarClient,
} from './CatalogControlsClient'
import {
  buildCatalogHref,
  type CatalogBrowseResult,
  type CategoryNode,
  type ShopBrowseParams,
  type ShopFacets,
} from '@/lib/catalog-api'
import {
  shouldShowDesktopCatalogSidebar,
  shouldShowInlineToolbarFilters,
  shouldShowWaterfallFloatingFilter,
} from '@/lib/waterfall-floating-filter'

export interface BreadcrumbItem {
  label: string
  href?: string
}

export interface CatalogBrowseViewProps {
  basePath: string
  title: string
  eyebrow?: string
  description?: string
  breadcrumbs: BreadcrumbItem[]
  params: ShopBrowseParams
  result: CatalogBrowseResult
  facets: ShopFacets
  subcategories?: CategoryNode[]
  activeCategoryHandle?: string | null
  showSidebar?: boolean
  topSlot?: React.ReactNode
  layout?: 'grid' | 'waterfall'
  categoryId?: string | null
}

function buildPaginationSlots(current: number, total: number): Array<number | 'ellipsis'> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1)
  }
  const pages = new Set<number>([1, total, current, current - 1, current + 1])
  const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b)
  const out: Array<number | 'ellipsis'> = []
  for (let i = 0; i < sorted.length; i += 1) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) {
      out.push('ellipsis')
    }
    out.push(sorted[i])
  }
  return out
}

export function CatalogBrowseView({
  basePath,
  title,
  eyebrow = '365D4U CATALOG',
  description,
  breadcrumbs,
  params,
  result,
  facets,
  subcategories = [],
  activeCategoryHandle = null,
  showSidebar = true,
  topSlot,
  layout = 'grid',
  categoryId = null,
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

  const pageSlots = buildPaginationSlots(result.page, result.totalPages)
  const isWaterfall = layout === 'waterfall'
  const renderDesktopSidebar = shouldShowDesktopCatalogSidebar(layout, showSidebar)
  const renderFloatingFilter = shouldShowWaterfallFloatingFilter(layout, showSidebar)
  const renderInlineToolbarFilters = shouldShowInlineToolbarFilters(layout, showSidebar)

  return (
    <main id="main-content" className="w-full bg-white text-[#111111]">
      <div
        className={
          isWaterfall
            ? 'mx-auto max-w-[1340px] px-4 sm:px-5 pt-5 pb-24 sm:pt-6 sm:pb-28'
            : 'mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8 pt-6 pb-16 sm:pt-8 sm:pb-20'
        }
      >
        {/* Breadcrumb */}
        <nav
          aria-label="Breadcrumb"
          className={isWaterfall ? 'mb-3.5 sm:mb-4' : 'mb-5'}
        >
          <ol className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-[#737373] list-none m-0 p-0">
            {breadcrumbs.map((crumb, idx) => {
              const isLast = idx === breadcrumbs.length - 1
              return (
                <li key={`${crumb.label}-${idx}`} className="inline-flex items-center gap-1.5">
                  {idx > 0 ? <span aria-hidden="true">/</span> : null}
                  {crumb.href && !isLast ? (
                    <Link
                      href={crumb.href}
                      prefetch={false}
                      className="text-[#737373] hover:text-[#111111] no-underline transition-colors"
                    >
                      {crumb.label}
                    </Link>
                  ) : (
                    <span className="font-medium text-[#111111]">{crumb.label}</span>
                  )}
                </li>
              )
            })}
          </ol>
        </nav>

        {/* Page Hero Header */}
        <header
          className={
            isWaterfall
              ? 'mb-4 sm:mb-5 space-y-1.5'
              : 'mb-6 sm:mb-8 space-y-2.5'
          }
        >
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#737373]">
            {eyebrow}
          </p>
          <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2.5">
            <h1 className="m-0 text-[28px] sm:text-[36px] font-semibold tracking-[-0.02em] leading-[1.15] text-[#111111]">
              {title}
            </h1>
            <p className="m-0 text-[13px] text-[#666666] tabular-nums">
              {result.count.toLocaleString('en-US')}{' '}
              {result.count === 1 ? 'design available' : 'designs available'}
            </p>
          </div>
          {description ? (
            <p className="m-0 max-w-2xl text-[14.5px] leading-[1.6] text-[#555555]">
              {description}
            </p>
          ) : null}
        </header>

        {topSlot ? <div className="mb-6">{topSlot}</div> : null}

        {/* Subcategory Quick-Pills (Category Pages) */}
        {subcategories.length > 0 ? (
          <div
            className={
              isWaterfall
                ? 'mb-4 flex flex-wrap items-center gap-2'
                : 'mb-6 flex flex-wrap items-center gap-2'
            }
          >
            {subcategories.map((child) => (
              <Link
                key={child.id}
                href={child.href}
                prefetch={false}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#e5e5e5] bg-[#f8f9fa] px-4 py-1.5 text-[13px] font-medium text-[#111111] no-underline hover:border-[#111111] hover:bg-white transition-colors"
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

        {/* Toolbar (Standard: Mobile Filters + Count + Sort; Waterfall: Slim Count + Sort) */}
        <CatalogToolbarClient
          basePath={basePath}
          params={params}
          facets={facets}
          totalCount={result.count}
          activeFilterCount={activeChips.length}
          activeCategoryHandle={activeCategoryHandle}
          hideFilters={!renderInlineToolbarFilters}
          compact={isWaterfall}
        />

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

        {/* Main Content: Optional Desktop Sidebar (Grid) OR Full-Width Canvas (Waterfall) */}
        <div
          className={
            renderDesktopSidebar
              ? 'mt-7 grid grid-cols-1 lg:grid-cols-[248px_minmax(0,1fr)] gap-8 lg:gap-10 items-start'
              : isWaterfall
                ? 'mt-5 sm:mt-6'
                : 'mt-7'
          }
        >
          {renderDesktopSidebar ? (
            <aside
              aria-label="Catalog filters"
              className="hidden lg:block sticky top-[156px] rounded-[14px] border border-[#ebebeb] bg-[#fafafa] p-5"
            >
              <CatalogFilterList
                basePath={basePath}
                params={params}
                facets={facets}
                activeCategoryHandle={activeCategoryHandle}
              />
            </aside>
          ) : null}

          <div className="min-w-0">
            {result.products.length > 0 ? (
              layout === 'waterfall' && categoryId ? (
                <CategoryWaterfallGrid
                  key={`${categoryId}:${params.sort}:${params.tag ?? ''}:${params.collection ?? ''}:${params.feed ?? ''}:${params.q ?? ''}:${result.page}`}
                  categoryId={categoryId}
                  basePath={basePath}
                  params={params}
                  initialProducts={result.products}
                  initialPage={result.page}
                  pageSize={result.limit}
                  totalCount={result.count}
                />
              ) : (
                <>
                  <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-x-4 gap-y-6 sm:gap-x-6 sm:gap-y-8">
                    {result.products.map((product, idx) => (
                      <ProductCard
                        key={product.id}
                        product={product}
                        layout="grid"
                        priority={idx < 4}
                      />
                    ))}
                  </div>

                  {/* Accessible Pagination */}
                  {result.totalPages > 1 ? (
                    <nav
                      aria-label="Catalog pagination"
                      className="mt-12 pt-6 border-t border-[#e5e5e5] flex items-center justify-between gap-4"
                    >
                      {result.page > 1 ? (
                        <Link
                          href={buildCatalogHref(basePath, params, {
                            page: result.page - 1,
                          })}
                          prefetch={false}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[#d4d4d4] bg-white px-4 py-2 text-[13px] font-medium text-[#111111] no-underline hover:border-[#111111] transition-colors"
                        >
                          <ChevronLeft className="h-4 w-4" strokeWidth={1.75} />
                          <span>Previous</span>
                        </Link>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#eeeeee] bg-[#fafafa] px-4 py-2 text-[13px] font-medium text-[#a3a3a3] cursor-not-allowed">
                          <ChevronLeft className="h-4 w-4" strokeWidth={1.75} />
                          <span>Previous</span>
                        </span>
                      )}

                      <ol className="hidden sm:flex items-center gap-1.5 list-none m-0 p-0 tabular-nums">
                        {pageSlots.map((slot, idx) =>
                          slot === 'ellipsis' ? (
                            <li
                              key={`ellipsis-${idx}`}
                              className="px-2 text-[13px] text-[#8c8c8c]"
                            >
                              …
                            </li>
                          ) : (
                            <li key={slot}>
                              <Link
                                href={buildCatalogHref(basePath, params, { page: slot })}
                                prefetch={false}
                                aria-current={slot === result.page ? 'page' : undefined}
                                className={`inline-flex h-9 min-w-9 items-center justify-center rounded-full px-3 text-[13px] font-medium no-underline transition-colors ${
                                  slot === result.page
                                    ? 'bg-[#111111] text-white'
                                    : 'text-[#333333] hover:bg-[#f4f4f5]'
                                }`}
                              >
                                {slot}
                              </Link>
                            </li>
                          )
                        )}
                      </ol>

                      <span className="sm:hidden text-[12.5px] text-[#666666] tabular-nums">
                        Page {result.page} of {result.totalPages}
                      </span>

                      {result.page < result.totalPages ? (
                        <Link
                          href={buildCatalogHref(basePath, params, {
                            page: result.page + 1,
                          })}
                          prefetch={false}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[#d4d4d4] bg-white px-4 py-2 text-[13px] font-medium text-[#111111] no-underline hover:border-[#111111] transition-colors"
                        >
                          <span>Next</span>
                          <ChevronRight className="h-4 w-4" strokeWidth={1.75} />
                        </Link>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#eeeeee] bg-[#fafafa] px-4 py-2 text-[13px] font-medium text-[#a3a3a3] cursor-not-allowed">
                          <span>Next</span>
                          <ChevronRight className="h-4 w-4" strokeWidth={1.75} />
                        </span>
                      )}
                    </nav>
                  ) : null}
                </>
              )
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
      </div>

      {/* Always-reachable Floating Filter Button & Slide-Over Drawer for Waterfall Category Pages */}
      {renderFloatingFilter ? (
        <WaterfallFloatingFilterClient
          basePath={basePath}
          params={params}
          facets={facets}
          activeCategoryHandle={activeCategoryHandle}
        />
      ) : null}
    </main>
  )
}

'use client'

import { useState } from 'react'
import Link from 'next/link'
import { RotateCcw } from 'lucide-react'
import { Drawer } from '@/components/ui/Drawer'
import {
  buildCatalogHref,
  type ShopBrowseParams,
  type ShopFacets,
} from '@/lib/catalog-api'
import { getWaterfallFilterState } from '@/lib/waterfall-floating-filter'
import {
  CATALOG_SORT_OPTIONS,
  CatalogFilterList,
  type CatalogFilterConfig,
} from './CatalogControlsClient'

export interface WaterfallFloatingFilterClientProps {
  basePath: string
  params: ShopBrowseParams
  facets: ShopFacets
  activeCategoryHandle?: string | null
  filterConfig?: CatalogFilterConfig
  open?: boolean
  onOpenChange?: (open: boolean) => void
  hideFloatingPill?: boolean
}

/**
 * Fixed bottom-center luxury floating filter pill + accessible slide-over
 * Filter Drawer shared across `/shop`, `/product-category/[...slug]`, and `/search`.
 *
 * Continues the native 365D4U storefront floating filter interaction (`#filterSortBtn`)
 * while keeping the masonry waterfall 100% uninterrupted at full container width
 * across both desktop and mobile viewports.
 */
export function WaterfallFloatingFilterClient({
  basePath,
  params,
  facets,
  activeCategoryHandle = null,
  filterConfig,
  open,
  onOpenChange,
  hideFloatingPill = false,
}: WaterfallFloatingFilterClientProps) {
  const [internalOpen, setInternalOpen] = useState(false)
  const drawerOpen = open !== undefined ? open : internalOpen
  const setDrawerOpen = onOpenChange ?? setInternalOpen

  if (filterConfig && !filterConfig.enabled) {
    return null
  }

  const filterState = getWaterfallFilterState(basePath, params)
  const { activeCount, hasResettableQueryFilters } = filterState
  const sortOptions = filterConfig?.allowed_sorts?.length
    ? CATALOG_SORT_OPTIONS.filter((opt) => filterConfig.allowed_sorts.includes(opt.value))
    : CATALOG_SORT_OPTIONS
  const showFloatingPill =
    !hideFloatingPill &&
    (filterConfig ? filterConfig.entry_mode !== 'toolbar_button' : true)

  const closeDrawer = () => setDrawerOpen(false)

  const buttonAriaLabel =
    activeCount > 0
      ? `Filter and sort (${activeCount} active)`
      : 'Filter and sort'

  return (
    <>
      {/* Fixed Bottom-Center Floating Filter Pill (above waterfall/video layers and mobile TabBar, below drawers) */}
      {showFloatingPill ? (
        <div
          className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom,0px)+88px)] md:bottom-[calc(env(safe-area-inset-bottom,0px)+24px)] z-[45] flex justify-center px-4"
          style={{
            transform: 'translateZ(0)',
          }}
        >
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label={buttonAriaLabel}
            aria-expanded={drawerOpen}
            aria-haspopup="dialog"
            data-waterfall-floating-filter="true"
            data-track-id="collection_filter"
            className="pointer-events-auto inline-flex items-center gap-2.5 rounded-full border border-[#2a2927] bg-[#111111] px-5 py-3 text-[13.5px] font-medium tracking-[0.01em] text-white shadow-[0_12px_32px_rgba(0,0,0,0.28),0_2px_6px_rgba(0,0,0,0.16)] transition-all duration-200 hover:-translate-y-0.5 hover:bg-[#000000] hover:shadow-[0_16px_38px_rgba(0,0,0,0.34)] active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c9a96e] focus-visible:ring-offset-2 cursor-pointer"
          >
            {/* Crisp 3-line filter glyph echoing the native 365D4U storefront */}
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              className="h-[18px] w-[18px] shrink-0"
            >
              <path d="M3 6h18M6 12h12M10 18h4" />
            </svg>
            <span>Filter &amp; Sort</span>
            {activeCount > 0 ? (
              <span
                data-waterfall-filter-badge={activeCount}
                className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-white px-1.5 text-[11px] font-semibold text-[#111111] tabular-nums"
              >
                {activeCount}
              </span>
            ) : null}
          </button>
        </div>
      ) : null}

      {/* Accessible Slide-Over Filter & Sort Drawer */}
      <Drawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        side="left"
        title="Filter & Sort"
        description="Explore categories, drops & offers, and sort order."
        className="sm:max-w-[380px]"
      >
        <div
          data-waterfall-filter-drawer="true"
          data-track-id="collection_filter"
          className="flex-1 overflow-y-auto px-5 py-5 space-y-7"
        >
          {/* Sort By Section */}
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373] mb-3">
              Sort By
            </h3>
            <ul
              role="list"
              className="grid grid-cols-1 gap-1.5 list-none m-0 p-0"
            >
              {sortOptions.map((opt) => {
                const isSelected = params.sort === opt.value
                const href = buildCatalogHref(basePath, params, {
                  sort: opt.value,
                  page: undefined,
                })
                return (
                  <li key={opt.value}>
                    <Link
                      href={href}
                      prefetch={false}
                      onClick={closeDrawer}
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

          {/* Drops & Offers + Categories Tree (+ Hot Tags & Collections if present) */}
          <CatalogFilterList
            basePath={basePath}
            params={params}
            facets={facets}
            activeCategoryHandle={activeCategoryHandle}
            filterConfig={filterConfig}
            onNavigate={closeDrawer}
          />
        </div>

        {/* Sticky Drawer Footer: Quick All Categories / Reset Actions */}
        <div className="border-t border-[#e8e8e8] bg-white px-5 py-4">
          {hasResettableQueryFilters && basePath !== '/shop' ? (
            <div className="grid grid-cols-2 gap-2.5">
              <Link
                href={basePath}
                prefetch={false}
                onClick={closeDrawer}
                className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#d4d4d4] bg-white px-4 py-2.5 text-[13px] font-medium text-[#111111] no-underline hover:border-[#111111] transition-colors"
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>{basePath === '/search' ? 'Clear Search' : 'Reset'}</span>
              </Link>
              <Link
                href="/shop"
                prefetch={false}
                onClick={closeDrawer}
                className="inline-flex items-center justify-center rounded-full bg-[#111111] px-4 py-2.5 text-[13px] font-medium text-white no-underline hover:bg-[#2a2a2a] transition-colors"
              >
                All Categories
              </Link>
            </div>
          ) : (
            <Link
              href="/shop"
              prefetch={false}
              onClick={closeDrawer}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-[#111111] bg-white px-4 py-2.5 text-[13px] font-medium text-[#111111] no-underline hover:bg-[#111111] hover:text-white transition-colors"
            >
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>All Categories / Reset</span>
            </Link>
          )}
        </div>
      </Drawer>
    </>
  )
}

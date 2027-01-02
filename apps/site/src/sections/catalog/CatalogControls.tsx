import { useEffect, useState } from 'react'
import { ChevronDown, RotateCcw, X } from 'lucide-react'
import type { CategoryFilterConfig } from '../../kit/contracts/category-page'
import {
  buildCatalogHref,
  type CatalogFeed,
  type CatalogSort,
  type CategoryNode,
  type ShopBrowseParams,
  type ShopFacets,
} from '../../kit/catalog-shared'
import { getWaterfallFilterState } from './catalog-layout'

export const CATALOG_SORT_OPTIONS: ReadonlyArray<{
  value: CatalogSort
  label: string
}> = [
  { value: 'menu_order', label: 'Featured' },
  { value: 'popularity', label: 'Most Popular' },
  { value: 'rating', label: 'Top Rated' },
  { value: 'date', label: 'Newest' },
  { value: 'price', label: 'Price: Low to High' },
  { value: 'price-desc', label: 'Price: High to Low' },
]

export const CATALOG_FEED_OPTIONS: ReadonlyArray<{
  value: CatalogFeed
  label: string
}> = [
  { value: 'fresh', label: 'Fresh Drops' },
  { value: 'flash', label: 'Flash Sale' },
  { value: 'live', label: 'Live Sale' },
]

function appendSubHandleQuery(href: string, subHandle?: string | null): string {
  const clean = subHandle?.trim()
  if (!clean || clean.toLowerCase() === 'all') return href
  const [pathname, existingQuery = ''] = href.split('?')
  const qs = new URLSearchParams(existingQuery)
  qs.set('sub', clean)
  const query = qs.toString()
  return query ? `${pathname}?${query}` : pathname
}

export interface CatalogFilterListProps {
  basePath: string
  params: ShopBrowseParams
  facets: ShopFacets
  activeCategoryHandle?: string | null
  preserveSubHandle?: string | null
  filterConfig?: CategoryFilterConfig
  onNavigate?: () => void
}

export function CatalogFilterList({
  basePath,
  params,
  facets,
  activeCategoryHandle,
  preserveSubHandle,
  filterConfig,
  onNavigate,
}: CatalogFilterListProps) {
  const renderCategoryTree = (nodes: CategoryNode[], depth = 0) => (
    <ul
      className={
        depth === 0
          ? 'space-y-1.5 list-none m-0 p-0'
          : 'mt-1 ml-3 pl-2.5 border-l border-[#e5e5e5] space-y-1 list-none'
      }
    >
      {nodes.map((node) => {
        const isSelected =
          activeCategoryHandle === node.handle ||
          params.category === node.handle ||
          params.category === node.id
        const hasChildren = node.children.length > 0 && depth < 1
        return (
          <li key={node.id}>
            <a
              href={node.href}
              onClick={onNavigate}
              className={`flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-[13.5px] no-underline transition-colors ${
                isSelected
                  ? 'bg-[#0B0B0B] text-white font-medium'
                  : 'text-[#333333] hover:bg-[#f4f4f5] hover:text-[#111111]'
              }`}
            >
              <span className="truncate">{node.name}</span>
              {node.count !== null && node.count > 0 ? (
                <span
                  className={`text-[11px] tabular-nums ${
                    isSelected ? 'text-white/75' : 'text-[#8c8c8c]'
                  }`}
                >
                  {node.count}
                </span>
              ) : null}
            </a>
            {hasChildren ? renderCategoryTree(node.children, depth + 1) : null}
          </li>
        )
      })}
    </ul>
  )

  const displayTags =
    facets.hotTags.length > 0 ? facets.hotTags : facets.allTags.slice(0, 14)

  const defaultDimensions: CategoryFilterConfig['dimensions'] = [
    { key: 'feeds', enabled: true, collapsed_by_default: false },
    { key: 'subcategories', enabled: true, collapsed_by_default: false },
    { key: 'tags', enabled: true, collapsed_by_default: false },
    { key: 'collections', enabled: true, collapsed_by_default: false },
  ]
  const activeDimensions = (filterConfig?.dimensions ?? defaultDimensions).filter((d) => d.enabled)

  return (
    <div className="space-y-7">
      {activeDimensions.map((dim) => {
        if (dim.key === 'feeds') {
          return (
            <div key="feeds">
              <h3 className="m-0 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373] mb-3">
                {dim.label || 'Drops & Offers'}
              </h3>
              <div className="flex flex-wrap gap-2">
                {CATALOG_FEED_OPTIONS.map((item) => {
                  const active = params.feed === item.value
                  const href = buildCatalogHref('/shop', params, {
                    feed: active ? undefined : item.value,
                    category: undefined,
                    page: undefined,
                  })
                  return (
                    <a
                      key={item.value}
                      href={href}
                      onClick={onNavigate}
                      className={`rounded-full px-3 py-1.5 text-[12.5px] font-medium no-underline border transition-colors ${
                        active
                          ? 'bg-[#0B0B0B] text-white border-[#0B0B0B]'
                          : 'bg-white text-[#333333] border-[#e5e5e5] hover:border-[#0B0B0B]'
                      }`}
                    >
                      {item.label}
                    </a>
                  )
                })}
              </div>
            </div>
          )
        }

        if (dim.key === 'subcategories') {
          if (facets.categories.length === 0) return null
          return (
            <div key="subcategories">
              <div className="flex items-center justify-between mb-3">
                <h3 className="m-0 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373]">
                  {dim.label || 'Categories'}
                </h3>
                {activeCategoryHandle || params.category ? (
                  <a
                    href="/shop"
                    onClick={onNavigate}
                    className="text-[11.5px] font-medium text-[#666666] hover:text-[#111111] underline underline-offset-2"
                  >
                    All
                  </a>
                ) : null}
              </div>
              {renderCategoryTree(facets.categories)}
            </div>
          )
        }

        if (dim.key === 'tags') {
          const allowSet = dim.allow_tag_slugs?.length
            ? new Set(dim.allow_tag_slugs.map((s) => s.toLowerCase()))
            : null
          const sourceTags = allowSet
            ? (facets.allTags.length > 0 ? facets.allTags : facets.hotTags).filter((t) =>
                allowSet.has(t.slug.toLowerCase()),
              )
            : displayTags
          if (sourceTags.length === 0) return null
          return (
            <div key="tags">
              <h3 className="m-0 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373] mb-3">
                {dim.label || 'Hot Tags'}
              </h3>
              <div className="flex flex-wrap gap-1.5">
                {sourceTags.slice(0, 30).map((tag) => {
                  const active = params.tag?.toLowerCase() === tag.slug.toLowerCase()
                  const href = appendSubHandleQuery(
                    buildCatalogHref(basePath, params, {
                      tag: active ? undefined : tag.slug,
                      page: undefined,
                    }),
                    preserveSubHandle,
                  )
                  return (
                    <a
                      key={tag.id}
                      href={href}
                      onClick={onNavigate}
                      className={`rounded-full px-3 py-1 text-[12px] font-medium no-underline border transition-colors ${
                        active
                          ? 'bg-[#0B0B0B] text-white border-[#0B0B0B]'
                          : 'bg-[#f8f9fa] text-[#333333] border-[#e5e5e5] hover:border-[#0B0B0B] hover:bg-white'
                      }`}
                    >
                      {tag.name}
                    </a>
                  )
                })}
              </div>
            </div>
          )
        }

        if (dim.key === 'collections') {
          if (facets.collections.length === 0) return null
          return (
            <div key="collections">
              <h3 className="m-0 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373] mb-3">
                {dim.label || 'Collections'}
              </h3>
              <ul className="space-y-1 list-none m-0 p-0">
                {facets.collections.map((col) => {
                  const active = params.collection?.toLowerCase() === col.slug.toLowerCase()
                  const href = appendSubHandleQuery(
                    buildCatalogHref(basePath, params, {
                      collection: active ? undefined : col.slug,
                      page: undefined,
                    }),
                    preserveSubHandle,
                  )
                  return (
                    <li key={col.id}>
                      <a
                        href={href}
                        onClick={onNavigate}
                        className={`block rounded-[8px] px-2.5 py-1.5 text-[13.5px] no-underline transition-colors ${
                          active
                            ? 'bg-[#0B0B0B] text-white font-medium'
                            : 'text-[#333333] hover:bg-[#f4f4f5] hover:text-[#111111]'
                        }`}
                      >
                        {col.name}
                      </a>
                    </li>
                  )
                })}
              </ul>
            </div>
          )
        }

        return null
      })}
    </div>
  )
}

export interface CatalogToolbarProps {
  basePath: string
  params: ShopBrowseParams
  totalCount: number
  showPieceCount?: boolean
  showSortDropdown?: boolean
  allowedSorts?: readonly CatalogSort[]
  onOpenFilterDrawer?: () => void
  activeFilterCount?: number
}

export function CatalogToolbar({
  basePath,
  params,
  totalCount,
  showPieceCount = true,
  showSortDropdown = true,
  allowedSorts,
  onOpenFilterDrawer,
  activeFilterCount = 0,
}: CatalogToolbarProps) {
  const sortOptions = allowedSorts?.length
    ? CATALOG_SORT_OPTIONS.filter((opt) => allowedSorts.includes(opt.value))
    : CATALOG_SORT_OPTIONS

  if (!showPieceCount && !showSortDropdown && !onOpenFilterDrawer) {
    return null
  }

  const handleSortChange = (nextSort: string) => {
    const href = buildCatalogHref(basePath, params, {
      sort: nextSort as CatalogSort,
      page: undefined,
    })
    window.location.assign(href)
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-y border-[#e5e5e5] py-2">
      <div className="flex items-center gap-3">
        {showPieceCount ? (
          <p className="m-0 text-[13.5px] text-[#595959] tabular-nums">
            <span className="font-semibold text-[#111111]">
              {totalCount.toLocaleString('en-US')}
            </span>{' '}
            {totalCount === 1 ? 'piece' : 'pieces'}
          </p>
        ) : null}
        {onOpenFilterDrawer ? (
          <button
            type="button"
            data-track-id="collection_filter"
            onClick={onOpenFilterDrawer}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#d4d4d4] bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-[#111111] hover:border-[#0B0B0B] transition-colors cursor-pointer"
          >
            <span>Filter</span>
            {activeFilterCount > 0 ? (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[#0B0B0B] px-1 text-[10.5px] font-semibold text-white tabular-nums">
                {activeFilterCount}
              </span>
            ) : null}
          </button>
        ) : null}
      </div>

      {showSortDropdown && sortOptions.length > 0 ? (
        <div className="flex items-center gap-2">
          <label
            htmlFor="catalog-sort-select"
            className="text-[12.5px] font-medium text-[#666666] whitespace-nowrap"
          >
            Sort by
          </label>
          <div className="relative">
            <select
              id="catalog-sort-select"
              aria-label="Sort products"
              data-track-id="collection_filter"
              value={params.sort}
              onChange={(e) => handleSortChange(e.target.value)}
              className="appearance-none rounded-full border border-[#d4d4d4] bg-white pl-3.5 pr-9 py-1.5 text-[13px] font-medium text-[#111111] hover:border-[#0B0B0B] focus:border-[#0B0B0B] focus:outline-none transition-colors cursor-pointer"
            >
              {sortOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <ChevronDown
              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#555555]"
              strokeWidth={1.75}
            />
          </div>
        </div>
      ) : null}
    </div>
  )
}

export interface CatalogFloatingFilterProps {
  basePath: string
  params: ShopBrowseParams
  facets: ShopFacets
  activeCategoryHandle?: string | null
  preserveSubHandle?: string | null
  filterConfig?: CategoryFilterConfig
  open?: boolean
  onOpenChange?: (open: boolean) => void
  hideFloatingPill?: boolean
}

export function CatalogFloatingFilter({
  basePath,
  params,
  facets,
  activeCategoryHandle = null,
  preserveSubHandle = null,
  filterConfig,
  open,
  onOpenChange,
  hideFloatingPill = false,
}: CatalogFloatingFilterProps) {
  const [internalOpen, setInternalOpen] = useState(false)
  const drawerOpen = open !== undefined ? open : internalOpen
  const setDrawerOpen = onOpenChange ?? setInternalOpen

  useEffect(() => {
    if (!drawerOpen) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        setDrawerOpen(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = prevOverflow
    }
  }, [drawerOpen, setDrawerOpen])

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

  return (
    <>
      {showFloatingPill ? (
        <div
          className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom,0px)+88px)] md:bottom-[calc(env(safe-area-inset-bottom,0px)+24px)] z-[45] flex justify-center px-4"
        >
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label={
              activeCount > 0 ? `Filter and sort (${activeCount} active)` : 'Filter and sort'
            }
            aria-expanded={drawerOpen}
            aria-haspopup="dialog"
            data-waterfall-floating-filter="true"
            data-track-id="collection_filter"
            className="pointer-events-auto inline-flex items-center gap-2.5 rounded-full border border-[#2a2927] bg-[#0B0B0B] px-5 py-3 text-[13.5px] font-medium tracking-[0.01em] text-white shadow-[0_12px_32px_rgba(0,0,0,0.28),0_2px_6px_rgba(0,0,0,0.16)] transition-all duration-200 hover:-translate-y-0.5 hover:bg-[#000000] active:translate-y-0 cursor-pointer"
          >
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
                className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-white px-1.5 text-[11px] font-semibold text-[#0B0B0B] tabular-nums"
              >
                {activeCount}
              </span>
            ) : null}
          </button>
        </div>
      ) : null}

      {/* Solid-Surface Left Slide-Over Filter Drawer (zero blur) */}
      {drawerOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Filter and sort"
          data-waterfall-filter-drawer="true"
          data-track-id="collection_filter"
          className="fixed inset-0 z-[55] flex justify-start"
        >
          <div
            aria-hidden="true"
            onClick={closeDrawer}
            className="fixed inset-0 bg-[#0B0B0B]/45 d4u-overlay-animate"
          />
          <div className="relative z-10 flex h-full w-[88vw] max-w-[380px] flex-col bg-white text-[#111111] shadow-[0_24px_60px_rgba(11,11,11,0.24)] border-r border-[#ece9e2] d4u-sheet-left-animate">
            <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[#e8e8e8] px-5 py-4 bg-white">
              <div className="min-w-0">
                <h2 className="m-0 text-sm font-semibold uppercase tracking-[0.06em] text-[#0B0B0B]">
                  Filter &amp; Sort
                </h2>
                <p className="mt-0.5 mb-0 text-xs text-[#737373]">
                  Explore categories, drops &amp; offers, and sort order.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close Filter and Sort"
                onClick={closeDrawer}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[#111111] hover:bg-[#f5f5f5] transition-colors cursor-pointer"
              >
                <X className="h-5 w-5" strokeWidth={1.75} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-5 space-y-7 bg-white">
              <div>
                <h3 className="m-0 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373] mb-3">
                  Sort By
                </h3>
                <ul role="list" className="grid grid-cols-1 gap-1.5 list-none m-0 p-0">
                  {sortOptions.map((opt) => {
                    const isSelected = params.sort === opt.value
                    const href = appendSubHandleQuery(
                      buildCatalogHref(basePath, params, {
                        sort: opt.value,
                        page: undefined,
                      }),
                      preserveSubHandle,
                    )
                    return (
                      <li key={opt.value}>
                        <a
                          href={href}
                          onClick={closeDrawer}
                          aria-current={isSelected ? 'true' : undefined}
                          className={`flex items-center justify-between gap-2 rounded-[10px] border px-3 py-2 text-[13.5px] no-underline transition-colors ${
                            isSelected
                              ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white font-medium'
                              : 'border-[#ebebeb] bg-white text-[#333333] hover:border-[#0B0B0B] hover:text-[#111111]'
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
                              <span className="h-1.5 w-1.5 rounded-full bg-[#0B0B0B]" />
                            ) : null}
                          </span>
                        </a>
                      </li>
                    )
                  })}
                </ul>
              </div>

              <div className="border-t border-[#efefef]" />

              <CatalogFilterList
                basePath={basePath}
                params={params}
                facets={facets}
                activeCategoryHandle={activeCategoryHandle}
                preserveSubHandle={preserveSubHandle}
                filterConfig={filterConfig}
                onNavigate={closeDrawer}
              />
            </div>

            <div className="border-t border-[#e8e8e8] bg-white px-5 py-4">
              {hasResettableQueryFilters && basePath !== '/shop' ? (
                <div className="grid grid-cols-2 gap-2.5">
                  <a
                    href={appendSubHandleQuery(basePath, preserveSubHandle)}
                    onClick={closeDrawer}
                    className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#d4d4d4] bg-white px-4 py-2.5 text-[13px] font-medium text-[#111111] no-underline hover:border-[#0B0B0B] transition-colors"
                  >
                    <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>{basePath === '/search' ? 'Clear Search' : 'Reset'}</span>
                  </a>
                  <a
                    href="/shop"
                    onClick={closeDrawer}
                    className="inline-flex items-center justify-center rounded-full bg-[#0B0B0B] px-4 py-2.5 text-[13px] font-medium text-white no-underline hover:bg-[#2a2a2a] transition-colors"
                  >
                    All Categories
                  </a>
                </div>
              ) : (
                <a
                  href="/shop"
                  onClick={closeDrawer}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-[#0B0B0B] bg-white px-4 py-2.5 text-[13px] font-medium text-[#0B0B0B] no-underline hover:bg-[#0B0B0B] hover:text-white transition-colors"
                >
                  <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>All Categories / Reset</span>
                </a>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}

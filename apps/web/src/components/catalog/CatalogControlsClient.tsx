'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ChevronDown } from 'lucide-react'
import type { CategoryPageConfigV1 } from '@d4u/contracts/category-page'
import {
  buildCatalogHref,
  type CatalogFeed,
  type CatalogSort,
  type CategoryNode,
  type ShopBrowseParams,
  type ShopFacets,
} from '@/lib/catalog-api'
import { navigateRespectingPrivacyBoundary } from '@/lib/tracking'

export type CatalogFilterConfig = CategoryPageConfigV1['filters']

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

export interface CatalogFilterListProps {
  basePath: string
  params: ShopBrowseParams
  facets: ShopFacets
  activeCategoryHandle?: string | null
  preserveSubHandle?: string | null
  filterConfig?: CatalogFilterConfig
  onNavigate?: () => void
}

function appendSubHandleQuery(href: string, subHandle?: string | null): string {
  const clean = subHandle?.trim()
  if (!clean || clean.toLowerCase() === 'all') return href
  const [pathname, existingQuery = ''] = href.split('?')
  const qs = new URLSearchParams(existingQuery)
  qs.set('sub', clean)
  const query = qs.toString()
  return query ? `${pathname}?${query}` : pathname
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
  const renderCategoryTree = (nodes: CategoryNode[], depth = 0) => {
    return (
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
              <Link
                href={node.href}
                prefetch={false}
                onClick={onNavigate}
                className={`flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-[13.5px] no-underline transition-colors ${
                  isSelected
                    ? 'bg-[#111111] text-white font-medium'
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
              </Link>
              {hasChildren ? renderCategoryTree(node.children, depth + 1) : null}
            </li>
          )
        })}
      </ul>
    )
  }

  const displayTags =
    facets.hotTags.length > 0 ? facets.hotTags : facets.allTags.slice(0, 14)

  const defaultDimensions: CatalogFilterConfig['dimensions'] = [
    { key: 'feeds', enabled: true, collapsed_by_default: false },
    { key: 'subcategories', enabled: true, collapsed_by_default: false },
    { key: 'tags', enabled: true, collapsed_by_default: false },
    { key: 'collections', enabled: true, collapsed_by_default: false },
  ]
  const activeDimensions = (filterConfig?.dimensions ?? defaultDimensions).filter(
    (d) => d.enabled
  )

  return (
    <div className="space-y-7">
      {activeDimensions.map((dim) => {
        if (dim.key === 'feeds') {
          return (
            <div key="feeds">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373] mb-3">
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
                    <Link
                      key={item.value}
                      href={href}
                      prefetch={false}
                      onClick={onNavigate}
                      className={`rounded-full px-3 py-1.5 text-[12.5px] font-medium no-underline border transition-colors ${
                        active
                          ? 'bg-[#111111] text-white border-[#111111]'
                          : 'bg-white text-[#333333] border-[#e5e5e5] hover:border-[#111111]'
                      }`}
                    >
                      {item.label}
                    </Link>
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
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373]">
                  {dim.label || 'Categories'}
                </h3>
                {activeCategoryHandle || params.category ? (
                  <Link
                    href="/shop"
                    prefetch={false}
                    onClick={onNavigate}
                    className="text-[11.5px] font-medium text-[#666666] hover:text-[#111111] underline underline-offset-2"
                  >
                    All
                  </Link>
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
                allowSet.has(t.slug.toLowerCase())
              )
            : displayTags
          if (sourceTags.length === 0) return null
          return (
            <div key="tags">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373] mb-3">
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
                    preserveSubHandle
                  )
                  return (
                    <Link
                      key={tag.id}
                      href={href}
                      prefetch={false}
                      onClick={onNavigate}
                      className={`rounded-full px-3 py-1 text-[12px] font-medium no-underline border transition-colors ${
                        active
                          ? 'bg-[#111111] text-white border-[#111111]'
                          : 'bg-[#f8f9fa] text-[#333333] border-[#e5e5e5] hover:border-[#111111] hover:bg-white'
                      }`}
                    >
                      {tag.name}
                    </Link>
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
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373] mb-3">
                {dim.label || 'Collections'}
              </h3>
              <ul className="space-y-1 list-none m-0 p-0">
                {facets.collections.map((col) => {
                  const active =
                    params.collection?.toLowerCase() === col.slug.toLowerCase()
                  const href = appendSubHandleQuery(
                    buildCatalogHref(basePath, params, {
                      collection: active ? undefined : col.slug,
                      page: undefined,
                    }),
                    preserveSubHandle
                  )
                  return (
                    <li key={col.id}>
                      <Link
                        href={href}
                        prefetch={false}
                        onClick={onNavigate}
                        className={`block rounded-[8px] px-2.5 py-1.5 text-[13.5px] no-underline transition-colors ${
                          active
                            ? 'bg-[#111111] text-white font-medium'
                            : 'text-[#333333] hover:bg-[#f4f4f5] hover:text-[#111111]'
                        }`}
                      >
                        {col.name}
                      </Link>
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

export interface CatalogToolbarClientProps {
  basePath: string
  params: ShopBrowseParams
  totalCount: number
  showPieceCount?: boolean
  showSortDropdown?: boolean
  allowedSorts?: readonly CatalogSort[]
  onOpenFilterDrawer?: () => void
  activeFilterCount?: number
}

/**
 * Slim piece-count + interactive sort bar shared across `/shop`,
 * `/product-category/[...slug]`, and `/search` (filters live in
 * the floating `Filter & Sort` pill or optional toolbar button & slide-over drawer).
 */
export function CatalogToolbarClient({
  basePath,
  params,
  totalCount,
  showPieceCount = true,
  showSortDropdown = true,
  allowedSorts,
  onOpenFilterDrawer,
  activeFilterCount = 0,
}: CatalogToolbarClientProps) {
  const router = useRouter()

  const sortOptions = allowedSorts?.length
    ? CATALOG_SORT_OPTIONS.filter((opt) => allowedSorts.includes(opt.value))
    : CATALOG_SORT_OPTIONS

  if (!showPieceCount && !showSortDropdown && !onOpenFilterDrawer) {
    return null
  }

  const handleSortChange = (nextSort: string) => {
    const href = buildCatalogHref(basePath, params, {
      sort: nextSort,
      page: undefined,
    })
    if (typeof navigateRespectingPrivacyBoundary === 'function') {
      navigateRespectingPrivacyBoundary(href, (nextHref) => router.push(nextHref))
    } else {
      router.push(href)
    }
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
            className="inline-flex items-center gap-1.5 rounded-full border border-[#d4d4d4] bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-[#111111] hover:border-[#111111] transition-colors cursor-pointer"
          >
            <span>Filter</span>
            {activeFilterCount > 0 ? (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[#111111] px-1 text-[10.5px] font-semibold text-white tabular-nums">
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
              className="appearance-none rounded-full border border-[#d4d4d4] bg-white pl-3.5 pr-9 py-1.5 text-[13px] font-medium text-[#111111] hover:border-[#111111] focus:border-[#111111] focus:outline-none transition-colors cursor-pointer"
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

'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { SlidersHorizontal, ChevronDown } from 'lucide-react'
import { Drawer } from '@/components/ui/Drawer'
import {
  buildCatalogHref,
  type CatalogFeed,
  type CatalogSort,
  type CategoryNode,
  type ShopBrowseParams,
  type ShopFacets,
} from '@/lib/catalog-api'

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
  onNavigate?: () => void
}

export function CatalogFilterList({
  basePath,
  params,
  facets,
  activeCategoryHandle,
  onNavigate,
}: CatalogFilterListProps) {
  const renderCategoryTree = (nodes: CategoryNode[], depth = 0) => {
    return (
      <ul className={depth === 0 ? 'space-y-1.5 list-none m-0 p-0' : 'mt-1 ml-3 pl-2.5 border-l border-[#e5e5e5] space-y-1 list-none'}>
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

  return (
    <div className="space-y-7">
      {/* Quick Feeds */}
      <div>
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373] mb-3">
          Drops &amp; Offers
        </h3>
        <div className="flex flex-wrap gap-2">
          {CATALOG_FEED_OPTIONS.map((item) => {
            const active = params.feed === item.value
            const href = buildCatalogHref('/shop', params, {
              feed: active ? undefined : item.value,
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

      {/* Categories Tree */}
      {facets.categories.length > 0 ? (
        <div>
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373]">
              Categories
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
      ) : null}

      {/* Hot Tags */}
      {displayTags.length > 0 ? (
        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373] mb-3">
            Hot Tags
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {displayTags.slice(0, 14).map((tag) => {
              const active = params.tag?.toLowerCase() === tag.slug.toLowerCase()
              const href = buildCatalogHref(basePath, params, {
                tag: active ? undefined : tag.slug,
                page: undefined,
              })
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
      ) : null}

      {/* Collections */}
      {facets.collections.length > 0 ? (
        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373] mb-3">
            Collections
          </h3>
          <ul className="space-y-1 list-none m-0 p-0">
            {facets.collections.map((col) => {
              const active =
                params.collection?.toLowerCase() === col.slug.toLowerCase()
              const href = buildCatalogHref(basePath, params, {
                collection: active ? undefined : col.slug,
                page: undefined,
              })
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
      ) : null}
    </div>
  )
}

export interface CatalogToolbarClientProps {
  basePath: string
  params: ShopBrowseParams
  facets: ShopFacets
  totalCount: number
  activeFilterCount: number
  activeCategoryHandle?: string | null
  hideFilters?: boolean
  compact?: boolean
}

/**
 * Interactive sort dropdown + mobile Radix filter drawer for `/shop`,
 * `/product-category/[...slug]`, and `/search`.
 */
export function CatalogToolbarClient({
  basePath,
  params,
  facets,
  totalCount,
  activeFilterCount,
  activeCategoryHandle,
  hideFilters = false,
  compact = false,
}: CatalogToolbarClientProps) {
  const router = useRouter()
  const [drawerOpen, setDrawerOpen] = useState(false)

  const handleSortChange = (nextSort: string) => {
    const href = buildCatalogHref(basePath, params, {
      sort: nextSort,
      page: undefined,
    })
    router.push(href)
  }

  return (
    <>
      <div
        className={`flex flex-wrap items-center justify-between gap-3 border-y border-[#e5e5e5] ${
          compact ? 'py-2.5' : 'py-3.5'
        }`}
      >
        <div className="flex items-center gap-3">
          {!hideFilters ? (
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="lg:hidden inline-flex items-center gap-2 rounded-full border border-[#d4d4d4] bg-white px-3.5 py-2 text-[13px] font-medium text-[#111111] hover:border-[#111111] transition-colors cursor-pointer"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Filters</span>
              {activeFilterCount > 0 ? (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#111111] px-1.5 text-[11px] font-semibold text-white tabular-nums">
                  {activeFilterCount}
                </span>
              ) : null}
            </button>
          ) : null}

          <p className="m-0 text-[13.5px] text-[#595959] tabular-nums">
            <span className="font-semibold text-[#111111]">
              {totalCount.toLocaleString('en-US')}
            </span>{' '}
            {totalCount === 1 ? 'piece' : 'pieces'}
          </p>
        </div>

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
              value={params.sort}
              onChange={(e) => handleSortChange(e.target.value)}
              className="appearance-none rounded-full border border-[#d4d4d4] bg-white pl-3.5 pr-9 py-1.5 text-[13px] font-medium text-[#111111] hover:border-[#111111] focus:border-[#111111] focus:outline-none transition-colors cursor-pointer"
            >
              {CATALOG_SORT_OPTIONS.map((opt) => (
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
      </div>

      {!hideFilters ? (
        <Drawer
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          side="left"
          title="Filter Catalog"
          description="Refine by category, tag, collection, or drop."
        >
          <div className="flex-1 overflow-y-auto px-5 py-5">
            <CatalogFilterList
              basePath={basePath}
              params={params}
              facets={facets}
              activeCategoryHandle={activeCategoryHandle}
              onNavigate={() => setDrawerOpen(false)}
            />
          </div>
        </Drawer>
      ) : null}
    </>
  )
}

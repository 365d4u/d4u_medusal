import type { ShopBrowseParams } from './catalog-api.ts'

export type CatalogLayoutMode = 'grid' | 'waterfall'

export interface WaterfallFilterState {
  activeCount: number
  isSubcategory: boolean
  hasNonDefaultSort: boolean
  hasResettableQueryFilters: boolean
  resetHref: string
}

/**
 * Desktop left sidebar is preserved for standard grid catalog pages (`/shop`, `/search`)
 * and omitted on `/product-category/[...slug]` (`layout="waterfall"`) so the masonry
 * waterfall spans 100% of the page content container width.
 */
export function shouldShowDesktopCatalogSidebar(
  layout: CatalogLayoutMode,
  showSidebar: boolean
): boolean {
  return layout !== 'waterfall' && showSidebar
}

/**
 * On `/product-category/[...slug]` (`layout="waterfall"`), the always-reachable
 * floating filter button + slide-over drawer replaces both the desktop sidebar
 * and the mobile inline Filters button.
 */
export function shouldShowWaterfallFloatingFilter(
  layout: CatalogLayoutMode,
  showSidebar: boolean
): boolean {
  return layout === 'waterfall' && showSidebar
}

/**
 * Standard grid pages keep the inline mobile "Filters" button inside the toolbar;
 * waterfall category pages omit it so there is no duplicate trigger competing with
 * the floating filter button.
 */
export function shouldShowInlineToolbarFilters(
  layout: CatalogLayoutMode,
  showSidebar: boolean
): boolean {
  return layout !== 'waterfall' && showSidebar
}

/**
 * Returns `true` when `basePath` points to a nested subcategory under
 * `/product-category/<root>/<child>...` (2+ slug segments).
 */
export function isSubcategoryPath(basePath: string): boolean {
  const cleanPath = basePath.split(/[?#]/, 1)[0] ?? ''
  if (!cleanPath.startsWith('/product-category/')) return false
  const segments = cleanPath
    .slice('/product-category/'.length)
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
  return segments.length >= 2
}

/**
 * Computes the active indicator badge count and reset destination for the
 * waterfall floating filter pill.
 */
export function getWaterfallFilterState(
  basePath: string,
  params: Pick<ShopBrowseParams, 'sort' | 'feed' | 'tag' | 'collection' | 'q'>
): WaterfallFilterState {
  const isSubcategory = isSubcategoryPath(basePath)
  const hasNonDefaultSort = Boolean(params.sort && params.sort !== 'menu_order')
  const hasFeed = Boolean(params.feed)
  const hasTag = Boolean(params.tag)
  const hasCollection = Boolean(params.collection)
  const hasQuery = Boolean(params.q)

  const hasResettableQueryFilters =
    hasNonDefaultSort || hasFeed || hasTag || hasCollection || hasQuery

  let activeCount = 0
  if (isSubcategory) activeCount += 1
  if (hasNonDefaultSort) activeCount += 1
  if (hasFeed) activeCount += 1
  if (hasTag) activeCount += 1
  if (hasCollection) activeCount += 1
  if (hasQuery) activeCount += 1

  return {
    activeCount,
    isSubcategory,
    hasNonDefaultSort,
    hasResettableQueryFilters,
    resetHref: hasResettableQueryFilters ? basePath : '/shop',
  }
}

import type { ShopBrowseParams } from './catalog-api.ts'

export interface WaterfallFilterState {
  activeCount: number
  isSubcategory: boolean
  hasNonDefaultSort: boolean
  hasResettableQueryFilters: boolean
  resetHref: string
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
 * unified waterfall floating filter pill across `/shop`,
 * `/product-category/[...slug]`, and `/search`.
 */
export function getWaterfallFilterState(
  basePath: string,
  params: Pick<
    ShopBrowseParams,
    'sort' | 'feed' | 'tag' | 'collection' | 'q' | 'category'
  >
): WaterfallFilterState {
  const cleanPath = basePath.split(/[?#]/, 1)[0] ?? ''
  const isSubcategory = isSubcategoryPath(cleanPath)
  const hasNonDefaultSort = Boolean(params.sort && params.sort !== 'menu_order')
  const hasFeed = Boolean(params.feed)
  const hasTag = Boolean(params.tag)
  const hasCollection = Boolean(params.collection)
  const hasQuery = Boolean(params.q)
  const hasCategoryParam =
    !cleanPath.startsWith('/product-category/') && Boolean(params.category)

  const hasResettableQueryFilters =
    hasNonDefaultSort ||
    hasFeed ||
    hasTag ||
    hasCollection ||
    hasQuery ||
    hasCategoryParam

  let activeCount = 0
  if (isSubcategory) activeCount += 1
  if (hasNonDefaultSort) activeCount += 1
  if (hasFeed) activeCount += 1
  if (hasTag) activeCount += 1
  if (hasCollection) activeCount += 1
  if (hasQuery) activeCount += 1
  if (hasCategoryParam) activeCount += 1

  return {
    activeCount,
    isSubcategory,
    hasNonDefaultSort,
    hasResettableQueryFilters,
    resetHref: hasResettableQueryFilters ? cleanPath || '/shop' : '/shop',
  }
}

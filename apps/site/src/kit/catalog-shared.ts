/**
 * Pure client-safe catalog types & URL/facet helpers shared between SSR (`catalog-api.ts`)
 * and interactive catalog islands (`src/sections/catalog/*`). Zero Zod or server-only imports.
 */

import type {
  CatalogProductCard,
  HighCustomPinnedDailyStoryItem,
} from './homepage-api'

export type CatalogSort =
  | 'menu_order'
  | 'popularity'
  | 'rating'
  | 'date'
  | 'price'
  | 'price-desc'

export type CatalogFeed = 'fresh' | 'flash' | 'live'

export const ALLOWED_CATALOG_SORTS: readonly CatalogSort[] = [
  'menu_order',
  'popularity',
  'rating',
  'date',
  'price',
  'price-desc',
]

export const DEFAULT_SHOP_PAGE_SIZE = 24
export const MAX_EXCLUDE_PRODUCT_IDS = 60
export const MAX_EXCLUDE_PRODUCT_IDS_ENCODED_BYTES = 3072
export const DEFAULT_DAILY_STORY_DEPOSIT_HINT = 'Start with $100 deposit'

const CANONICAL_PRODUCT_ID = /^prod_[A-Za-z0-9_-]{1,120}$/
const EXCLUDE_PRODUCT_IDS_PARAM_PREFIX_BYTES = 'exclude_product_ids='.length

export interface StoreCustomProductPricing {
  pricing_mode: 'standard' | 'custom_quote'
  currency_code: string
  deposit_cents: number | null
  estimated_total_min_cents: number | null
  estimated_total_max_cents: number | null
  estimated_price_note: string | null
  self_serve_deposit_enabled: boolean
}

export interface CatalogProductItem extends CatalogProductCard {
  image_width?: number | null
  image_height?: number | null
  cover_video_width?: number | null
  cover_video_height?: number | null
  video_url?: string | null
  video_width?: number | null
  video_height?: number | null
  inStock: boolean
  ratingAvg: number | null
  reviewCount: number
  isSemiCustom: boolean
  customPricing?: StoreCustomProductPricing | null
}

export interface CategoryNode {
  id: string
  handle: string
  name: string
  description?: string | null
  parentId: string | null
  pathSegments: string[]
  href: string
  count: number | null
  children: CategoryNode[]
}

export interface CuratedTagLink {
  id: string
  name: string
  slug: string
  href: string
  count: number
}

export interface CuratedCollectionLink {
  id: string
  name: string
  slug: string
  href: string
}

export interface ShopBrowseParams {
  q?: string
  category?: string
  tag?: string
  collection?: string
  sort: CatalogSort
  feed?: CatalogFeed
  page: number
  limit: number
  excludeProductIds?: readonly string[]
}

export interface CatalogBrowseResult {
  products: CatalogProductItem[]
  count: number
  page: number
  limit: number
  totalPages: number
  resolvedCategory: CategoryNode | null
  degraded?: boolean
}

export interface ShopFacets {
  categories: CategoryNode[]
  hotTags: CuratedTagLink[]
  allTags: CuratedTagLink[]
  collections: CuratedCollectionLink[]
}

export interface BreadcrumbItem {
  label: string
  href?: string
}

export interface HighCustomPinnedProductItem {
  readonly pin_id: string
  readonly position: number
  readonly kind: 'product'
  readonly product: CatalogProductItem
}

export interface HighCustomPinnedDailyStoryFull extends HighCustomPinnedDailyStoryItem {
  readonly cover_video_width: number | null
  readonly cover_video_height: number | null
  readonly cover_image_width: number | null
  readonly cover_image_height: number | null
  readonly full_video_width: number | null
  readonly full_video_height: number | null
  readonly duration_sec: number | null
  readonly quote_cta: true
}

export type HighCustomPinItem =
  | HighCustomPinnedProductItem
  | HighCustomPinnedDailyStoryFull

export interface HighCustomPinsResult {
  readonly enabled: boolean
  readonly degraded: boolean
  readonly category: string | null
  readonly pinned_product_ids: string[]
  readonly pinned_product_handles: string[]
  readonly items: HighCustomPinItem[]
}

export function capExcludeProductIdsForQuery(
  ids: readonly string[] | undefined,
  maxCount = MAX_EXCLUDE_PRODUCT_IDS,
  maxEncodedBytes = MAX_EXCLUDE_PRODUCT_IDS_ENCODED_BYTES,
): string[] {
  if (!Array.isArray(ids) || ids.length === 0) return []
  const deduped: string[] = []
  const seen = new Set<string>()
  let encodedBytes = EXCLUDE_PRODUCT_IDS_PARAM_PREFIX_BYTES

  for (const raw of ids) {
    if (typeof raw !== 'string') continue
    const clean = raw.trim()
    if (!CANONICAL_PRODUCT_ID.test(clean) || seen.has(clean)) continue
    const encodedIdLen = encodeURIComponent(clean).length
    const nextBytes =
      deduped.length === 0 ? encodedBytes + encodedIdLen : encodedBytes + 3 + encodedIdLen
    if (nextBytes > maxEncodedBytes) break
    seen.add(clean)
    deduped.push(clean)
    encodedBytes = nextBytes
    if (deduped.length >= maxCount) break
  }

  return deduped
}

export function buildCatalogHref(
  basePath: string,
  params: Partial<ShopBrowseParams>,
  overrides: Partial<
    Record<keyof ShopBrowseParams, string | number | undefined | null>
  > = {},
): string {
  const merged: Record<string, string | number | undefined | null> = {
    q: params.q,
    category: params.category,
    tag: params.tag,
    collection: params.collection,
    sort: params.sort && params.sort !== 'menu_order' ? params.sort : undefined,
    feed: params.feed,
    page: params.page && params.page > 1 ? params.page : undefined,
    ...overrides,
  }

  if (basePath.startsWith('/product-category/')) {
    merged.category = undefined
  }

  const qs = new URLSearchParams()
  for (const key of ['q', 'category', 'tag', 'collection', 'feed', 'sort', 'page']) {
    const val = merged[key]
    if (val === undefined || val === null || val === '') continue
    if (key === 'sort' && val === 'menu_order') continue
    if (key === 'page' && Number(val) <= 1) continue
    qs.set(key, String(val))
  }
  const query = qs.toString()
  return query ? `${basePath}?${query}` : basePath
}

export function buildHighCustomFilterHref(
  basePath: string,
  params: Partial<ShopBrowseParams>,
  overrides: Partial<
    Record<keyof ShopBrowseParams, string | number | undefined | null>
  > = {},
  subHandle?: string | null,
): string {
  const baseHref = buildCatalogHref(basePath, params, overrides)
  const cleanSub = subHandle?.trim()
  if (!cleanSub || cleanSub.toLowerCase() === 'all') {
    return baseHref
  }
  const [pathname, existingQuery = ''] = baseHref.split('?')
  const qs = new URLSearchParams(existingQuery)
  qs.set('sub', cleanSub)
  const query = qs.toString()
  return query ? `${pathname}?${query}` : pathname
}

export function pruneFacetsForFilterDrawer(
  facets: ShopFacets,
  activeTagSlug?: string | null,
  maxTags = 14,
): ShopFacets {
  const categories = facets.categories.map((root) => ({
    ...root,
    children: root.children.map((child) => ({ ...child, children: [] })),
  }))

  const trimTags = (primary: CuratedTagLink[], fallback: CuratedTagLink[]) => {
    const trimmed = primary.slice(0, maxTags)
    const normalized = activeTagSlug?.trim().toLowerCase()
    if (!normalized) return trimmed
    if (trimmed.some((t) => t.slug.toLowerCase() === normalized)) return trimmed
    const matched =
      primary.find((t) => t.slug.toLowerCase() === normalized) ??
      fallback.find((t) => t.slug.toLowerCase() === normalized)
    if (!matched) return trimmed
    return trimmed.length < maxTags
      ? [...trimmed, matched]
      : [...trimmed.slice(0, maxTags - 1), matched]
  }

  if (facets.hotTags.length > 0) {
    return {
      categories,
      hotTags: trimTags(facets.hotTags, facets.allTags),
      allTags: [],
      collections: facets.collections,
    }
  }
  return {
    categories,
    hotTags: [],
    allTags: trimTags(facets.allTags, facets.allTags),
    collections: facets.collections,
  }
}

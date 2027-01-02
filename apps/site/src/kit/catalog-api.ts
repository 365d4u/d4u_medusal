/**
 * Server-side read-only public storefront catalog data loader for `apps/site`
 * (`/shop`, `/search`, `/product-category/[...slug]`).
 *
 * Security & caching guarantees:
 * - NEVER reads or forwards incoming request `Cookie` or `Authorization` headers.
 * - Uses strict bounded timeouts and deterministic offline fallback so preview/CI
 *   never crashes or white-screens.
 * - Preserves 1:1 308 legacy taxonomy redirects, 404 on unknown categories,
 *   CategoryPageConfigV1 validation, and high-custom pins/stories resolution.
 */

import {
  CategoryPageConfigV1,
  type CategoryPageConfigV1 as CategoryPageConfigType,
} from './contracts/category-page'
import {
  canonicalizeLegacyCategoryHandle,
  isLegacyRetiredCategoryHandle,
  lookupLegacyCustomCategoryPath,
  stripLegacyPersonalizedSuffix,
} from './custom-taxonomy-map'
import type {
  CatalogProductCard,
  CatalogProductSale,
  HighCustomPinnedDailyStoryItem,
  HotStoryVideoItem,
} from './homepage-api'
import {
  CANONICAL_CUSTOM_CHILDREN,
  DEFAULT_STOREFRONT_NAV_ITEMS,
  type SiteHeaderNavMenuItem,
  type SiteHeaderNavSubItem,
  type SiteTopAnnouncement,
} from './SiteHeaderIsland'
import {
  decodeHtmlEntities,
  toSafeCoverVideoUrl,
  toSafeImageUrl,
  toSafeInternalHref,
  toSafeVideoUrl,
} from './site-assets'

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

const SAFE_SLUG_SEGMENT = /^[a-z0-9][a-z0-9._-]{0,120}$/i
const CANONICAL_PRODUCT_ID = /^prod_[A-Za-z0-9_-]{1,120}$/
const SAFE_OPAQUE_ID = /^[A-Za-z0-9_-]{1,128}$/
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

export interface CategoryIndex {
  roots: CategoryNode[]
  byId: Map<string, CategoryNode>
  byPath: Map<string, CategoryNode>
  byHandle: Map<string, CategoryNode[]>
  degraded?: boolean
}

export type CategoryRouteResolution =
  | { kind: 'match'; node: CategoryNode; breadcrumbs: CategoryNode[] }
  | { kind: 'redirect'; destination: string }
  | { kind: 'not_found' }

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

export interface LiveCategoryPageData {
  category: {
    id: string
    handle: string
    name: string
    description: string | null
  }
  live_version: number
  config: CategoryPageConfigType
  config_sha256: string | null
  featured_carousels: Record<string, CatalogProductItem[]>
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

export interface CatalogShellData {
  announcements: SiteTopAnnouncement[]
  navItems: SiteHeaderNavMenuItem[]
  siteVerifications: Array<{ name: string; content: string }>
}

export type RuntimeEnvMap = Record<string, string | undefined>

function resolveUpstreamConfig(runtimeEnv?: RuntimeEnvMap): {
  backendUrl: string
  publishableKey: string
} | null {
  const env = runtimeEnv ?? {}
  const backendUrl = (
    env.MEDUSA_BACKEND_URL ||
    env.PUBLIC_MEDUSA_BACKEND_URL ||
    import.meta.env.MEDUSA_BACKEND_URL ||
    import.meta.env.PUBLIC_MEDUSA_BACKEND_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '')

  const publishableKey = (
    env.MEDUSA_PUBLISHABLE_KEY ||
    env.PUBLIC_MEDUSA_PUBLISHABLE_KEY ||
    import.meta.env.MEDUSA_PUBLISHABLE_KEY ||
    import.meta.env.PUBLIC_MEDUSA_PUBLISHABLE_KEY ||
    ''
  ).trim()

  if (!backendUrl) return null
  return { backendUrl, publishableKey }
}

async function fetchPublicJson(
  path: string,
  runtimeEnv?: RuntimeEnvMap,
  timeoutMs = 3500,
): Promise<unknown | null> {
  const cfg = resolveUpstreamConfig(runtimeEnv)
  if (!cfg) return null

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    // Strictly public GET — NEVER forward Cookie or Authorization headers!
    const res = await fetch(`${cfg.backendUrl}${path}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...(cfg.publishableKey ? { 'x-publishable-api-key': cfg.publishableKey } : {}),
      },
      signal: controller.signal,
    })
    if (!res.ok) return null
    return await res.json().catch(() => null)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asCleanText(value: unknown, maxLen = 240): string | null {
  if (typeof value !== 'string') return null
  const clean = decodeHtmlEntities(value.trim())
  if (!clean) return null
  return clean.length > maxLen ? clean.slice(0, maxLen) : clean
}

function asPositiveInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value)
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10)
    return parsed > 0 ? parsed : null
  }
  return null
}

function asNonNegInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value)
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

function parseDimension(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8192) {
    return value
  }
  return null
}

function normalizePriceString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value.toFixed(2)
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/^\$/, '').replace(/,/g, '')
    if (!cleaned) return null
    const num = Number(cleaned)
    if (Number.isFinite(num) && num >= 0) return num.toFixed(2)
  }
  return null
}

function parseCustomPricing(raw: unknown): StoreCustomProductPricing | null {
  const rec = asRecord(raw)
  if (!rec || rec.pricing_mode !== 'custom_quote') return null
  const currency =
    typeof rec.currency_code === 'string' && /^[A-Za-z]{3}$/.test(rec.currency_code.trim())
      ? rec.currency_code.trim().toUpperCase()
      : 'USD'
  const depositCents = asPositiveInt(rec.deposit_cents)
  const minCents = asPositiveInt(rec.estimated_total_min_cents)
  const maxCents = asPositiveInt(rec.estimated_total_max_cents)
  const note = asCleanText(rec.estimated_price_note, 240)
  return {
    pricing_mode: 'custom_quote',
    currency_code: currency,
    deposit_cents: depositCents,
    estimated_total_min_cents: minCents ?? maxCents,
    estimated_total_max_cents: maxCents ?? minCents,
    estimated_price_note: note,
    self_serve_deposit_enabled: depositCents !== null && rec.self_serve_deposit_enabled === true,
  }
}

export function projectCatalogProductCard(
  raw: unknown,
  opts: { isFlashSale?: boolean } = {},
): CatalogProductItem | null {
  const rec = asRecord(raw)
  if (!rec) return null
  const id = asCleanText(rec.id, 128)
  const handle = asCleanText(rec.handle ?? rec.slug, 160)
  const title = asCleanText(rec.title ?? rec.name, 180)
  if (!id || !title) return null

  const image =
    toSafeImageUrl(rec.thumbnail) ??
    toSafeImageUrl(rec.image) ??
    toSafeImageUrl(rec.image_url) ??
    (Array.isArray(rec.images) ? toSafeImageUrl(asRecord(rec.images[0])?.url) : null)

  const hoverImage =
    toSafeImageUrl(rec.hover_image) ??
    toSafeImageUrl(rec.hoverImage) ??
    (Array.isArray(rec.images) ? toSafeImageUrl(asRecord(rec.images[1])?.url) : null)

  const coverVideoUrl =
    toSafeCoverVideoUrl(rec.cover_video_url) ??
    toSafeCoverVideoUrl(asRecord(rec.metadata)?.cover_video_url)
  const videoUrl = toSafeVideoUrl(rec.video_url) ?? toSafeVideoUrl(rec.video)

  const customPricing = parseCustomPricing(rec.custom_pricing)
  const requiresQuote =
    rec.requires_quote === true ||
    rec.requiresQuote === true ||
    customPricing?.pricing_mode === 'custom_quote'

  const price = normalizePriceString(
    rec.from_price ??
      rec.price ??
      rec.min_price ??
      asRecord(asRecord(Array.isArray(rec.variants) ? rec.variants[0] : null)?.calculated_price)
        ?.calculated_amount,
  )
  const compareAtPrice = normalizePriceString(rec.compare_at_price ?? rec.compareAtPrice)
  const currencyCode = asCleanText(rec.currency_code ?? rec.currencyCode, 6)?.toUpperCase() || 'USD'

  let customQuoteLabel: string | null = null
  let customQuoteSecondary: string | null = null
  if (requiresQuote && customPricing) {
    if (customPricing.deposit_cents) {
      customQuoteLabel = `Start with $${Math.round(customPricing.deposit_cents / 100)} Deposit`
      customQuoteSecondary = 'Made to order · 48h 3D CAD'
    }
  }

  const saleRec = asRecord(rec.sale)
  const sale: CatalogProductSale | null = saleRec
    ? {
        active: saleRec.active === true,
        label: asCleanText(saleRec.label, 40),
        endsAt: typeof saleRec.ends_at === 'string' ? saleRec.ends_at : null,
        remaining: asPositiveInt(saleRec.remaining),
        isLive: saleRec.is_live === true,
      }
    : null

  const primaryTag = asRecord(rec.primary_tag)
  const discountPercent = asPositiveInt(rec.discount_percent ?? rec.discountPercent)
  const rawRating =
    typeof rec.rating_avg === 'number'
      ? rec.rating_avg
      : typeof rec.ratingAvg === 'number'
        ? rec.ratingAvg
        : null
  const ratingAvg =
    rawRating !== null && Number.isFinite(rawRating) && rawRating >= 1 && rawRating <= 5
      ? Math.round(rawRating * 10) / 10
      : null
  const reviewCount = asNonNegInt(rec.review_count ?? rec.reviewCount) ?? 0

  return {
    id,
    handle: handle || id,
    title,
    subtitle: asCleanText(rec.subtitle, 220),
    href: handle ? `/product/${encodeURIComponent(handle)}` : '/shop',
    image,
    image_width: parseDimension(rec.image_width),
    image_height: parseDimension(rec.image_height),
    hoverImage,
    cover_video_url: coverVideoUrl,
    cover_video_width: parseDimension(rec.cover_video_width),
    cover_video_height: parseDimension(rec.cover_video_height),
    video: videoUrl,
    video_url: videoUrl,
    video_width: parseDimension(rec.video_width),
    video_height: parseDimension(rec.video_height),
    price,
    compareAtPrice,
    currencyCode,
    hasFromPrefix:
      rec.has_price_range === true ||
      rec.has_from_prefix === true ||
      rec.hasFromPrefix === true,
    requiresQuote,
    customQuoteLabel,
    customQuoteSecondary,
    customPricing,
    isReadyToShip: rec.is_ready_to_ship === true || rec.isReadyToShip === true,
    inStock: rec.in_stock !== false && rec.inStock !== false,
    discountPercent,
    badge: asCleanText(rec.badge, 40),
    primaryTagName: asCleanText(primaryTag?.name, 40),
    sale,
    ratingAvg,
    reviewCount,
    favoritesCount: asNonNegInt(rec.favorites_count ?? rec.favoritesCount) ?? 0,
    isFlashSale: Boolean(opts.isFlashSale || rec.is_flash_sale === true || sale?.active),
    flashEndTs: asPositiveInt(rec.flash_end_ts),
    flashRemaining: asPositiveInt(rec.flash_remaining ?? sale?.remaining),
    flashSold: asPositiveInt(rec.flash_sold),
    isSemiCustom: rec.is_semi_custom === true || rec.isSemiCustom === true,
  }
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

function isHiddenReadyToShipGroup(handle: string, name: string): boolean {
  const h = handle.trim().toLowerCase()
  const n = name.trim().toLowerCase()
  return h === 'group-product' || h === 'group-products' || n === 'group product'
}

export function buildCategoryIndex(
  nativeCategoriesRaw: unknown[],
  legacyTreeRaw: unknown,
): CategoryIndex {
  const legacyCountBySlug = new Map<string, number>()
  const collectLegacyCounts = (nodes: unknown) => {
    if (!Array.isArray(nodes)) return
    for (const item of nodes) {
      const rec = asRecord(item)
      if (!rec) continue
      const slug = typeof rec.slug === 'string' ? rec.slug.trim().toLowerCase() : ''
      const count = asNonNegInt(rec.count)
      if (slug && count !== null) {
        legacyCountBySlug.set(slug, count)
      }
      if (Array.isArray(rec.children)) {
        collectLegacyCounts(rec.children)
      }
    }
  }
  collectLegacyCounts(legacyTreeRaw)

  interface RawCat {
    id: string
    handle: string
    name: string
    description: string | null
    parentId: string | null
    rank: number
  }

  const rawList: RawCat[] = []
  for (const item of nativeCategoriesRaw) {
    const rec = asRecord(item)
    if (!rec) continue
    const id = typeof rec.id === 'string' ? rec.id.trim() : ''
    const handle = typeof rec.handle === 'string' ? rec.handle.trim().toLowerCase() : ''
    const name = asCleanText(rec.name, 100)
    if (!id || !handle || !name) continue
    if (handle === 'uncategorized' || handle === 'default') continue
    rawList.push({
      id,
      handle,
      name,
      description: asCleanText(rec.description, 320),
      parentId:
        typeof rec.parent_category_id === 'string' && rec.parent_category_id.trim()
          ? rec.parent_category_id.trim()
          : null,
      rank: typeof rec.rank === 'number' && Number.isFinite(rec.rank) ? rec.rank : 0,
    })
  }

  if (rawList.length === 0 && Array.isArray(legacyTreeRaw)) {
    const flattenLegacy = (nodes: unknown[], parentId: string | null) => {
      nodes.forEach((item, index) => {
        const rec = asRecord(item)
        if (!rec) return
        const handle = typeof rec.slug === 'string' ? rec.slug.trim().toLowerCase() : ''
        const name = asCleanText(rec.name, 100)
        if (!handle || !name || handle === 'uncategorized' || handle === 'default') return
        const id = rec.id !== undefined ? `legacy_${String(rec.id)}` : `legacy_${handle}`
        rawList.push({
          id,
          handle,
          name,
          description: asCleanText(rec.description, 320),
          parentId,
          rank: index,
        })
        if (Array.isArray(rec.children)) {
          flattenLegacy(rec.children, id)
        }
      })
    }
    flattenLegacy(legacyTreeRaw, null)
  }

  const rawById = new Map(rawList.map((c) => [c.id, c]))
  const childrenByParent = new Map<string | null, RawCat[]>()
  for (const cat of rawList) {
    const parentKey = cat.parentId && rawById.has(cat.parentId) ? cat.parentId : null
    const arr = childrenByParent.get(parentKey) ?? []
    arr.push(cat)
    childrenByParent.set(parentKey, arr)
  }

  for (const [, list] of childrenByParent) {
    list.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
  }

  const byId = new Map<string, CategoryNode>()
  const byPath = new Map<string, CategoryNode>()
  const byHandle = new Map<string, CategoryNode[]>()

  const buildNode = (raw: RawCat, ancestorHandles: string[]): CategoryNode => {
    const pathSegments = [...ancestorHandles, raw.handle]
    const pathKey = pathSegments.join('/')
    const childRaws = childrenByParent.get(raw.id) ?? []
    const children =
      ancestorHandles.length < 5 ? childRaws.map((child) => buildNode(child, pathSegments)) : []

    const node: CategoryNode = {
      id: raw.id,
      handle: raw.handle,
      name: raw.name,
      description: raw.description,
      parentId: raw.parentId,
      pathSegments,
      href: `/product-category/${pathSegments.map(encodeURIComponent).join('/')}`,
      count: legacyCountBySlug.get(raw.handle) ?? null,
      children:
        pathKey === 'ready-to-ship'
          ? children.filter((child) => !isHiddenReadyToShipGroup(child.handle, child.name))
          : children,
    }

    byId.set(node.id, node)
    byPath.set(pathKey, node)
    const handleMatches = byHandle.get(node.handle) ?? []
    handleMatches.push(node)
    byHandle.set(node.handle, handleMatches)
    return node
  }

  const rootOrder = ['high-custom', 'ready-to-ship']
  const rawRoots = (childrenByParent.get(null) ?? []).slice().sort((a, b) => {
    const ia = rootOrder.indexOf(a.handle)
    const ib = rootOrder.indexOf(b.handle)
    if (ia !== -1 || ib !== -1) {
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib)
    }
    return a.rank - b.rank || a.name.localeCompare(b.name)
  })

  const roots = rawRoots.map((r) => buildNode(r, []))
  return { roots, byId, byPath, byHandle }
}

function buildOfflineFallbackCategoryIndex(): CategoryIndex {
  const rawNative = [
    {
      id: 'pcat_offline_high_custom',
      name: 'Custom',
      handle: 'high-custom',
      parent_category_id: null,
      rank: 1,
      description:
        'One-of-a-kind bespoke commissions designed from scratch with 48h 3D CAD mockups.',
    },
    ...CANONICAL_CUSTOM_CHILDREN.map((c, idx) => ({
      id: `pcat_offline_hc_${c.slug}`,
      name: c.name,
      handle: c.slug,
      parent_category_id: 'pcat_offline_high_custom',
      rank: idx + 1,
      description: `Bespoke custom ${c.name.toLowerCase()} fine jewelry crafted to order.`,
    })),
    {
      id: 'pcat_offline_ready_to_ship',
      name: 'Ready To Ship',
      handle: 'ready-to-ship',
      parent_category_id: null,
      rank: 2,
      description: 'In-stock diamond-tested pieces ready for express insured dispatch.',
    },
  ]
  const index = buildCategoryIndex(rawNative, [])
  index.degraded = true
  return index
}

export async function fetchCategoryIndex(runtimeEnv?: RuntimeEnvMap): Promise<CategoryIndex> {
  if (!resolveUpstreamConfig(runtimeEnv)) {
    return buildOfflineFallbackCategoryIndex()
  }

  const fetchAllNative = async (): Promise<unknown[]> => {
    const all: unknown[] = []
    let offset = 0
    const limit = 100
    for (let page = 0; page < 5; page += 1) {
      const raw = await fetchPublicJson(
        `/store/product-categories?limit=${limit}&offset=${offset}&fields=id,name,handle,description,parent_category_id,rank`,
        runtimeEnv,
        3500,
      )
      const rec = asRecord(raw)
      const batch = Array.isArray(rec?.product_categories) ? rec.product_categories : []
      all.push(...batch)
      const total = asNonNegInt(rec?.count) ?? all.length
      if (batch.length < limit || all.length >= total) break
      offset += limit
    }
    return all
  }

  const [nativeCategories, legacyTree] = await Promise.all([
    fetchAllNative(),
    fetchPublicJson(
      '/store/legacy?action=category_tree_all&only_with_products=1&hide_empty=false&orderby=name&order=ASC',
      runtimeEnv,
      3000,
    ),
  ])

  if (nativeCategories.length === 0 && !Array.isArray(legacyTree)) {
    return buildOfflineFallbackCategoryIndex()
  }

  return buildCategoryIndex(nativeCategories, legacyTree)
}

function resolveKnownCanonicalSegmentsInIndex(
  canonicalSegments: readonly string[],
  index: CategoryIndex,
): string {
  const normalized = canonicalSegments.filter(Boolean)
  const rootHighCustom = index.byPath.get('high-custom')
  const fallbackRootHref = rootHighCustom ? rootHighCustom.href : '/product-category/high-custom'

  if (normalized.length === 0) return fallbackRootHref
  const withHighCustom =
    normalized[0] === 'high-custom' ? [...normalized] : ['high-custom', ...normalized]

  const exactUnderCustom = index.byPath.get(withHighCustom.join('/'))
  if (exactUnderCustom) return exactUnderCustom.href

  const leaf = withHighCustom[withHighCustom.length - 1]
  if (leaf && leaf !== 'high-custom') {
    const matches = (index.byHandle.get(leaf) ?? []).filter(
      (m) => !m.pathSegments.some(isLegacyRetiredCategoryHandle),
    )
    const underCustom = matches.find((m) => m.pathSegments[0] === 'high-custom')
    if (underCustom) return underCustom.href
    if (matches[0]) return matches[0].href
  }

  if (index.byPath.size > 0) {
    for (let len = withHighCustom.length - 1; len >= 1; len -= 1) {
      const ancestor = index.byPath.get(withHighCustom.slice(0, len).join('/'))
      if (ancestor) return ancestor.href
    }
    return fallbackRootHref
  }

  return `/product-category/${withHighCustom.map(encodeURIComponent).join('/')}`
}

function resolveLegacySegmentsDestination(rawSegments: string[], index: CategoryIndex): string {
  const rootHighCustom = index.byPath.get('high-custom')
  const fallbackRootHref = rootHighCustom ? rootHighCustom.href : '/product-category/high-custom'
  if (rawSegments.length === 0) return fallbackRootHref

  const leaf = rawSegments[rawSegments.length - 1]!
  const leafExactMap = lookupLegacyCustomCategoryPath(leaf)
  if (leafExactMap && leafExactMap.length > 1) {
    return resolveKnownCanonicalSegmentsInIndex(leafExactMap, index)
  }

  let canonicalParentSegments: readonly string[] | null = null
  for (let i = rawSegments.length - 2; i >= 0; i -= 1) {
    const anc = rawSegments[i]!
    const ancMapped = lookupLegacyCustomCategoryPath(anc)
    if (ancMapped && ancMapped.length > 1) {
      canonicalParentSegments = ancMapped
      break
    }
    if (
      anc !== 'semi-custom' &&
      anc !== 'high-custom' &&
      anc !== 'full-custom' &&
      !isLegacyRetiredCategoryHandle(anc)
    ) {
      const ancNode = index.byPath.get(`high-custom/${anc}`)
      if (ancNode) {
        canonicalParentSegments = ancNode.pathSegments
        break
      }
    }
  }

  const candidateLeaf =
    leaf === 'semi-custom' || leaf === 'high-custom' || leaf === 'full-custom'
      ? null
      : (stripLegacyPersonalizedSuffix(leaf) ?? leaf)

  if (candidateLeaf) {
    if (canonicalParentSegments) {
      const exactUnderParent = index.byPath.get(
        [...canonicalParentSegments, candidateLeaf].join('/'),
      )
      if (exactUnderParent) return exactUnderParent.href
    }
    const exactUnderCustom = index.byPath.get(`high-custom/${candidateLeaf}`)
    if (exactUnderCustom) return exactUnderCustom.href

    const matches = (index.byHandle.get(candidateLeaf) ?? []).filter(
      (m) => !m.pathSegments.some(isLegacyRetiredCategoryHandle),
    )
    if (canonicalParentSegments) {
      const underParent = matches.find((m) =>
        canonicalParentSegments!.every((seg, idx) => m.pathSegments[idx] === seg),
      )
      if (underParent) return underParent.href
    }
    const underCustom = matches.find((m) => m.pathSegments[0] === 'high-custom')
    if (underCustom) return underCustom.href
    if (matches[0]) return matches[0].href
  }

  if (canonicalParentSegments) {
    return resolveKnownCanonicalSegmentsInIndex(canonicalParentSegments, index)
  }

  return fallbackRootHref
}

export function resolveCategoryRoute(
  rawSegments: string[],
  index: CategoryIndex,
): CategoryRouteResolution {
  if (!Array.isArray(rawSegments) || rawSegments.length === 0 || rawSegments.length > 6) {
    return { kind: 'not_found' }
  }

  const segments: string[] = []
  for (const raw of rawSegments) {
    let decoded = raw
    try {
      decoded = decodeURIComponent(raw)
    } catch {
      return { kind: 'not_found' }
    }
    const clean = decoded.trim().toLowerCase()
    if (!SAFE_SLUG_SEGMENT.test(clean)) return { kind: 'not_found' }
    segments.push(clean)
  }

  if (segments.length === 1 && segments[0] === 'woman') {
    return { kind: 'redirect', destination: '/shop?tag=woman' }
  }

  if (segments.some(isLegacyRetiredCategoryHandle)) {
    return {
      kind: 'redirect',
      destination: resolveLegacySegmentsDestination(segments, index),
    }
  }

  if (segments[0] === 'full-custom') {
    const remapped = ['high-custom', ...segments.slice(1)]
    const target = index.byPath.get(remapped.join('/'))
    if (target) return { kind: 'redirect', destination: target.href }
    const rootHighCustom = index.byPath.get('high-custom')
    if (segments.length === 1 && rootHighCustom) {
      return { kind: 'redirect', destination: rootHighCustom.href }
    }
    return { kind: 'not_found' }
  }

  const exactPath = segments.join('/')
  const exactNode = index.byPath.get(exactPath)
  if (exactNode) {
    const breadcrumbs: CategoryNode[] = []
    for (let i = 0; i < exactNode.pathSegments.length; i += 1) {
      const partial = exactNode.pathSegments.slice(0, i + 1).join('/')
      const ancestor = index.byPath.get(partial)
      if (ancestor) breadcrumbs.push(ancestor)
    }
    return { kind: 'match', node: exactNode, breadcrumbs }
  }

  if (segments.length === 1) {
    const matches = (index.byHandle.get(segments[0]!) ?? []).filter(
      (m) => !m.pathSegments.some(isLegacyRetiredCategoryHandle),
    )
    if (matches.length > 0) {
      const preferred =
        matches.find(
          (m) => m.pathSegments[0] === 'high-custom' || m.pathSegments[0] === 'ready-to-ship',
        ) ?? matches[0]!
      if (preferred.href !== `/product-category/${encodeURIComponent(segments[0]!)}`) {
        return { kind: 'redirect', destination: preferred.href }
      }
    }
  }

  if (segments.length >= 2) {
    const leaf = segments[segments.length - 1]!
    const root = segments[0]!
    const matches = (index.byHandle.get(leaf) ?? []).filter(
      (m) => !m.pathSegments.some(isLegacyRetiredCategoryHandle),
    )
    const underRoot = matches.find((m) => m.pathSegments[0] === root)
    if (underRoot) {
      return { kind: 'redirect', destination: underRoot.href }
    }
  }

  return { kind: 'not_found' }
}

export function resolveCategoryNode(
  categoryParam: string | undefined,
  index: CategoryIndex,
): CategoryNode | null {
  if (!categoryParam) return null
  const clean = categoryParam.trim()
  if (!clean) return null

  const byId = index.byId.get(clean)
  if (byId) return byId

  const lower = clean.toLowerCase()
  const mappedPath = lookupLegacyCustomCategoryPath(lower)
  if (mappedPath) {
    const byMappedPath = index.byPath.get(mappedPath.join('/'))
    if (byMappedPath) return byMappedPath
  }

  const mapped = canonicalizeLegacyCategoryHandle(lower)
  const byPath = index.byPath.get(mapped)
  if (byPath) return byPath

  const byHandle = (index.byHandle.get(mapped) ?? []).filter(
    (m) => !m.pathSegments.some(isLegacyRetiredCategoryHandle),
  )
  if (byHandle.length === 0) return null
  return (
    byHandle.find(
      (m) => m.pathSegments[0] === 'high-custom' || m.pathSegments[0] === 'ready-to-ship',
    ) ?? byHandle[0]!
  )
}

export function isHighCustomRootCategory(
  slugSegments: readonly string[],
  nodeHandle: string,
): boolean {
  return (
    slugSegments.length === 1 &&
    slugSegments[0]?.trim().toLowerCase() === 'high-custom' &&
    nodeHandle.trim().toLowerCase() === 'high-custom'
  )
}

export function parseShopSearchParams(searchParams: URLSearchParams): ShopBrowseParams {
  const qRaw = searchParams.get('q')?.trim()
  const q =
    qRaw && qRaw.length > 0 ? qRaw.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 120) : undefined

  const categoryRaw = searchParams.get('category')?.trim()
  const category =
    categoryRaw && /^[A-Za-z0-9._/-]{1,160}$/.test(categoryRaw) ? categoryRaw : undefined

  const tagRaw = searchParams.get('tag')?.trim()
  const tag = tagRaw && SAFE_SLUG_SEGMENT.test(tagRaw) ? tagRaw : undefined

  const collectionRaw = searchParams.get('collection')?.trim()
  const collection =
    collectionRaw && SAFE_SLUG_SEGMENT.test(collectionRaw) ? collectionRaw : undefined

  const sortRaw = searchParams.get('sort')?.trim() as CatalogSort | undefined
  const sort: CatalogSort =
    sortRaw && ALLOWED_CATALOG_SORTS.includes(sortRaw) ? sortRaw : 'menu_order'

  const feedRaw = (searchParams.get('feed') ?? searchParams.get('sale'))?.trim().toLowerCase()
  const feed: CatalogFeed | undefined =
    feedRaw === 'fresh' || feedRaw === 'flash' || feedRaw === 'live' ? feedRaw : undefined

  const pageRaw = searchParams.get('page')?.trim()
  const parsedPage = pageRaw && /^\d+$/.test(pageRaw) ? Number.parseInt(pageRaw, 10) : 1
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? Math.min(parsedPage, 500) : 1

  return {
    q,
    category,
    tag,
    collection,
    sort,
    feed,
    page,
    limit: DEFAULT_SHOP_PAGE_SIZE,
  }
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

const OFFLINE_FALLBACK_PRODUCTS: readonly CatalogProductItem[] = [
  {
    id: 'prod_offline_pendant_crest',
    handle: 'custom-family-crest-pendant',
    title: 'Bespoke Crest Medallion Pendant',
    subtitle: '14K Solid Yellow Gold · VVS Moissanite',
    href: '/product/custom-family-crest-pendant',
    image: '/_site/images/pendant-crest.svg',
    image_width: 800,
    image_height: 1000,
    hoverImage: '/_site/images/pendant-monogram.svg',
    cover_video_url: null,
    video: null,
    video_url: null,
    price: null,
    compareAtPrice: null,
    currencyCode: 'USD',
    hasFromPrefix: false,
    requiresQuote: true,
    customQuoteLabel: 'Start with $100 Deposit',
    customQuoteSecondary: 'Made to order · 48h 3D CAD',
    customPricing: {
      pricing_mode: 'custom_quote',
      currency_code: 'USD',
      deposit_cents: 10000,
      estimated_total_min_cents: 168000,
      estimated_total_max_cents: 240000,
      estimated_price_note: null,
      self_serve_deposit_enabled: true,
    },
    isReadyToShip: false,
    inStock: true,
    discountPercent: null,
    badge: 'CUSTOM',
    primaryTagName: 'New Arrival',
    sale: null,
    ratingAvg: 5,
    reviewCount: 42,
    favoritesCount: 248,
    isFlashSale: false,
    flashEndTs: null,
    flashRemaining: null,
    flashSold: null,
    isSemiCustom: false,
  },
  {
    id: 'prod_offline_pendant_monogram',
    handle: 'custom-3d-monogram-pendant',
    title: 'Sculpted 3D Two-Tone Monogram Pendant',
    subtitle: '18K Solid Gold · VVS Lab Diamonds',
    href: '/product/custom-3d-monogram-pendant',
    image: '/_site/images/pendant-monogram.svg',
    image_width: 800,
    image_height: 800,
    hoverImage: '/_site/images/pendant-portrait.svg',
    cover_video_url: null,
    video: null,
    video_url: null,
    price: '2450.00',
    compareAtPrice: null,
    currencyCode: 'USD',
    hasFromPrefix: true,
    requiresQuote: false,
    isReadyToShip: false,
    inStock: true,
    discountPercent: null,
    badge: 'SIGNATURE',
    primaryTagName: 'New Arrival',
    sale: null,
    ratingAvg: 4.9,
    reviewCount: 31,
    favoritesCount: 192,
    isFlashSale: false,
    flashEndTs: null,
    flashRemaining: null,
    flashSold: null,
    isSemiCustom: false,
  },
  {
    id: 'prod_offline_ring_signet',
    handle: 'custom-architectural-signet-ring',
    title: 'Architectural Cushion Signet Ring',
    subtitle: '14K Solid Gold · Satin Shoulders',
    href: '/product/custom-architectural-signet-ring',
    image: '/_site/images/ring-signet.svg',
    image_width: 800,
    image_height: 960,
    hoverImage: '/_site/images/ring-legacy.svg',
    cover_video_url: null,
    video: null,
    video_url: null,
    price: '1290.00',
    compareAtPrice: '1490.00',
    currencyCode: 'USD',
    hasFromPrefix: false,
    requiresQuote: false,
    isReadyToShip: true,
    inStock: true,
    discountPercent: 13,
    badge: 'READY TO SHIP',
    primaryTagName: 'Best Sellers',
    sale: null,
    ratingAvg: 5,
    reviewCount: 28,
    favoritesCount: 164,
    isFlashSale: false,
    flashEndTs: null,
    flashRemaining: null,
    flashSold: null,
    isSemiCustom: false,
  },
  {
    id: 'prod_offline_ring_eternity',
    handle: 'custom-baguette-eternity-band',
    title: 'Emerald & Baguette Eternity Band',
    subtitle: '18K White Gold · VVS Channel Set',
    href: '/product/custom-baguette-eternity-band',
    image: '/_site/images/ring-eternity.svg',
    image_width: 800,
    image_height: 800,
    hoverImage: '/_site/images/ring-sculptural.svg',
    cover_video_url: null,
    video: null,
    video_url: null,
    price: '1850.00',
    compareAtPrice: null,
    currencyCode: 'USD',
    hasFromPrefix: true,
    requiresQuote: false,
    isReadyToShip: true,
    inStock: true,
    discountPercent: null,
    badge: 'READY TO SHIP',
    primaryTagName: 'Woman',
    sale: null,
    ratingAvg: 4.9,
    reviewCount: 19,
    favoritesCount: 138,
    isFlashSale: false,
    flashEndTs: null,
    flashRemaining: null,
    flashSold: null,
    isSemiCustom: false,
  },
]

function buildOfflineCatalogBrowse(
  params: ShopBrowseParams,
  resolvedCategory: CategoryNode | null,
): CatalogBrowseResult {
  let items = [...OFFLINE_FALLBACK_PRODUCTS]
  if (params.q) {
    const qLower = params.q.toLowerCase()
    const matched = items.filter(
      (p) =>
        p.title.toLowerCase().includes(qLower) ||
        (p.subtitle && p.subtitle.toLowerCase().includes(qLower)),
    )
    items = matched
  }
  return {
    products: items,
    count: items.length,
    page: params.page,
    limit: params.limit,
    totalPages: items.length > 0 ? 1 : 0,
    resolvedCategory,
    degraded: true,
  }
}

export async function fetchCatalogBrowse(
  params: ShopBrowseParams,
  options: {
    runtimeEnv?: RuntimeEnvMap
    categoryIndex?: CategoryIndex
  } = {},
): Promise<CatalogBrowseResult> {
  const resolvedCategory =
    params.category && options.categoryIndex
      ? resolveCategoryNode(params.category, options.categoryIndex)
      : null

  if (!resolveUpstreamConfig(options.runtimeEnv)) {
    return buildOfflineCatalogBrowse(params, resolvedCategory)
  }

  const limit = Math.max(1, Math.min(100, params.limit))
  const offset = (Math.max(1, params.page) - 1) * limit
  const qs = new URLSearchParams()
  qs.set('limit', String(limit))
  qs.set('offset', String(offset))

  if (params.q) qs.set('q', params.q)
  if (params.sort && params.sort !== 'menu_order') qs.set('sort', params.sort)
  if (params.feed) qs.set('feed', params.feed)
  if (params.tag) qs.set('tag', params.tag)
  if (params.collection) {
    if (params.collection.startsWith('pcol_')) {
      qs.set('collection_id', params.collection)
    } else {
      qs.set('legacy_collection', params.collection)
    }
  }
  const excludedIds = capExcludeProductIdsForQuery(params.excludeProductIds)
  if (excludedIds.length > 0) {
    qs.set('exclude_product_ids', excludedIds.join(','))
  }
  if (resolvedCategory && resolvedCategory.id.startsWith('pcat_')) {
    qs.set('category_id', resolvedCategory.id)
  } else if (params.category && params.category.startsWith('pcat_')) {
    qs.set('category_id', params.category)
  } else if (params.category && !resolvedCategory) {
    return {
      products: [],
      count: 0,
      page: params.page,
      limit,
      totalPages: 0,
      resolvedCategory: null,
    }
  }

  const raw = await fetchPublicJson(
    `/store/catalog/products?${qs.toString()}`,
    options.runtimeEnv,
    4500,
  )
  if (!raw) {
    return buildOfflineCatalogBrowse(params, resolvedCategory)
  }

  const rec = asRecord(raw)
  const items = Array.isArray(rec?.products) ? rec.products : []
  const count = asNonNegInt(rec?.count) ?? items.length
  const products = items
    .map((item) =>
      projectCatalogProductCard(item, {
        isFlashSale: params.feed === 'flash' || params.feed === 'live',
      }),
    )
    .filter((card): card is CatalogProductItem => card !== null)

  return {
    products,
    count,
    page: params.page,
    limit,
    totalPages: count > 0 ? Math.ceil(count / limit) : 0,
    resolvedCategory,
    degraded: false,
  }
}

export async function fetchShopFacets(options: {
  runtimeEnv?: RuntimeEnvMap
  categoryIndex: CategoryIndex | Promise<CategoryIndex>
}): Promise<ShopFacets> {
  const [categoryIndex, settingsRaw, allTagsRaw] = await Promise.all([
    Promise.resolve(options.categoryIndex),
    fetchPublicJson(
      '/store/legacy?action=homepage_settings&is_mobile=0',
      options.runtimeEnv,
      2800,
    ),
    fetchPublicJson('/store/legacy?action=all_tags', options.runtimeEnv, 2800),
  ])

  const settingsRoot = asRecord(settingsRaw)
  const settingsData = asRecord(settingsRoot?.data) ?? settingsRoot ?? {}

  const hotTags: CuratedTagLink[] = []
  const hotTagsRaw = Array.isArray(settingsData.hot_tags) ? settingsData.hot_tags : []
  for (const item of hotTagsRaw) {
    const rec = asRecord(item)
    const name = asCleanText(rec?.name, 60)
    const slug = typeof rec?.slug === 'string' ? rec.slug.trim() : ''
    if (!name || !slug || slug === 'all') continue
    hotTags.push({
      id: String(rec?.id ?? slug),
      name,
      slug,
      href:
        slug === 'flash-sale'
          ? '/shop?feed=flash'
          : `/shop?tag=${encodeURIComponent(slug)}`,
      count: asNonNegInt(rec?.count) ?? 0,
    })
  }

  const allTags: CuratedTagLink[] = []
  const seenTagSlugs = new Set<string>()
  const allTagsList = Array.isArray(allTagsRaw) ? allTagsRaw : []
  for (const item of allTagsList) {
    const rec = asRecord(item)
    const name = asCleanText(rec?.name, 60)
    const slug = typeof rec?.slug === 'string' ? rec.slug.trim() : ''
    const count = asNonNegInt(rec?.count) ?? 0
    if (!name || !slug || count <= 0 || seenTagSlugs.has(slug)) continue
    seenTagSlugs.add(slug)
    allTags.push({
      id: String(rec?.id ?? slug),
      name,
      slug,
      href: `/shop?tag=${encodeURIComponent(slug)}`,
      count,
    })
  }
  allTags.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))

  const collections: CuratedCollectionLink[] = []
  const collectionsRaw = Array.isArray(settingsData.collections)
    ? settingsData.collections
    : []
  for (const item of collectionsRaw) {
    const rec = asRecord(item)
    const name = asCleanText(rec?.name, 60)
    const slug = typeof rec?.slug === 'string' ? rec.slug.trim() : ''
    if (!name || !slug) continue
    collections.push({
      id: String(rec?.id ?? slug),
      name,
      slug,
      href: `/shop?collection=${encodeURIComponent(slug)}`,
    })
  }

  const categories = categoryIndex.roots.filter((c) => c.handle !== 'store')

  return {
    categories,
    hotTags:
      hotTags.length > 0
        ? hotTags
        : [
            { id: 'tag-woman', name: 'Woman', slug: 'woman', href: '/shop?tag=woman', count: 0 },
            { id: 'tag-best', name: 'Best Sellers', slug: 'best-sellers', href: '/shop?tag=best-sellers', count: 0 },
            { id: 'tag-new', name: 'New Arrival', slug: 'new-arrival', href: '/shop?tag=new-arrival', count: 0 },
          ],
    allTags,
    collections,
  }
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

export async function fetchCategoryPageConfig(
  categoryId: string,
  runtimeEnv?: RuntimeEnvMap,
): Promise<LiveCategoryPageData | null> {
  const cleanId = categoryId.trim()
  if (!cleanId || cleanId.startsWith('pcat_offline_')) return null

  const raw = await fetchPublicJson(
    `/store/category-pages/${encodeURIComponent(cleanId)}`,
    runtimeEnv,
    1800,
  )
  const rec = asRecord(raw)
  if (!rec || rec.config == null || rec.live_version == null) return null

  const validated = CategoryPageConfigV1.safeParse(rec.config)
  if (!validated.success) return null

  const rawCat = asRecord(rec.category)
  const liveVersion =
    typeof rec.live_version === 'number' && Number.isInteger(rec.live_version)
      ? rec.live_version
      : null
  if (!rawCat || typeof rawCat.id !== 'string' || liveVersion === null) return null

  const carousels: Record<string, CatalogProductItem[]> = {}
  const rawCarousels = asRecord(rec.featured_carousels)
  if (rawCarousels) {
    for (const [sectionId, items] of Object.entries(rawCarousels)) {
      if (
        sectionId === '__proto__' ||
        sectionId === 'constructor' ||
        sectionId === 'prototype' ||
        !Array.isArray(items)
      ) {
        continue
      }
      carousels[sectionId] = items
        .map((item) => projectCatalogProductCard(item))
        .filter((card): card is CatalogProductItem => card !== null)
    }
  }

  return {
    category: {
      id: rawCat.id,
      handle: typeof rawCat.handle === 'string' ? rawCat.handle : '',
      name: typeof rawCat.name === 'string' ? rawCat.name : '',
      description: asCleanText(rawCat.description, 320),
    },
    live_version: liveVersion,
    config: validated.data,
    config_sha256: typeof rec.config_sha256 === 'string' ? rec.config_sha256 : null,
    featured_carousels: carousels,
  }
}

export async function fetchHighCustomPins(
  categorySlug: string | null,
  runtimeEnv?: RuntimeEnvMap,
): Promise<HighCustomPinsResult> {
  const cleanCat =
    categorySlug && categorySlug.trim() && categorySlug.trim().toLowerCase() !== 'all'
      ? categorySlug.trim().toLowerCase()
      : null

  const empty = (degraded: boolean): HighCustomPinsResult => ({
    enabled: false,
    degraded,
    category: cleanCat,
    pinned_product_ids: [],
    pinned_product_handles: [],
    items: [],
  })

  if (!resolveUpstreamConfig(runtimeEnv)) {
    return empty(false)
  }

  const path = cleanCat
    ? `/store/catalog/high-custom-pins?category=${encodeURIComponent(cleanCat)}`
    : '/store/catalog/high-custom-pins'
  const raw = await fetchPublicJson(path, runtimeEnv, 2500)
  const rec = asRecord(raw)
  if (!rec || typeof rec.enabled !== 'boolean') {
    return empty(true)
  }
  const degraded = rec.degraded === true
  if (!rec.enabled) {
    return empty(degraded)
  }

  const rawItems = Array.isArray(rec.items) ? rec.items : []
  const items: HighCustomPinItem[] = []
  const seenPinIds = new Set<string>()
  const seenProductIds = new Set<string>()
  const seenStoryIds = new Set<string>()
  const pinnedProductIds: string[] = []
  const pinnedProductHandles: string[] = []

  for (const entry of rawItems) {
    const r = asRecord(entry)
    if (!r) continue
    const pinId = typeof r.pin_id === 'string' ? r.pin_id.trim() : ''
    const position = typeof r.position === 'number' ? r.position : items.length
    if (!pinId || !SAFE_OPAQUE_ID.test(pinId) || seenPinIds.has(pinId)) continue

    if (r.kind === 'product') {
      const card = projectCatalogProductCard(r.product)
      if (!card || !CANONICAL_PRODUCT_ID.test(card.id) || seenProductIds.has(card.id)) continue
      seenPinIds.add(pinId)
      seenProductIds.add(card.id)
      pinnedProductIds.push(card.id)
      pinnedProductHandles.push(card.handle)
      items.push({ pin_id: pinId, position, kind: 'product', product: card })
    } else if (r.kind === 'daily_story') {
      const storyId = typeof r.id === 'string' ? r.id.trim() : ''
      if (!storyId || !SAFE_OPAQUE_ID.test(storyId) || seenStoryIds.has(storyId)) continue
      const coverImageUrl = toSafeImageUrl(r.cover_image_url)
      const coverVideoUrl =
        toSafeCoverVideoUrl(r.cover_video_url) ?? toSafeVideoUrl(r.cover_video_url)
      const fullVideoUrl = toSafeVideoUrl(r.full_video_url)
      if (!coverImageUrl && !coverVideoUrl && !fullVideoUrl) continue

      seenPinIds.add(pinId)
      seenStoryIds.add(storyId)
      items.push({
        pin_id: pinId,
        position,
        kind: 'daily_story',
        id: storyId,
        category: asCleanText(r.category, 40),
        title: asCleanText(r.title, 180) ?? '',
        cover_image_url: coverImageUrl,
        cover_video_url: coverVideoUrl,
        full_video_url: fullVideoUrl,
        cover_video_width: parseDimension(r.cover_video_width),
        cover_video_height: parseDimension(r.cover_video_height),
        cover_image_width: parseDimension(r.cover_image_width),
        cover_image_height: parseDimension(r.cover_image_height),
        full_video_width: parseDimension(r.full_video_width),
        full_video_height: parseDimension(r.full_video_height),
        duration_sec:
          typeof r.duration_sec === 'number' && Number.isFinite(r.duration_sec) && r.duration_sec > 0
            ? r.duration_sec
            : null,
        quote_cta: true,
        deposit_hint: asCleanText(r.deposit_hint, 120) || DEFAULT_DAILY_STORY_DEPOSIT_HINT,
      })
    }

    if (items.length >= (cleanCat ? 60 : 120)) break
  }

  return {
    enabled: true,
    degraded,
    category: cleanCat,
    pinned_product_ids: pinnedProductIds,
    pinned_product_handles: pinnedProductHandles,
    items,
  }
}

const OFFLINE_FALLBACK_STORIES: readonly HotStoryVideoItem[] = [
  {
    id: 'story-fallback-1',
    name: 'Custom Crest Medallion in 14K Gold',
    shortTitle: 'Crest Medallion',
    category: 'Logos',
    categoryUrl: '/product-category/high-custom/pendant',
    tones: ['Gold'],
    primaryTone: 'Gold',
    videoUrl: '',
    posterUrl: '/_site/images/pendant-crest.svg',
    width: 720,
    height: 1080,
    ratio: 0.667,
    durationSec: 12,
    durationText: '0:12',
  },
  {
    id: 'story-fallback-2',
    name: 'Sculpted Two-Tone Monogram Pendant',
    shortTitle: '3D Monogram',
    category: 'Initials',
    categoryUrl: '/product-category/high-custom/pendant',
    tones: ['Gold', 'Silver'],
    primaryTone: 'Gold',
    videoUrl: '',
    posterUrl: '/_site/images/pendant-monogram.svg',
    width: 720,
    height: 1080,
    ratio: 0.667,
    durationSec: 14,
    durationText: '0:14',
  },
  {
    id: 'story-fallback-3',
    name: 'Heirloom Portrait Frame Pendant',
    shortTitle: 'Portrait Frame',
    category: 'Photo & Charms',
    categoryUrl: '/product-category/high-custom/pendant',
    tones: ['Gold'],
    primaryTone: 'Gold',
    videoUrl: '',
    posterUrl: '/_site/images/pendant-portrait.svg',
    width: 720,
    height: 1080,
    ratio: 0.667,
    durationSec: 16,
    durationText: '0:16',
  },
  {
    id: 'story-fallback-4',
    name: 'Architectural Cushion Signet Ring',
    shortTitle: 'Cushion Signet',
    category: 'Custom Logos',
    categoryUrl: '/product-category/high-custom/ring',
    tones: ['Gold'],
    primaryTone: 'Gold',
    videoUrl: '',
    posterUrl: '/_site/images/ring-signet.svg',
    width: 720,
    height: 1080,
    ratio: 0.667,
    durationSec: 11,
    durationText: '0:11',
  },
]

export async function fetchHighCustomStories(
  runtimeEnv?: RuntimeEnvMap,
): Promise<HotStoryVideoItem[]> {
  const raw = await fetchPublicJson('/store/stories/high-custom', runtimeEnv, 2500)
  const rec = asRecord(raw)
  if (!rec || rec.status !== 'published' || !Array.isArray(rec.items)) {
    return [...OFFLINE_FALLBACK_STORIES]
  }
  const out: HotStoryVideoItem[] = []
  for (const entry of rec.items) {
    const r = asRecord(entry)
    if (!r) continue
    const id = asCleanText(r.id, 64)
    const name = asCleanText(r.name, 120)
    const shortTitle = asCleanText(r.shortTitle, 40)
    const videoUrl = toSafeVideoUrl(r.videoUrl)
    const posterUrl = toSafeImageUrl(r.posterUrl)
    if (!id || !name || !shortTitle || !videoUrl || !posterUrl) continue
    out.push({
      id,
      name,
      shortTitle,
      category: asCleanText(r.category, 40) || 'Custom',
      categoryUrl: toSafeInternalHref(r.categoryUrl, '/product-category/high-custom'),
      tones: Array.isArray(r.tones)
        ? r.tones.filter((t): t is string => typeof t === 'string').slice(0, 4)
        : ['Gold'],
      primaryTone: asCleanText(r.primaryTone, 30) || 'Gold',
      previewVideoUrl: toSafeVideoUrl(r.previewVideoUrl ?? r.preview_video_url),
      videoUrl,
      posterUrl,
      width: asPositiveInt(r.width) ?? 720,
      height: asPositiveInt(r.height) ?? 1280,
      ratio: typeof r.ratio === 'number' && r.ratio > 0 ? r.ratio : 0.5625,
      durationSec: typeof r.durationSec === 'number' ? r.durationSec : 15,
      durationText: asCleanText(r.durationText, 12) || '0:15',
    })
  }
  return out.length > 0 ? out : [...OFFLINE_FALLBACK_STORIES]
}

export async function fetchCatalogShellData(options: {
  runtimeEnv?: RuntimeEnvMap
  isPreview: boolean
  categoryIndex?: CategoryIndex | Promise<CategoryIndex>
}): Promise<CatalogShellData> {
  const [topAdsRaw, categoryIndex, trackingRaw] = await Promise.all([
    fetchPublicJson('/store/legacy?action=top_ads', options.runtimeEnv, 2000),
    options.categoryIndex
      ? Promise.resolve(options.categoryIndex)
      : fetchCategoryIndex(options.runtimeEnv),
    options.isPreview
      ? Promise.resolve(null)
      : fetchPublicJson('/store/tracking/config', options.runtimeEnv, 1800),
  ])

  const adsRoot = asRecord(topAdsRaw)
  const adsData = asRecord(adsRoot?.data) ?? adsRoot
  const rawAds = Array.isArray(adsData?.top_ads)
    ? adsData.top_ads
    : Array.isArray(adsData?.announcements)
      ? adsData.announcements
      : Array.isArray(topAdsRaw)
        ? topAdsRaw
        : []
  const announcements: SiteTopAnnouncement[] = []
  for (const item of rawAds) {
    const entry = asRecord(item)
    const text = asCleanText(entry?.text ?? entry?.title ?? entry?.content, 200)
    if (!text) continue
    const rawHref = entry?.href ?? entry?.url ?? entry?.link
    announcements.push({
      text,
      href:
        typeof rawHref === 'string' && rawHref.trim()
          ? toSafeInternalHref(rawHref, '/shop')
          : null,
    })
  }

  // Project Custom children from CategoryIndex into the 3-item header nav
  const customRoot = categoryIndex.byPath.get('high-custom')
  const customChildren: SiteHeaderNavSubItem[] = (customRoot?.children ?? [])
    .filter((c) => !isLegacyRetiredCategoryHandle(c.handle))
    .slice(0, 8)
    .map((child) => ({
      name: child.name,
      slug: child.handle,
      href: child.href,
      children: child.children.slice(0, 12).map((gc) => ({
        name: gc.name,
        slug: gc.handle,
        href: gc.href,
      })),
    }))

  const navItems: SiteHeaderNavMenuItem[] =
    customChildren.length > 0
      ? [
          {
            key: 'full-custom',
            name: 'Custom',
            href: '/product-category/high-custom',
            subtitle: 'Bespoke fine jewelry crafted to your exact specification',
            children: customChildren,
          },
          ...DEFAULT_STOREFRONT_NAV_ITEMS.slice(1),
        ]
      : [...DEFAULT_STOREFRONT_NAV_ITEMS]

  const siteVerifications: Array<{ name: string; content: string }> = []
  const trackingRec = asRecord(trackingRaw)
  if (!options.isPreview && Array.isArray(trackingRec?.site_verifications)) {
    for (const entry of trackingRec.site_verifications) {
      const r = asRecord(entry)
      const name = typeof r?.name === 'string' ? r.name.trim() : ''
      const content = typeof r?.content === 'string' ? r.content.trim() : ''
      if (
        name &&
        content &&
        /^[a-z0-9_.:-]{1,64}$/i.test(name) &&
        /^[a-z0-9_.:/+= -]{1,256}$/i.test(content)
      ) {
        siteVerifications.push({ name, content })
      }
    }
  }

  return {
    announcements:
      announcements.length > 0
        ? announcements
        : [
            {
              text: 'Bespoke High-Custom Fine Jewelry · 48h 3D CAD · Insured Worldwide Delivery',
              href: '/product-category/high-custom',
            },
          ],
    navItems,
    siteVerifications: siteVerifications.slice(0, 12),
  }
}

/**
 * Computes edge `Cache-Control` aligned with source freshness SLAs:
 * - Preview hosts: `private, no-store`
 * - `flash` / `live` feeds or active `high-custom` pins: `s-maxage=30`
 * - Standard product listings / search results: `s-maxage=60`
 * - Category tree / config / empty search landing: `s-maxage=300`
 */
export function computeCatalogCacheControl(options: {
  isPreview: boolean
  freshness: 'volatile_30s' | 'products_60s' | 'taxonomy_300s'
}): string {
  if (options.isPreview) {
    return 'private, no-store, max-age=0'
  }
  switch (options.freshness) {
    case 'volatile_30s':
      return 'public, max-age=0, s-maxage=30, stale-while-revalidate=60'
    case 'taxonomy_300s':
      return 'public, max-age=0, s-maxage=300, stale-while-revalidate=300'
    case 'products_60s':
    default:
      return 'public, max-age=0, s-maxage=60, stale-while-revalidate=120'
  }
}

export function buildBreadcrumbJsonLd(
  breadcrumbs: readonly BreadcrumbItem[],
  canonicalPath: string,
  siteOrigin = 'https://www.365d4u.com',
): string | null {
  if (breadcrumbs.length === 0) return null
  const cleanOrigin = siteOrigin.replace(/\/+$/, '')
  const itemListElement = breadcrumbs.map((crumb, idx) => ({
    '@type': 'ListItem',
    position: idx + 1,
    name: crumb.label,
    item: `${cleanOrigin}${crumb.href || canonicalPath}`,
  }))
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement,
  })
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

export function selectFirstPublicOgImage(
  products: readonly CatalogProductItem[],
): string | undefined {
  for (const p of products) {
    if (p.image && p.image.startsWith('https://')) {
      return p.image
    }
  }
  return undefined
}

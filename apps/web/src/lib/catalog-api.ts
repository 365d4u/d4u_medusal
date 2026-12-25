import {
  readBoundedJson,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
} from './bounded-json.ts'
import {
  hasConflictingCustomQuotePricing,
  parseStoreCustomProductPricing,
  type StoreCustomProductPricing,
} from './custom-product-pricing.ts'
import {
  canonicalizeLegacyCategoryHandle,
  isLegacyRetiredCategoryHandle,
  lookupLegacyCustomCategoryPath,
  stripLegacyPersonalizedSuffix,
} from './custom-taxonomy-map.ts'
import {
  normalizeReviewSourcePlatform,
  type ReviewSourcePlatform,
} from './customer-says.ts'
import { normalizeFavoritesCount } from './format.ts'
import {
  decodeHtmlEntities,
  toSafeImageUrl,
  toSafeVideoUrl,
} from './media-url.ts'
import {
  hasEmbeddedContactInUrl,
  parseStrictReviewRating,
  redactPublicContactInfo,
  sanitizePublicDisplayName,
} from './pdp-reviews-qa.ts'
import {
  isHiddenReadyToShipGroup,
  projectProductCard,
  resolveStorefrontUpstreamConfig,
  type CatalogProductCard,
  type CuratedCollectionLink,
  type CuratedTagLink,
  type StorefrontFetchOptions,
} from './storefront-api.ts'

export const MAX_CATALOG_UPSTREAM_BYTES = 2 * 1024 * 1024 // 2 MiB
export const MAX_CATALOG_FEED_UPSTREAM_BYTES = 50 * 1024 * 1024 // 50 MiB
export const DEFAULT_CATALOG_FEED_TIMEOUT_MS = 30_000
const CATALOG_CONTEXT_CACHE_TTL_MS = 60 * 1000
const SAFE_SALES_CHANNEL_ID = /^sc_[A-Za-z0-9_-]{1,120}$/
const CANONICAL_PRODUCT_ID = /^prod_[A-Za-z0-9_-]{1,120}$/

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

const SAFE_SLUG_SEGMENT = /^[a-z0-9][a-z0-9._-]{0,120}$/i
const SAFE_PRODUCT_HANDLE = /^[A-Za-z0-9._-]{1,160}$/
const SAFE_PRODUCT_ID = /^[A-Za-z0-9_-]{3,120}$/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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
}

export type CategoryRouteResolution =
  | {
      kind: 'match'
      node: CategoryNode
      breadcrumbs: CategoryNode[]
    }
  | {
      kind: 'redirect'
      destination: string
    }
  | {
      kind: 'not_found'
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
}

export interface CatalogBrowseResult {
  products: CatalogProductCard[]
  count: number
  page: number
  limit: number
  totalPages: number
  resolvedCategory: CategoryNode | null
}

export interface ShopFacets {
  categories: CategoryNode[]
  hotTags: CuratedTagLink[]
  allTags: CuratedTagLink[]
  collections: CuratedCollectionLink[]
}

export interface StructuredContentBlock {
  type: 'heading' | 'paragraph' | 'list' | 'kv'
  text?: string
  items?: string[]
  rows?: Array<{ label: string; value: string }>
}

export interface ProductMediaItem {
  id: string
  type: 'image' | 'video'
  url: string
  posterUrl: string | null
  alt: string
}

export interface ProductOptionValueItem {
  value: string
  label: string
}

export interface ProductOptionGroup {
  id: string
  title: string
  values: ProductOptionValueItem[]
}

export interface ProductVariantView {
  id: string
  title: string
  sku: string | null
  price: string
  compareAtPrice: string | null
  currencyCode: string
  inStock: boolean
  inventoryQuantity: number | null
  image: string | null
  options: Record<string, string>
}

export interface CatalogContextRegion {
  id: string
  name: string
  currency_code: string
  countries: Array<{ iso_2: string; display_name: string }>
}

export interface CatalogContextView {
  region: CatalogContextRegion
  sales_channel_ids: string[]
  default_sales_channel_id: string
}

export interface ProductDetailView {
  id: string
  legacyId: string | null
  handle: string
  title: string
  subtitle: string | null
  salesChannelId: string | null
  regionId: string | null
  descriptionBlocks: StructuredContentBlock[]
  shortDescriptionBlocks: StructuredContentBlock[]
  specificationBlocks: StructuredContentBlock[]
  media: ProductMediaItem[]
  categories: Array<{ id: string; handle: string; name: string }>
  tags: Array<{ id: string; value: string }>
  isCustomQuote: boolean
  customPricing?: StoreCustomProductPricing | null
  isReadyToShip: boolean
  isSemiCustom: boolean
  isFlashSale: boolean
  saleLabel: string | null
  favoritesCount: number
  currencyCode: string
  minPrice: string | null
  maxPrice: string | null
  optionGroups: ProductOptionGroup[]
  defaultSelection: Record<string, string>
  variants: ProductVariantView[]
}

export type ProductDetailErrorCategory =
  | 'timeout'
  | 'unavailable'
  | 'invalid_response'

export type ProductDetailResolution =
  | { kind: 'match'; product: ProductDetailView }
  | { kind: 'redirect'; destination: string }
  | { kind: 'not_found' }
  | {
      kind: 'error'
      status?: number
      errorCategory?: ProductDetailErrorCategory
      message: string
    }

/**
 * Maps internal catalog error categories to fixed, friendly customer-facing copy.
 * Never exposes upstream diagnostic strings, payload errors, or byte limits to shoppers.
 */
export function describeProductDetailError(resolution: {
  status?: number
  errorCategory?: ProductDetailErrorCategory
}): string {
  if (resolution.errorCategory === 'timeout' || resolution.status === 504) {
    return 'This piece is taking longer than expected to load. Please try again in a moment.'
  }
  if (
    resolution.errorCategory === 'invalid_response' ||
    resolution.status === 502
  ) {
    return 'We ran into a temporary issue loading details for this piece. Please try again or browse our catalog.'
  }
  return 'We’re unable to load this piece right now. Please try again shortly or browse our catalog.'
}

export interface PolicyFaqItem {
  question: string
  answerBlocks: StructuredContentBlock[]
}

export interface GlobalPoliciesView {
  processStandard: StructuredContentBlock[]
  processCustom: StructuredContentBlock[]
  processFlashSale?: StructuredContentBlock[]
  processSemiDeposit?: StructuredContentBlock[]
  faqDescription?: StructuredContentBlock[]
  shipping: StructuredContentBlock[]
  refundReturns: StructuredContentBlock[]
  faqs: PolicyFaqItem[]
  readyToShipFaqs: PolicyFaqItem[]
}

export interface PublicMediaAttachment {
  type: 'image' | 'video'
  url: string
  previewUrl: string | null
}

export interface PublicStoreReview {
  id: string
  reviewerName: string
  rating: number | null
  title: string | null
  content: string
  reviewDate: string | null
  sourcePlatform?: ReviewSourcePlatform | null
  media: PublicMediaAttachment[]
  helpfulCount: number
}

export interface PublicReviewsPage {
  reviews: PublicStoreReview[]
  total: number
  currentPage: number
  maxPages: number
}

export interface ProductDiscussionComment {
  id: string
  productId: string
  parentId: string | null
  reviewerName: string
  isOfficial?: boolean
  content: string
  reviewDate: string | null
  media: PublicMediaAttachment[]
  children: ProductDiscussionComment[]
}

export interface ProductDiscussionPage {
  threads: ProductDiscussionComment[]
  total: number
  currentPage: number
  maxPages: number
}

export interface SharedWishlistResult {
  status: 'ok' | 'invalid' | 'not_found'
  ids: string[]
  products: CatalogProductCard[]
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asCleanText(value: unknown, maxLen = 400): string | null {
  if (typeof value !== 'string') return null
  const trimmed = decodeHtmlEntities(value.trim())
  if (!trimmed) return null
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed
}

function parsePositiveAmount(value: unknown): string | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null
    return value.toFixed(2)
  }
  if (typeof value !== 'string') return null
  const cleaned = value.trim().replace(/^\$/, '').replace(/,/g, '')
  if (!/^\d+(?:\.\d{1,6})?$/.test(cleaned)) return null
  const num = Number(cleaned)
  if (!Number.isFinite(num) || num <= 0) return null
  return num.toFixed(2)
}

function parseCanonicalPrice(value: unknown): string | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value))) {
    return null
  }
  const amount = Number(value)
  return Number.isFinite(amount) && amount >= 0 ? amount.toFixed(2) : null
}

function parseNonNegInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value)
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

function stripTagsToPlainText(raw: string): string {
  return decodeHtmlEntities(
    raw
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Safely parses migrated HTML strings into structured text blocks without ever
 * emitting raw HTML or using `dangerouslySetInnerHTML`.
 */
export function sanitizeLegacyHtmlToBlocks(
  raw: unknown,
  maxBlocks = 40
): StructuredContentBlock[] {
  if (typeof raw !== 'string') return []
  const cleaned = raw
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/\r\n/g, '\n')
    .trim()

  if (!cleaned) return []

  const blocks: StructuredContentBlock[] = []

  // Extract table rows as clean key-value specs when present
  const tableRows: Array<{ label: string; value: string }> = []
  const trMatches = cleaned.match(/<tr[\s\S]*?<\/tr>/gi) ?? []
  for (const rowHtml of trMatches) {
    const cellMatches = rowHtml.match(/<t[hd][^>]*>[\s\S]*?<\/t[hd]>/gi) ?? []
    if (cellMatches.length >= 2) {
      const label = stripTagsToPlainText(cellMatches[0] ?? '')
      const value = stripTagsToPlainText(cellMatches.slice(1).join(' · '))
      if (label && value) {
        tableRows.push({ label, value })
      }
    }
  }
  if (tableRows.length > 0) {
    blocks.push({ type: 'kv', rows: tableRows })
  }

  const withoutTables = cleaned.replace(/<table[\s\S]*?<\/table>/gi, '\n')

  // Split by block-level boundaries while preserving headings & list items
  const tokenRegex =
    /<(h[1-6]|li|p|div)[^>]*>([\s\S]*?)<\/\1>/gi
  let match: RegExpExecArray | null
  let pendingList: string[] = []
  let matchedAnyTag = false

  const flushList = () => {
    if (pendingList.length > 0) {
      blocks.push({ type: 'list', items: pendingList })
      pendingList = []
    }
  }

  while ((match = tokenRegex.exec(withoutTables)) !== null) {
    matchedAnyTag = true
    const tag = match[1].toLowerCase()
    const inner = match[2]
    // Skip wrapper divs that contain nested block tags; their children will be tokenized if flattened
    if (tag === 'div' && /<(h[1-6]|li|p|ul|ol)\b/i.test(inner)) {
      continue
    }
    const text = stripTagsToPlainText(inner)
    if (!text) continue

    if (tag.startsWith('h')) {
      flushList()
      blocks.push({ type: 'heading', text })
    } else if (tag === 'li') {
      pendingList.push(text)
    } else {
      flushList()
      const lines = text
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
      for (const line of lines) {
        blocks.push({ type: 'paragraph', text: line })
      }
    }
    if (blocks.length >= maxBlocks) break
  }
  flushList()

  if (!matchedAnyTag) {
    const plain = stripTagsToPlainText(withoutTables)
    if (plain) {
      const lines = plain
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
      for (const line of lines.slice(0, maxBlocks)) {
        blocks.push({ type: 'paragraph', text: line })
      }
    }
  }

  return blocks.slice(0, maxBlocks)
}

/**
 * Safely serializes JSON-LD for `<script type="application/ld+json">`, escaping
 * HTML-sensitive characters to prevent script breakout.
 */
export function serializeJsonLd(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

type DetailedStoreFetchResult =
  | { ok: true; status: number; data: unknown }
  | {
      ok: false
      status: number
      code?: string
      message?: string
      tooLarge?: boolean
      timedOut?: boolean
      networkError?: boolean
    }

async function fetchStoreJsonDetailed(
  path: string,
  options: StorefrontFetchOptions & {
    revalidate?: number
    tags?: string[]
    noStore?: boolean
    redirect?: RequestRedirect
    maxResponseBytes?: number
  } = {}
): Promise<DetailedStoreFetchResult> {
  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) {
    return {
      ok: false,
      status: 503,
      code: 'BFF_CONFIG_UNAVAILABLE',
      message: 'Storefront catalog configuration is unavailable.',
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 15000
  const maxBytes = options.maxResponseBytes ?? MAX_CATALOG_UPSTREAM_BYTES
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()

  try {
    const init: RequestInit & { next?: { revalidate?: number; tags?: string[] } } = {
      method: 'GET',
      headers: {
        'x-publishable-api-key': config.publishableKey,
        Accept: 'application/json',
      },
      signal: controller.signal,
    }
    if (options.redirect) init.redirect = options.redirect
    if (options.noStore) {
      init.cache = 'no-store'
    } else if (typeof options.revalidate === 'number' || options.tags?.length) {
      init.next = {
        ...(typeof options.revalidate === 'number' ? { revalidate: options.revalidate } : {}),
        ...(options.tags?.length ? { tags: options.tags } : {}),
      }
    }
    const response = await fetchImpl(`${config.backendUrl}${path}`, init)
    const parsed = await readBoundedJson(response, maxBytes, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })
    if (!response.ok) {
      const rec = asRecord(parsed)
      return {
        ok: false,
        status: response.status,
        code: typeof rec?.code === 'string' ? rec.code.trim() : undefined,
        message: typeof rec?.message === 'string' ? rec.message.trim() : undefined,
      }
    }
    return { ok: true, status: response.status, data: parsed }
  } catch (err) {
    if (err instanceof UpstreamResponseTooLargeError) {
      return {
        ok: false,
        status: 502,
        code: 'INVALID_UPSTREAM_RESPONSE',
        message: 'Catalog upstream response exceeded byte limit.',
        tooLarge: true,
      }
    }
    if (timedOut || err instanceof UpstreamTimeoutError) {
      return {
        ok: false,
        status: 504,
        code: 'UPSTREAM_TIMEOUT',
        message: 'Catalog service timed out. Please try again.',
        timedOut: true,
      }
    }
    return {
      ok: false,
      status: 503,
      code: 'STORE_UNAVAILABLE',
      message: 'Catalog service is temporarily unavailable. Please try again.',
      networkError: true,
    }
  } finally {
    clearTimeout(timer)
  }
}

async function fetchStoreJson(
  path: string,
  options: StorefrontFetchOptions & {
    revalidate?: number
    tags?: string[]
    noStore?: boolean
    maxResponseBytes?: number
  } = {}
): Promise<unknown | null> {
  const res = await fetchStoreJsonDetailed(path, options)
  return res.ok ? res.data : null
}

const catalogContextCache = new Map<
  string,
  { expiresAt: number; context: CatalogContextView }
>()

export function resetCatalogContextCacheForTests(): void {
  catalogContextCache.clear()
}

function parseCatalogContextResponse(raw: unknown): CatalogContextView | null {
  const rec = asRecord(raw)
  const regionRec = asRecord(rec?.region)
  if (!rec || !regionRec) return null

  const regionId = typeof regionRec.id === 'string' ? regionRec.id.trim() : ''
  const regionName =
    typeof regionRec.name === 'string' && regionRec.name.trim()
      ? regionRec.name.trim()
      : 'United States'
  const currencyCode =
    typeof regionRec.currency_code === 'string'
      ? regionRec.currency_code.trim().toLowerCase()
      : ''
  if (!regionId || currencyCode !== 'usd') return null

  const countries: Array<{ iso_2: string; display_name: string }> = []
  const seenIso = new Set<string>()
  if (Array.isArray(regionRec.countries)) {
    for (const item of regionRec.countries) {
      const c = asRecord(item)
      const iso = typeof c?.iso_2 === 'string' ? c.iso_2.trim().toUpperCase() : ''
      if (!/^[A-Z]{2}$/.test(iso) || seenIso.has(iso)) continue
      seenIso.add(iso)
      const displayName =
        (typeof c?.display_name === 'string' && c.display_name.trim()) || iso
      countries.push({ iso_2: iso, display_name: displayName })
    }
  }

  const salesChannelIds = Array.isArray(rec.sales_channel_ids)
    ? rec.sales_channel_ids
        .filter(
          (id): id is string =>
            typeof id === 'string' && SAFE_SALES_CHANNEL_ID.test(id.trim())
        )
        .map((id) => id.trim())
    : []
  const defaultChannel =
    typeof rec.default_sales_channel_id === 'string' &&
    SAFE_SALES_CHANNEL_ID.test(rec.default_sales_channel_id.trim())
      ? rec.default_sales_channel_id.trim()
      : ''

  if (!defaultChannel || salesChannelIds.length === 0) return null

  return {
    region: {
      id: regionId,
      name: regionName,
      currency_code: currencyCode,
      countries,
    },
    sales_channel_ids: salesChannelIds,
    default_sales_channel_id: defaultChannel,
  }
}

/**
 * Resolves the canonical storefront catalog context (`GET /store/catalog/context`):
 * earliest undeleted USD region across the entire database plus enabled sales channels.
 * Fails closed (`null`) if unavailable — NEVER falls back to a non-USD region.
 */
export async function fetchCatalogContext(
  options: StorefrontFetchOptions & { maxResponseBytes?: number } = {}
): Promise<CatalogContextView | null> {
  const cfg = resolveStorefrontUpstreamConfig(options.env)
  const cacheKey =
    !options.fetchImpl && cfg
      ? `${cfg.backendUrl}\0${cfg.publishableKey}`
      : null
  const now = Date.now()
  if (cacheKey) {
    const cached = catalogContextCache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
      return cached.context
    }
  }

  const res = await fetchStoreJsonDetailed('/store/catalog/context', {
    ...options,
    revalidate: 60,
    maxResponseBytes: options.maxResponseBytes ?? 256 * 1024,
  })
  if (!res.ok) return null

  const context = parseCatalogContextResponse(res.data)
  if (!context) return null

  if (cacheKey) {
    catalogContextCache.set(cacheKey, {
      expiresAt: now + CATALOG_CONTEXT_CACHE_TTL_MS,
      context,
    })
  }
  return context
}

/**
 * Resolves the canonical USD region ID via `GET /store/catalog/context`.
 * NEVER silently falls back to a non-USD region.
 */
export async function fetchDefaultUsdRegionId(
  options: StorefrontFetchOptions = {}
): Promise<string | null> {
  const ctx = await fetchCatalogContext(options)
  return ctx?.region.id ?? null
}

/**
 * Builds a complete canonical CategoryIndex from native Medusa product-categories
 * enriched with legacy tree product counts.
 */
export function buildCategoryIndex(
  nativeCategoriesRaw: unknown[],
  legacyTreeRaw: unknown
): CategoryIndex {
  const legacyCountBySlug = new Map<string, number>()
  const collectLegacyCounts = (nodes: unknown) => {
    if (!Array.isArray(nodes)) return
    for (const item of nodes) {
      const rec = asRecord(item)
      if (!rec) continue
      const slug = typeof rec.slug === 'string' ? rec.slug.trim().toLowerCase() : ''
      const count = parseNonNegInt(rec.count)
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

  // Fallback to legacy tree if native categories are unavailable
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
      ancestorHandles.length < 5
        ? childRaws.map((child) => buildNode(child, pathSegments))
        : []

    const node: CategoryNode = {
      id: raw.id,
      handle: raw.handle,
      name: raw.name,
      description: raw.description,
      parentId: raw.parentId,
      pathSegments,
      href: `/product-category/${pathSegments.map(encodeURIComponent).join('/')}`,
      count: legacyCountBySlug.get(raw.handle) ?? null,
      // Hide the empty group in category menus, keeping direct lookups intact.
      children: pathKey === 'ready-to-ship'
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

/**
 * Fetches all native Medusa product categories (paginated cleanly across >100 items)
 * and merges with legacy `category_tree_all` counts.
 */
export async function fetchCategoryIndex(
  options: StorefrontFetchOptions = {}
): Promise<CategoryIndex> {
  const fetchAllNative = async (): Promise<unknown[]> => {
    const all: unknown[] = []
    let offset = 0
    const limit = 100
    for (let page = 0; page < 5; page += 1) {
      const raw = await fetchStoreJson(
        `/store/product-categories?limit=${limit}&offset=${offset}&fields=id,name,handle,description,parent_category_id,rank`,
        { ...options, revalidate: 300, tags: ['category-index'] }
      )
      const rec = asRecord(raw)
      const batch = Array.isArray(rec?.product_categories)
        ? rec.product_categories
        : []
      all.push(...batch)
      const total = parseNonNegInt(rec?.count) ?? all.length
      if (batch.length < limit || all.length >= total) break
      offset += limit
    }
    return all
  }

  const [nativeCategories, legacyTree] = await Promise.all([
    fetchAllNative(),
    fetchStoreJson(
      '/store/legacy?action=category_tree_all&only_with_products=1&hide_empty=false&orderby=name&order=ASC',
      { ...options, revalidate: 300, tags: ['category-index'] }
    ),
  ])

  return buildCategoryIndex(nativeCategories, legacyTree)
}

/**
 * Canonicalizes legacy semi-custom / personalized category slugs into the unified
 * custom taxonomy (`high-custom` + canonical custom categories) using the
 * authoritative 41-entry `custom-taxonomy-map.ts`.
 * Active canonical handles like `others-pendant` remain untouched.
 */
export function canonicalizeLegacyCustomSlug(rawSlug: string): string {
  return canonicalizeLegacyCategoryHandle(rawSlug)
}

/**
 * Returns true when a category handle belongs to the retired legacy semi-custom /
 * `fullsemi` / `big-pointer` / `*-personalized` taxonomy that permanently
 * 308-redirects to the unified custom catalog.
 * IMPORTANT: `others-pendant` is an active canonical category (`high-custom/pendant/others-pendant`)
 * and returns `false`.
 */
export function isLegacyRedirectedCategoryHandle(rawHandle: string): boolean {
  return isLegacyRetiredCategoryHandle(rawHandle)
}

function resolveKnownCanonicalSegmentsInIndex(
  canonicalSegments: readonly string[],
  index: CategoryIndex
): string {
  const normalized = canonicalSegments.filter(Boolean)
  const rootHighCustom = index.byPath.get('high-custom')
  const fallbackRootHref = rootHighCustom
    ? rootHighCustom.href
    : '/product-category/high-custom'

  if (normalized.length === 0) return fallbackRootHref

  const withHighCustom =
    normalized[0] === 'high-custom'
      ? [...normalized]
      : ['high-custom', ...normalized]

  // 1. Exact nested path match in live CategoryIndex (preferred)
  const exactUnderCustom = index.byPath.get(withHighCustom.join('/'))
  if (exactUnderCustom) return exactUnderCustom.href

  // 2. Live handle match under high-custom (handles multi-level depth cleanly in 1 hop)
  const leaf = withHighCustom[withHighCustom.length - 1]
  if (leaf && leaf !== 'high-custom') {
    const matches = (index.byHandle.get(leaf) ?? []).filter(
      (m) => !m.pathSegments.some(isLegacyRedirectedCategoryHandle)
    )
    const underCustom = matches.find((m) => m.pathSegments[0] === 'high-custom')
    if (underCustom) return underCustom.href
    if (matches[0]) return matches[0].href
  }

  // 3. When live index is populated (normal runtime), walk up to closest existing ancestor
  //    so we NEVER 308 to a non-existent 404 path; when index is empty (offline fallback),
  //    preserve the authoritative 41-entry canonical path.
  if (index.byPath.size > 0) {
    for (let len = withHighCustom.length - 1; len >= 1; len -= 1) {
      const ancestor = index.byPath.get(withHighCustom.slice(0, len).join('/'))
      if (ancestor) return ancestor.href
    }
    return fallbackRootHref
  }

  return `/product-category/${withHighCustom.map(encodeURIComponent).join('/')}`
}

function resolveLegacySegmentsDestination(
  rawSegments: string[],
  index: CategoryIndex
): string {
  const rootHighCustom = index.byPath.get('high-custom')
  const fallbackRootHref = rootHighCustom
    ? rootHighCustom.href
    : '/product-category/high-custom'

  if (rawSegments.length === 0) return fallbackRootHref

  const leaf = rawSegments[rawSegments.length - 1]

  // 1. Exact authoritative 41-entry mapping on the leaf segment itself (most specific)
  const leafExactMap = lookupLegacyCustomCategoryPath(leaf)
  if (leafExactMap && leafExactMap.length > 1) {
    return resolveKnownCanonicalSegmentsInIndex(leafExactMap, index)
  }

  // Resolve the closest mapped canonical parent from ancestor segments (if any)
  let canonicalParentSegments: readonly string[] | null = null
  for (let i = rawSegments.length - 2; i >= 0; i -= 1) {
    const anc = rawSegments[i]
    const ancMapped = lookupLegacyCustomCategoryPath(anc)
    if (ancMapped && ancMapped.length > 1) {
      canonicalParentSegments = ancMapped
      break
    }
    if (
      anc !== 'semi-custom' &&
      anc !== 'high-custom' &&
      anc !== 'full-custom' &&
      !isLegacyRedirectedCategoryHandle(anc)
    ) {
      const ancNode = index.byPath.get(`high-custom/${anc}`)
      if (ancNode) {
        canonicalParentSegments = ancNode.pathSegments
        break
      }
    }
  }

  // 2. Check the leaf (raw or stripped of `-personalized`) against the live CategoryIndex
  //    under the resolved canonical parent first, then anywhere under `high-custom`.
  //    Preserves valid active leaves on mixed legacy paths such as:
  //    - `semi-custom/pendant-personalized/name-pendants` -> `high-custom/pendant/name-pendants`
  //    - `semi-custom/pendant-personalized/name-pendants-personalized` -> `high-custom/pendant/name-pendants`
  //    - `semi-custom/pendant-personalized/others-pendant` -> `high-custom/pendant/others-pendant`
  //    - `fullsemi/big-pointer-ring` -> `high-custom/ring/big-pointer-ring`
  const candidateLeaf =
    leaf === 'semi-custom' || leaf === 'high-custom' || leaf === 'full-custom'
      ? null
      : (stripLegacyPersonalizedSuffix(leaf) ?? leaf)

  if (candidateLeaf) {
    if (canonicalParentSegments) {
      const exactUnderParent = index.byPath.get(
        [...canonicalParentSegments, candidateLeaf].join('/')
      )
      if (exactUnderParent) return exactUnderParent.href
    }

    const exactUnderCustom = index.byPath.get(`high-custom/${candidateLeaf}`)
    if (exactUnderCustom) return exactUnderCustom.href

    const matches = (index.byHandle.get(candidateLeaf) ?? []).filter(
      (m) => !m.pathSegments.some(isLegacyRedirectedCategoryHandle)
    )
    if (canonicalParentSegments) {
      const underParent = matches.find((m) =>
        canonicalParentSegments!.every(
          (seg, idx) => m.pathSegments[idx] === seg
        )
      )
      if (underParent) return underParent.href
    }
    const underCustom = matches.find((m) => m.pathSegments[0] === 'high-custom')
    if (underCustom) return underCustom.href
    if (matches[0]) return matches[0].href
  }

  // 3. Only when the leaf does not exist in live CategoryIndex (e.g. `unknown-personalized`),
  //    fall back to a valid canonical ancestor if present, otherwise `/product-category/high-custom`.
  if (canonicalParentSegments) {
    return resolveKnownCanonicalSegmentsInIndex(canonicalParentSegments, index)
  }

  return fallbackRootHref
}

/**
 * Validates and resolves a `/product-category/[...slug]` path segment chain:
 * - Exact canonical nested chain -> `{ kind: 'match', node, breadcrumbs }`
 * - Retired legacy `semi-custom` / `fullsemi` / `big-pointer` / `*-personalized` -> single-hop 308 redirect
 * - Friendly aliases (`full-custom` -> `high-custom`, `woman` -> `/shop?tag=woman`) -> 308 redirect
 * - Flat legacy single-segment child slug (e.g. `chain` or `others-pendant` -> `/product-category/high-custom/...`) -> 308 redirect
 * - Unknown or malformed slug -> `{ kind: 'not_found' }`
 */
export function resolveCategoryRoute(
  rawSegments: string[],
  index: CategoryIndex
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

  // Friendly aliases for legacy/header top-level routes
  if (segments.length === 1 && segments[0] === 'woman') {
    return { kind: 'redirect', destination: '/shop?tag=woman' }
  }

  // Retired legacy semi-custom / fullsemi / big-pointer / *-personalized -> single-hop 308
  if (segments.some(isLegacyRedirectedCategoryHandle)) {
    return {
      kind: 'redirect',
      destination: resolveLegacySegmentsDestination(segments, index),
    }
  }

  if (segments[0] === 'full-custom') {
    const remapped = ['high-custom', ...segments.slice(1)]
    const target = index.byPath.get(remapped.join('/'))
    if (target) {
      return { kind: 'redirect', destination: target.href }
    }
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

  // Flat legacy single-segment child slug -> canonical nested path (308)
  if (segments.length === 1) {
    const matches = (index.byHandle.get(segments[0]) ?? []).filter(
      (m) => !m.pathSegments.some(isLegacyRedirectedCategoryHandle)
    )
    if (matches.length > 0) {
      // Prefer canonical top-level storefronts (`high-custom`, `ready-to-ship`) over `store`
      const preferred =
        matches.find(
          (m) =>
            m.pathSegments[0] === 'high-custom' ||
            m.pathSegments[0] === 'ready-to-ship'
        ) ?? matches[0]
      if (preferred.href !== `/product-category/${encodeURIComponent(segments[0])}`) {
        return { kind: 'redirect', destination: preferred.href }
      }
    }
  }

  // Fallback for 2-segment legacy paths like `high-custom/<grandchild>` where an intermediate parent exists
  if (segments.length >= 2) {
    const leaf = segments[segments.length - 1]
    const root = segments[0]
    const matches = (index.byHandle.get(leaf) ?? []).filter(
      (m) => !m.pathSegments.some(isLegacyRedirectedCategoryHandle)
    )
    const underRoot = matches.find((m) => m.pathSegments[0] === root)
    if (underRoot) {
      return { kind: 'redirect', destination: underRoot.href }
    }
  }

  return { kind: 'not_found' }
}

/**
 * Resolves a legacy shortcut route (`/full-custom`, `/semi-custom`, `/ready-to-ship`)
 * with optional `?type=` and `?subtype=` params to its canonical `/product-category/...` URL
 * in a single 308 hop. Supports lone `?subtype=`, ignores empty/invalid values, and never
 * redirects to a non-existent 404 path.
 */
export function resolveLegacyCategoryShortcut(
  rootHandle: 'high-custom' | 'semi-custom' | 'ready-to-ship',
  params: { type?: string | null; subtype?: string | null },
  index: CategoryIndex
): string {
  const effectiveRoot: 'high-custom' | 'ready-to-ship' =
    rootHandle === 'semi-custom' ? 'high-custom' : rootHandle

  const rawTypeSlug =
    typeof params.type === 'string' && SAFE_SLUG_SEGMENT.test(params.type.trim())
      ? params.type.trim().toLowerCase()
      : null
  const rawSubtypeSlug =
    typeof params.subtype === 'string' && SAFE_SLUG_SEGMENT.test(params.subtype.trim())
      ? params.subtype.trim().toLowerCase()
      : null

  // If `type` is absent/empty and `subtype` is provided, promote `subtype` as the primary lookup slug
  const primaryRaw = rawTypeSlug ?? rawSubtypeSlug
  const secondaryRaw = rawTypeSlug ? rawSubtypeSlug : null

  if (effectiveRoot === 'high-custom') {
    // 1. Authoritative 41-entry exact match on secondary (more specific) or primary
    if (secondaryRaw) {
      const exactSubMap = lookupLegacyCustomCategoryPath(secondaryRaw)
      if (exactSubMap && exactSubMap.length > 1) {
        return resolveKnownCanonicalSegmentsInIndex(exactSubMap, index)
      }
    }

    const primaryMap = primaryRaw ? lookupLegacyCustomCategoryPath(primaryRaw) : null
    const cleanPrimary = primaryRaw
      ? primaryMap && primaryMap.length > 1
        ? primaryMap[primaryMap.length - 1]
        : (stripLegacyPersonalizedSuffix(primaryRaw) ??
            (primaryRaw === 'semi-custom' || primaryRaw === 'full-custom'
              ? null
              : primaryRaw))
      : null
    const cleanSecondary = secondaryRaw
      ? (stripLegacyPersonalizedSuffix(secondaryRaw) ??
          (secondaryRaw === 'semi-custom' || secondaryRaw === 'full-custom'
            ? null
            : secondaryRaw))
      : null

    if (cleanPrimary && cleanSecondary && cleanSecondary !== cleanPrimary) {
      const exactNested = index.byPath.get(
        `high-custom/${cleanPrimary}/${cleanSecondary}`
      )
      if (exactNested) return exactNested.href
      const subMatches = (index.byHandle.get(cleanSecondary) ?? []).filter(
        (m) => !m.pathSegments.some(isLegacyRedirectedCategoryHandle)
      )
      const underCustom = subMatches.find((m) => m.pathSegments[0] === 'high-custom')
      if (underCustom) return underCustom.href
    }

    if (primaryMap && primaryMap.length > 1) {
      return resolveKnownCanonicalSegmentsInIndex(primaryMap, index)
    }

    if (cleanPrimary && cleanPrimary !== 'high-custom') {
      const exact = index.byPath.get(`high-custom/${cleanPrimary}`)
      if (exact) return exact.href
      const matches = (index.byHandle.get(cleanPrimary) ?? []).filter(
        (m) => !m.pathSegments.some(isLegacyRedirectedCategoryHandle)
      )
      const underCustom = matches.find((m) => m.pathSegments[0] === 'high-custom')
      if (underCustom) return underCustom.href
      if (matches[0]) return matches[0].href
    }

    const rootNode = index.byPath.get('high-custom')
    return rootNode ? rootNode.href : '/product-category/high-custom'
  }

  // `ready-to-ship` shortcut resolution
  const cleanType = primaryRaw
  const cleanSubtype = secondaryRaw && secondaryRaw !== cleanType ? secondaryRaw : null

  if (cleanType && cleanSubtype) {
    const exact = index.byPath.get(`${effectiveRoot}/${cleanType}/${cleanSubtype}`)
    if (exact) return exact.href
    const subMatches = (index.byHandle.get(cleanSubtype) ?? []).filter(
      (m) => !m.pathSegments.some(isLegacyRedirectedCategoryHandle)
    )
    const underRoot = subMatches.find((m) => m.pathSegments[0] === effectiveRoot)
    if (underRoot) return underRoot.href
  }

  if (cleanType) {
    const exact = index.byPath.get(`${effectiveRoot}/${cleanType}`)
    if (exact) return exact.href
    const typeMatches = (index.byHandle.get(cleanType) ?? []).filter(
      (m) => !m.pathSegments.some(isLegacyRedirectedCategoryHandle)
    )
    const underRoot = typeMatches.find((m) => m.pathSegments[0] === effectiveRoot)
    if (underRoot) return underRoot.href
    if (typeMatches[0]) return typeMatches[0].href
  }

  const rootNode = index.byPath.get(effectiveRoot)
  return rootNode ? rootNode.href : `/product-category/${effectiveRoot}`
}

export function resolveCategoryNode(
  categoryParam: string | undefined,
  index: CategoryIndex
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

  const mapped = canonicalizeLegacyCustomSlug(lower)
  const byPath = index.byPath.get(mapped)
  if (byPath) return byPath

  const byHandle = (index.byHandle.get(mapped) ?? []).filter(
    (m) => !m.pathSegments.some(isLegacyRedirectedCategoryHandle)
  )
  if (byHandle.length === 0) return null
  return (
    byHandle.find(
      (m) =>
        m.pathSegments[0] === 'high-custom' ||
        m.pathSegments[0] === 'ready-to-ship'
    ) ?? byHandle[0]
  )
}

function firstParamValue(
  raw: string | string[] | undefined
): string | undefined {
  if (Array.isArray(raw)) return raw[0]
  return raw
}

export function buildCatalogHref(
  basePath: string,
  params: Partial<ShopBrowseParams>,
  overrides: Partial<
    Record<keyof ShopBrowseParams, string | number | undefined | null>
  > = {}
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

/**
 * Parses and validates URL searchParams for `/shop`, `/product-category/[...slug]`, and `/search`.
 */
export function parseShopSearchParams(
  raw: Record<string, string | string[] | undefined>
): ShopBrowseParams {
  const qRaw = firstParamValue(raw.q)?.trim()
  const q =
    qRaw && qRaw.length > 0 ? qRaw.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 120) : undefined

  const categoryRaw = firstParamValue(raw.category)?.trim()
  const category =
    categoryRaw && /^[A-Za-z0-9._/-]{1,160}$/.test(categoryRaw)
      ? categoryRaw
      : undefined

  const tagRaw = firstParamValue(raw.tag)?.trim()
  const tag =
    tagRaw && SAFE_SLUG_SEGMENT.test(tagRaw) ? tagRaw : undefined

  const collectionRaw = firstParamValue(raw.collection)?.trim()
  const collection =
    collectionRaw && SAFE_SLUG_SEGMENT.test(collectionRaw)
      ? collectionRaw
      : undefined

  const sortRaw = firstParamValue(raw.sort)?.trim() as CatalogSort | undefined
  const sort: CatalogSort =
    sortRaw && ALLOWED_CATALOG_SORTS.includes(sortRaw) ? sortRaw : 'menu_order'

  const feedRaw = (firstParamValue(raw.feed) ?? firstParamValue(raw.sale))
    ?.trim()
    .toLowerCase()
  const feed: CatalogFeed | undefined =
    feedRaw === 'fresh' || feedRaw === 'flash' || feedRaw === 'live'
      ? feedRaw
      : undefined

  const pageRaw = firstParamValue(raw.page)?.trim()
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

/**
 * Queries Step 2A `GET /store/catalog/products` with normalized pagination, sorting,
 * category ID resolution, and tag/collection/feed filters.
 */
export async function fetchCatalogBrowse(
  params: ShopBrowseParams,
  options: StorefrontFetchOptions & { categoryIndex?: CategoryIndex } = {}
): Promise<CatalogBrowseResult> {
  const resolvedCategory =
    params.category && options.categoryIndex
      ? resolveCategoryNode(params.category, options.categoryIndex)
      : null

  const qs = new URLSearchParams()
  const limit = Math.max(1, Math.min(100, params.limit))
  const offset = (Math.max(1, params.page) - 1) * limit
  qs.set('limit', String(limit))
  qs.set('offset', String(offset))

  if (params.q) qs.set('q', params.q)
  if (params.sort && params.sort !== 'menu_order') {
    qs.set('sort', params.sort)
  }
  if (params.feed) {
    qs.set('feed', params.feed)
  }
  if (params.tag) {
    qs.set('tag', params.tag)
  }
  if (params.collection) {
    if (params.collection.startsWith('pcol_')) {
      qs.set('collection_id', params.collection)
    } else {
      qs.set('legacy_collection', params.collection)
    }
  }
  if (resolvedCategory && resolvedCategory.id.startsWith('pcat_')) {
    qs.set('category_id', resolvedCategory.id)
  } else if (params.category && params.category.startsWith('pcat_')) {
    qs.set('category_id', params.category)
  } else if (params.category && !resolvedCategory) {
    // Unknown category filter -> honest 0 results instead of silently showing the entire catalog
    return {
      products: [],
      count: 0,
      page: params.page,
      limit,
      totalPages: 0,
      resolvedCategory: null,
    }
  }

  const raw = await fetchStoreJson(`/store/catalog/products?${qs.toString()}`, {
    ...options,
    revalidate: params.feed === 'flash' || params.feed === 'live' ? 30 : 60,
  })
  const rec = asRecord(raw)
  const items = Array.isArray(rec?.products) ? rec.products : []
  const count = parseNonNegInt(rec?.count) ?? items.length

  const products = items
    .map((item) =>
      projectProductCard(item, {
        isFlashSale: params.feed === 'flash' || params.feed === 'live',
        isFreshDrop: params.feed === 'fresh',
      })
    )
    .filter((card): card is CatalogProductCard => card !== null)

  const totalPages = count > 0 ? Math.ceil(count / limit) : 0

  return {
    products,
    count,
    page: params.page,
    limit,
    totalPages,
    resolvedCategory,
  }
}

export interface CatalogProductsPageQuery {
  category_id?: string
  sort?: CatalogSort
  tag?: string
  collection?: string
  feed?: CatalogFeed
  q?: string
  limit: number
  offset: number
}

export type CatalogProductsPageFetchResult =
  | {
      ok: true
      products: CatalogProductCard[]
      count: number
      limit: number
      offset: number
    }
  | {
      ok: false
      status: number
      code: string
      message: string
    }

/**
 * Server-side paginated catalog fetcher for read-only waterfall Load More BFF
 * across `/shop`, `/product-category/[...slug]`, and `/search`.
 * Proxies cleanly to `GET /store/catalog/products` with defensive video & pricing projection.
 */
export async function fetchCatalogProductsPage(
  query: CatalogProductsPageQuery,
  options: StorefrontFetchOptions & { maxResponseBytes?: number } = {}
): Promise<CatalogProductsPageFetchResult> {
  const limit = Math.max(1, Math.min(48, Math.floor(query.limit)))
  const offset = Math.max(0, Math.min(10000, Math.floor(query.offset)))

  const qs = new URLSearchParams()
  if (query.category_id) {
    qs.set('category_id', query.category_id)
  }
  qs.set('limit', String(limit))
  qs.set('offset', String(offset))
  if (query.sort && query.sort !== 'menu_order') {
    qs.set('sort', query.sort)
  }
  if (query.feed) {
    qs.set('feed', query.feed)
  }
  if (query.tag) {
    qs.set('tag', query.tag)
  }
  if (query.collection) {
    if (query.collection.startsWith('pcol_')) {
      qs.set('collection_id', query.collection)
    } else {
      qs.set('legacy_collection', query.collection)
    }
  }
  if (query.q) {
    qs.set('q', query.q)
  }

  const res = await fetchStoreJsonDetailed(
    `/store/catalog/products?${qs.toString()}`,
    {
      ...options,
      revalidate: query.feed === 'flash' || query.feed === 'live' ? 30 : 60,
    }
  )

  if (!res.ok) {
    return {
      ok: false,
      status: res.timedOut ? 504 : 502,
      code: res.code ?? 'CATALOG_UPSTREAM_ERROR',
      message: 'Catalog service is temporarily unavailable.',
    }
  }

  const rec = asRecord(res.data)
  if (!rec || !Array.isArray(rec.products)) {
    return {
      ok: false,
      status: 502,
      code: 'INVALID_UPSTREAM_RESPONSE',
      message: 'Invalid catalog response.',
    }
  }

  const products = rec.products
    .map((item) =>
      projectProductCard(item, {
        isFlashSale: query.feed === 'flash' || query.feed === 'live',
        isFreshDrop: query.feed === 'fresh',
      })
    )
    .filter((card): card is CatalogProductCard => card !== null)

  const count = parseNonNegInt(rec.count) ?? offset + products.length

  return {
    ok: true,
    products,
    count,
    limit,
    offset,
  }
}

export async function fetchShopFacets(
  options: StorefrontFetchOptions & {
    categoryIndex?: CategoryIndex | Promise<CategoryIndex>
  } = {}
): Promise<ShopFacets> {
  const categoryIndexPromise = options.categoryIndex
    ? Promise.resolve(options.categoryIndex)
    : fetchCategoryIndex(options)

  const settingsPromise = fetchStoreJson(
    '/store/legacy?action=homepage_settings&is_mobile=0',
    {
      ...options,
      revalidate: 300,
    }
  )

  const allTagsPromise = fetchStoreJson('/store/legacy?action=all_tags', {
    ...options,
    revalidate: 300,
  })

  const [categoryIndex, settingsRaw, allTagsRaw] = await Promise.all([
    categoryIndexPromise,
    settingsPromise,
    allTagsPromise,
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
      count: parseNonNegInt(rec?.count) ?? 0,
    })
  }

  const allTags: CuratedTagLink[] = []
  const seenTagSlugs = new Set<string>()
  const allTagsList = Array.isArray(allTagsRaw) ? allTagsRaw : []
  for (const item of allTagsList) {
    const rec = asRecord(item)
    const name = asCleanText(rec?.name, 60)
    const slug = typeof rec?.slug === 'string' ? rec.slug.trim() : ''
    const count = parseNonNegInt(rec?.count) ?? 0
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

  // Present primary storefront categories first (excluding internal "Store" container if redundant)
  const categories = categoryIndex.roots.filter((c) => c.handle !== 'store')

  return {
    categories,
    hotTags,
    allTags,
    collections,
  }
}

export const FILTER_DRAWER_MAX_TAGS = 14

function pruneTagListPreservingSelected(
  primaryTags: CuratedTagLink[],
  fallbackPool: CuratedTagLink[],
  activeTagSlug: string | null | undefined,
  maxTags: number
): CuratedTagLink[] {
  const limit = Math.max(1, maxTags)
  const trimmed = primaryTags.slice(0, limit)
  const normalizedActive = activeTagSlug?.trim().toLowerCase()
  if (!normalizedActive) {
    return trimmed
  }

  if (trimmed.some((t) => t.slug.toLowerCase() === normalizedActive)) {
    return trimmed
  }

  const matched =
    primaryTags.find((t) => t.slug.toLowerCase() === normalizedActive) ??
    fallbackPool.find((t) => t.slug.toLowerCase() === normalizedActive)
  if (!matched) {
    return trimmed
  }

  if (trimmed.length < limit) {
    return [...trimmed, matched]
  }
  return [...trimmed.slice(0, limit - 1), matched]
}

function pruneCategoryTreeToTwoLevels(nodes: CategoryNode[]): CategoryNode[] {
  return nodes.map((root) => ({
    ...root,
    children: root.children.map((child) => ({
      ...child,
      children: [],
    })),
  }))
}

/**
 * Trims server-computed `ShopFacets` before crossing the RSC boundary into the
 * closed client filter drawer:
 * - Caps the rendered tag list to `maxTags` (14), preserving any active URL `tag`
 *   selection even when it falls outside the top 14 (or only exists in `allTags`).
 * - Empties unused `allTags` when `hotTags` is populated.
 * - Trims the category tree to the 2 visible hierarchy levels rendered by `CatalogFilterList`.
 */
export function pruneFacetsForFilterDrawer(
  facets: ShopFacets,
  activeTagSlug?: string | null,
  maxTags = FILTER_DRAWER_MAX_TAGS
): ShopFacets {
  const categories = pruneCategoryTreeToTwoLevels(facets.categories)

  if (facets.hotTags.length > 0) {
    return {
      categories,
      hotTags: pruneTagListPreservingSelected(
        facets.hotTags,
        facets.allTags,
        activeTagSlug,
        maxTags
      ),
      allTags: [],
      collections: facets.collections,
    }
  }

  return {
    categories,
    hotTags: [],
    allTags: pruneTagListPreservingSelected(
      facets.allTags,
      facets.allTags,
      activeTagSlug,
      maxTags
    ),
    collections: facets.collections,
  }
}

const DEPOSIT_VALUE_PATTERN = /(?:^|[\s/_-])(first[\s_-]*deposit|deposit)(?:$|[\s/_-])/i
const PAYMENT_TYPE_TITLE_PATTERN = /payment[\s_-]*type/i

function isDepositMarkerText(text: string): boolean {
  if (!text) return false
  const parts = text.split(/[\/|–—-]/).map((p) => p.trim())
  return (
    DEPOSIT_VALUE_PATTERN.test(text) ||
    parts.some((part) => DEPOSIT_VALUE_PATTERN.test(part))
  )
}

/**
 * Determines whether a variant represents a legacy deposit SKU (which MUST be hidden
 * from standard full-payment PDP selection and pricing), mirroring backend
 * `storefront-pricing.ts#standardVariant`.
 */
export function isDepositVariant(
  variant: Record<string, unknown>,
  optionTitleById: Map<string, string>
): boolean {
  const sku = typeof variant.sku === 'string' ? variant.sku : ''
  if (sku && isDepositMarkerText(sku)) return true

  const title = typeof variant.title === 'string' ? variant.title : ''
  if (title && isDepositMarkerText(title)) return true

  const varOptions = Array.isArray(variant.options) ? variant.options : []
  for (const optItem of varOptions) {
    const opt = asRecord(optItem)
    if (!opt) continue
    const val = typeof opt.value === 'string' ? opt.value.trim() : ''
    if (!val) continue
    if (isDepositMarkerText(val)) return true
    const optId = typeof opt.option_id === 'string' ? opt.option_id : ''
    const optTitle = optionTitleById.get(optId) ?? ''
    if (PAYMENT_TYPE_TITLE_PATTERN.test(optTitle) && /deposit/i.test(val)) {
      return true
    }
  }

  const vMeta = asRecord(variant.metadata)
  const catalogPricing = asRecord(vMeta?.catalog_pricing)
  if (catalogPricing) {
    const cpTitle = typeof catalogPricing.title === 'string' ? catalogPricing.title : ''
    if (cpTitle && isDepositMarkerText(cpTitle)) return true
    const cpOptions = asRecord(catalogPricing.options)
    if (cpOptions) {
      for (const [k, v] of Object.entries(cpOptions)) {
        const val = typeof v === 'string' ? v.trim() : ''
        if (!val) continue
        if (isDepositMarkerText(val)) return true
        if (PAYMENT_TYPE_TITLE_PATTERN.test(k) && /deposit/i.test(val)) {
          return true
        }
      }
    }
  }

  return false
}

function isQuoteOnlyProductRecord(
  metadata: Record<string, unknown> | null,
  legacy: Record<string, unknown> | null,
  categoryHandles: ReadonlySet<string>
): boolean {
  if (metadata?.requires_quote === true) return true
  const ready =
    metadata?.is_ready_to_ship !== undefined && metadata?.is_ready_to_ship !== null
      ? metadata.is_ready_to_ship
      : legacy?.is_ready_to_ship
  const legacySlugs = Array.isArray(legacy?.category_slugs)
    ? legacy.category_slugs
        .filter((s): s is string => typeof s === 'string')
        .map((s) => s.trim().toLowerCase())
    : []
  const isHighCustom =
    categoryHandles.has('high-custom') ||
    categoryHandles.has('full-custom') ||
    legacySlugs.includes('high-custom')
  return ready !== true && isHighCustom
}

function humanizeOptionValue(
  rawValue: string,
  optionLabels: Record<string, unknown> | null
): string {
  if (optionLabels) {
    const exact = optionLabels[rawValue] ?? optionLabels[rawValue.toLowerCase()]
    if (typeof exact === 'string' && exact.trim()) {
      return decodeHtmlEntities(exact.trim())
    }
  }
  const decoded = decodeHtmlEntities(rawValue.trim())
  if (/^\d+(?:\.\d+)?$/.test(decoded)) return decoded
  return decoded
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

/**
 * Strictly projects Medusa 2.23.2 dual-fetched product + variants into a safe PDP DTO,
 * enforcing the binary High-Custom Quote vs Standard Full-Payment boundary and stripping
 * all legacy deposit SKUs and unallowlisted media hosts.
 */
export function projectProductDetail(
  rawProduct: unknown,
  rawVariants: unknown[]
): ProductDetailView | null {
  const prod = asRecord(rawProduct)
  if (!prod) return null

  const id = typeof prod.id === 'string' ? prod.id.trim() : ''
  const handle = typeof prod.handle === 'string' ? prod.handle.trim() : ''
  const title = asCleanText(prod.title, 200)
  if (!id || !handle || !title) return null

  const subtitle = asCleanText(prod.subtitle, 200)
  const metadata = asRecord(prod.metadata)
  const legacy = asRecord(metadata?.legacy)
  const legacyId =
    legacy?.id !== undefined && legacy?.id !== null
      ? String(legacy.id)
      : metadata?.legacy_id !== undefined && metadata?.legacy_id !== null
        ? String(metadata.legacy_id)
        : null

  const categories: Array<{ id: string; handle: string; name: string }> = []
  if (Array.isArray(prod.categories)) {
    for (const item of prod.categories) {
      const c = asRecord(item)
      const cid = typeof c?.id === 'string' ? c.id.trim() : ''
      const chandle = typeof c?.handle === 'string' ? c.handle.trim().toLowerCase() : ''
      const cname = asCleanText(c?.name, 100)
      if (cid && chandle && cname) {
        categories.push({ id: cid, handle: chandle, name: cname })
      }
    }
  }

  const tags: Array<{ id: string; value: string }> = []
  if (Array.isArray(prod.tags)) {
    for (const item of prod.tags) {
      const t = asRecord(item)
      const tid = typeof t?.id === 'string' ? t.id.trim() : ''
      const tval = asCleanText(t?.value, 60)
      if (tid && tval) {
        tags.push({ id: tid, value: tval })
      }
    }
  }

  // Deduplicated, strictly allowlisted gallery (images + inline video)
  const media: ProductMediaItem[] = []
  const seenUrls = new Set<string>()
  let firstSafeImage: string | null = null

  const addImage = (candidate: unknown) => {
    const safe = toSafeImageUrl(candidate)
    if (!safe || seenUrls.has(safe)) return
    seenUrls.add(safe)
    if (!firstSafeImage) firstSafeImage = safe
    media.push({
      id: `img-${media.length + 1}`,
      type: 'image',
      url: safe,
      posterUrl: null,
      alt: title,
    })
  }

  const addVideo = (candidate: unknown, explicitPoster?: unknown) => {
    const safe = toSafeVideoUrl(candidate)
    if (!safe || seenUrls.has(safe)) return
    seenUrls.add(safe)
    const safeExplicitPoster = toSafeImageUrl(explicitPoster)
    media.push({
      id: `vid-${media.length + 1}`,
      type: 'video',
      url: safe,
      posterUrl: safeExplicitPoster ?? firstSafeImage,
      alt: `${title} showcase video`,
    })
  }

  addImage(prod.thumbnail)
  if (Array.isArray(prod.images)) {
    for (const item of prod.images) {
      const rec = asRecord(item)
      addImage(rec?.url ?? item)
    }
  }
  addImage(legacy?.image)
  if (Array.isArray(legacy?.gallery_images)) {
    for (const item of legacy.gallery_images) {
      if (typeof item === 'string') {
        addImage(item)
        addVideo(item)
      } else {
        const rec = asRecord(item)
        if (!rec) continue
        if (rec.type === 'video') {
          addVideo(rec.url, rec.poster_url ?? rec.posterUrl ?? rec.preview_url)
        } else {
          addImage(rec.url)
        }
      }
    }
  }
  addVideo(legacy?.video)

  // Patch posterUrl onto videos if an image was added after the video
  if (firstSafeImage) {
    for (const m of media) {
      if (m.type === 'video' && !m.posterUrl) {
        m.posterUrl = firstSafeImage
      }
    }
  }

  // Build map of legacy variant images by sku / legacy_id
  const variantImageByKey = new Map<string, string>()
  if (Array.isArray(legacy?.variants)) {
    for (const item of legacy.variants) {
      const lv = asRecord(item)
      if (!lv) continue
      const safeImg = toSafeImageUrl(lv.image)
      if (!safeImg) continue
      if (typeof lv.sku === 'string' && lv.sku.trim()) {
        variantImageByKey.set(`sku:${lv.sku.trim().toLowerCase()}`, safeImg)
      }
      if (lv.legacy_id !== undefined && lv.legacy_id !== null) {
        variantImageByKey.set(`lid:${String(lv.legacy_id)}`, safeImg)
      }
    }
  }

  const rawOptions = Array.isArray(prod.options) ? prod.options : []
  const optionTitleById = new Map<string, string>()
  const optionOrder: Array<{ id: string; title: string; rawValues: string[] }> = []

  for (const item of rawOptions) {
    const o = asRecord(item)
    const oid = typeof o?.id === 'string' ? o.id.trim() : ''
    const otitle = asCleanText(o?.title, 80)
    if (!oid || !otitle) continue
    optionTitleById.set(oid, otitle)
    const values = Array.isArray(o?.values)
      ? o.values
          .map((v) => {
            const vr = asRecord(v)
            return typeof vr?.value === 'string' ? vr.value.trim() : ''
          })
          .filter(Boolean)
      : []
    optionOrder.push({ id: oid, title: otitle, rawValues: values })
  }

  const optionLabels = asRecord(legacy?.option_labels)
  const categoryHandles = new Set(categories.map((c) => c.handle))
  const readyFlag =
    metadata?.is_ready_to_ship !== undefined && metadata?.is_ready_to_ship !== null
      ? metadata.is_ready_to_ship
      : legacy?.is_ready_to_ship
  const isReadyToShip =
    readyFlag === true ||
    (readyFlag !== false && categoryHandles.has('ready-to-ship'))
  const isSemiCustom = Boolean(legacy?.is_semi) || categoryHandles.has('semi-custom')
  const isHighCustomCategory = isQuoteOnlyProductRecord(
    metadata,
    legacy,
    categoryHandles
  )

  const seckillRec = asRecord(legacy?.seckill)
  const nowSec = Math.floor(Date.now() / 1000)
  const seckillEndTs = parseNonNegInt(seckillRec?.end_ts)
  const seckillTotal = parseNonNegInt(seckillRec?.total)
  const isFlashSale = Boolean(
    seckillRec &&
      (seckillRec.enabled === true || seckillRec.active === 1) &&
      (seckillEndTs === null || seckillEndTs === 0 || seckillEndTs > nowSec) &&
      (seckillTotal === null || seckillTotal > 0)
  )

  // Project eligible non-deposit, priced variants
  const eligibleVariants: ProductVariantView[] = []
  let currencyCode = 'USD'

  for (const item of rawVariants) {
    const v = asRecord(item)
    if (!v) continue
    const vid = typeof v.id === 'string' ? v.id.trim() : ''
    if (!vid) continue

    const vMeta = asRecord(v.metadata)
    if (vMeta?.requires_quote === true) continue
    if (isDepositVariant(v, optionTitleById)) continue

    const calc = asRecord(v.calculated_price)
    const price = parsePositiveAmount(calc?.calculated_amount)
    if (!price) continue

    const rawCurr =
      typeof calc?.currency_code === 'string' && /^[a-z]{3}$/i.test(calc.currency_code)
        ? calc.currency_code.trim().toUpperCase()
        : 'USD'
    currencyCode = rawCurr

    const rawOriginal = parsePositiveAmount(calc?.original_amount)
    let compareAtPrice: string | null = null
    if (rawOriginal && Number(rawOriginal) > Number(price) + 0.005) {
      compareAtPrice = rawOriginal
    }

    const manageInventory = Boolean(v.manage_inventory)
    const allowBackorder = Boolean(v.allow_backorder)
    const invQty =
      typeof v.inventory_quantity === 'number' && Number.isFinite(v.inventory_quantity)
        ? Math.floor(v.inventory_quantity)
        : null
    const sourceStockStatus =
      typeof vMeta?.source_stock_status === 'string'
        ? vMeta.source_stock_status.trim().toLowerCase()
        : null

    let inStock = true
    if (sourceStockStatus === 'outofstock' && !allowBackorder) {
      inStock = false
    } else if (manageInventory) {
      inStock = allowBackorder || (invQty !== null ? invQty > 0 : true)
    }

    const optMap: Record<string, string> = {}
    if (Array.isArray(v.options)) {
      for (const voItem of v.options) {
        const vo = asRecord(voItem)
        const optId = typeof vo?.option_id === 'string' ? vo.option_id.trim() : ''
        const val = typeof vo?.value === 'string' ? vo.value.trim() : ''
        if (optId && val) {
          optMap[optId] = val
        }
      }
    }

    const sku = typeof v.sku === 'string' && v.sku.trim() ? v.sku.trim() : null
    const vLegacyId =
      vMeta?.legacy_id !== undefined && vMeta?.legacy_id !== null
        ? String(vMeta.legacy_id)
        : null

    const variantImage =
      (vLegacyId ? variantImageByKey.get(`lid:${vLegacyId}`) : undefined) ??
      (sku ? variantImageByKey.get(`sku:${sku.toLowerCase()}`) : undefined) ??
      null

    eligibleVariants.push({
      id: vid,
      title: asCleanText(v.title, 160) ?? 'Standard',
      sku,
      price,
      compareAtPrice,
      currencyCode: rawCurr,
      inStock,
      inventoryQuantity: invQty,
      image: variantImage,
      options: optMap,
    })
  }

  if (hasConflictingCustomQuotePricing(prod.requires_quote === true, prod.custom_pricing)) {
    // Fail-closed: refuse contract-violating response where requires_quote: false
    // conflicts with custom_pricing.pricing_mode === 'custom_quote' (never expose
    // standard Add to Bag or Offer.price for a custom piece).
    if (prod.requires_quote === false) {
      return null
    }
  }

  const isCustomQuote =
    prod.requires_quote === true ||
    isHighCustomCategory ||
    eligibleVariants.length === 0 ||
    hasConflictingCustomQuotePricing(false, prod.custom_pricing)
  const customPricing = isCustomQuote
    ? parseStoreCustomProductPricing(prod.custom_pricing)
    : null

  // Sort standard variants by lowest price first so initial selection shows the honest lowest price
  if (!isCustomQuote) {
    eligibleVariants.sort((a, b) => Number(a.price) - Number(b.price))
  }

  const finalVariants = isCustomQuote ? [] : eligibleVariants

  // Build visible option groups strictly from eligible variants; hide redundant single-value Payment Type / Default rows
  const optionGroups: ProductOptionGroup[] = []
  const defaultSelection: Record<string, string> = {}
  const preferredVariant =
    finalVariants.find((v) => v.inStock) ?? finalVariants[0] ?? null

  if (!isCustomQuote && preferredVariant) {
    for (const opt of optionOrder) {
      const availableSet = new Set<string>()
      for (const v of finalVariants) {
        const val = v.options[opt.id]
        if (val) availableSet.add(val)
      }
      if (availableSet.size === 0) continue

      const orderedValues = [
        ...opt.rawValues.filter((v) => availableSet.has(v)),
        ...[...availableSet].filter((v) => !opt.rawValues.includes(v)),
      ]
      if (orderedValues.every((v) => /^\d+(?:\.\d+)?$/.test(v))) {
        orderedValues.sort((a, b) => Number(a) - Number(b))
      }

      // Always record default selection so variant matching remains exact
      defaultSelection[opt.id] = preferredVariant.options[opt.id] ?? orderedValues[0]

      // Hide redundant Payment Type or single-value Option rows after deposit filtering
      const isSinglePaymentType =
        PAYMENT_TYPE_TITLE_PATTERN.test(opt.title) && orderedValues.length <= 1
      const isTrivialDefault =
        orderedValues.length <= 1 &&
        (opt.title.toLowerCase() === 'option' ||
          orderedValues[0].toLowerCase() === 'default' ||
          orderedValues[0].toLowerCase() === 'default option')

      if (isSinglePaymentType || isTrivialDefault) {
        continue
      }

      optionGroups.push({
        id: opt.id,
        title: opt.title,
        values: orderedValues.map((val) => ({
          value: val,
          label: humanizeOptionValue(val, optionLabels),
        })),
      })
    }
  }

  const prices = finalVariants.map((v) => Number(v.price)).filter(Number.isFinite)
  const minPrice = prices.length > 0 ? Math.min(...prices).toFixed(2) : null
  const maxPrice = prices.length > 0 ? Math.max(...prices).toFixed(2) : null

  const descriptionBlocks = sanitizeLegacyHtmlToBlocks(
    prod.description ?? legacy?.description
  )
  const rawShortBlocks = sanitizeLegacyHtmlToBlocks(legacy?.short_description)
  const shortDescriptionBlocks: StructuredContentBlock[] = isCustomQuote
    ? rawShortBlocks
    : rawShortBlocks
        .map((block) => {
          if (block.type !== 'paragraph' || !block.text) return block
          // Strip legacy WooCommerce "Plan 1 — Deposit Plan" copy on full-payment PDPs
          const cleaned = block.text
            .replace(/Plan\s*1\s*[—–-]\s*Deposit\s*Plan[\s\S]*?(?=Plan\s*2\b|$)/gi, '')
            .replace(/Plan\s*2\s*[—–-]\s*Pay\s*in\s*Full\s*/gi, '')
            .trim()
          if (!cleaned || /\bfirst[\s-]+deposit\b/i.test(cleaned)) {
            return null
          }
          return { ...block, text: cleaned }
        })
        .filter((b): b is StructuredContentBlock => b !== null)
  const specificationBlocks = sanitizeLegacyHtmlToBlocks(legacy?.specifications)

  const favoritesCount = normalizeFavoritesCount(
    prod.favorites_count ?? legacy?.favorites_count
  )

  return {
    id,
    legacyId,
    handle,
    title,
    subtitle,
    salesChannelId:
      typeof prod.sales_channel_id === 'string' && prod.sales_channel_id.trim()
        ? prod.sales_channel_id.trim()
        : null,
    regionId:
      typeof prod.region_id === 'string' && prod.region_id.trim()
        ? prod.region_id.trim()
        : null,
    descriptionBlocks,
    shortDescriptionBlocks,
    specificationBlocks,
    media,
    categories,
    tags,
    isCustomQuote,
    customPricing,
    isReadyToShip,
    isSemiCustom,
    isFlashSale,
    saleLabel: isFlashSale ? 'Flash Offer' : null,
    favoritesCount,
    currencyCode,
    minPrice,
    maxPrice,
    optionGroups,
    defaultSelection,
    variants: finalVariants,
  }
}

/**
 * Projects Wave 1's canonical `GET /store/catalog/products/:handle` response
 * (`{ product, region }`) directly into `ProductDetailView` with ZERO duplicated
 * client-side deposit/quote heuristics.
 */
export function projectCanonicalProductDetail(
  rawDetail: unknown,
  rawRegion?: unknown
): ProductDetailView | null {
  const prod = asRecord(rawDetail)
  const regionRec = asRecord(rawRegion)
  if (!prod || !regionRec) return null

  const id = typeof prod.id === 'string' ? prod.id.trim() : ''
  const handle = typeof prod.handle === 'string' ? prod.handle.trim() : ''
  const title = asCleanText(prod.title, 200)
  if (!id || !handle || !title) return null

  if (!Object.prototype.hasOwnProperty.call(prod, 'from_price')) return null
  const fromPrice = parseCanonicalPrice(prod.from_price)
  if (prod.from_price !== null && fromPrice === null) return null
  if (typeof prod.requires_quote !== 'boolean') return null
  // Contract parity (`packages/contracts/src/storefront.ts:280`): fail closed when
  // `requires_quote: false` conflicts with `custom_pricing.pricing_mode === 'custom_quote'`.
  if (hasConflictingCustomQuotePricing(prod.requires_quote, prod.custom_pricing)) {
    return null
  }

  const salesChannelId =
    typeof prod.sales_channel_id === 'string' ? prod.sales_channel_id.trim() : ''
  const regionId =
    typeof prod.region_id === 'string' ? prod.region_id.trim() : ''
  const regionObjId =
    typeof regionRec.id === 'string' ? regionRec.id.trim() : ''
  if (!salesChannelId || !regionId || !regionObjId) return null

  const rawProdCurrency =
    typeof prod.currency_code === 'string' ? prod.currency_code.trim() : ''
  const rawRegionCurrency =
    typeof regionRec.currency_code === 'string'
      ? regionRec.currency_code.trim()
      : ''
  if (
    !/^[a-z]{3}$/i.test(rawProdCurrency) ||
    !/^[a-z]{3}$/i.test(rawRegionCurrency)
  ) {
    return null
  }
  const currencyCode = rawProdCurrency.toUpperCase()

  if (!Array.isArray(prod.variants)) return null

  const subtitle = asCleanText(prod.subtitle, 200)

  const categories: Array<{ id: string; handle: string; name: string }> = []
  if (Array.isArray(prod.categories)) {
    for (const item of prod.categories) {
      const c = asRecord(item)
      const cid = typeof c?.id === 'string' ? c.id.trim() : ''
      const chandle = typeof c?.handle === 'string' ? c.handle.trim().toLowerCase() : ''
      const cname = asCleanText(c?.name, 100)
      if (cid && chandle && cname) {
        categories.push({ id: cid, handle: chandle, name: cname })
      }
    }
  }

  const tags: Array<{ id: string; value: string }> = []
  if (Array.isArray(prod.tags)) {
    for (const item of prod.tags) {
      const t = asRecord(item)
      const tid = typeof t?.id === 'string' ? t.id.trim() : ''
      const tval = asCleanText(t?.value, 60)
      if (tid && tval) {
        tags.push({ id: tid, value: tval })
      }
    }
  }

  const media: ProductMediaItem[] = []
  const seenUrls = new Set<string>()
  let firstSafeImage: string | null = null

  const pushImage = (candidate: unknown) => {
    const safe = toSafeImageUrl(candidate)
    if (!safe || seenUrls.has(safe)) return
    seenUrls.add(safe)
    if (!firstSafeImage) firstSafeImage = safe
    media.push({
      id: `img-${media.length + 1}`,
      type: 'image',
      url: safe,
      posterUrl: null,
      alt: title,
    })
  }
  const pushVideo = (candidate: unknown, explicitPoster?: unknown) => {
    const safe = toSafeVideoUrl(candidate)
    if (!safe || seenUrls.has(safe)) return
    seenUrls.add(safe)
    const safeExplicitPoster = toSafeImageUrl(explicitPoster)
    media.push({
      id: `vid-${media.length + 1}`,
      type: 'video',
      url: safe,
      posterUrl: safeExplicitPoster ?? firstSafeImage,
      alt: `${title} showcase video`,
    })
  }

  if (Array.isArray(prod.media)) {
    for (const item of prod.media) {
      const m = asRecord(item)
      if (!m) continue
      if (m.type === 'video') {
        pushVideo(m.url, m.poster_url ?? m.posterUrl ?? m.preview_url)
      } else if (m.type === 'image') {
        pushImage(m.url)
      }
    }
  }
  pushImage(prod.thumbnail)
  pushImage(prod.hover_image)

  if (firstSafeImage) {
    for (const m of media) {
      if (m.type === 'video' && !m.posterUrl) {
        m.posterUrl = firstSafeImage
      }
    }
  }

  const isCustomQuote = prod.requires_quote
  const customPricing = isCustomQuote
    ? parseStoreCustomProductPricing(prod.custom_pricing)
    : null
  const isReadyToShip = Boolean(prod.is_ready_to_ship)
  const categoryHandleSet = new Set([
    ...categories.map((c) => c.handle),
    ...(Array.isArray(prod.category_handles)
      ? prod.category_handles
          .filter((h): h is string => typeof h === 'string')
          .map((h) => h.trim().toLowerCase())
      : []),
  ])
  const isSemiCustom = categoryHandleSet.has('semi-custom')

  const saleRec = asRecord(prod.sale)
  const isFlashSale = Boolean(saleRec?.active)
  const saleLabel =
    typeof saleRec?.label === 'string' && saleRec.label.trim()
      ? saleRec.label.trim()
      : isFlashSale
        ? saleRec?.is_live === true
          ? 'Live Offer'
          : 'Flash Offer'
        : null

  const canonicalVariants: ProductVariantView[] = []
  for (const item of prod.variants) {
    const v = asRecord(item)
    if (!v) return null
    const vid = typeof v.id === 'string' ? v.id.trim() : ''
    const vtitle = asCleanText(v.title, 160)
    const price = parseCanonicalPrice(v.price)
    if (!vid || !vtitle || !price || typeof v.in_stock !== 'boolean') {
      return null
    }
    if (isCustomQuote) continue
    const compareRaw = parsePositiveAmount(v.compare_at_price)
    const compareAtPrice =
      compareRaw && Number(compareRaw) > Number(price) + 0.005 ? compareRaw : null
    const optMap: Record<string, string> = {}
    if (Array.isArray(v.options)) {
      for (const voItem of v.options) {
        const vo = asRecord(voItem)
        const optId = typeof vo?.option_id === 'string' ? vo.option_id.trim() : ''
        const val = typeof vo?.value === 'string' ? vo.value.trim() : ''
        if (optId && val) {
          optMap[optId] = val
        }
      }
    }
    canonicalVariants.push({
      id: vid,
      title: vtitle,
      sku: typeof v.sku === 'string' && v.sku.trim() ? v.sku.trim() : null,
      price,
      compareAtPrice,
      currencyCode,
      inStock: v.in_stock,
      inventoryQuantity: null,
      image: null,
      options: optMap,
    })
  }

  if (
    !isCustomQuote &&
    fromPrice !== null &&
    canonicalVariants.length === 0
  ) {
    return null
  }

  canonicalVariants.sort((a, b) => Number(a.price) - Number(b.price))
  const finalVariants = isCustomQuote ? [] : canonicalVariants

  const optionOrder: Array<{ id: string; title: string; rawValues: string[] }> = []
  if (Array.isArray(prod.options)) {
    for (const item of prod.options) {
      const o = asRecord(item)
      const oid = typeof o?.id === 'string' ? o.id.trim() : ''
      const otitle = asCleanText(o?.title, 80)
      if (!oid || !otitle) continue
      const values = Array.isArray(o?.values)
        ? o.values
            .map((val) => {
              if (typeof val === 'string') return val.trim()
              const vr = asRecord(val)
              return typeof vr?.value === 'string' ? vr.value.trim() : ''
            })
            .filter(Boolean)
        : []
      optionOrder.push({ id: oid, title: otitle, rawValues: values })
    }
  }

  const optionGroups: ProductOptionGroup[] = []
  const defaultSelection: Record<string, string> = {}
  const preferredVariant =
    finalVariants.find((v) => v.inStock) ?? finalVariants[0] ?? null

  if (!isCustomQuote && preferredVariant) {
    for (const opt of optionOrder) {
      const availableSet = new Set<string>()
      for (const v of finalVariants) {
        const val = v.options[opt.id]
        if (val) availableSet.add(val)
      }
      if (availableSet.size === 0) continue

      const orderedValues = [
        ...opt.rawValues.filter((v) => availableSet.has(v)),
        ...[...availableSet].filter((v) => !opt.rawValues.includes(v)),
      ]
      if (orderedValues.every((v) => /^\d+(?:\.\d+)?$/.test(v))) {
        orderedValues.sort((a, b) => Number(a) - Number(b))
      }

      defaultSelection[opt.id] = preferredVariant.options[opt.id] ?? orderedValues[0]

      const isSinglePaymentType =
        PAYMENT_TYPE_TITLE_PATTERN.test(opt.title) && orderedValues.length <= 1
      const isTrivialDefault =
        orderedValues.length <= 1 &&
        (opt.title.toLowerCase() === 'option' ||
          orderedValues[0].toLowerCase() === 'default' ||
          orderedValues[0].toLowerCase() === 'default option')

      if (isSinglePaymentType || isTrivialDefault) {
        continue
      }

      optionGroups.push({
        id: opt.id,
        title: opt.title,
        values: orderedValues.map((val) => ({
          value: val,
          label: humanizeOptionValue(val, null),
        })),
      })
    }
  }

  const prices = finalVariants.map((v) => Number(v.price)).filter(Number.isFinite)
  const fallbackFromPrice = !isCustomQuote ? fromPrice : null
  const minPrice =
    prices.length > 0 ? Math.min(...prices).toFixed(2) : fallbackFromPrice
  const maxPrice =
    prices.length > 0 ? Math.max(...prices).toFixed(2) : fallbackFromPrice

  const descriptionBlocks = sanitizeLegacyHtmlToBlocks(prod.description)
  const specificationBlocks = sanitizeLegacyHtmlToBlocks(prod.specifications)
  const favoritesCount = normalizeFavoritesCount(prod.favorites_count)

  return {
    id,
    legacyId: null,
    handle,
    title,
    subtitle,
    salesChannelId,
    regionId,
    descriptionBlocks,
    shortDescriptionBlocks: [],
    specificationBlocks,
    media,
    categories,
    tags,
    isCustomQuote,
    customPricing,
    isReadyToShip,
    isSemiCustom,
    isFlashSale,
    saleLabel,
    favoritesCount,
    currencyCode,
    minPrice,
    maxPrice,
    optionGroups,
    defaultSelection,
    variants: finalVariants,
  }
}

export function normalizeProductHandleKey(rawHandle: string): string {
  return typeof rawHandle === 'string' ? rawHandle.trim() : ''
}

export function normalizeCartSalesChannelKey(
  rawChannelId: string | null | undefined
): string | null {
  if (typeof rawChannelId !== 'string') return null
  const trimmed = rawChannelId.trim()
  return trimmed && SAFE_SALES_CHANNEL_ID.test(trimmed) ? trimmed : null
}

/**
 * Loads canonical product detail from Wave 1 `GET /store/catalog/products/:handle`
 * (optionally forwarding `?cart_sales_channel_id=` when the shopper has an active cart).
 * - `{ redirect_to }` -> permanent 308 redirect
 * - `404 PRODUCT_NOT_FOUND` -> `{ kind: 'not_found' }`
 * - Upstream 5xx / timeout / network / missing context -> `{ kind: 'error' }`
 *   (NEVER silently downgrading a failed catalog read into "Custom Quote"!)
 */
export async function fetchProductDetailByHandle(
  rawHandle: string,
  options: StorefrontFetchOptions & {
    cartSalesChannelId?: string | null
    maxResponseBytes?: number
  } = {}
): Promise<ProductDetailResolution> {
  const handle = normalizeProductHandleKey(rawHandle)
  if (!SAFE_PRODUCT_HANDLE.test(handle)) {
    return { kind: 'not_found' }
  }

  const qs = new URLSearchParams()
  const cartChannel = normalizeCartSalesChannelKey(options.cartSalesChannelId)
  if (cartChannel) {
    qs.set('cart_sales_channel_id', cartChannel)
  }
  const querySuffix = qs.toString() ? `?${qs.toString()}` : ''

  const res = await fetchStoreJsonDetailed(
    `/store/catalog/products/${encodeURIComponent(handle)}${querySuffix}`,
    {
      ...options,
      noStore: Boolean(cartChannel),
      revalidate: cartChannel ? undefined : 60,
    }
  )

  if (!res.ok) {
    if (res.status === 404 && res.code !== 'CATALOG_CONTEXT_NOT_FOUND') {
      return { kind: 'not_found' }
    }
    const errorCategory: ProductDetailErrorCategory =
      res.timedOut || res.status === 504
        ? 'timeout'
        : res.tooLarge || res.status === 502
          ? 'invalid_response'
          : 'unavailable'
    return {
      kind: 'error',
      status: res.status,
      errorCategory,
      message:
        res.message ||
        'We could not load this product right now. Please refresh and try again.',
    }
  }

  const body = asRecord(res.data)
  if (!body) {
    return {
      kind: 'error',
      status: 502,
      errorCategory: 'invalid_response',
      message: 'Catalog service returned an invalid product payload.',
    }
  }

  if (typeof body.redirect_to === 'string') {
    const rawDest = body.redirect_to.trim()
    const match = /^\/product\/([A-Za-z0-9._%-]{1,200})\/?$/.exec(rawDest)
    if (match?.[1]) {
      let decodedHandle = match[1]
      try {
        decodedHandle = decodeURIComponent(match[1])
      } catch {
        // use raw segment
      }
      if (SAFE_PRODUCT_HANDLE.test(decodedHandle)) {
        return {
          kind: 'redirect',
          destination: `/product/${encodeURIComponent(decodedHandle)}`,
        }
      }
    }
    return {
      kind: 'error',
      status: 502,
      errorCategory: 'invalid_response',
      message: 'Catalog service returned an invalid redirect destination.',
    }
  }

  const projected = projectCanonicalProductDetail(body.product, body.region)
  if (!projected) {
    return {
      kind: 'error',
      status: 502,
      errorCategory: 'invalid_response',
      message: 'Catalog service returned an incomplete product payload.',
    }
  }

  return { kind: 'match', product: projected }
}

export function createEmptyGlobalPolicies(): GlobalPoliciesView {
  return {
    processStandard: [],
    processCustom: [],
    shipping: [],
    refundReturns: [],
    faqs: [],
    readyToShipFaqs: [],
  }
}

export type GlobalPoliciesFetchResult =
  | { ok: true; policies: GlobalPoliciesView }
  | { ok: false; policies: GlobalPoliciesView; status: number; message?: string }

// Woo uses nested shipping lists, Lark divs and standalone em/strong
// refund headings. Keep their text in source order, never HTML attributes.
function policyBlocks(raw: unknown): StructuredContentBlock[] {
  if (typeof raw !== 'string') return []
  const blocks: StructuredContentBlock[] = []
  let list: string[] | undefined
  let depth = 0
  let heading = false
  const tokens = raw
    .replace(/<(script|style|iframe)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .split(/(<\/?(?:h[1-6]|div|section|p|li|ol|ul|br)\b[^>]*>)/gi)
  for (const token of tokens) {
    const boundary = /^<(\/?)(\w+)/.exec(token)
    if (boundary && /^<[^>]+>$/.test(token)) {
      const tag = boundary[2].toLowerCase()
      if (tag === 'ol' || tag === 'ul') {
        depth = Math.max(0, depth + (boundary[1] ? -1 : 1))
        list = undefined
      }
      if (/^h[1-6]$/.test(tag)) heading = !boundary[1]
      continue
    }
    const text = stripTagsToPlainText(token).replace(/\s+/g, ' ')
    if (!text) continue
    if (depth) {
      if (!list) {
        list = []
        blocks.push({ type: 'list', items: list })
      }
      list.push(text)
    } else {
      const isHeading = heading || /^\s*<(em|strong)\b/i.test(token)
      blocks.push({ type: isHeading ? 'heading' : 'paragraph', text })
    }
  }
  return blocks
}

export function parseGlobalPoliciesPayload(raw: unknown): GlobalPoliciesView {
  const rec = asRecord(raw) ?? {}

  const parseFaqList = (list: unknown): PolicyFaqItem[] => {
    if (!Array.isArray(list)) return []
    const out: PolicyFaqItem[] = []
    for (const item of list) {
      const f = asRecord(item)
      const q = asCleanText(f?.question, 240)
      const a = sanitizeLegacyHtmlToBlocks(f?.answer, 12)
      if (q && a.length > 0) {
        out.push({ question: q, answerBlocks: a })
      }
    }
    return out
  }

  const faqsRec = asRecord(rec.faqs)
  const readyRec = asRecord(rec.ready_to_ship)

  return {
    processStandard: policyBlocks(rec.process_details),
    processFlashSale: policyBlocks(rec.process_details_for_flash_sale),
    processSemiDeposit: policyBlocks(rec.process_details_for_semi_deposit),
    faqDescription: sanitizeLegacyHtmlToBlocks(faqsRec?.description),
    processCustom: sanitizeLegacyHtmlToBlocks(rec.process_details_for_full_custom),
    shipping: policyBlocks(rec.shipping_policy),
    refundReturns: policyBlocks(rec.refund_returns),
    faqs: parseFaqList(faqsRec?.items ?? rec.faqs),
    readyToShipFaqs: parseFaqList(readyRec?.faqs),
  }
}

/**
 * Fetches global storefront policies (`revalidate: 300`) with explicit ok/error status
 * so deferred PDP Suspense boundaries can gracefully degrade on upstream failure.
 */
export async function fetchGlobalPoliciesDetailed(
  options: StorefrontFetchOptions = {}
): Promise<GlobalPoliciesFetchResult> {
  const res = await fetchStoreJsonDetailed('/store/legacy?action=global_policies', {
    ...options,
    revalidate: 300,
  })
  if (!res.ok) {
    return {
      ok: false,
      policies: createEmptyGlobalPolicies(),
      status: res.status,
      message: res.message,
    }
  }
  return {
    ok: true,
    policies: parseGlobalPoliciesPayload(res.data),
  }
}

/**
 * Fetches and safely sanitizes global storefront policies for PDP accordions.
 */
export async function fetchGlobalPolicies(
  options: StorefrontFetchOptions = {}
): Promise<GlobalPoliciesView> {
  const result = await fetchGlobalPoliciesDetailed(options)
  return result.policies
}

function projectPublicMediaList(rawMedia: unknown): PublicMediaAttachment[] {
  if (!Array.isArray(rawMedia)) return []
  const media: PublicMediaAttachment[] = []
  for (const item of rawMedia) {
    const m = asRecord(item)
    if (!m) continue
    const rawPreview = toSafeImageUrl(m.preview_url)
    const safePreview =
      rawPreview && !hasEmbeddedContactInUrl(rawPreview) ? rawPreview : null
    const rawImg = toSafeImageUrl(m.url)
    const safeImg = rawImg && !hasEmbeddedContactInUrl(rawImg) ? rawImg : null
    const rawVid = toSafeVideoUrl(m.url)
    const safeVid = rawVid && !hasEmbeddedContactInUrl(rawVid) ? rawVid : null

    if (m.type === 'video' && safeVid) {
      media.push({ type: 'video', url: safeVid, previewUrl: safePreview })
    } else if (safeImg) {
      media.push({ type: 'image', url: safeImg, previewUrl: null })
    } else if (safeVid) {
      media.push({ type: 'video', url: safeVid, previewUrl: safePreview })
    }
  }
  return media
}

function asPublicDateText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 64) return null
  const redacted = redactPublicContactInfo(trimmed)
  if (redacted !== trimmed) return null
  return trimmed
}

export type StoreReviewsFetchResult =
  | { ok: true; page: PublicReviewsPage }
  | { ok: false; page: PublicReviewsPage; status: number; message?: string }

/**
 * Fetches paginated store reviews with explicit ok/error status for deferred
 * Suspense streaming and honest degraded rendering (strips all private email/IP fields
 * and redacts embedded emails/IPs from public text).
 */
export async function fetchStoreReviewsDetailed(
  params: {
    page?: number
    perPage?: number
    ratingFilter?: number | null
    sortBy?: 'date_desc' | 'rating_desc' | 'rating_asc'
  } = {},
  options: StorefrontFetchOptions & { revalidate?: number; noStore?: boolean } = {}
): Promise<StoreReviewsFetchResult> {
  const page = Math.max(1, Math.floor(params.page ?? 1))
  const perPage = Math.max(1, Math.min(50, Math.floor(params.perPage ?? 12)))
  const qs = new URLSearchParams({
    action: 'reviews',
    page: String(page),
    per_page: String(perPage),
    sort_by: params.sortBy ?? 'date_desc',
  })
  if (
    typeof params.ratingFilter === 'number' &&
    Number.isInteger(params.ratingFilter) &&
    params.ratingFilter >= 1 &&
    params.ratingFilter <= 5
  ) {
    qs.set('rating_filter', String(params.ratingFilter))
  }

  const res = await fetchStoreJsonDetailed(`/store/legacy?${qs.toString()}`, {
    ...options,
    ...(typeof options.revalidate === 'number'
      ? { revalidate: options.revalidate }
      : { noStore: options.noStore ?? true }),
  })
  if (!res.ok) {
    return {
      ok: false,
      page: { reviews: [], total: 0, currentPage: page, maxPages: 0 },
      status: res.status,
      message: res.message,
    }
  }

  const rec = asRecord(res.data)
  if (!rec || !Array.isArray(rec.reviews)) {
    return {
      ok: false,
      page: { reviews: [], total: 0, currentPage: page, maxPages: 0 },
      status: 502,
      message: 'Invalid store reviews payload.',
    }
  }

  const reviews: PublicStoreReview[] = []
  for (const item of rec.reviews) {
    const r = asRecord(item)
    if (!r) continue
    const rawContent = asCleanText(r.content, 5000)
    const content = rawContent ? redactPublicContactInfo(rawContent).trim() : null
    if (!content) continue

    const rating = parseStrictReviewRating(r.rating)
    const rawTitle = asCleanText(r.title, 160)
    const title = rawTitle ? sanitizePublicDisplayName(rawTitle, '') || null : null
    const rawId = r.id !== undefined && r.id !== null ? String(r.id).trim() : ''
    const safeId =
      rawId && redactPublicContactInfo(rawId) === rawId
        ? rawId
        : `rev-${reviews.length + 1}`

    const sourcePlatform = normalizeReviewSourcePlatform(r.source_platform)

    reviews.push({
      id: safeId,
      reviewerName: sanitizePublicDisplayName(
        asCleanText(r.reviewer_name, 100),
        'Verified Client'
      ),
      rating,
      title,
      content,
      reviewDate: asPublicDateText(r.review_date),
      ...(sourcePlatform ? { sourcePlatform } : {}),
      media: projectPublicMediaList(r.media),
      helpfulCount: parseNonNegInt(r.helpful_count) ?? 0,
    })
  }

  return {
    ok: true,
    page: {
      reviews,
      total: parseNonNegInt(rec.total) ?? reviews.length,
      currentPage: parseNonNegInt(rec.current_page) ?? page,
      maxPages: parseNonNegInt(rec.max_pages) ?? (reviews.length > 0 ? 1 : 0),
    },
  }
}

/**
 * Fetches paginated store reviews for `/customer-says` (preserving all historical rows,
 * stripping all private email/IP fields, and validating media URLs).
 */
export async function fetchStoreReviews(
  params: {
    page?: number
    perPage?: number
    ratingFilter?: number | null
    sortBy?: 'date_desc' | 'rating_desc' | 'rating_asc'
  } = {},
  options: StorefrontFetchOptions = {}
): Promise<PublicReviewsPage> {
  const result = await fetchStoreReviewsDetailed(params, {
    ...options,
    noStore: true,
  })
  return result.page
}

const LEGACY_WP_OFFICIAL_AUTHOR_NAMES: ReadonlySet<string> = new Set([
  'customer service',
  '365d4u',
  'custom365d',
])

/**
 * Strictly determines whether a discussion comment/reply is an official 365D4U
 * Concierge response. Never infers official status from fuzzy display-name keywords
 * (e.g. `"Studio Atelier"`, `"Team"`, `"Support"`).
 * Trusted ONLY when:
 * 1. Backend explicitly sets `is_official === true` / `author_role === 'official'`, OR
 * 2. Read-only historical WooCommerce import (`id` starts with `'wp-comment-'`) AND
 *    exact author name match (`'customer service'`, `'365d4u'`, `'custom365d'`).
 */
export function isTrustedOfficialDiscussionAuthor(params: {
  id: string
  reviewerName: string | null | undefined
  isOfficial?: unknown
  authorRole?: unknown
}): boolean {
  if (params.isOfficial === true) return true
  if (
    typeof params.authorRole === 'string' &&
    params.authorRole.trim().toLowerCase() === 'official'
  ) {
    return true
  }
  if (params.id.startsWith('wp-comment-') && typeof params.reviewerName === 'string') {
    return LEGACY_WP_OFFICIAL_AUTHOR_NAMES.has(
      params.reviewerName.trim().toLowerCase()
    )
  }
  return false
}

function projectDiscussionNode(
  raw: unknown,
  depth = 0
): ProductDiscussionComment | null {
  if (depth > 10) return null
  const r = asRecord(raw)
  if (!r) return null
  const rawContent = asCleanText(r.content, 5000)
  const content = rawContent ? redactPublicContactInfo(rawContent).trim() : null
  if (!content) return null
  const rawId = r.id !== undefined && r.id !== null ? String(r.id).trim() : ''
  if (!rawId || redactPublicContactInfo(rawId) !== rawId) return null

  const rawProductId =
    r.product_id !== undefined && r.product_id !== null
      ? String(r.product_id).trim()
      : ''
  const productId =
    rawProductId && redactPublicContactInfo(rawProductId) === rawProductId
      ? rawProductId
      : ''

  const rawParentId =
    typeof r.parent_id === 'string' && r.parent_id.trim()
      ? r.parent_id.trim()
      : null
  const parentId =
    rawParentId && redactPublicContactInfo(rawParentId) === rawParentId
      ? rawParentId
      : null

  const childrenRaw = Array.isArray(r.children) ? r.children : []
  const children = childrenRaw
    .map((child) => projectDiscussionNode(child, depth + 1))
    .filter((c): c is ProductDiscussionComment => c !== null)

  const rawReviewerName = asCleanText(r.reviewer_name, 100)
  const isOfficial = isTrustedOfficialDiscussionAuthor({
    id: rawId,
    reviewerName: rawReviewerName,
    isOfficial: r.is_official === true || r.isOfficial === true,
    authorRole: r.author_role ?? r.authorRole,
  })

  return {
    id: rawId,
    productId,
    parentId,
    reviewerName: sanitizePublicDisplayName(rawReviewerName, 'Client'),
    isOfficial,
    content,
    reviewDate: asPublicDateText(r.review_date),
    media: projectPublicMediaList(r.media),
    children,
  }
}

export type ProductDiscussionFetchResult =
  | { ok: true; page: ProductDiscussionPage }
  | { ok: false; page: ProductDiscussionPage; status: number; message?: string }

/**
 * Fetches PDP Questions & Discussion threads (`action=product_reviews`, strictly `no-store`)
 * with explicit ok/error status for deferred Suspense streaming and graceful fallback.
 */
export async function fetchProductDiscussionDetailed(
  params: {
    productIds: string[]
    page?: number
    perPage?: number
  },
  options: StorefrontFetchOptions = {}
): Promise<ProductDiscussionFetchResult> {
  const cleanIds = params.productIds
    .map((id) => id.trim())
    .filter((id) => SAFE_PRODUCT_ID.test(id))
    .slice(0, 20)

  const page = Math.max(1, Math.floor(params.page ?? 1))
  const perPage = Math.max(1, Math.min(50, Math.floor(params.perPage ?? 10)))

  if (cleanIds.length === 0) {
    return {
      ok: true,
      page: { threads: [], total: 0, currentPage: page, maxPages: 0 },
    }
  }

  const qs = new URLSearchParams({
    action: 'product_reviews',
    product_id: cleanIds.join(','),
    page: String(page),
    per_page: String(perPage),
  })

  const res = await fetchStoreJsonDetailed(`/store/legacy?${qs.toString()}`, {
    ...options,
    noStore: true,
  })
  if (!res.ok) {
    return {
      ok: false,
      page: { threads: [], total: 0, currentPage: page, maxPages: 0 },
      status: res.status,
      message: res.message,
    }
  }

  const rec = asRecord(res.data)
  if (!rec || !Array.isArray(rec.reviews)) {
    return {
      ok: false,
      page: { threads: [], total: 0, currentPage: page, maxPages: 0 },
      status: 502,
      message: 'Invalid discussion payload.',
    }
  }

  const threads = rec.reviews
    .map((item) => projectDiscussionNode(item, 0))
    .filter((c): c is ProductDiscussionComment => c !== null)

  return {
    ok: true,
    page: {
      threads,
      total: parseNonNegInt(rec.total) ?? threads.length,
      currentPage: parseNonNegInt(rec.current_page) ?? page,
      maxPages: parseNonNegInt(rec.max_pages) ?? (threads.length > 0 ? 1 : 0),
    },
  }
}

/**
 * Fetches PDP Questions & Discussion threads (`action=product_reviews`) up to depth 10,
 * respecting `max_pages` pagination and stripping all private email/IP fields.
 */
export async function fetchProductDiscussion(
  params: {
    productIds: string[]
    page?: number
    perPage?: number
  },
  options: StorefrontFetchOptions = {}
): Promise<ProductDiscussionPage> {
  const result = await fetchProductDiscussionDetailed(params, options)
  return result.page
}

/**
 * Projects a native `/store/products?id[]=` response item into a CatalogProductCard,
 * applying the exact same strict High-Custom Quote and Deposit-SKU exclusion rules.
 */
export function projectHydratedWishlistProduct(
  raw: unknown
): CatalogProductCard | null {
  const rec = asRecord(raw)
  if (!rec) return null

  const id = typeof rec.id === 'string' ? rec.id.trim() : ''
  const handle = typeof rec.handle === 'string' ? rec.handle.trim() : ''
  const title = asCleanText(rec.title, 180)
  if (!id || !handle || !title) return null

  const metadata = asRecord(rec.metadata)
  const legacy = asRecord(metadata?.legacy)
  const categories = Array.isArray(rec.categories)
    ? rec.categories
        .map((c) => {
          const cr = asRecord(c)
          return typeof cr?.handle === 'string' ? cr.handle.trim().toLowerCase() : ''
        })
        .filter(Boolean)
    : []

  const categorySet = new Set(categories)
  const readyFlag =
    metadata?.is_ready_to_ship !== undefined && metadata?.is_ready_to_ship !== null
      ? metadata.is_ready_to_ship
      : legacy?.is_ready_to_ship
  const isReadyToShip =
    readyFlag === true || (readyFlag !== false && categorySet.has('ready-to-ship'))
  const isHighCustom = isQuoteOnlyProductRecord(metadata, legacy, categorySet)

  const variants = Array.isArray(rec.variants) ? rec.variants : []
  const emptyMap = new Map<string, string>()

  let minPrice: number | null = null
  let maxPrice: number | null = null
  let compareAtForMin: string | null = null
  let currencyCode = 'usd'

  if (!isHighCustom) {
    for (const vItem of variants) {
      const v = asRecord(vItem)
      if (!v) continue
      const vMeta = asRecord(v.metadata)
      if (vMeta?.requires_quote === true) continue
      if (isDepositVariant(v, emptyMap)) continue
      const calc = asRecord(v.calculated_price)
      const priceStr = parsePositiveAmount(calc?.calculated_amount)
      if (!priceStr) continue
      const num = Number(priceStr)
      if (typeof calc?.currency_code === 'string' && calc.currency_code.trim()) {
        currencyCode = calc.currency_code.trim().toLowerCase()
      }
      if (minPrice === null || num < minPrice) {
        minPrice = num
        const origStr = parsePositiveAmount(calc?.original_amount)
        compareAtForMin =
          origStr && Number(origStr) > num + 0.005 ? origStr : null
      }
      if (maxPrice === null || num > maxPrice) {
        maxPrice = num
      }
    }
  }

  const requiresQuote =
    typeof rec.requires_quote === 'boolean' ? rec.requires_quote : isHighCustom
  if (hasConflictingCustomQuotePricing(requiresQuote, rec.custom_pricing)) {
    return null
  }

  const pickPairedDimensions = (
    ...pairs: Array<[unknown, unknown]>
  ): { width: unknown; height: unknown } => {
    for (const [w, h] of pairs) {
      if (w !== undefined && w !== null && h !== undefined && h !== null) {
        return { width: w, height: h }
      }
    }
    return { width: null, height: null }
  }

  const coverDims = pickPairedDimensions(
    [rec.cover_video_width, rec.cover_video_height],
    [metadata?.catalog_cover_video_width, metadata?.catalog_cover_video_height],
    [metadata?.cover_video_width, metadata?.cover_video_height]
  )
  const imageDims = pickPairedDimensions(
    [rec.image_width, rec.image_height],
    [metadata?.image_width, metadata?.image_height],
    [legacy?.image_width, legacy?.image_height]
  )
  const detailDims = pickPairedDimensions(
    [rec.video_width, rec.video_height],
    [rec.detail_video_width, rec.detail_video_height],
    [legacy?.video_width, legacy?.video_height],
    [metadata?.video_width, metadata?.video_height]
  )

  return projectProductCard({
    id,
    handle,
    title,
    subtitle: rec.subtitle ?? null,
    thumbnail: rec.thumbnail ?? legacy?.image ?? null,
    image_width: imageDims.width,
    image_height: imageDims.height,
    cover_video_url: rec.cover_video_url ?? metadata?.catalog_cover_video ?? null,
    cover_video_width: coverDims.width,
    cover_video_height: coverDims.height,
    video_url: rec.video_url ?? legacy?.video ?? metadata?.video ?? null,
    video_width: detailDims.width,
    video_height: detailDims.height,
    detail_video_width: detailDims.width,
    detail_video_height: detailDims.height,
    images: rec.images,
    gallery_images: legacy?.gallery_images,
    currency_code: currencyCode,
    from_price: requiresQuote || minPrice === null ? null : minPrice.toFixed(2),
    compare_at_price: requiresQuote || minPrice === null ? null : compareAtForMin,
    has_price_range:
      !requiresQuote &&
      minPrice !== null &&
      maxPrice !== null &&
      maxPrice > minPrice + 0.005,
    is_ready_to_ship: isReadyToShip,
    is_semi: Boolean(legacy?.is_semi) || categories.includes('semi-custom'),
    requires_quote: requiresQuote,
    custom_pricing: requiresQuote ? (rec.custom_pricing ?? null) : null,
    favorites_count: normalizeFavoritesCount(
      rec.favorites_count ?? legacy?.favorites_count
    ),
    in_stock: minPrice !== null,
  })
}

/**
 * Batch-hydrates Medusa product IDs (in original saved order, omitting invisible/deleted items)
 * using Wave 1's canonical `GET /store/catalog/products?ids=...` endpoint (chunked <=50 IDs).
 */
export async function hydrateWishlistProducts(
  ids: string[],
  options: StorefrontFetchOptions & { maxResponseBytes?: number } = {}
): Promise<CatalogProductCard[]> {
  const uniqueIds: string[] = []
  const seen = new Set<string>()
  for (const rawId of ids) {
    const clean = typeof rawId === 'string' ? rawId.trim() : ''
    if (!clean || !CANONICAL_PRODUCT_ID.test(clean) || seen.has(clean)) continue
    seen.add(clean)
    uniqueIds.push(clean)
  }
  if (uniqueIds.length === 0) return []

  const byId = new Map<string, CatalogProductCard>()

  for (let i = 0; i < uniqueIds.length; i += 50) {
    const chunk = uniqueIds.slice(i, i + 50)
    const raw = await fetchStoreJson(
      `/store/catalog/products?ids=${encodeURIComponent(chunk.join(','))}`,
      {
        ...options,
        noStore: true,
      }
    )
    const rec = asRecord(raw)
    const products = Array.isArray(rec?.products) ? rec.products : []
    for (const item of products) {
      const card = projectProductCard(item)
      if (card) {
        byId.set(card.id, card)
      }
    }
  }

  return uniqueIds
    .map((id) => byId.get(id))
    .filter((card): card is CatalogProductCard => card !== undefined)
}

/**
 * Reads a public 7-day shared wishlist snapshot (`GET /store/shared-wishlist/:token`)
 * and hydrates visible published products in original order.
 */
export async function fetchSharedWishlist(
  rawToken: string | null | undefined,
  options: StorefrontFetchOptions = {}
): Promise<SharedWishlistResult> {
  const token = typeof rawToken === 'string' ? rawToken.trim() : ''
  if (!token || !UUID_PATTERN.test(token)) {
    return { status: 'invalid', ids: [], products: [] }
  }

  const raw = await fetchStoreJson(
    `/store/shared-wishlist/${encodeURIComponent(token)}`,
    { ...options, noStore: true }
  )
  const rec = asRecord(raw)
  if (!rec || !Array.isArray(rec.ids)) {
    return { status: 'not_found', ids: [], products: [] }
  }

  const ids = rec.ids.filter((id): id is string => typeof id === 'string')
  const products = await hydrateWishlistProducts(ids, options)
  return { status: 'ok', ids, products }
}

/**
 * Collects published product handles and active category paths for `sitemap.ts`,
 * degrading gracefully if the backend is offline during static builds.
 */
export async function fetchSitemapCatalogEntries(
  options: StorefrontFetchOptions = {}
): Promise<{
  categoryPaths: string[]
  productHandles: Array<{ handle: string; lastModified?: string }>
}> {
  const shortTimeout = options.timeoutMs ?? 5000
  const [categoryIndex, firstBatchRaw] = await Promise.all([
    fetchCategoryIndex({ ...options, timeoutMs: shortTimeout }),
    fetchStoreJson('/store/catalog/products?limit=100&offset=0&sort=date', {
      ...options,
      timeoutMs: shortTimeout,
      revalidate: 3600,
    }),
  ])

  const categoryPaths: string[] = []
  const walkCategories = (nodes: CategoryNode[]) => {
    for (const node of nodes) {
      if (node.handle === 'store' || isLegacyRedirectedCategoryHandle(node.handle)) {
        continue
      }
      categoryPaths.push(node.href)
      if (node.children.length > 0) walkCategories(node.children)
    }
  }
  walkCategories(categoryIndex.roots)

  const productHandles: Array<{ handle: string; lastModified?: string }> = []
  const seenHandles = new Set<string>()
  const pushBatch = (raw: unknown) => {
    const rec = asRecord(raw)
    const list = Array.isArray(rec?.products) ? rec.products : []
    for (const item of list) {
      const p = asRecord(item)
      const h = typeof p?.handle === 'string' ? p.handle.trim() : ''
      if (!h || !SAFE_PRODUCT_HANDLE.test(h) || seenHandles.has(h)) continue
      seenHandles.add(h)
      productHandles.push({
        handle: h,
        lastModified:
          typeof p?.created_at === 'string' && Number.isFinite(Date.parse(p.created_at))
            ? p.created_at
            : undefined,
      })
    }
    return {
      count: parseNonNegInt(rec?.count) ?? list.length,
      batchSize: list.length,
    }
  }

  if (firstBatchRaw) {
    const { count, batchSize } = pushBatch(firstBatchRaw)
    const maxPages = Math.min(12, Math.ceil(count / 100))
    if (batchSize === 100 && maxPages > 1) {
      const offsets: number[] = []
      for (let page = 1; page < maxPages; page += 1) {
        offsets.push(page * 100)
      }
      const restBatches = await Promise.all(
        offsets.map((offset) =>
          fetchStoreJson(
            `/store/catalog/products?limit=100&offset=${offset}&sort=date`,
            { ...options, timeoutMs: shortTimeout, revalidate: 3600 }
          )
        )
      )
      for (const batch of restBatches) {
        if (batch) pushBatch(batch)
      }
    }
  }

  return { categoryPaths, productHandles }
}

export type CatalogFeedUpstreamResult = DetailedStoreFetchResult

/**
 * Fetches the canonical channel-scoped USD ready-to-ship catalog feed payload
 * from Medusa `/store/catalog-feed` using server publishable-key credentials
 * only (no browser cookies, no user channel overrides, and no upstream cache).
 */
export async function fetchStoreCatalogFeedDetailed(
  options: StorefrontFetchOptions & { maxResponseBytes?: number } = {}
): Promise<CatalogFeedUpstreamResult> {
  return fetchStoreJsonDetailed('/store/catalog-feed', {
    ...options,
    noStore: true,
    redirect: 'error',
    maxResponseBytes:
      options.maxResponseBytes ?? MAX_CATALOG_FEED_UPSTREAM_BYTES,
    timeoutMs: options.timeoutMs ?? DEFAULT_CATALOG_FEED_TIMEOUT_MS,
  })
}

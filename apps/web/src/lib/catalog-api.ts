import {
  decodeHtmlEntities,
  toSafeImageUrl,
  toSafeVideoUrl,
} from './media-url.ts'
import {
  projectProductCard,
  resolveStorefrontUpstreamConfig,
  type CatalogProductCard,
  type CuratedCollectionLink,
  type CuratedTagLink,
  type StorefrontFetchOptions,
} from './storefront-api.ts'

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

export interface ProductDetailView {
  id: string
  legacyId: string | null
  handle: string
  title: string
  subtitle: string | null
  descriptionBlocks: StructuredContentBlock[]
  shortDescriptionBlocks: StructuredContentBlock[]
  specificationBlocks: StructuredContentBlock[]
  media: ProductMediaItem[]
  categories: Array<{ id: string; handle: string; name: string }>
  tags: Array<{ id: string; value: string }>
  isCustomQuote: boolean
  isReadyToShip: boolean
  isSemiCustom: boolean
  isFlashSale: boolean
  saleLabel: string | null
  currencyCode: string
  minPrice: string | null
  maxPrice: string | null
  optionGroups: ProductOptionGroup[]
  defaultSelection: Record<string, string>
  variants: ProductVariantView[]
}

export type ProductDetailResolution =
  | { kind: 'match'; product: ProductDetailView }
  | { kind: 'redirect'; destination: string }
  | { kind: 'not_found' }

export interface PolicyFaqItem {
  question: string
  answerBlocks: StructuredContentBlock[]
}

export interface GlobalPoliciesView {
  processStandard: StructuredContentBlock[]
  processCustom: StructuredContentBlock[]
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

async function fetchStoreJson(
  path: string,
  options: StorefrontFetchOptions & {
    revalidate?: number
    noStore?: boolean
  } = {}
): Promise<unknown | null> {
  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) return null

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 15000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const init: RequestInit & { next?: { revalidate: number } } = {
      method: 'GET',
      headers: {
        'x-publishable-api-key': config.publishableKey,
        Accept: 'application/json',
      },
      signal: controller.signal,
    }
    if (options.noStore) {
      init.cache = 'no-store'
    } else if (typeof options.revalidate === 'number') {
      init.next = { revalidate: options.revalidate }
    }
    const response = await fetchImpl(`${config.backendUrl}${path}`, init)
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Resolves the default USD region (earliest created USD region, tie-broken by ID),
 * matching Step 2A's catalog pricing contract.
 */
export async function fetchDefaultUsdRegionId(
  options: StorefrontFetchOptions = {}
): Promise<string | null> {
  const raw = await fetchStoreJson('/store/regions', {
    ...options,
    revalidate: 300,
  })
  const rec = asRecord(raw)
  const regions = Array.isArray(rec?.regions) ? rec.regions : []

  const usdRegions = regions
    .map((item) => asRecord(item))
    .filter(
      (r): r is Record<string, unknown> =>
        r !== null &&
        typeof r.id === 'string' &&
        typeof r.currency_code === 'string' &&
        r.currency_code.trim().toLowerCase() === 'usd'
    )
    .sort((a, b) => {
      const ta = Date.parse(String(a.created_at ?? '')) || 0
      const tb = Date.parse(String(b.created_at ?? '')) || 0
      if (ta !== tb) return ta - tb
      return String(a.id).localeCompare(String(b.id))
    })

  if (usdRegions.length > 0) {
    return String(usdRegions[0].id)
  }

  const first = asRecord(regions[0])
  return typeof first?.id === 'string' ? first.id : null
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
        rawList.push({ id, handle, name, parentId, rank: index })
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
      parentId: raw.parentId,
      pathSegments,
      href: `/product-category/${pathSegments.map(encodeURIComponent).join('/')}`,
      count: legacyCountBySlug.get(raw.handle) ?? null,
      children,
    }

    byId.set(node.id, node)
    byPath.set(pathKey, node)
    const handleMatches = byHandle.get(node.handle) ?? []
    handleMatches.push(node)
    byHandle.set(node.handle, handleMatches)
    return node
  }

  const rootOrder = ['high-custom', 'semi-custom', 'ready-to-ship', 'fullsemi']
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
        `/store/product-categories?limit=${limit}&offset=${offset}&fields=id,name,handle,parent_category_id,rank`,
        { ...options, revalidate: 300 }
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
      { ...options, revalidate: 300 }
    ),
  ])

  return buildCategoryIndex(nativeCategories, legacyTree)
}

/**
 * Validates and resolves a `/product-category/[...slug]` path segment chain:
 * - Exact canonical nested chain -> `{ kind: 'match', node, breadcrumbs }`
 * - Friendly aliases (`full-custom` -> `high-custom`, `woman` -> `/shop?tag=woman`) -> 308 redirect
 * - Flat legacy single-segment child slug (e.g. `chain` -> `/product-category/high-custom/chain`) -> 308 redirect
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
    const matches = index.byHandle.get(segments[0]) ?? []
    if (matches.length > 0) {
      // Prefer canonical top-level storefronts (`high-custom`, `semi-custom`, `ready-to-ship`) over `store`
      const preferred =
        matches.find(
          (m) =>
            m.pathSegments[0] === 'high-custom' ||
            m.pathSegments[0] === 'semi-custom' ||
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
    const matches = index.byHandle.get(leaf) ?? []
    const underRoot = matches.find((m) => m.pathSegments[0] === root)
    if (underRoot) {
      return { kind: 'redirect', destination: underRoot.href }
    }
  }

  return { kind: 'not_found' }
}

/**
 * Resolves a legacy shortcut route (`/full-custom`, `/semi-custom`, `/ready-to-ship`)
 * with optional `?type=` and `?subtype=` params to its canonical `/product-category/...` URL.
 */
export function resolveLegacyCategoryShortcut(
  rootHandle: 'high-custom' | 'semi-custom' | 'ready-to-ship',
  params: { type?: string | null; subtype?: string | null },
  index: CategoryIndex
): string {
  const typeSlug =
    typeof params.type === 'string' && SAFE_SLUG_SEGMENT.test(params.type.trim())
      ? params.type.trim().toLowerCase()
      : null
  const subtypeSlug =
    typeof params.subtype === 'string' && SAFE_SLUG_SEGMENT.test(params.subtype.trim())
      ? params.subtype.trim().toLowerCase()
      : null

  if (typeSlug && subtypeSlug) {
    const exact = index.byPath.get(`${rootHandle}/${typeSlug}/${subtypeSlug}`)
    if (exact) return exact.href
    const subMatches = index.byHandle.get(subtypeSlug) ?? []
    const underRoot = subMatches.find((m) => m.pathSegments[0] === rootHandle)
    if (underRoot) return underRoot.href
  }

  if (typeSlug) {
    const exact = index.byPath.get(`${rootHandle}/${typeSlug}`)
    if (exact) return exact.href
    const typeMatches = index.byHandle.get(typeSlug) ?? []
    const underRoot = typeMatches.find((m) => m.pathSegments[0] === rootHandle)
    if (underRoot) return underRoot.href
    if (typeMatches[0]) return typeMatches[0].href
  }

  const rootNode = index.byPath.get(rootHandle)
  return rootNode ? rootNode.href : `/product-category/${rootHandle}`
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
  const mapped = lower === 'full-custom' ? 'high-custom' : lower
  const byPath = index.byPath.get(mapped)
  if (byPath) return byPath

  const byHandle = index.byHandle.get(mapped) ?? []
  if (byHandle.length === 0) return null
  return (
    byHandle.find(
      (m) =>
        m.pathSegments[0] === 'high-custom' ||
        m.pathSegments[0] === 'semi-custom' ||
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

export async function fetchShopFacets(
  options: StorefrontFetchOptions & { categoryIndex?: CategoryIndex } = {}
): Promise<ShopFacets> {
  const [categoryIndex, settingsRaw, allTagsRaw] = await Promise.all([
    options.categoryIndex
      ? Promise.resolve(options.categoryIndex)
      : fetchCategoryIndex(options),
    fetchStoreJson('/store/legacy?action=homepage_settings&is_mobile=0', {
      ...options,
      revalidate: 300,
    }),
    fetchStoreJson('/store/legacy?action=all_tags', {
      ...options,
      revalidate: 300,
    }),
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

const DEPOSIT_VALUE_PATTERN = /(?:^|[\s/_-])(first[\s_-]*deposit|deposit)(?:$|[\s/_-])/i
const PAYMENT_TYPE_TITLE_PATTERN = /payment[\s_-]*type/i

/**
 * Determines whether a variant represents a legacy deposit SKU (which MUST be hidden
 * from standard full-payment PDP selection and pricing).
 */
export function isDepositVariant(
  variant: Record<string, unknown>,
  optionTitleById: Map<string, string>
): boolean {
  const title = typeof variant.title === 'string' ? variant.title : ''
  if (title) {
    const parts = title.split('/').map((p) => p.trim())
    if (parts.some((part) => DEPOSIT_VALUE_PATTERN.test(part))) {
      return true
    }
  }

  const varOptions = Array.isArray(variant.options) ? variant.options : []
  for (const optItem of varOptions) {
    const opt = asRecord(optItem)
    if (!opt) continue
    const val = typeof opt.value === 'string' ? opt.value.trim() : ''
    if (!val) continue
    if (DEPOSIT_VALUE_PATTERN.test(val)) return true
    const optId = typeof opt.option_id === 'string' ? opt.option_id : ''
    const optTitle = optionTitleById.get(optId) ?? ''
    if (PAYMENT_TYPE_TITLE_PATTERN.test(optTitle) && /deposit/i.test(val)) {
      return true
    }
  }

  return false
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

  const addVideo = (candidate: unknown) => {
    const safe = toSafeVideoUrl(candidate)
    if (!safe || seenUrls.has(safe)) return
    seenUrls.add(safe)
    media.push({
      id: `vid-${media.length + 1}`,
      type: 'video',
      url: safe,
      posterUrl: firstSafeImage,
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
          addVideo(rec.url)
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
  const isReadyToShip =
    Boolean(legacy?.is_ready_to_ship) || categoryHandles.has('ready-to-ship')
  const isSemiCustom = Boolean(legacy?.is_semi) || categoryHandles.has('semi-custom')
  const isHighCustomCategory =
    (categoryHandles.has('high-custom') || categoryHandles.has('full-custom')) &&
    !isReadyToShip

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
    if (sourceStockStatus === 'outofstock') {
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

  const isCustomQuote = isHighCustomCategory || eligibleVariants.length === 0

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

  return {
    id,
    legacyId,
    handle,
    title,
    subtitle,
    descriptionBlocks,
    shortDescriptionBlocks,
    specificationBlocks,
    media,
    categories,
    tags,
    isCustomQuote,
    isReadyToShip,
    isSemiCustom,
    isFlashSale,
    saleLabel: isFlashSale ? 'Flash Offer' : null,
    currencyCode,
    minPrice,
    maxPrice,
    optionGroups,
    defaultSelection,
    variants: finalVariants,
  }
}

/**
 * Medusa 2.23.2 dual-fetch PDP loader:
 * 1) Fetches product WITHOUT `variants.metadata` (strictly respecting 2.23.2 allowlist).
 * 2) Falls back once to `/store/legacy?action=resolve_handle` for 308 redirects.
 * 3) Paginates `GET /store/product-variants` with USD `region_id`.
 */
export async function fetchProductDetailByHandle(
  rawHandle: string,
  options: StorefrontFetchOptions = {}
): Promise<ProductDetailResolution> {
  const handle = rawHandle.trim()
  if (!SAFE_PRODUCT_HANDLE.test(handle)) {
    return { kind: 'not_found' }
  }

  const productFields =
    'id,handle,title,subtitle,description,thumbnail,metadata,collection_id,*images,*options,*options.values,*categories,*tags'

  const [productRaw, regionId] = await Promise.all([
    fetchStoreJson(
      `/store/products?handle=${encodeURIComponent(handle)}&fields=${encodeURIComponent(productFields)}`,
      { ...options, revalidate: 60 }
    ),
    fetchDefaultUsdRegionId(options),
  ])

  const prodRec = asRecord(productRaw)
  const products = Array.isArray(prodRec?.products) ? prodRec.products : []
  const foundProduct = asRecord(products[0])

  if (!foundProduct) {
    const resolved = await fetchStoreJson(
      `/store/legacy?action=resolve_handle&handle=${encodeURIComponent(handle)}`,
      { ...options, revalidate: 300 }
    )
    const resolvedRec = asRecord(resolved)
    const rawUrl = typeof resolvedRec?.url === 'string' ? resolvedRec.url.trim() : ''
    const match = /^\/product\/([A-Za-z0-9._-]{1,160})\/?$/.exec(rawUrl)
    if (match?.[1] && match[1].toLowerCase() !== handle.toLowerCase()) {
      return {
        kind: 'redirect',
        destination: `/product/${encodeURIComponent(match[1])}`,
      }
    }
    return { kind: 'not_found' }
  }

  const productId = typeof foundProduct.id === 'string' ? foundProduct.id : ''
  if (!productId) return { kind: 'not_found' }

  // Paginate ALL product variants (Medusa default limit is 20)
  const variantFields =
    'id,title,sku,metadata,inventory_quantity,manage_inventory,allow_backorder,*options,*calculated_price'
  const allVariants: unknown[] = []
  const limit = 100
  let offset = 0

  for (let page = 0; page < 10; page += 1) {
    const qs = new URLSearchParams({
      product_id: productId,
      limit: String(limit),
      offset: String(offset),
      fields: variantFields,
    })
    if (regionId) qs.set('region_id', regionId)

    const varRaw = await fetchStoreJson(`/store/product-variants?${qs.toString()}`, {
      ...options,
      revalidate: 60,
    })
    const varRec = asRecord(varRaw)
    const batch = Array.isArray(varRec?.variants) ? varRec.variants : []
    allVariants.push(...batch)
    const count = parseNonNegInt(varRec?.count) ?? allVariants.length
    if (batch.length < limit || allVariants.length >= count) break
    offset += limit
  }

  const projected = projectProductDetail(foundProduct, allVariants)
  if (!projected) return { kind: 'not_found' }
  return { kind: 'match', product: projected }
}

/**
 * Fetches and safely sanitizes global storefront policies for PDP accordions.
 */
export async function fetchGlobalPolicies(
  options: StorefrontFetchOptions = {}
): Promise<GlobalPoliciesView> {
  const raw = await fetchStoreJson('/store/legacy?action=global_policies', {
    ...options,
    revalidate: 300,
  })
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
    processStandard: sanitizeLegacyHtmlToBlocks(rec.process_details),
    processCustom: sanitizeLegacyHtmlToBlocks(rec.process_details_for_full_custom),
    shipping: sanitizeLegacyHtmlToBlocks(rec.shipping_policy),
    refundReturns: sanitizeLegacyHtmlToBlocks(rec.refund_returns),
    faqs: parseFaqList(faqsRec?.items ?? rec.faqs),
    readyToShipFaqs: parseFaqList(readyRec?.faqs),
  }
}

function projectPublicMediaList(rawMedia: unknown): PublicMediaAttachment[] {
  if (!Array.isArray(rawMedia)) return []
  const media: PublicMediaAttachment[] = []
  for (const item of rawMedia) {
    const m = asRecord(item)
    if (!m) continue
    const safePreview = toSafeImageUrl(m.preview_url)
    const safeImg = toSafeImageUrl(m.url)
    const safeVid = toSafeVideoUrl(m.url)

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

  const raw = await fetchStoreJson(`/store/legacy?${qs.toString()}`, {
    ...options,
    noStore: true,
  })
  const rec = asRecord(raw)
  const list = Array.isArray(rec?.reviews) ? rec.reviews : []

  const reviews: PublicStoreReview[] = []
  for (const item of list) {
    const r = asRecord(item)
    if (!r) continue
    const content = asCleanText(r.content, 5000)
    if (!content) continue

    const ratingRaw =
      r.rating === null || r.rating === undefined || r.rating === ''
        ? Number.NaN
        : Number(r.rating)
    const rating =
      Number.isFinite(ratingRaw) && ratingRaw >= 1 && ratingRaw <= 5
        ? Math.round(ratingRaw)
        : null

    reviews.push({
      id: r.id !== undefined && r.id !== null ? String(r.id) : `rev-${reviews.length + 1}`,
      reviewerName: asCleanText(r.reviewer_name, 100) ?? 'Verified Client',
      rating,
      title: asCleanText(r.title, 160),
      content,
      reviewDate: typeof r.review_date === 'string' ? r.review_date.trim() : null,
      media: projectPublicMediaList(r.media),
      helpfulCount: parseNonNegInt(r.helpful_count) ?? 0,
    })
  }

  return {
    reviews,
    total: parseNonNegInt(rec?.total) ?? reviews.length,
    currentPage: parseNonNegInt(rec?.current_page) ?? page,
    maxPages: parseNonNegInt(rec?.max_pages) ?? (reviews.length > 0 ? 1 : 0),
  }
}

function projectDiscussionNode(
  raw: unknown,
  depth = 0
): ProductDiscussionComment | null {
  if (depth > 10) return null
  const r = asRecord(raw)
  if (!r) return null
  const content = asCleanText(r.content, 5000)
  if (!content) return null
  const id = r.id !== undefined && r.id !== null ? String(r.id) : ''
  if (!id) return null

  const childrenRaw = Array.isArray(r.children) ? r.children : []
  const children = childrenRaw
    .map((child) => projectDiscussionNode(child, depth + 1))
    .filter((c): c is ProductDiscussionComment => c !== null)

  return {
    id,
    productId: r.product_id !== undefined && r.product_id !== null ? String(r.product_id) : '',
    parentId:
      typeof r.parent_id === 'string' && r.parent_id.trim()
        ? r.parent_id.trim()
        : null,
    reviewerName: asCleanText(r.reviewer_name, 100) ?? 'Client',
    content,
    reviewDate: typeof r.review_date === 'string' ? r.review_date.trim() : null,
    media: projectPublicMediaList(r.media),
    children,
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
  const cleanIds = params.productIds
    .map((id) => id.trim())
    .filter((id) => SAFE_PRODUCT_ID.test(id))
    .slice(0, 20)

  if (cleanIds.length === 0) {
    return { threads: [], total: 0, currentPage: 1, maxPages: 0 }
  }

  const page = Math.max(1, Math.floor(params.page ?? 1))
  const perPage = Math.max(1, Math.min(50, Math.floor(params.perPage ?? 10)))

  const qs = new URLSearchParams({
    action: 'product_reviews',
    product_id: cleanIds.join(','),
    page: String(page),
    per_page: String(perPage),
  })

  const raw = await fetchStoreJson(`/store/legacy?${qs.toString()}`, {
    ...options,
    noStore: true,
  })
  const rec = asRecord(raw)
  const list = Array.isArray(rec?.reviews) ? rec.reviews : []

  const threads = list
    .map((item) => projectDiscussionNode(item, 0))
    .filter((c): c is ProductDiscussionComment => c !== null)

  return {
    threads,
    total: parseNonNegInt(rec?.total) ?? threads.length,
    currentPage: parseNonNegInt(rec?.current_page) ?? page,
    maxPages: parseNonNegInt(rec?.max_pages) ?? (threads.length > 0 ? 1 : 0),
  }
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

  const isReadyToShip =
    Boolean(legacy?.is_ready_to_ship) || categories.includes('ready-to-ship')
  const isHighCustom =
    (categories.includes('high-custom') || categories.includes('full-custom')) &&
    !isReadyToShip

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

  const requiresQuote = isHighCustom || minPrice === null

  return projectProductCard({
    id,
    handle,
    title,
    subtitle: rec.subtitle ?? null,
    thumbnail: rec.thumbnail ?? legacy?.image ?? null,
    images: rec.images,
    gallery_images: legacy?.gallery_images,
    currency_code: currencyCode,
    from_price: requiresQuote ? null : minPrice!.toFixed(2),
    compare_at_price: requiresQuote ? null : compareAtForMin,
    has_price_range:
      !requiresQuote &&
      minPrice !== null &&
      maxPrice !== null &&
      maxPrice > minPrice + 0.005,
    is_ready_to_ship: isReadyToShip,
    is_semi: Boolean(legacy?.is_semi) || categories.includes('semi-custom'),
    requires_quote: requiresQuote,
    in_stock: true,
  })
}

/**
 * Batch-hydrates Medusa product IDs (in original order, ignoring unpublished/unavailable items)
 * using native `/store/products?id[]=` without requesting `variants.metadata`.
 */
export async function hydrateWishlistProducts(
  ids: string[],
  options: StorefrontFetchOptions = {}
): Promise<CatalogProductCard[]> {
  const uniqueIds: string[] = []
  const seen = new Set<string>()
  for (const rawId of ids) {
    const clean = typeof rawId === 'string' ? rawId.trim() : ''
    if (!clean || !SAFE_PRODUCT_ID.test(clean) || seen.has(clean)) continue
    seen.add(clean)
    uniqueIds.push(clean)
  }
  if (uniqueIds.length === 0) return []

  const regionId = await fetchDefaultUsdRegionId(options)
  const fields =
    'id,handle,title,subtitle,thumbnail,metadata,*images,*categories,*variants.id,*variants.title,*variants.calculated_price'

  const byId = new Map<string, CatalogProductCard>()

  for (let i = 0; i < uniqueIds.length; i += 50) {
    const chunk = uniqueIds.slice(i, i + 50)
    const qs = new URLSearchParams({
      limit: String(chunk.length),
      fields,
    })
    if (regionId) qs.set('region_id', regionId)
    for (const id of chunk) {
      qs.append('id[]', id)
    }

    const raw = await fetchStoreJson(`/store/products?${qs.toString()}`, {
      ...options,
      noStore: true,
    })
    const rec = asRecord(raw)
    const products = Array.isArray(rec?.products) ? rec.products : []
    for (const item of products) {
      const card = projectHydratedWishlistProduct(item)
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
      if (node.handle === 'store') continue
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

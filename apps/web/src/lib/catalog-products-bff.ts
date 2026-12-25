import {
  ALLOWED_CATALOG_SORTS,
  fetchCatalogProductsPage,
  parseExcludeProductIdsParam,
  type CatalogFeed,
  type CatalogSort,
} from './catalog-api.ts'
import type { StorefrontFetchOptions } from './storefront-api.ts'

const SAFE_CATEGORY_ID = /^[A-Za-z0-9_-]{3,120}$/
const SAFE_SLUG = /^[a-z0-9][a-z0-9._-]{0,120}$/i
const MAX_LIMIT = 48
const DEFAULT_LIMIT = 24
const MAX_OFFSET = 10000

export interface CatalogProductsBffOptions extends StorefrontFetchOptions {
  maxResponseBytes?: number
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  cacheable = false
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': cacheable
        ? 'public, s-maxage=60, stale-while-revalidate=300'
        : 'no-store, max-age=0',
    },
  })
}

function parseStrictBoundedInt(
  raw: string | null,
  fallback: number,
  min: number,
  max: number
): { ok: true; value: number } | { ok: false } {
  if (raw === null || raw === '') {
    return { ok: true, value: fallback }
  }
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false }
  }
  const parsed = Number.parseInt(trimmed, 10)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    return { ok: false }
  }
  return { ok: true, value: parsed }
}

/**
 * Strictly read-only public pagination BFF for unified waterfall infinite scroll
 * across `/shop`, `/product-category/[...slug]`, and `/search`.
 * All filter parameters are optional; zero cookie reads, zero auth/session probes,
 * strict query whitelist, and bounded upstream reads.
 */
export async function handleCatalogProductsQuery(
  request: Request,
  options: CatalogProductsBffOptions = {}
): Promise<Response> {
  const url = new URL(request.url)
  const sp = url.searchParams

  const rawCategoryId = sp.get('category_id')
  let categoryId: string | undefined
  if (rawCategoryId !== null && rawCategoryId.trim() !== '') {
    const clean = rawCategoryId.trim()
    if (!SAFE_CATEGORY_ID.test(clean)) {
      return jsonResponse({ error: 'Invalid category_id parameter.' }, 400)
    }
    categoryId = clean
  }

  const rawSort = sp.get('sort')
  let sort: CatalogSort = 'menu_order'
  if (rawSort !== null && rawSort.trim() !== '') {
    const candidate = rawSort.trim() as CatalogSort
    if (!ALLOWED_CATALOG_SORTS.includes(candidate)) {
      return jsonResponse({ error: 'Invalid sort parameter.' }, 400)
    }
    sort = candidate
  }

  const limitParsed = parseStrictBoundedInt(sp.get('limit'), DEFAULT_LIMIT, 1, MAX_LIMIT)
  if (!limitParsed.ok) {
    return jsonResponse({ error: 'Invalid limit parameter.' }, 400)
  }

  const offsetParsed = parseStrictBoundedInt(sp.get('offset'), 0, 0, MAX_OFFSET)
  if (!offsetParsed.ok) {
    return jsonResponse({ error: 'Invalid offset parameter.' }, 400)
  }

  const rawTag = sp.get('tag')
  let tag: string | undefined
  if (rawTag !== null && rawTag.trim() !== '') {
    const clean = rawTag.trim()
    if (!SAFE_SLUG.test(clean)) {
      return jsonResponse({ error: 'Invalid tag parameter.' }, 400)
    }
    tag = clean
  }

  const rawCollection = sp.get('collection')
  const rawLegacyCollection = sp.get('legacy_collection')
  let collection: string | undefined
  if (rawCollection !== null && rawCollection.trim() !== '') {
    const clean = rawCollection.trim()
    if (!SAFE_SLUG.test(clean)) {
      return jsonResponse({ error: 'Invalid collection parameter.' }, 400)
    }
    collection = clean
  } else if (rawLegacyCollection !== null && rawLegacyCollection.trim() !== '') {
    const clean = rawLegacyCollection.trim()
    if (!SAFE_SLUG.test(clean)) {
      return jsonResponse({ error: 'Invalid collection parameter.' }, 400)
    }
    collection = clean
  }

  const rawFeed = sp.get('feed')
  let feed: CatalogFeed | undefined
  if (rawFeed !== null && rawFeed.trim() !== '') {
    const clean = rawFeed.trim().toLowerCase()
    if (clean !== 'fresh' && clean !== 'flash' && clean !== 'live') {
      return jsonResponse({ error: 'Invalid feed parameter.' }, 400)
    }
    feed = clean
  }

  const rawQ = sp.get('q')
  let q: string | undefined
  if (rawQ !== null && rawQ.trim() !== '') {
    const clean = rawQ.trim()
    if (clean.length > 120 || /[\x00-\x1f\x7f]/.test(clean)) {
      return jsonResponse({ error: 'Invalid search query parameter.' }, 400)
    }
    q = clean
  }

  const rawExcludeValues = sp.getAll('exclude_product_ids')
  if (rawExcludeValues.length > 1) {
    return jsonResponse({ error: 'Invalid exclude_product_ids parameter.' }, 400)
  }
  const excludeParsed = parseExcludeProductIdsParam(rawExcludeValues[0])
  if (!excludeParsed.ok) {
    return jsonResponse({ error: 'Invalid exclude_product_ids parameter.' }, 400)
  }

  const result = await fetchCatalogProductsPage(
    {
      category_id: categoryId,
      sort,
      tag,
      collection,
      feed,
      q,
      exclude_product_ids: excludeParsed.value,
      limit: limitParsed.value,
      offset: offsetParsed.value,
    },
    options
  )

  if (!result.ok) {
    return jsonResponse(
      {
        code: result.code,
        error: 'Unable to load catalog products.',
      },
      result.status === 504 ? 502 : result.status >= 500 ? 502 : result.status
    )
  }

  return jsonResponse(
    {
      products: result.products,
      count: result.count,
      limit: result.limit,
      offset: result.offset,
    },
    200,
    true
  )
}

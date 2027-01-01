import {
  readBoundedJson,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
} from './bff-auth.ts'
import { isNewArrivalTag } from './catalog-shelf-query.ts'
import { fetchNewArrivalShelf } from './new-arrival-shelf.ts'
import {
  resolveCatalogShelfPath,
  extractProductsArray,
  projectProductCard,
  resolveStorefrontUpstreamConfig,
  type CatalogProductCard,
} from './storefront-api.ts'

const SAFE_TAG_SLUG = /^[a-z0-9][a-z0-9._-]{0,80}$/i
const SAFE_COLLECTION_KEY = /^[a-z0-9][a-z0-9._-]{0,80}$/i
export const MAX_CATALOG_SHELF_UPSTREAM_BYTES = 512 * 1024 // 512 KiB

export interface CatalogShelfBffOptions {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  timeoutMs?: number
  maxResponseBytes?: number
}

function jsonResponse(body: Record<string, unknown>, status: number, cacheable = false): Response {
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

/**
 * Read-only public BFF powering homepage "What's Hot" tag tabs and "Collections"
 * tabs without exposing Medusa upstream URLs or publishable keys to the client.
 */
export async function handleCatalogShelfQuery(
  request: Request,
  options: CatalogShelfBffOptions = {}
): Promise<Response> {
  const url = new URL(request.url)
  const kind = (url.searchParams.get('kind') || '').trim()
  const key = (url.searchParams.get('key') || '').trim()

  if (kind !== 'tag' && kind !== 'collection') {
    return jsonResponse({ error: 'Invalid shelf kind' }, 400)
  }

  if (kind === 'tag' && !SAFE_TAG_SLUG.test(key)) {
    return jsonResponse({ error: 'Invalid tag parameter' }, 400)
  }

  if (kind === 'collection' && !SAFE_COLLECTION_KEY.test(key)) {
    return jsonResponse({ error: 'Invalid collection parameter' }, 400)
  }

  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) {
    return jsonResponse(
      kind === 'tag' && isNewArrivalTag(key)
        ? { products: [], items: [] }
        : { products: [] },
      200
    )
  }

  if (kind === 'tag' && isNewArrivalTag(key)) {
    try {
      const shelf = await fetchNewArrivalShelf(key, {
        fetchImpl: options.fetchImpl,
        env: options.env,
        timeoutMs: options.timeoutMs,
        maxResponseBytes:
          options.maxResponseBytes ?? MAX_CATALOG_SHELF_UPSTREAM_BYTES,
        throwOnCatalogError: true,
      })
      return jsonResponse(
        { products: shelf.products, items: shelf.items },
        200,
        !shelf.degraded
      )
    } catch (err) {
      if (err instanceof UpstreamResponseTooLargeError) {
        return jsonResponse(
          {
            code: 'INVALID_UPSTREAM_RESPONSE',
            error: 'Upstream catalog response exceeded size limit.',
            products: [],
            items: [],
          },
          502
        )
      }
      if (err instanceof UpstreamTimeoutError) {
        return jsonResponse(
          {
            code: 'UPSTREAM_TIMEOUT',
            error: 'Catalog shelf request timed out.',
            products: [],
            items: [],
          },
          504
        )
      }
      return jsonResponse({ products: [], items: [] }, 200)
    }
  }

  const upstreamPath = await resolveCatalogShelfPath(kind, key, options)
  if (!upstreamPath) return jsonResponse({ products: [] }, 200)

  const fetchImpl = options.fetchImpl ?? fetch
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, options.timeoutMs ?? 8000)
  if (typeof timer.unref === 'function') timer.unref()

  try {
    const response = await fetchImpl(`${config.backendUrl}${upstreamPath}`, {
      method: 'GET',
      headers: {
        'x-publishable-api-key': config.publishableKey,
        Accept: 'application/json',
      },
      signal: controller.signal,
    })
    if (!response.ok) {
      return jsonResponse({ products: [] }, 200)
    }
    const raw = await readBoundedJson(
      response,
      options.maxResponseBytes ?? MAX_CATALOG_SHELF_UPSTREAM_BYTES,
      {
        signal: controller.signal,
        isTimedOut: () => timedOut,
      }
    )
    const { items } = extractProductsArray(raw)
    const products = items
      .map((item) => projectProductCard(item))
      .filter((card): card is CatalogProductCard => card !== null)
      .slice(0, 12)

    return jsonResponse({ products }, 200, true)
  } catch (err) {
    if (err instanceof UpstreamResponseTooLargeError) {
      return jsonResponse(
        { code: 'INVALID_UPSTREAM_RESPONSE', error: 'Upstream catalog response exceeded size limit.', products: [] },
        502
      )
    }
    if (timedOut || err instanceof UpstreamTimeoutError) {
      return jsonResponse(
        { code: 'UPSTREAM_TIMEOUT', error: 'Catalog shelf request timed out.', products: [] },
        504
      )
    }
    return jsonResponse({ products: [] }, 200)
  } finally {
    clearTimeout(timer)
  }
}

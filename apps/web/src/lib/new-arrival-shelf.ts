import {
  readBoundedJson,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
} from './bounded-json.ts'
import { fetchHighCustomPins } from './high-custom-pins-api.ts'
import {
  extractProductsArray,
  projectProductCard,
  resolveCatalogShelfPath,
  resolveStorefrontUpstreamConfig,
  type CatalogProductCard,
  type StorefrontFetchOptions,
} from './storefront-api.ts'
import {
  composeNewArrivalShelfItems,
  extractShelfProducts,
  WHATS_HOT_SHELF_LIMIT,
  type WhatsHotShelfItem,
} from './whats-hot.ts'

export const MAX_NEW_ARRIVAL_CATALOG_BYTES = 512 * 1024 // 512 KiB

export interface NewArrivalShelfOptions extends StorefrontFetchOptions {
  revalidate?: number
  noStore?: boolean
  maxResponseBytes?: number
  limit?: number
  /**
   * When true (BFF route), propagate catalog size/timeout errors when no pins
   * were available to serve so callers receive accurate 502/504 responses.
   */
  throwOnCatalogError?: boolean
}

export interface NewArrivalShelfResult {
  readonly items: WhatsHotShelfItem[]
  readonly products: CatalogProductCard[]
  readonly total: number
  readonly degraded: boolean
}

/**
 * Shared loader powering BOTH homepage SSR (`fetchHomepageData`) and client
 * tab-switching BFF (`GET /shop/api/catalog-shelf?kind=tag&key=<new-arrival>`)
 * so What's Hot "New Arrival" stays 1:1 aligned with `/product-category/high-custom`:
 *
 * 1) Fetches `high-custom-pins` (`scope='all'`, category=`null`) and takes up
 *    to the first 12 entries in exact pin order (`product` + `daily_story`).
 * 2) When fewer than 12 pinned entries are available (or pins are disabled/degraded),
 *    backfills from newest `high-custom` category products (`sort=date`) deduplicated
 *    against already-pinned product IDs until 12 items are reached.
 */
export async function fetchNewArrivalShelf(
  key: string,
  options: NewArrivalShelfOptions = {}
): Promise<NewArrivalShelfResult> {
  const limit = Math.max(1, Math.min(24, Math.floor(options.limit ?? WHATS_HOT_SHELF_LIMIT)))
  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) {
    return {
      items: [],
      products: [],
      total: 0,
      degraded: true,
    }
  }

  const pins = await fetchHighCustomPins(null, {
    fetchImpl: options.fetchImpl,
    env: options.env,
    noStore: options.noStore,
  })

  const activePins = pins.enabled ? pins.items : []
  const initialPinnedItems = composeNewArrivalShelfItems(activePins, [], limit)

  if (initialPinnedItems.length >= limit) {
    return {
      items: initialPinnedItems,
      products: extractShelfProducts(initialPinnedItems),
      total: initialPinnedItems.length,
      degraded: pins.degraded,
    }
  }

  const upstreamPath = await resolveCatalogShelfPath('tag', key, {
    fetchImpl: options.fetchImpl,
    env: options.env,
    timeoutMs: options.timeoutMs,
  })

  if (!upstreamPath) {
    return {
      items: initialPinnedItems,
      products: extractShelfProducts(initialPinnedItems),
      total: initialPinnedItems.length,
      degraded: pins.degraded || initialPinnedItems.length === 0,
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, options.timeoutMs ?? 8000)
  if (typeof timer.unref === 'function') timer.unref()

  try {
    const fetchInit: RequestInit & { next?: { revalidate: number } } = {
      method: 'GET',
      headers: {
        'x-publishable-api-key': config.publishableKey,
        Accept: 'application/json',
      },
      signal: controller.signal,
    }
    if (options.noStore) {
      fetchInit.cache = 'no-store'
    } else if (typeof options.revalidate === 'number') {
      fetchInit.next = { revalidate: options.revalidate }
    }

    const response = await fetchImpl(`${config.backendUrl}${upstreamPath}`, fetchInit)
    if (!response.ok) {
      return {
        items: initialPinnedItems,
        products: extractShelfProducts(initialPinnedItems),
        total: initialPinnedItems.length,
        degraded: true,
      }
    }

    const raw = await readBoundedJson(
      response,
      options.maxResponseBytes ?? MAX_NEW_ARRIVAL_CATALOG_BYTES,
      {
        signal: controller.signal,
        isTimedOut: () => timedOut,
      }
    )

    const { items: rawProducts, total: catalogTotal } = extractProductsArray(raw)
    const fallbackProducts = rawProducts
      .map((entry) => projectProductCard(entry))
      .filter((card): card is CatalogProductCard => card !== null)

    const composed = composeNewArrivalShelfItems(activePins, fallbackProducts, limit)
    return {
      items: composed,
      products: extractShelfProducts(composed),
      total: Math.max(catalogTotal, composed.length),
      degraded: pins.degraded,
    }
  } catch (err) {
    if (options.throwOnCatalogError && initialPinnedItems.length === 0) {
      if (err instanceof UpstreamResponseTooLargeError) {
        throw err
      }
      if (timedOut || err instanceof UpstreamTimeoutError) {
        throw err instanceof UpstreamTimeoutError
          ? err
          : new UpstreamTimeoutError()
      }
    }
    return {
      items: initialPinnedItems,
      products: extractShelfProducts(initialPinnedItems),
      total: initialPinnedItems.length,
      degraded: true,
    }
  } finally {
    clearTimeout(timer)
  }
}

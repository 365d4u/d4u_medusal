import {
  buildCatalogShelfUpstreamPath,
  extractProductsArray,
  projectProductCard,
  resolveStorefrontUpstreamConfig,
  type CatalogProductCard,
} from './storefront-api.ts'

const SAFE_TAG_SLUG = /^[a-z0-9][a-z0-9._-]{0,80}$/i
const SAFE_COLLECTION_KEY = /^[a-z0-9][a-z0-9._-]{0,80}$/i

export interface CatalogShelfBffOptions {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  timeoutMs?: number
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
    return jsonResponse({ products: [] }, 200)
  }

  const upstreamPath = buildCatalogShelfUpstreamPath(kind, key, 12)

  const fetchImpl = options.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000)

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
    const raw = await response.json()
    const { items } = extractProductsArray(raw)
    const products = items
      .map((item) => projectProductCard(item))
      .filter((card): card is CatalogProductCard => card !== null)
      .slice(0, 12)

    return jsonResponse({ products }, 200, true)
  } catch {
    return jsonResponse({ products: [] }, 200)
  } finally {
    clearTimeout(timer)
  }
}

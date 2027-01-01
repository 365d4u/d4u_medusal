import type { FastifyInstance } from 'fastify'
import { GET as products } from '../../api/store/catalog/products/route'
import { GET as product } from '../../api/store/catalog/products/[handle]/route'
import { GET as banners } from '../../api/store/homepage-banners/route'
import { GET as pins } from '../../api/store/catalog/high-custom-pins/route'
import { GET as feed } from '../../api/store/catalog-feed/route'
import { GET as legacy } from '../../api/store/legacy/route'
import { storeCategoryPage } from '../../lib/catalog-cli/category'
import { publicFeed } from '../../lib/catalog-feeds/http'
import { runExpressHandler } from '../core/express-bridge'

// Reuse the PG handlers and the legacy catalog cache across both dispatchers.
// The parent Store plugin validates the key before any of these reads.
export async function registerStoreCatalogRoutes(app: FastifyInstance) {
  for (const [path, handler] of [
    ['/store/catalog/products', products],
    ['/store/catalog/products/:handle', product],
    ['/store/homepage-banners', banners],
    ['/store/catalog/high-custom-pins', pins],
    ['/store/category-pages/:id', storeCategoryPage],
    ['/store/catalog-feed', feed],
    ['/store/legacy', legacy],
    ['/store/feeds/:platform', publicFeed],
  ] as const) {
    app.get(path, async (request, reply) => {
      // fast-querystring uses a custom prototype. The shared catalog contract
      // accepts only plain records and must still reject arrays/unknown fields.
      request.query = { ...(request.query as Record<string, unknown>) }
      await runExpressHandler(handler, request, reply)
    })
  }
}

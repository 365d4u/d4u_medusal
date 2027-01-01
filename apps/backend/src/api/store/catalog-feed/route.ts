import type { MedusaStoreRequest, MedusaResponse } from '@medusajs/framework/http'
import { storefrontCatalogFeed } from '../../../lib/storefront-catalog-feed'

export async function GET(req: MedusaStoreRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control','private, no-store')
  const channels = req.publishable_key_context?.sales_channel_ids
  if (!channels?.length) return res.status(403).json({code:'SALES_CHANNEL_REQUIRED'})
  if (Object.keys(req.query).length) return res.status(400).json({code:'INVALID_INPUT'})
  try {
    const feed = await storefrontCatalogFeed(req.scope,channels)
    return feed ? res.json(feed) : res.status(404).json({code:'CATALOG_CONTEXT_NOT_FOUND'})
  } catch {
    (req.scope?.resolve('logger') ?? console).error('Catalog feed unavailable')
    return res.status(503).json({code:'CATALOG_FEED_UNAVAILABLE'})
  }
}

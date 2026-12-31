import type { MedusaStoreRequest, MedusaResponse } from '@medusajs/framework/http'
import { publicBanners } from '../../../lib/homepage-banners'
import { contentRecord } from '../../../lib/store-management'
import { storefrontCatalog } from '../../../lib/storefront-catalog'

export async function GET(req: MedusaStoreRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control', 'no-store')
  const channels = req.publishable_key_context?.sales_channel_ids
  if (!channels?.length) return res.status(403).json({ code: 'SALES_CHANNEL_REQUIRED' })
  // Use the same sale, stock and channel eligibility as the homepage live shelf.
  const [page, live] = await Promise.all([
    contentRecord('homepage_settings'),
    storefrontCatalog(req.scope, channels, { feed: 'live', limit: 1, offset: 0 }),
  ])
  return res.json(publicBanners(page, Date.now(), !!live?.products.length))
}

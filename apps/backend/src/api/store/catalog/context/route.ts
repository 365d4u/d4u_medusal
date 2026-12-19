import type { MedusaStoreRequest, MedusaResponse } from '@medusajs/framework/http'
import { catalogContext } from '../../../../lib/storefront-catalog-detail'

export async function GET(req: MedusaStoreRequest, res: MedusaResponse) {
  const channels = req.publishable_key_context?.sales_channel_ids
  if (!channels?.length) return res.status(403).json({code:'SALES_CHANNEL_REQUIRED'})
  const context = await catalogContext(channels,{fresh:true})
  return context ? res.json(context) : res.status(404).json({code:'CATALOG_CONTEXT_NOT_FOUND'})
}

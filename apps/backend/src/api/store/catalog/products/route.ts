import type { MedusaStoreRequest, MedusaResponse } from '@medusajs/framework/http'
import { storefrontCatalog } from '../../../../lib/storefront-catalog'
import { parseCatalogProductsQuery, StorefrontInputError } from '../../../../shared/contracts'

export async function GET(req: MedusaStoreRequest, res: MedusaResponse) {
  const channels = req.publishable_key_context?.sales_channel_ids
  if (!channels?.length) return res.status(403).json({code:'SALES_CHANNEL_REQUIRED'})
  try {
    const page = await storefrontCatalog(req.scope,channels,parseCatalogProductsQuery(req.query))
    return page ? res.json(page) : res.status(404).json({code:'REGION_NOT_FOUND'})
  } catch (err) {
    if (err instanceof StorefrontInputError) return res.status(400).json({code:'INVALID_INPUT'})
    throw err
  }
}

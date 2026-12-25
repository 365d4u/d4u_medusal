import type { MedusaStoreRequest, MedusaResponse } from '@medusajs/framework/http'
import { highCustomPins } from '../../../../lib/high-custom-pins'
import { publicSlug } from '../../../../lib/high-custom-pins-projection'

export async function GET(req: MedusaStoreRequest, res: MedusaResponse) {
  const channels = req.publishable_key_context?.sales_channel_ids
  if (!channels?.length) return res.status(403).json({code:'SALES_CHANNEL_REQUIRED'})
  const {category} = req.query
  if (category !== undefined && !publicSlug(category)) return res.status(400).json({code:'INVALID_INPUT'})
  const result = await highCustomPins(req.scope,channels,category === 'all' ? null : category ?? null)
  res.setHeader('Cache-Control','public, max-age=15, stale-while-revalidate=30')
  res.vary('x-publishable-api-key')
  return res.json(result)
}

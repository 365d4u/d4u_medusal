import type { MedusaStoreRequest, MedusaResponse } from '@medusajs/framework/http'
import { catalogContext, catalogDetail } from '../../../../../lib/storefront-catalog-detail'

export async function GET(req: MedusaStoreRequest, res: MedusaResponse) {
  const channels = req.publishable_key_context?.sales_channel_ids
  if (!channels?.length) return res.status(403).json({code:'SALES_CHANNEL_REQUIRED'})
  const preferred = req.query.cart_sales_channel_id
  if (Object.keys(req.query).some(k=>k!=='cart_sales_channel_id') ||
      (preferred !== undefined && (typeof preferred !== 'string' || !/^sc_[A-Za-z0-9_-]{1,120}$/.test(preferred))))
    return res.status(400).json({code:'INVALID_INPUT'})
  const handle = req.params.handle
  if (!handle || handle.length>255 || /[\/\\?#\x00-\x1f\x7f]/.test(handle)) return res.status(404).json({code:'PRODUCT_NOT_FOUND'})
  const context = await catalogContext(channels,{publishableKey:req.publishable_key_context.key})
  if (!context) return res.status(404).json({code:'CATALOG_CONTEXT_NOT_FOUND'})
  const detail = await catalogDetail(req.scope,context,handle,preferred as string | undefined)
  if (detail && 'code' in detail) return res.status(404).json(detail)
  return detail ? res.json(detail) : res.status(404).json({code:'PRODUCT_NOT_FOUND'})
}

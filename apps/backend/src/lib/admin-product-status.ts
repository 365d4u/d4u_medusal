import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Modules } from '@medusajs/framework/utils'
import { DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU } from '../shared/contracts'
import { noteNativeProductStatus } from './staff-audit'

type Metadata = Record<string,unknown> | null
type Variant = { sku?:string | null, metadata?:Metadata }
type Product = { handle?:string, metadata?:Metadata, variants?:Variant[] | null }

function marked(metadata?: Metadata) {
  return [metadata?.d4u_generic_custom_product,metadata?.internal_only,metadata?.is_generic_fallback]
    .some(value => value != null && !/^(?:false|0|no|off|)$/i.test(String(value).trim()))
}

function internal(metadata?: Metadata) {
  return marked(metadata) || marked(metadata?.legacy as Metadata)
}

export function internalProduct(product: Product) {
  return product.handle?.trim().toLowerCase() === 'd4u-custom-jewelry-generic' ||
    internal(product.metadata) || product.variants?.some(variant =>
      variant.sku?.trim().toUpperCase() === DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU || internal(variant.metadata))
}

// The original single-product editor is still super-admin only. Check the stored markers
// even if a full edit tries to remove them in the same request as publication.
export async function guardNativeProductStatus(req: MedusaRequest, res: MedusaResponse, next: () => void) {
  const body = (req.validatedBody ?? req.body) as Product & { status?:string }
  const match = /^\/admin\/products\/([^/]+)\/?$/i.exec(req.originalUrl.split('?')[0])
  if (!match || match[1].toLowerCase() === 'batch' ||
      (body?.status !== 'draft' && body?.status !== 'published')) return next()
  const id = decodeURIComponent(match[1])
  const product = await req.scope.resolve(Modules.PRODUCT).retrieveProduct(id,{ relations:['variants'] })
  if (body.status === 'published' && (internalProduct(product) || internalProduct(body)))
    return res.status(403).json({code:'INTERNAL_PRODUCT'})
  if (product.status !== body.status)
    noteNativeProductStatus(req,{ product_id:product.id, before_status:product.status, after_status:body.status })
  next()
}

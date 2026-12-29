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

// Check the stored product before any delegated edit, including nested variant and option writes.
// The status-only endpoint has its own locked check and audit.
export async function safeCatalogWrite(req: MedusaRequest, canPublish: boolean) {
  const path = req.originalUrl.split('?')[0].replace(/\/+$/, '')
  if (!/^\/admin\/(?:products|product-options)(?:\/|$)/.test(path) || path.endsWith('/status')) return true
  if (/^\/admin\/products\/option-governance\/(?:library|merge\/(?:preview|apply))$/.test(path)) return true
  const body = (req.body ?? {}) as Record<string, any>
  const [, , family, id, resource, variantId, action] = path.split('/')
  if (body.id || body.product_id || (id && body.sales_channels !== undefined && !canPublish)) return false
  if (body.variants !== undefined && (!Array.isArray(body.variants) || body.variants.some((v:any) => !v || v.id || v.product_id))) return false
  if (internalProduct(body) || (resource === 'variants' && internalProduct({ variants: [body] }))) return false
  if (!id) return true
  const service = req.scope.resolve(Modules.PRODUCT)
  if (family === 'product-options') {
    const option = await service.retrieveProductOption(id, { relations: ['products', 'products.variants'] })
    return !!option.products && !option.products.some(internalProduct)
  }
  const product = await service.retrieveProduct(id, { relations: ['variants', 'options'] })
  if (internalProduct(product)) return false
  if (resource === 'variants' && variantId && !product.variants?.some(v => v.id === variantId)) return false
  if (resource === 'options') {
    const ids = new Set(product.options?.map(o => o.id))
    if (action === 'sync') {
      return Boolean(variantId && ids.has(variantId))
    }
    if (!Array.isArray(body.update ?? []) || !Array.isArray(body.remove ?? [])) return false
    if (body.update?.some((o:any) => !ids.has(o?.product_option_id)) || body.remove?.some((o:string) => !ids.has(o))) return false
  }
  return true
}

// Check the stored markers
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

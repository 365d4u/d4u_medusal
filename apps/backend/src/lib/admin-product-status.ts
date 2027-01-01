import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { sharedPool } from '../db/pool'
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

const variants = `ARRAY(SELECT jsonb_build_object('id',v.id,'sku',v.sku,'metadata',v.metadata)
  FROM public.product_variant v WHERE v.product_id=p.id AND v.deleted_at IS NULL) AS variants`

async function storedProduct(id: string) {
  const { rows } = await sharedPool().query<{
    id: string, status: string, variants: (Variant & { id: string })[], option_ids: string[]
  } & Product>(`SELECT p.id,p.handle,p.status,p.metadata,${variants},
    ARRAY(SELECT o.id FROM public.product_product_option po
      JOIN public.product_option o ON o.id=po.product_option_id AND o.deleted_at IS NULL
      WHERE po.product_id=p.id AND po.deleted_at IS NULL) AS option_ids
    FROM public.product p WHERE p.id=$1 AND p.deleted_at IS NULL`,[id])
  return rows[0]
}

// Check the stored product before any delegated edit, including nested variant and option writes.
// The status-only endpoint has its own locked check and audit.
export async function safeCatalogWrite(req: {originalUrl:string; body?:unknown}, canPublish: boolean) {
  const path = req.originalUrl.split('?')[0].replace(/\/+$/, '')
  if (!/^\/admin\/(?:products|product-options)(?:\/|$)/.test(path) || path.endsWith('/status')) return true
  if (/^\/admin\/products\/option-governance\/(?:library|merge\/(?:preview|apply))$/.test(path)) return true
  const body = (req.body ?? {}) as Record<string, any>
  const [, , family, id, resource, variantId, action] = path.split('/')
  if (body.id || body.product_id || (id && body.sales_channels !== undefined && !canPublish)) return false
  if (body.variants !== undefined && (!Array.isArray(body.variants) || body.variants.some((v:any) => !v || v.id || v.product_id))) return false
  if (internalProduct(body) || (resource === 'variants' && internalProduct({ variants: [body] }))) return false
  if (!id) return true
  if (family === 'product-options') {
    // Shared options are only safe if every live owning product is safe.
    const { rows } = await sharedPool().query<Product>(`
      SELECT p.handle,p.metadata,${variants} FROM public.product_option o
      LEFT JOIN public.product_product_option po ON po.product_option_id=o.id AND po.deleted_at IS NULL
      LEFT JOIN public.product p ON p.id=po.product_id AND p.deleted_at IS NULL
      WHERE o.id=$1 AND o.deleted_at IS NULL`,[id])
    return rows.length > 0 && !rows.some(internalProduct)
  }
  const product = await storedProduct(id)
  if (!product || internalProduct(product)) return false
  if (resource === 'variants' && variantId && !product.variants?.some(v => v.id === variantId)) return false
  if (resource === 'options') {
    const ids = new Set(product.option_ids)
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
  const product = await storedProduct(id)
  if (!product) return res.status(404).json({code:'PRODUCT_NOT_FOUND'})
  if (body.status === 'published' && (internalProduct(product) || internalProduct(body)))
    return res.status(403).json({code:'INTERNAL_PRODUCT'})
  if (product.status !== body.status)
    noteNativeProductStatus(req,{ product_id:product.id, before_status:product.status, after_status:body.status })
  next()
}

import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { MedusaError, Modules } from '@medusajs/framework/utils'
import type { IProductModuleService } from '@medusajs/framework/types'
import { DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU as sku } from '../shared/contracts'

export const genericHandle = 'd4u-custom-jewelry-generic'
const metadata = {
  requires_shipping:true, is_billable_digital_good:false, product_classification:'physical_custom_jewelry',
  d4u_generic_custom_product:true, internal_only:true,
}

// The original customization ACL used this exact handle and SKU. Repair that
// product through Medusa without creating a second fulfillment anchor.
export async function ensureGenericCustomProduct(products:IProductModuleService) {
  const find = async () => (await products.listProducts({handle:genericHandle},
    {relations:['variants'],take:1}))[0]
  let product = await find()
  if (!product) {
    try {
      await products.createProducts({
        title:'Custom jewelry', handle:genericHandle, status:'draft', is_giftcard:false, metadata,
        options:[{title:'Type',values:['Custom']}],
        variants:[{title:'Custom jewelry',sku,manage_inventory:false,options:{Type:'Custom'},metadata}],
      })
    } catch (error) {
      // A concurrent creator may have committed the unique handle first.
      product = await find()
      if (!product) throw error
    }
    product ??= await find()
  }
  if (product && (product.status!=='draft' || !product.metadata?.internal_only || !product.metadata?.d4u_generic_custom_product)) {
    await products.updateProducts(product.id,{status:'draft',metadata:{...product.metadata,...metadata}})
    product = await find()
  }
  const variant = product?.variants?.find(v=>v.sku===sku && !v.deleted_at)
  if (!variant || product.status!=='draft' || product.metadata?.internal_only!==true ||
      product.metadata?.d4u_generic_custom_product!==true) throw new Error('GENERIC_CUSTOM_PRODUCT_INVALID')
  return {product_id:product.id, variant_id:variant.id}
}

// Reserve the anchor across individual and batch native admin writes.
export async function protectGenericProduct(req:MedusaRequest,_res:MedusaResponse,next:()=>void) {
  const path=req.originalUrl.split('?')[0].replace(/\/+$/,'')
  const body=(req.validatedBody??req.body) as Record<string,any>
  const batch=path.toLowerCase()==='/admin/products/batch'
  const candidates=batch?[...(body?.create??[]),...(body?.update??[])]:[body]
  const ids=batch?[...candidates.map(p=>p?.id),...(body?.delete??[])].filter(id=>typeof id==='string'):
    path.toLowerCase()==='/admin/products'?[]:[decodeURIComponent(path.split('/').pop()!)]
  if (candidates.some(p=>p?.handle===genericHandle || p?.metadata?.d4u_generic_custom_product) ||
      (ids.length && (await req.scope.resolve(Modules.PRODUCT).listProducts({id:ids,handle:genericHandle},{take:1})).length))
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED,'Reserved internal product')
  next()
}

// Also exclude an older published anchor before the first repair run.
export const concreteProductSql = `p.deleted_at IS NULL AND p.handle<>'${genericHandle}'
  AND p.metadata->>'internal_only' IS DISTINCT FROM 'true'
  AND p.metadata->>'d4u_generic_custom_product' IS DISTINCT FROM 'true'`
export const publicProductSql = `p.status='published' AND ${concreteProductSql}`

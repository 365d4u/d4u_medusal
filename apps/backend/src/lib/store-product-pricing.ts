import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { listProductSpecsByProductIds } from '../modules/customization/product-specs'
import type { CatalogProductCard } from '../shared/contracts'
import type { Connection, Row } from '../modules/customization/store'
import { managementDb } from './store-management'
import { productQuoteContexts } from './storefront-categories'
import { publicQuotePricing, quoteOnlyProduct } from './storefront-pricing'

export async function storePricingById(db: Connection, ids: string[]) {
  const [contexts,specs] = await Promise.all([productQuoteContexts(db,ids),listProductSpecsByProductIds(db,ids)])
  return new Map(ids.map(id=>{
    const product_spec = specs.get(id)
    const requires_quote = quoteOnlyProduct({...contexts.get(id),product_spec})
    return [id,{requires_quote, custom_pricing:requires_quote ? publicQuotePricing(product_spec) : null}]
  }))
}

type Pricing = Pick<CatalogProductCard,'requires_quote' | 'custom_pricing'>

// Historical Woo prices also live in metadata, independently of native price sets.
function withoutPrices(row: Row) {
  return Object.fromEntries(Object.entries(row).filter(([key])=>
    !/price|pricing|^sale$|^seckill|^raw_amount$|^amount$/.test(key)))
}

export function projectStoreProduct(row: Row, pricing: Pricing): Row {
  if (!pricing.requires_quote) return {...row,...pricing}
  const result = withoutPrices(row)
  if (row.metadata) {
    result.metadata = withoutPrices(row.metadata)
    delete result.metadata.legacy
  }
  if (row.variants) result.variants = row.variants.map(v=>projectStoreProduct(v,pricing))
  if (row.product) result.product = projectStoreProduct(row.product,pricing)
  return {...result,...pricing,from_price:null,compare_at_price:null}
}

// Keep Medusa's own filters, inventory, tax and visibility checks. Await the
// projection before sending JSON, including when callers request sparse fields.
async function nativeBody<Req extends MedusaRequest<any,any>, Res extends MedusaResponse<any>>(
  handler: (req: Req, res: Res)=>Promise<void>, req: Req, res: Res
): Promise<Row> {
  let body: Row | undefined
  const response = Object.create(res)
  response.status = (code: number)=>{ res.status(code); return response }
  response.json = (data: Row)=>{ body = data }
  await handler(req,response)
  if (!body) throw new Error('Missing Store response')
  return body
}

export function pricedStoreRoute<Req extends MedusaRequest<any,any>, Res extends MedusaResponse<any>>(
  handler: (req: Req, res: Res)=>Promise<void>, variant = false
) {
  return async (req: Req, res: Res) => {
    const key = variant ? 'product_id' : 'id'
    if (!req.queryConfig.fields.includes(key)) req.queryConfig.fields.push(key)
    const body = await nativeBody(handler,req,res)
    const one = variant ? 'variant' : 'product'
    const many = one+'s'
    const rows: Row[] = body[many] ?? [body[one]]
    const pricing = await storePricingById(managementDb(),rows.map(row=>row[key]))
    const projected = rows.map(row=>projectStoreProduct(row,pricing.get(row[key])!))
    return res.json({...body,...(body[many] ? {[many]:projected} : {[one]:projected[0]})})
  }
}

// Copy only the relation tree, never traversing arbitrary user metadata. Collect
// all expanded groups before querying, including products of child categories.
function copyGroups(row: Row, groups: Row[]): Row {
  const copy = {...row}
  if (Array.isArray(row.products)) groups.push(copy)
  for (const key of ['collection','collections','product_category','product_categories','category_children','parent_category']) {
    const value = row[key]
    if (value) copy[key] = Array.isArray(value) ? value.map(item=>copyGroups(item,groups)) : copyGroups(value,groups)
  }
  return copy
}

export function pricedStoreGroupRoute<Req extends MedusaRequest<any,any>, Res extends MedusaResponse<any>>(
  handler: (req: Req, res: Res)=>Promise<void>
) {
  return async (req: Req, res: Res) => {
    const fields = new Set(req.queryConfig.fields)
    for (const field of req.queryConfig.fields) {
      const path = field.match(/^[+*]?((?:(?:category_children|parent_category)\.)*products)(?:\.|$)/)
      if (path) fields.add(path[1]+'.id')
    }
    req.queryConfig.fields = [...fields]
    const groups: Row[] = []
    const body = copyGroups(await nativeBody(handler,req,res),groups)
    const ids = new Set<string>()
    for (const group of groups) for (const product of group.products) {
      if (!product.id) throw new Error('Missing expanded Store product ID')
      ids.add(product.id)
    }
    if (ids.size) {
      const pricing = await storePricingById(managementDb(),[...ids])
      for (const group of groups) group.products = group.products.map(p=>projectStoreProduct(p,pricing.get(p.id)!))
    }
    return res.json(body)
  }
}

import { MedusaError } from '@medusajs/framework/utils'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { listProductSpecsByProductIds } from '../modules/customization/product-specs'
import type { CatalogProductCard } from '../shared/contracts'
import { storefrontProductVideoUrl } from '../shared/contracts'
import type { Connection, Row } from '../modules/customization/store'
import { favoriteCounts, legacyFavorites } from '../modules/legacy-content/product-favorites'
import { managementDb } from './store-management'
import { catalogMediaFields } from './storefront-catalog-media'
import { productQuoteContexts } from './storefront-categories'
import { publicQuotePricing, quoteOnlyProduct } from './storefront-pricing'

export async function storeProductDataById(db: Connection, ids: string[], view: 'card' | 'detail' | 'variant' = 'card') {
  const [contexts,specs,counts] = await Promise.all([
    productQuoteContexts(db,ids,true),listProductSpecsByProductIds(db,ids),view === 'variant' ? undefined : favoriteCounts(db,ids),
  ])
  return new Map(ids.filter(id=>contexts.has(id)).map(id=>{
    const product_spec = specs.get(id)
    const requires_quote = quoteOnlyProduct({...contexts.get(id),product_spec})
    const data: StoreProductData = {requires_quote,custom_pricing:requires_quote ? publicQuotePricing(product_spec) : null}
    const context = contexts.get(id)
    const cover = storefrontProductVideoUrl(context?.catalog_cover_video)
    if (view === 'card') data.cover_video_url = cover
    if (view !== 'variant') Object.assign(data,catalogMediaFields(context?.metadata,context?.thumbnail,cover))
    if (counts) data.favorites_count = counts.get(id) ?? legacyFavorites(contexts.get(id)?.legacy_favorites)
    return [id,data]
  }))
}

type StoreProductData = Pick<CatalogProductCard,'requires_quote' | 'custom_pricing' | 'cover_video_url'> & {favorites_count?:number}

// Historical Woo prices also live in metadata, independently of native price sets.
function withoutPrices(row: Row) {
  return Object.fromEntries(Object.entries(row).filter(([key])=>
    !/price|pricing|^sale$|^seckill|^raw_amount$|^amount$/.test(key)))
}

export function projectStoreProduct(row: Row, data: StoreProductData): Row {
  // Native responses may include raw metadata. Expose the validated card field only.
  if (row.metadata && Object.hasOwn(row.metadata,'catalog_cover_video')) {
    const {catalog_cover_video: _cover, ...metadata} = row.metadata
    row = {...row,metadata}
  }
  if (!data.requires_quote) return {...row,...data}
  const result = withoutPrices(row)
  if (row.metadata) {
    result.metadata = withoutPrices(row.metadata)
    delete result.metadata.legacy
  }
  if (row.variants) {
    const {requires_quote,custom_pricing} = data
    result.variants = row.variants.map(v=>projectStoreProduct(v,{requires_quote,custom_pricing}))
  }
  if (row.product) result.product = projectStoreProduct(row.product,data)
  return {...result,...data,from_price:null,compare_at_price:null}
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
    const data = await storeProductDataById(managementDb(),rows.map(row=>row[key]),variant ? 'variant' : body[many] ? 'card' : 'detail')
    const projected = rows.filter(row=>data.has(row[key])).map(row=>projectStoreProduct(row,data.get(row[key])!))
    if (!body[many] && !projected.length) throw new MedusaError(MedusaError.Types.NOT_FOUND,'Product not found')
    if (body[many] && projected.length!==rows.length && typeof body.count==='number')
      body.count=Math.max(0,body.count-rows.length+projected.length)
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
  handler: (req: Req, res: Res)=>Promise<void>, requiredFields: string[] = []
) {
  return async (req: Req, res: Res) => {
    const fields = new Set([...req.queryConfig.fields,...requiredFields])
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
      const data = await storeProductDataById(managementDb(),[...ids])
      for (const group of groups) group.products = group.products.filter(p=>data.has(p.id)).map(p=>projectStoreProduct(p,data.get(p.id)!))
    }
    return res.json(body)
  }
}

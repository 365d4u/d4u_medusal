import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { LEGACY_CONTENT } from "../../../modules/legacy-content"

import {legacyCategories} from '../../../lib/legacy-categories'
import {readLegacyHomepage} from '../../../lib/contact-channels'
import {popularity} from '../../../modules/legacy-content/product-favorites'
import {projectStoreProduct,storeProductDataById} from '../../../lib/store-product-pricing'
import {comparePrice,priceAmount} from '../../../lib/storefront-pricing'
import {managementDb,publicProductReviews,publicReviews} from '../../../lib/store-management'
import {catalogPresentation,freshDrops,homepageReviews} from '../../../lib/catalog-pricing'

let cachedCatalog: any[] | undefined
let cachedAt = 0
let pendingCatalog: Promise<any[]> | undefined

function legacyPrice(value: unknown) {
  return typeof value === 'number' || (typeof value === 'string' && value.trim()) ? priceAmount(value) : null
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const action = String(req.query.action || "")
  if (action === "homepage_settings") {
    res.setHeader('Cache-Control', 'no-store')
    return res.json(await readLegacyHomepage())
  }
  const content: any = req.scope.resolve(LEGACY_CONTENT)
  const getContent = async (key: string) => (await content.listContentRecords({ key }))[0]?.payload
  if (["all_tags", "store", "feishu_daily_shipments", "waterfall_ads", "global_policies"].includes(action)) {
    return res.json(await getContent(action) || {})
  }
  if (["reviews","product_reviews"].includes(action)) {
    const size = Math.max(1, Math.min(100, Number(req.query.per_page) || 10))
    const page = Math.max(1, Number(req.query.page) || 1)
    let reviews = action === 'product_reviews'
      ? await publicProductReviews(String(req.query.product_id || '').split(',').slice(0,20))
      : await publicReviews()
    if(action==='reviews'&&req.query.context==='home'){
      const selected=homepageReviews(reviews);res.setHeader('Cache-Control','no-store')
      return res.json({reviews:selected,total:selected.length,current_page:1,max_pages:1,per_page:10})
    }
    if(req.query.rating_filter)reviews=reviews.filter(r=>Number(r.rating)===Number(req.query.rating_filter))
    reviews.sort((a,b)=>req.query.sort_by==='rating_desc'?Number(b.rating)-Number(a.rating):req.query.sort_by==='rating_asc'?Number(a.rating)-Number(b.rating):String(b.review_date).localeCompare(String(a.review_date)))
    if(action==='product_reviews'){
      const nodes=new Map<string,any>(reviews.map(r=>[String(r.id),{...r,children:[]}])),roots:any[]=[]
      for(const r of nodes.values()){const parent=r.parent_id&&nodes.get(String(r.parent_id));if(parent&&String(parent.id)!==String(r.id))parent.children.push(r);else roots.push(r)}
      // Do not expose cycles from malformed imports; root traversal is bounded.
      const safe=(r:any,depth=0):any=>({...r,children:depth<10?r.children.map((c:any)=>safe(c,depth+1)):[]})
      return res.json({reviews:roots.slice((page-1)*size,page*size).map(r=>safe(r)),total:reviews.length,current_page:page,max_pages:Math.ceil(roots.length/size)})
    }
    return res.json({reviews:reviews.slice((page-1)*size,page*size),total:reviews.length,current_page:page,max_pages:Math.ceil(reviews.length/size)})
  }
  if (action === "top_ads") return res.json({ status: 200, data: {top_ads: (await getContent("homepage_settings"))?.data?.top_ads || []} })
  const db = managementDb()
  const getCategories = async () => legacyCategories(db,await getContent("category_tree_all"))
  if (action === "category_tree" || action === "category_tree_all") {
    const {tree,bySlug} = await getCategories()
    return res.json(action === "category_tree_all" ? tree : bySlug.get(String(req.query.slug))?.children ?? [])
  }
  const service = req.scope.resolve(Modules.PRODUCT)
  // The compatibility response always derives from native published Medusa products.
  if (!cachedCatalog || Date.now()-cachedAt > 30000) {
    pendingCatalog ||= service.listProducts({ status: "published" }, { take: 2000, relations: ["variants"] })
      .then(products => products.filter(p => p.metadata?.legacy && !p.metadata.internal_only && p.handle!=='d4u-custom-jewelry-generic').map(p => {
        const legacy = p.metadata!.legacy as Record<string,unknown>
        return {...legacy,total_sales:legacy.total_sales ?? p.metadata!.total_sales,
          name:p.title,description:p.description,image:p.thumbnail,medusa_id:p.id,
          variants:p.variants.map(v=>({id:v.id,legacy_id:v.metadata?.legacy_id,title:v.title,requires_quote:v.metadata?.requires_quote}))}
      }))
    try {cachedCatalog=await pendingCatalog;cachedAt=Date.now()} finally {pendingCatalog=undefined}
  }
  const [data,taxonomy] = await Promise.all([
    storeProductDataById(db,cachedCatalog!.map(p=>p.medusa_id),action==='product' ? 'detail' : 'card'),getCategories(),
  ])
  let catalog: any[] = cachedCatalog!.filter(p=>data.has(p.medusa_id)).map(p=>projectStoreProduct(catalogPresentation(taxonomy.project(p)),data.get(p.medusa_id)!))
  if(action==="wishlist")return res.json({products:catalog.filter(p=>String(req.query.ids||"").split(',').includes(p.medusa_id))})
  if (action === "resolve_handle") {
    const found=catalog.find(p=>p.original_url && decodeURIComponent(p.original_url)===`/product/${String(req.query.handle)}/`)
    return found ? res.json({url:found.url}) : res.status(404).json({error:"Product not found"})
  }
  if (action === "product") {
    const found = catalog.find(p => String(p.id) === String(req.query.id))
    return found ? res.json(found) : res.status(404).json({ error: "Product not found" })
  }
  if (!["products", "products_by_date", "products_by_tags", "products_by_collection", "products_by_high_custom_name", "live_sale_products", "flash_sale_products"].includes(action)) return res.status(404).json({ error: "Unknown catalog action" })
  if (action === "live_sale_products" || action === "flash_sale_products") {
    const products=catalog.filter(p=>p.seckill_enabled&&Boolean(p.seckill?.for_live)===(action==='live_sale_products')).map(p=>({...p,seckill_price:p.price,total:p.seckill.total,sold:p.seckill.sold,end_ts:p.seckill.end_ts}))
    return res.json({products,max_pages:products.length?1:0,total:products.length})
  }
  if(action==='products_by_date'&&req.query.context==='d365_home_fresh_drops'){
    const products=freshDrops(catalog)
    return res.json({status:200,data:{products,max_pages:products.length?1:0,total:products.length,use_cache:false}})
  }
  const categories=String(req.query.category||req.query.category_ids||'').split(',').filter(Boolean)
  if (categories.length) catalog = catalog.filter(p => categories.some(c=>p.category_slugs.includes(c)||p.category_ids.includes(c)))
  const requestedTags = String(req.query.tags || "").split(",").filter(Boolean)
  if (requestedTags.length) catalog = catalog.filter(p => requestedTags.some(tag => p.tag_slugs.includes(tag) || p.tag_ids.includes(tag)))
  const collections=String(req.query.collections||'').split(',').filter(Boolean)
  if(collections.length)catalog=catalog.filter(p=>collections.some(c=>(p.brand_slugs||[]).includes(c)||(p.brand_ids||[]).includes(c)))
  if(action==='products_by_high_custom_name')catalog=catalog.filter(p=>p.category_slugs.includes('high-custom')&&p.categories.some(c=>c.name.trim().toLowerCase()===String(req.query.name||'').trim().toLowerCase()))
  const search = String(req.query.search || (action==='products_by_high_custom_name'?'':req.query.name) || "").trim().toLowerCase()
  if (search) catalog = catalog.filter(p => (p.name + " " + p.description).toLowerCase().includes(search))
  const sort = req.query.orderby
  if (sort === 'rating') {
    const ratings = new Map<string, {total: number; count: number}>()
    for (const {product_id, rating, parent_id} of await publicReviews('product-reviews')) {
      const value = Number(rating)
      if (parent_id || !(value >= 1 && value <= 5)) continue
      const id = String(product_id)
      const summary = ratings.get(id) ?? {total: 0, count: 0}
      summary.total += value
      summary.count += 1
      ratings.set(id, summary)
    }
    const average = (product: any) => {
      const current = ratings.get(product.medusa_id)
      const imported = ratings.get(String(product.id))
      const count = (current?.count ?? 0) + (imported?.count ?? 0)
      return count ? ((current?.total ?? 0) + (imported?.total ?? 0)) / count : 0
    }
    catalog.sort((a,b) => average(b) - average(a) || b.id-a.id)
  } else if (sort === 'price' || sort === 'price-desc') {
    catalog.sort((a,b) => {
      const x = legacyPrice(a.price), y = legacyPrice(b.price)
      return comparePrice(x,y,sort === 'price-desc') || (x === null ? 0 : b.id-a.id)
    })
  } else if (sort === 'popularity') {
    catalog.sort((a,b) => popularity(b.total_sales,b.favorites_count) - popularity(a.total_sales,a.favorites_count) || b.id-a.id)
  } else {
    catalog.sort((a,b) => sort === 'myshop_sort' || sort === 'menu_order' || ['products_by_tags','products_by_collection'].includes(action) ? b.sort-a.sort || b.id-a.id : String(b.created_at||'').localeCompare(String(a.created_at||''))||b.id-a.id)
  }
  const perPage = Math.max(1, Math.min(100, Number(req.query.per_page) || 20)), page = Math.max(1, Number(req.query.page) || 1)
  const result = { products: catalog.slice((page-1)*perPage, page*perPage), max_pages: Math.ceil(catalog.length/perPage), total: catalog.length, use_cache: false }
  return res.json(["products_by_date","products_by_tags","products_by_collection","products_by_high_custom_name"].includes(action) ? { status:200, data: result } : result)
}

import { saleHoldUsage } from '../modules/storefront-checkout/holds'
import { getVariantAvailability, QueryContext } from '@medusajs/framework/utils'
import type { MedusaContainer } from '@medusajs/framework/types'
import type { CatalogProductCard, CatalogProductsQuery, CatalogProductsResponse } from '../shared/contracts'
import { catalogOffer, priceAmount, standardVariant } from './storefront-pricing'
import { managementDb, publicReviews } from './store-management'

const majorPrice = new Intl.NumberFormat('en-US',{useGrouping:false,minimumFractionDigits:2,maximumFractionDigits:20})

type Candidate = { card: CatalogProductCard; rank: number; popularity: number }

function ratings(reviews: any[]) {
  const map = new Map<string,{sum:number; count:number}>()
  for (const review of reviews) {
    const stars = Number(review.rating)
    if (review.product_id == null || review.product_id === '' || review.parent_id || !(stars >= 1 && stars <= 5)) continue
    const key = String(review.product_id)
    const group = map.get(key) ?? {sum:0,count:0}
    group.sum += stars
    group.count++
    map.set(key,group)
  }
  return map
}

function catalogCandidates(products: any[], byProduct: ReturnType<typeof ratings>, currency: string, input: CatalogProductsQuery, now: number) {
  const candidates: Candidate[] = []
  for (const p of products) {
    const legacy = p.metadata?.legacy ?? {}
    const variants = p.variants ?? []
    if (input.legacy_collection && ![...(legacy.brand_slugs ?? []),...(legacy.brand_ids ?? [])].map(String).includes(input.legacy_collection)) continue
    if (input.tag && ![...(legacy.tag_slugs ?? []),...(p.tags ?? []).flatMap(t=>[t.id,t.value])].includes(input.tag)) continue
    if (input.q && ![p.title,p.description,...variants.map(v=>v.sku)].some(v=>v?.toLowerCase().includes(input.q!.toLowerCase()))) continue
    const handles: string[] = (p.categories ?? []).filter(c=>c.is_active && !c.is_internal).map(c=>c.handle).sort()
    const ready = !!(p.metadata?.is_ready_to_ship ?? legacy.is_ready_to_ship)
    if (input.feed === 'fresh' && (ready || handles.includes('ready-to-ship') || legacy.category_slugs?.includes('ready-to-ship'))) continue
    const priced = variants.flatMap(v=>{
      if (!standardVariant(v,p)) return []
      const price = priceAmount(v.calculated_price?.calculated_amount)
      if (price == null) return []
      const original = priceAmount(v.calculated_price?.original_amount)
      const offer = catalogOffer(p,v,price,currency,now)
      if (offer && p.quota_usage) {
        const usage = p.quota_usage.filter(h=>h.sale_version===offer.version)
        const productUsed = usage.reduce((n,h)=>n+Number(h.product_reserved),0)
        const variantUsed = usage.filter(h=>h.variant_id===v.id).reduce((n,h)=>n+Number(h.variant_reserved),0)
        offer.remaining = Math.max(0,Math.min((offer.productLimit ?? Infinity)-productUsed,(offer.variantLimit ?? Infinity)-variantUsed))
        offer.active = offer.active && offer.remaining>0
      }
      if (offer && !offer.active) return []
      const available = v.allow_backorder || (v.metadata?.source_stock_status !== 'outofstock' && (!v.manage_inventory || v.inventory_quantity > 0))
      return [{price,original,offer,available,id:v.id}]
    }).sort((a,b)=>a.price-b.price || a.id.localeCompare(b.id))
    const available = priced.filter(v=>v.available)
    const pool = available.length ? available : priced
    const first = pool[0]
    const offer = available.find(v=>v.offer?.active)?.offer
    if ((input.feed === 'flash' || input.feed === 'live') && (!offer || offer.live !== (input.feed === 'live'))) continue
    const ids = new Set<string>([p.id])
    if (legacy.id != null && legacy.id !== '') ids.add(String(legacy.id))
    const groups = Array.from(ids,id=>byProduct.get(id))
    const count = groups.reduce((n,g)=>n+(g?.count ?? 0),0)
    const thumbnail = p.thumbnail ?? null
    const rank = Number(legacy.sort ?? p.metadata?.menu_order ?? 0)
    const popularity = Number(legacy.total_sales ?? p.metadata?.total_sales ?? legacy.favorites_count ?? 0)
    candidates.push({rank:Number.isFinite(rank) ? rank : 0,popularity:Number.isFinite(popularity) ? popularity : 0,
      card:{id:p.id,handle:p.handle,title:p.title,subtitle:p.subtitle ?? null,thumbnail,
        hover_image:p.images?.find(img=>img.url && img.url !== thumbnail)?.url ?? null,
        currency_code:currency, from_price:first ? majorPrice.format(first.price) : null,
        compare_at_price:first?.original != null && first.original > first.price ? majorPrice.format(first.original) : null,
        has_price_range:new Set(pool.map(v=>v.price)).size > 1, is_ready_to_ship:ready,
        requires_quote:!priced.length && !variants.some(v=>standardVariant(v,p) && priceAmount(v.calculated_price?.calculated_amount) != null),
        in_stock:available.length > 0,
        sale:offer ? {active:true,is_live:offer.live,...(Number.isFinite(offer.end) && {ends_at:new Date(offer.end*1000).toISOString()}),
          ...(Number.isFinite(offer.remaining) && {remaining:offer.remaining})} : null,
        rating_avg:count ? groups.reduce((n,g)=>n+(g?.sum ?? 0),0)/count : null,review_count:count,category_handles:handles,
        created_at:new Date(p.created_at).toISOString()}})
  }
  return candidates
}

function paginate(candidates: Candidate[], input: CatalogProductsQuery): CatalogProductsResponse {
  candidates.sort((a,b)=>{
    const sort = input.feed === 'fresh' ? 'date' : input.sort ?? 'menu_order'
    let primary = 0
    if (sort === 'date') primary = b.card.created_at.localeCompare(a.card.created_at)
    if (sort === 'menu_order') primary = b.rank-a.rank
    if (sort === 'popularity') primary = b.popularity-a.popularity
    if (sort === 'rating') primary = (b.card.rating_avg ?? 0)-(a.card.rating_avg ?? 0)
    if (sort === 'price' || sort === 'price-desc') {
      const x = a.card.from_price, y = b.card.from_price
      primary = x === null || y === null ? Number(x === null)-Number(y === null) : (Number(x)-Number(y))*(sort==='price'?1:-1)
    }
    return primary || b.card.id.localeCompare(a.card.id)
  })
  const count = input.feed === 'fresh' ? Math.min(12,candidates.length) : candidates.length
  return {count,limit:input.limit,offset:input.offset,products:candidates.slice(input.offset,Math.min(count,input.offset+input.limit)).map(c=>c.card)}
}

export function catalogPage(products: any[], reviews: any[], currency: string, input: CatalogProductsQuery, now = Date.now()) {
  return paginate(catalogCandidates(products,ratings(reviews),currency,input,now),input)
}

export async function storefrontCatalog(scope: MedusaContainer, channels: string[], input: CatalogProductsQuery) {
  const db = managementDb()
  const region = (await db.query(`SELECT id,currency_code FROM region WHERE deleted_at IS NULL AND
    (CASE WHEN $1::text IS NULL THEN currency_code='usd' ELSE id=$1 END) ORDER BY created_at,id LIMIT 1`,[input.region_id ?? null])).rows[0]
  if (!region) return null
  const rows = (await db.query(`WITH RECURSIVE subtree(id) AS (
    SELECT id FROM product_category WHERE id=$2 AND deleted_at IS NULL AND is_active AND NOT is_internal
    UNION SELECT c.id FROM product_category c JOIN subtree s ON c.parent_category_id=s.id WHERE c.deleted_at IS NULL AND c.is_active AND NOT c.is_internal)
    SELECT p.id,array_agg(sc.sales_channel_id) AS channels FROM product p JOIN product_sales_channel sc
    ON sc.product_id=p.id AND sc.deleted_at IS NULL WHERE p.status='published' AND p.deleted_at IS NULL AND sc.sales_channel_id=ANY($1::text[])
    AND ($3::text IS NULL OR p.collection_id=$3) AND ($2::text IS NULL OR EXISTS
    (SELECT 1 FROM product_category_product pc JOIN subtree ON subtree.id=pc.product_category_id WHERE pc.product_id=p.id))
    GROUP BY p.id ORDER BY p.id`,[channels,input.category_id ?? null,input.collection_id ?? null])).rows
  const query = scope.resolve('query')
  const candidates: Candidate[] = []
  const reviewGroups = ratings(await publicReviews('product-reviews'))
  const now = Date.now()
  for (let i=0; i<rows.length; i+=250) {
    const batch = rows.slice(i,i+250)
    const {data} = await query.graph({entity:'product',filters:{id:batch.map(p=>p.id),status:'published'},pagination:{take:batch.length},
      fields:['sales_channels.id','id','handle','title','subtitle','description','thumbnail','created_at','metadata','images.url','categories.handle','categories.is_active','categories.is_internal',
        'tags.id','tags.value','options.id','options.title','variants.id','variants.title','variants.sku','variants.metadata','variants.options.value','variants.options.option_id',
        'variants.manage_inventory','variants.allow_backorder','variants.calculated_price.*'],
      context:{variants:{calculated_price:QueryContext({region_id:region.id,currency_code:region.currency_code})}}})
    for (const channel of channels) {
      const ids = new Set(batch.filter(p=>p.channels.includes(channel)).map(p=>p.id))
      const variants = data.filter(p=>ids.has(p.id)).flatMap(p=>p.variants ?? []).filter(v=>v?.manage_inventory)
      if (!variants.length) continue
      const stock = await getVariantAvailability(query,{variant_ids:variants.map(v=>v!.id),sales_channel_id:channel})
      for (const variant of variants as any[]) variant.inventory_quantity = Math.max(variant.inventory_quantity ?? 0,stock[variant.id]?.availability ?? 0)
    }
    const usage = await saleHoldUsage(db,batch.map(p=>p.id))
    const visible = data.filter(p=>p.sales_channels?.some(c=>c && channels.includes(c.id)))
      .map(p=>({...p,quota_usage:usage.filter(h=>h.product_id===p.id)}))
    candidates.push(...catalogCandidates(visible,reviewGroups,region.currency_code,input,now))
  }
  return paginate(candidates,input)
}

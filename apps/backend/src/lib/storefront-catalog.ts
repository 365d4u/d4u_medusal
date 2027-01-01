import { listProductSpecsByProductIds } from '../modules/customization/product-specs'
import { favoriteCounts, legacyFavorites, popularity } from '../modules/legacy-content/product-favorites'
import { calculatePricesPg } from './catalog/pg-pricing'
import type { Pool } from 'pg'
import { saleHoldUsage } from '../modules/storefront-checkout/holds'
import type { CatalogProductCard, CatalogProductDetail, CatalogProductsQuery, CatalogProductsResponse } from '../shared/contracts'
import { highCustomPinMediaUrl, storefrontProductVideoUrl } from '../shared/contracts'
import { sharedPool } from '../db/pool'
import type { HighCustomSelection } from './storefront-catalog-reads'
import { catalogMediaFields } from './storefront-catalog-media'
import { catalogRegion, hoverImages, priceBounds, productHeaders, productVariants, reviewBuckets, stockedVariants, variantCampaigns } from './storefront-catalog-reads'
import { catalogOffer, comparePrice, priceAmount, pricedVariants, publicQuotePricing, quoteOnlyProduct, standardVariant } from './storefront-pricing'

const majorPrice = new Intl.NumberFormat('en-US',{useGrouping:false,minimumFractionDigits:2,maximumFractionDigits:20})
type Region = { id: string; currency_code: string }
type Candidate = ReturnType<typeof candidate>

function finite(value: unknown) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function candidate(p: any) {
  const legacy = p.metadata?.legacy ?? {}
  const handles: string[] = p.category_handles ?? (p.categories ?? []).filter(c=>c.is_active && !c.is_internal).map(c=>c.handle)
  const reviewIds = new Set<string>([p.id])
  if (legacy.id != null && legacy.id !== '') reviewIds.add(String(legacy.id))
  return {
    product:p, id:String(p.id), createdAt:new Date(p.created_at).toISOString(), handles:handles.sort(),
    ready:(p.metadata?.is_ready_to_ship ?? legacy.is_ready_to_ship) === true,
    rank:finite(legacy.sort ?? p.metadata?.menu_order),
    sales:legacy.total_sales ?? p.metadata?.total_sales,
    favorites:legacyFavorites(p.favorites_count ?? legacy.favorites_count),
    reviewIds, reviewCount:0, rating:null as number | null, card:undefined as CatalogProductCard | undefined,
    variants:[] as CatalogProductDetail['variants'],
  }
}

function applyRatings(entries: Candidate[], buckets: any[]) {
  const groups = new Map<string,{sum:number; count:number}>()
  for (const review of buckets) {
    const stars = Number(review.rating)
    if (review.product_id == null || review.product_id === '' || !(stars >= 1 && stars <= 5)) continue
    const id = String(review.product_id)
    const group = groups.get(id) ?? {sum:0,count:0}
    group.sum += stars * review.n
    group.count += review.n
    groups.set(id,group)
  }
  for (const entry of entries) {
    let sum = 0, count = 0
    for (const id of entry.reviewIds) {
      const group = groups.get(id)
      if (group) { sum += group.sum; count += group.count }
    }
    entry.reviewCount = count
    entry.rating = count ? sum / count : null
  }
}

async function loadRatings(db: Pool, entries: Candidate[]) {
  const ids = new Set(entries.flatMap(e=>Array.from(e.reviewIds)))
  applyRatings(entries,await reviewBuckets(db,Array.from(ids)))
}

function fresh(entry: Candidate) {
  return !entry.ready && !entry.handles.includes('ready-to-ship') &&
    !entry.product.metadata?.legacy?.category_slugs?.includes('ready-to-ship')
}

function saleView(offer: ReturnType<typeof catalogOffer> | undefined): CatalogProductCard['sale'] {
  return offer?.active ? {active:true,is_live:offer.live,...(Number.isFinite(offer.end) && {ends_at:new Date(offer.end*1000).toISOString()}),
    ...(Number.isFinite(offer.remaining) && {remaining:offer.remaining})} : null
}

function productCard(entry: Candidate, variants: any[], holds: any[], currency: string, now: number,
  stock?: Set<string>, detail = false): CatalogProductCard {
  const p = entry.product
  const {hasStandardPrice, priced, channel, available} = pricedVariants(p,variants,holds,currency,now,stock)
  const pool = available.length ? available : priced
  const first = pool[0]
  const offer = available.find(v=>v.offer?.active)?.offer
  const requires_quote = p.product_spec ? quoteOnlyProduct(p) : !hasStandardPrice
  const thumbnail = p.thumbnail ?? null
  if (detail) entry.variants = priced.map(({v,price,original,offer,availableIn})=>({
    id:v.id,title:v.title,sku:v.sku,options:v.options.map(o=>({option_id:o.option_id,value:o.value})),
    price:majorPrice.format(price),compare_at_price:original != null && original>price ? majorPrice.format(original) : null,
    in_stock:availableIn(channel),sale:saleView(offer),
  }))
  const coverVideo = storefrontProductVideoUrl(p.catalog_cover_video ?? p.metadata?.catalog_cover_video)
  return {
    id:entry.id,sales_channel_id:channel,region_id:p.region_id,handle:p.handle, title:p.title, subtitle:p.subtitle ?? null, thumbnail,
    hover_image:p.images?.find(img=>img.url && img.url !== thumbnail)?.url ?? null,
    ...(!detail && {cover_video_url:coverVideo}),
    ...catalogMediaFields(p.metadata,thumbnail,coverVideo),
    currency_code:currency, from_price:first ? majorPrice.format(first.price) : null,
    compare_at_price:first?.original != null && first.original > first.price ? majorPrice.format(first.original) : null,
    has_price_range:new Set(pool.map(v=>v.price)).size > 1, is_ready_to_ship:entry.ready,
    requires_quote, custom_pricing:requires_quote ? publicQuotePricing(p.product_spec) : null, in_stock:available.length > 0,
    sale:saleView(offer),
    rating_avg:entry.rating,review_count:entry.reviewCount,favorites_count:entry.favorites,category_handles:entry.handles,created_at:entry.createdAt,
  }
}

function saleFeed(input: CatalogProductsQuery) {
  return input.feed === 'flash' || input.feed === 'live'
}

function selectPage(entries: Candidate[], input: CatalogProductsQuery) {
  const sort = input.feed === 'fresh' ? 'date' : input.sort ?? 'menu_order'
  if (saleFeed(input)) entries = entries.filter(e=>e.card?.sale?.is_live === (input.feed === 'live'))
  entries.sort((a,b)=>{
    let primary = 0
    if (sort === 'date') primary = b.createdAt.localeCompare(a.createdAt)
    if (sort === 'menu_order') primary = b.rank-a.rank
    if (sort === 'popularity') primary = popularity(b.sales,b.favorites)-popularity(a.sales,a.favorites)
    if (sort === 'rating') primary = (b.rating ?? 0)-(a.rating ?? 0)
    if (sort === 'price' || sort === 'price-desc') {
      primary = comparePrice(priceAmount(a.card!.from_price),priceAmount(b.card!.from_price),sort==='price-desc')
    }
    return primary || b.id.localeCompare(a.id)
  })
  // The homepage requests 12 fresh items. The shop needs the full filtered count to keep scrolling.
  return {count:entries.length,page:entries.slice(input.offset,input.offset+input.limit)}
}

export function catalogPage(products: any[], reviews: any[], currency: string, input: CatalogProductsQuery, now = Date.now()): CatalogProductsResponse {
  const entries = products.filter(p=>{
    if (input.exclude_product_ids?.includes(p.id)) return false
    const legacy = p.metadata?.legacy ?? {}
    if (input.legacy_collection && ![...(legacy.brand_slugs ?? []),...(legacy.brand_ids ?? [])].map(String).includes(input.legacy_collection)) return false
    if (input.tag && ![...(legacy.tag_slugs ?? []),...(p.tags ?? []).flatMap(t=>[t.id,t.value])].includes(input.tag)) return false
    return !input.q || [p.title,p.description,...(p.variants ?? []).map(v=>v.sku)].some(v=>v?.toLowerCase().includes(input.q!.toLowerCase()))
  }).map(candidate).filter(e=>input.feed !== 'fresh' || fresh(e))
  applyRatings(entries,reviews.filter(r=>r.status==='approved'&&!r.parent_id).map(r=>({...r,n:1})))
  for (const e of entries) {
    const variants = (e.product.variants ?? []).filter(v=>standardVariant(v,e.product))
    e.card = productCard(e,variants,e.product.quota_usage ?? [],currency,now)
  }
  const {count,page} = selectPage(entries,input)
  return {count,limit:input.limit,offset:input.offset,products:page.map(e=>e.card!)}
}

async function saleCandidates(db: Pool, entries: Candidate[], live: boolean, currency: string, now: number) {
  if (currency.toLowerCase() !== 'usd') return []
  entries = entries.filter(e=>!quoteOnlyProduct(e.product))
  const eligible = (sale: any) => !!sale?.enabled && !!sale.for_live === live &&
    !(Number(sale.end_ts)>0 && Number(sale.end_ts)*1000<=now) && priceAmount(sale.total)!==0
  const withoutCampaign = entries.filter(e=>e.product.metadata?.legacy?.seckill == null)
  const variantSales = await variantCampaigns(db,withoutCampaign.map(e=>e.id))
  const ids = new Set(variantSales.filter(v=>eligible(v.sale)).map(v=>v.product_id))
  return entries.filter(e=>eligible(e.product.metadata?.legacy?.seckill) || ids.has(e.id))
}

// Only an explicitly injected reader can override PG. A production request
// scope (including an Express fallback container) never resolves a module here.
type CatalogScope = object | undefined
type PricingReader = (ids: string[], context: { region_id: string; currency_code: string }) =>
  Promise<{ id: string; calculated_amount: number; original_amount: number | null }[]>

export async function catalogVariantBatch(scope: CatalogScope, db: Pool, products: {id:string;metadata?:any}[],
  channels: string[], region: Region, projection:'store'|'feed'='store') {
  const byProduct = new Map(products.map(p=>[p.id,p]))
  const rows = await productVariants(db,products.map(p=>p.id),projection)
  const variants = rows.filter(v=>v.price_set_id && standardVariant(v,byProduct.get(v.product_id)))
  const priceSets = Array.from(new Set<string>(variants.map(v=>v.price_set_id).filter(Boolean)))
  const managed = variants.filter(v=>v.manage_inventory && !v.allow_backorder).map(v=>v.id)
  const grouped = new Map<string,any[]>()
  const limited = new Set<string>()
  for (const v of variants) {
    const list = grouped.get(v.product_id) ?? []
    list.push(v)
    grouped.set(v.product_id,list)
    const campaign = byProduct.get(v.product_id)!.metadata?.legacy?.seckill
    const own = v.metadata?.catalog_pricing?.sale ?? v.metadata?.sale
    if ((campaign ?? own)?.enabled && (priceAmount(campaign?.total) != null || priceAmount(own?.total) != null)) limited.add(v.product_id)
  }
  const context = { region_id: region.id, currency_code: region.currency_code }
  const injected = (scope as { catalogPricing?: PricingReader } | undefined)?.catalogPricing
  // Quota membership depends on the SKU and campaign, not the price result.
  const [prices,stock,holds] = await Promise.all([
    priceSets.length ? (injected ? injected(priceSets, context) : calculatePricesPg(db, priceSets, context)) : [],
    stockedVariants(db,managed,channels),
    limited.size ? saleHoldUsage(db,Array.from(limited)) : [],
  ])
  const byPriceSet = new Map(prices.map(p=>[p.id,p] as const))
  for (const v of variants) v.calculated_price = byPriceSet.get(v.price_set_id)
  return {grouped,stock,holds,rows}
}

async function hydrateBatch(scope: CatalogScope, db: Pool, entries: Candidate[], channels: string[], region: Region, now: number, detail = false) {
  const {grouped,stock,holds} = await catalogVariantBatch(scope,db,entries.map(e=>e.product),channels,region)
  for (const e of entries) {
    e.card = productCard(e,grouped.get(e.id) ?? [],holds.filter(h=>h.product_id===e.id),region.currency_code,now,stock,detail)
  }
}

async function hydrate(scope: CatalogScope, db: Pool, entries: Candidate[], channels: string[], region: Region, now: number) {
  entries = entries.filter(e=>{
    if (!quoteOnlyProduct(e.product)) return true
    e.card = productCard(e,[],[],region.currency_code,now)
    return false
  })
  // Bound concurrent batches, including those that need stock and sale holds.
  const size = 250
  for (let i=0; i<entries.length; i+=2*size) {
    const work = [hydrateBatch(scope,db,entries.slice(i,i+size),channels,region,now)]
    if (i+size < entries.length) work.push(hydrateBatch(scope,db,entries.slice(i+size,i+2*size),channels,region,now))
    await Promise.all(work)
  }
}

async function pricePage(db: Pool, entries: Candidate[], region: Region, input: CatalogProductsQuery,
  load: (entries: Candidate[])=>Promise<void>, now: number) {
  const count = entries.length
  if (input.offset >= count) return {count,page:[] as Candidate[]}
  const end = Math.min(count,input.offset+input.limit)
  const priced = entries.filter(e=>!quoteOnlyProduct(e.product))
  if (priced.length <= Math.max(end,24)) {
    await load(entries)
    return selectPage(entries,input)
  }

  const descending = input.sort === 'price-desc'
  const bounds = await priceBounds(db,priced.map(e=>e.id),region.currency_code,descending)
  const ranked = entries.map(entry=>{
    const amount = bounds.get(entry.id)
    if (amount == null) entry.card = productCard(entry,[],[],region.currency_code,now)
    return {entry,bound:amount == null ? null : Number(majorPrice.format(amount))}
  }).sort((a,b)=>comparePrice(a.bound,b.bound,descending) || b.entry.id.localeCompare(a.entry.id))

  const first = ranked.slice(0,end).map(r=>r.entry)
  await load(first.filter(e=>!e.card))
  // The worst confirmed result in this prefix bounds the final cutoff.
  // Only a remaining product whose BEST possible rank beats it can enter
  // the requested page. Equal amounts use exactly the final ID tie-break.
  const cutoff = selectPage(first,{...input,offset:0,limit:end}).page[end-1]
  const cutoffPrice = priceAmount(cutoff.card!.from_price)
  const contenders = ranked.slice(end).filter(({entry,bound})=>
    (comparePrice(bound,cutoffPrice,descending) || cutoff.id.localeCompare(entry.id)) < 0).map(r=>r.entry)
  await load(contenders.filter(e=>!e.card))
  return {count,page:selectPage([...first,...contenders],input).page}
}

async function attachProductSpecs(db: Pool, entries: Candidate[]) {
  const specs = await listProductSpecsByProductIds(db, entries.map(e=>e.id))
  for (const entry of entries) entry.product.product_spec = specs.get(entry.id)
}

type CatalogRead = CatalogProductsResponse & {pinScopes?:Map<string,Set<string>>}
export async function highCustomProductCards(scope: CatalogScope, channels: string[], pins: HighCustomSelection): Promise<Pick<CatalogRead,'products'|'pinScopes'>> {
  const limit = pins.ids.length + pins.handles.length
  if (!limit) return {products:[]}
  const result = await readCatalog(scope,channels,{limit,offset:0},{...pins,includePinScopes:pins.category === null})
  if (!result) throw new Error('REGION_NOT_FOUND')
  return result
}

async function readCatalog(scope: CatalogScope, channels: string[], input: CatalogProductsQuery, pins?: HighCustomSelection): Promise<CatalogRead | null> {
  const db = sharedPool()
  const [region,headers] = await Promise.all([
    catalogRegion(db,input.region_id),
    productHeaders(db,channels,input,pins),
  ])
  if (!region) return null
  const now = Date.now()
  // The standard detail-video adapter normalizes dot segments and fragments.
  // Check original metadata first for pins, including legacy video fallbacks.
  if (pins) for (const {metadata} of headers) {
    for (const source of [metadata,metadata?.legacy]) {
      if (source?.video) source.video = highCustomPinMediaUrl(source.video)
    }
    const gallery = metadata?.legacy?.gallery_images
    if (Array.isArray(gallery)) {
      metadata.legacy.gallery_images = gallery.filter(item=>item?.type !== 'video' || highCustomPinMediaUrl(item.url))
    }
  }
  let entries = headers.map(p=>candidate({...p,region_id:region.id}))
  if (input.feed === 'fresh') entries = entries.filter(fresh)
  const rankByFavorites = input.feed !== 'fresh' && input.sort === 'popularity'
  const rankByRating = input.feed !== 'fresh' && input.sort === 'rating'
  const globalPrice = !input.feed && (input.sort === 'price' || input.sort === 'price-desc')
  // Price ranking and campaign eligibility depend on the override before pagination.
  const globalPricing = globalPrice || saleFeed(input)
  if (globalPricing) await attachProductSpecs(db,entries)
  if (saleFeed(input)) entries = await saleCandidates(db,entries,input.feed === 'live',region.currency_code,now)
  const load = (rows: Candidate[])=>hydrate(scope,db,rows,channels,region,now)
  // Popularity must rank and display the same snapshot, even across page boundaries.
  if (rankByFavorites) {
    const counts = await favoriteCounts(db,entries.map(e=>e.id))
    for (const entry of entries) entry.favorites = counts.get(entry.id) ?? entry.favorites
  }
  if (rankByRating) await loadRatings(db,entries)
  if (saleFeed(input)) await load(entries)
  const {count,page} = globalPrice ? await pricePage(db,entries,region,input,load,now) : selectPage(entries,input)
  const ids = page.map(e=>e.id)
  const [images,counts] = await Promise.all([
    hoverImages(db,ids),
    rankByFavorites ? undefined : favoriteCounts(db,ids),
    rankByRating ? undefined : loadRatings(db,page),
    globalPricing ? undefined : attachProductSpecs(db,page).then(()=>load(page)),
  ])
  const products = page.map(e=>({...e.card!,favorites_count:counts?.get(e.id) ?? e.favorites,
    hover_image:images.get(e.id) ?? null,rating_avg:e.rating,review_count:e.reviewCount}))
  const result:CatalogRead = {count,limit:input.limit,offset:input.offset,products}
  // Keep ancestry separate from the public cards and their direct category handles.
  if (pins?.includePinScopes) result.pinScopes = new Map(headers.map(p=>[p.id,new Set<string>(p.pin_scopes)]))
  return result
}

export class CatalogPricesChanged extends Error {}

// Batches can use different pooled connections. Compare every visible row
// version (including inserts, hard deletes and rule/list edits) on both sides
// of the read. A max(updated_at) stamp would miss overlapping transactions.
async function pricingRevision(db: Pool) {
  const tables = ['d4u_custom_product_spec','price','price_list','price_rule','price_list_rule','price_preference','price_set','product_variant_price_set']
  const columns = tables.map(table=>`(SELECT md5(string_agg(ctid::text||':'||xmin::text,',' ORDER BY ctid)) FROM ${table})`)
  const {rows:[row]} = await db.query(`SELECT ARRAY[${columns.join(',')}] AS revision`)
  return JSON.stringify(row.revision)
}

export async function storefrontCatalog(scope: CatalogScope, channels: string[], input: CatalogProductsQuery) {
  if (input.feed || (input.sort !== 'price' && input.sort !== 'price-desc')) return readCatalog(scope,channels,input)
  const db = sharedPool()
  let before = await pricingRevision(db)
  for (let attempt=0; attempt<2; attempt++) {
    const result = await readCatalog(scope,channels,input)
    const after = await pricingRevision(db)
    if (before === after) return result
    before = after
  }
  throw new CatalogPricesChanged()
}

export async function detailCard(scope: CatalogScope, db: Pool, header: any, channels: string[], region: Region) {
  // The detail images already have hoverImages' rank/id order. productCard
  // selects the first non-empty, non-cover URL before gallery normalization.
  const entry = candidate({...header,region_id:region.id,images:header.images.map(url=>({url}))})
  await Promise.all([loadRatings(db,[entry]),
    attachProductSpecs(db,[entry]).then(()=>hydrateBatch(scope,db,[entry],channels,region,Date.now(),true))])
  return {...entry.card!,rating_avg:entry.rating,review_count:entry.reviewCount,variants:entry.variants}
}

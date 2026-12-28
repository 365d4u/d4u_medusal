import type { CatalogFeedAuditItem, CatalogFeedExclusionReason, CatalogFeedSampleItem } from '../../shared/contracts'
import { internalProduct } from '../admin-product-status'
import {
  attributes, feedImages, itemTitle, plain, privateReference, retailVariant, usd, validId,
  type FeedCategory, type FeedProduct, type FeedVariant,
} from '../catalog-feed'
import { pricedVariants, quoteOnlyProduct } from '../storefront-pricing'
import { storefrontOrigin } from '../tracking/adapter'

export const feedOrigin = () => storefrontOrigin(process.env.ANALYTICS_STOREFRONT_ORIGIN)?.origin ?? 'https://www.365d4u.com'
const enabled = (flag:unknown) => /^(true|yes|1)$/i.test(String(flag).trim())
const groups: [RegExp,string][] = [
  [/\b(?:earrings?|studs?|hoops?)\b/i,'Earrings'],
  [/\b(?:bracelets?|bangles?)\b/i,'Bracelets'],
  [/\brings?\b/i,'Rings'],
  [/\bwatch(?:es)?\b/i,'Watches'],
  [/\b(?:necklaces?|pendants?|chains?|charms?|chokers?)\b/i,'Necklaces'],
]
const leaf = (s:string) => groups.find(([pattern])=>pattern.test(s.replaceAll('_',' ')))?.[1]
function taxonomy(p:FeedProduct, title:string) {
  const categories = p.categories.filter(c=>/^[a-z0-9][a-z0-9_-]{0,99}$/i.test(c.handle) &&
    !privateReference(c.handle) && plain(c.name,100))
  const byId = new Map((p.ancestors ?? []).map(c=>[c.id,c]))
  const primary = categories.find(c=>leaf(c.handle+' '+c.name)) ??
    categories.find(c=>!['ready-to-ship','high-custom'].includes(c.handle)) ?? categories[0]
  const path:string[] = []
  const seen = new Set<string>()
  for (let c:FeedCategory|undefined=primary; c && !seen.has(c.handle); c=c.parent_category_id ? byId.get(c.parent_category_id) : undefined) {
    seen.add(c.handle)
    const name = plain(c.name,100)
    if (name) path.unshift(name)
  }
  const match = leaf(primary?.handle ?? '') ?? leaf(path.slice().reverse().join(' ')) ?? leaf(title)
  return {
    google_product_category:'Apparel & Accessories > Jewelry'+(match ? ' > '+match : ''),
    product_type:path.join(' > ') || 'Jewelry',
    custom_label_1:primary?.handle ?? 'uncategorized',
  }
}

// Use the effective single-unit price before coupons (including active discounts)
// to assign price bands; item-level shipping is intentionally omitted from XML.
function offer(amount:number, price:string, sale_price?:string) {
  return {
    price,...(sale_price && {sale_price}),
    custom_label_2:amount<300 ? 'under_300' : amount<=1000 ? '300_to_1000' : 'over_1000',
    custom_label_3:sale_price ? 'on_sale' : 'regular',
  } as const
}

export interface Projection {
  custom: boolean
  items: CatalogFeedSampleItem[]
  exclusion?: CatalogFeedAuditItem
  /** Standard-only catalogs also exclude quotes with valid estimates. */
  quoteExclusion?: CatalogFeedAuditItem
}

export function project(p:FeedProduct, variants:FeedVariant[], now:number, stock?:Set<string>, holds:unknown[]=[], pinned=false):Projection {
  const title = plain(p.title,150)
  const issue = (reason:CatalogFeedExclusionReason,detail:string):CatalogFeedAuditItem =>
    ({product_id:p.id,handle:p.handle ?? '',title,reason,detail})
  const reject = (reason:CatalogFeedExclusionReason,detail:string):Projection =>
    ({custom:false,items:[],exclusion:issue(reason,detail)})
  if (internalProduct({...p, variants})) return reject('placeholder_custom_product','Reserved internal product or SKU')
  if (p.status!=='published' || p.deleted_at || !p.channel_ids.length || !validId(p.id) || !title)
    return reject('not_published','No public storefront listing with a safe identifier and title')
  if (!p.handle || !/^[A-Za-z0-9._-]{1,160}$/.test(p.handle) || /^\.{1,2}$/.test(p.handle) || privateReference(p.handle))
    return reject('missing_handle','Missing or unsafe product handle')
  const flags = [p.metadata,p.metadata?.legacy]
  const legacy = p.metadata?.legacy?.category_slugs
  const handles = p.category_handles.length || !Array.isArray(legacy) ? p.category_handles : legacy
  if (flags.some(f=>[f?.is_semi,f?.semi_deposit,f?.is_semi_custom,f?.semi_full_payment_only].some(enabled)) ||
      handles.some(h=>/^(?:semi[ _-]*custom|fullsemi)$/i.test(h)) || /deposit|semi[ _-]*custom/i.test(p.handle+' '+title))
    return reject('legacy_semi_custom','Semi-custom or deposit product')

  if (p.product_spec && !['standard','custom_quote'].includes(p.product_spec.pricing_mode))
    return reject('custom_quote_excluded','Unrecognized pricing mode')
  const isReadyToShip =
    flags.some(f=>enabled(f?.is_ready_to_ship)) || handles.includes('ready-to-ship')
  const legacyQuote = !isReadyToShip && (
    handles.some(h=>/^(?:full-custom|.+-personalized)$/i.test(h)) ||
    flags.some(f=>enabled(f?.requires_quote) || f?.pricing_mode==='custom_quote')
  )
  const custom = quoteOnlyProduct(p) || (!p.product_spec && legacyQuote)
  const quoteExclusion = custom ? issue('custom_quote_excluded','Standard-only catalog') : undefined
  const estimate = p.product_spec?.estimated_total_min_cents
  if (custom && (!estimate || !Number.isSafeInteger(estimate) || estimate<=0 || p.product_spec?.currency_code!=='usd'))
    return {custom,quoteExclusion,items:[],exclusion:issue('custom_missing_estimate','Missing positive USD minimum estimate')}
  const [image_link,...additional_image_links] = feedImages(p)
  if (!image_link) return {custom,quoteExclusion,items:[],exclusion:issue('missing_valid_image','No public HTTPS static image')}
  const isFeatured = pinned || flags.some(f=>enabled(f?.featured) || enabled(f?.is_featured))
  const base = {
    item_group_id:p.id,title,description:plain(p.description,5000) || title,
    link:feedOrigin()+'/product/'+encodeURIComponent(p.handle),image_link,additional_image_links,
    brand:'365D4U',condition:'new',identifier_exists:'no',...taxonomy(p,title),
    custom_label_4:isFeatured ? 'featured' : custom ? 'custom' : 'standard',
  } as const
  // Quote PDPs have no retail variants and accept made-to-order requests.
  if (custom) {
    const amount = estimate! / 100
    return {custom,quoteExclusion,items:[{...base,id:p.id,custom_label_0:'custom_jewelry',availability:'in_stock',
      ...offer(amount,amount.toFixed(2)+' USD')}]}
  }

  const retail = variants.filter(v=>retailVariant(v,p))
  if (variants.length && !retail.length && variants.every(v=>!retailVariant({...v,calculated_price:undefined},p)))
    return reject('legacy_semi_custom','No eligible non-deposit retail variant')
  const {priced,channel} = pricedVariants(p,retail,holds,'usd',now,stock)
  const offers = priced.flatMap(({v,price,original})=>{
    const active = usd(v.calculated_price?.calculated_amount)
    if (!active) return []
    const regular = original!=null && original>price ? usd(v.calculated_price.original_amount) : undefined
    const available = v.manage_inventory===false || v.allow_backorder===true ||
      (stock ? stock.has(channel+'/'+v.id) : v.inventory_quantity>0)
    return [{v,available,fields:offer(price,regular ?? active,regular ? active : undefined)}]
  })
  if (!offers.length) return reject('missing_usd_price','No active positive USD offer')
  return {custom,items:offers.map(({v,available,fields})=>{
    const attrs = attributes(v)
    return {...base,...fields,...attrs,id:v.id,custom_label_0:'ready_to_ship',
      title:offers.length>1 ? itemTitle(title,v,attrs) : title,availability:available ? 'in_stock' : 'out_of_stock'}
  })}
}

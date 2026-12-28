import { DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU, metaProductContentId, storefrontAmount, trackingText,
  type CatalogFeedItem, type CatalogFeedResponse } from '../shared/contracts'
import { mediaGallery } from './storefront-catalog-media'
import { hasNativeCategories, pricedVariants, quoteOnlyProduct, standardVariant } from './storefront-pricing'

type Flags = {
  internal_only?:unknown; d4u_generic_custom_product?:unknown; is_generic_fallback?:unknown; featured?:unknown; is_featured?:unknown
  is_ready_to_ship?: unknown; is_semi?: unknown; semi_deposit?: unknown; requires_quote?: unknown
  is_semi_custom?: unknown; semi_full_payment_only?: unknown
  product_classification?: unknown; category_slugs?: unknown; pricing_mode?: unknown
}
type Metadata = Flags & {legacy?: Flags & {seckill?: unknown; sale_price_list_id?: string}}
export type FeedProduct = {
  id: string; handle: string; title: string; description?: string | null; status: string; deleted_at?: unknown
  metadata?: Metadata | null; product_spec?: {pricing_mode:string; currency_code?:string; estimated_total_min_cents?:number|null} | null
  channel_ids: string[]; category_handles: string[]; categories: FeedCategory[]; ancestors?:FeedCategory[]
  thumbnail?: string | null; images: string[]; legacy_image?: string; gallery?: unknown
}
export type FeedCategory = {name:string;handle:string;id?:string;parent_category_id?:string|null}
export type FeedVariant = {
  id: string; title: string; sku?: string | null; deleted_at?: unknown
  metadata?: Metadata & {is_deposit?:boolean; catalog_pricing?: {title?:string; options?:Record<string,unknown>}; source_stock_status?: string}
  options: {value:string;option?:{title:string}}[]
  calculated_price?: {calculated_amount:unknown;original_amount?:unknown;currency_code?:string}
  manage_inventory: boolean; allow_backorder?: boolean; inventory_quantity?: number
}

const entities: Record<string,string> = {
  amp:'&',nbsp:' ',quot:'"',apos:"'",lt:'<',gt:'>',ndash:'–',mdash:'—',rsquo:'’',lsquo:'‘',rdquo:'”',ldquo:'“',
}
function decodeEntity(match: string, entity: string) {
  if (!entity.startsWith('#')) return entities[entity.toLowerCase()] ?? match
  const n = entity[1].toLowerCase()==='x' ? parseInt(entity.slice(2),16) : Number(entity.slice(1))
  return n<=0x10ffff ? String.fromCodePoint(n) : ' '
}

function limit(text:string, length:number) {
  return Array.from(text).slice(0,length).join('').trim()
}

// Plain text only. Leave ampersands and quotes for the final RSS serializer.
export function plain(raw: unknown, length: number) {
  if (typeof raw !== 'string') return ''
  const text = raw.slice(0,20000).replace(/&(#[0-9]{1,8}|#x[\da-f]{1,6}|[a-z]{2,10});/gi,decodeEntity)
    .replace(/<!--[\s\S]*?(?:-->|$)/g,' ')
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,' ')
    .replace(/<\/?[a-z!][^<>]*>/gi,' ')
    .replace(/[<>\x00-\x1f\x7f-\x9f\ud800-\udfff\ufffe\uffff]/gu,' ')
    .replace(/\s+/g,' ').trim()
  if (privateReference(text) || /\d(?:[ ().+-]{0,3}\d){8,}|https?:\/\/|\b(?:secret|token|password|api[_-]?key)\b\s*[:=]/i.test(text)) return ''
  try { return limit(trackingText(text,20000),length) } catch { return '' }
}

function custom(flags?: Flags | null) {
  return !!flags && ([flags.is_semi,flags.semi_deposit,flags.is_semi_custom,flags.semi_full_payment_only,flags.requires_quote]
    .some(v=>/^(?:1|true|yes)$/i.test(String(v).trim())) || flags.pricing_mode==='custom_quote' ||
    flags.product_classification==='physical_custom_jewelry')
}

const nonRetail = /deposit|custom[\s_-]*quote|semi[\s_-]*custom/i
const secretReference = /(?:^|[./_-])(?:secret|token|access_token|bearer|api_key|sk_live|sk_test)[_.=-]/i
export function privateReference(value:string) {
  return secretReference.test(value) || /(?:^|[^a-z0-9])\+?\d(?:[ .-]?\d){9,}(?![a-z0-9])/i.test(value)
}
export function validId(id:string) {
  // Merchant Center's stricter ID and group ID limit. Never truncate identifiers.
  return !!id && id.length<=50 && metaProductContentId(id)===id
}

export function feedEligible(p: FeedProduct) {
  const m = p.metadata, legacy = m?.legacy
  if (p.status!=='published' || p.deleted_at || !validId(p.id) || !p.channel_ids.length ||
      !p.handle || !/^[A-Za-z0-9._-]{1,160}$/.test(p.handle) || /^\.{1,2}$/.test(p.handle) || privateReference(p.handle) ||
      p.handle==='d4u-custom-jewelry-generic' || nonRetail.test(p.handle) || nonRetail.test(p.title) ||
      custom(m) || custom(legacy) || quoteOnlyProduct(p) ||
      (p.product_spec && p.product_spec.pricing_mode!=='standard')) return false
  const handles = hasNativeCategories(p) || p.product_spec
    ? [...p.category_handles,...p.categories.map(c=>c.handle)]
    : Array.isArray(legacy?.category_slugs) ? legacy.category_slugs : []
  if (handles.some(h=>/^(?:high-custom|semi-custom|full-custom|fullsemi|.+-personalized)$/i.test(h))) return false
  // Imports set a boolean, while catalog CLI products can have just the category.
  const ready = m?.is_ready_to_ship ?? legacy?.is_ready_to_ship
  return ready==null ? handles.includes('ready-to-ship') : ready===true
}

export function retailVariant(v: FeedVariant, p: FeedProduct) {
  const imported = v.metadata?.is_deposit === false ? undefined : v.metadata?.catalog_pricing
  const labels = [v.title,v.sku,imported?.title,...v.options.map(o=>o.value),...Object.values(imported?.options ?? {})]
  return !v.deleted_at && validId(v.id) && standardVariant(v,p) &&
    v.sku?.trim().toUpperCase()!==DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU &&
    !custom(v.metadata) && !custom(v.metadata?.legacy) && !labels.some(label=>nonRetail.test(String(label ?? ''))) &&
    (v.calculated_price?.currency_code ?? 'usd').toLowerCase()==='usd'
}

const jewelry = 'Apparel & Accessories > Jewelry'
const types: [RegExp,string][] = [
  [/\b(?:watch bands?|watch straps?)\b/i,'Watch Accessories > Watch Bands'],
  [/\bwatch(?:es)?\b/i,'Watches'], [/\b(?:earrings?|studs?|hoops?)\b/i,'Earrings'],
  [/\b(?:bracelets?|bangles?)\b/i,'Bracelets'], [/\brings?\b/i,'Rings'],
  [/\b(?:charms?|pendants?)\b/i,'Charms & Pendants'], [/\b(?:necklaces?|chains?|chokers?)\b/i,'Necklaces'],
  [/\banklets?\b/i,'Anklets'], [/\bjewelry sets?\b/i,'Jewelry Sets'],
]
function category(p:FeedProduct, title:string) {
  const names = p.categories.filter(c=>c.handle!=='ready-to-ship').map(c=>plain(c.name,100)).filter(Boolean)
  const match = (value:string) => types.find(([pattern])=>pattern.test(value))?.[1]
  const name = names.find(n=>match(n)) ?? names[0]
  const leaf = match(name ?? '') ?? match(title)
  return {
    google_product_category: leaf ? jewelry+' > '+leaf : jewelry,
    product_type: name ? 'Ready to Ship > '+name : 'Ready to Ship',
  }
}

export function attributes(v: FeedVariant) {
  const attrs: Pick<CatalogFeedItem,'size'|'color'|'material'> = {}
  for (const o of v.options) {
    const key = plain(o.option?.title,80).toLowerCase().replace(/[_-]+/g,' ')
    const value = plain(o.value,100)
    if (!value || /^(?:default(?: title)?|any|n\/a)$/i.test(value)) continue
    if (/\bcolou?r\b/.test(key)) attrs.color ??= value
    else if (/\b(?:material|metal)\b/.test(key)) attrs.material ??= value
    else if (/\b(?:size|length|width|diameter)\b/.test(key)) attrs.size ??= value
  }
  return attrs
}

export function itemTitle(base:string, v:FeedVariant, attrs:ReturnType<typeof attributes>) {
  let label = plain(v.title,80)
  if (!label || /^(?:default(?: title)?|full(?: payment)?)$/i.test(label)) label = limit(Object.values(attrs).join(' / '),80)
  if (!label || base.toLowerCase().includes(label.toLowerCase())) return base
  if (label.toLowerCase().startsWith(base.toLowerCase())) return label
  return limit(base,147-Array.from(label).length)+' – '+label
}

export function usd(amount:unknown) {
  if ((typeof amount!=='number' && typeof amount!=='string') || !(Number(amount)>0) || Number(amount)>Number.MAX_SAFE_INTEGER/100) return
  try { return storefrontAmount(amount)+' USD' } catch { return }
}

function publicImage(url:string) {
  if (url.length>2000 || !/\.(?:jpe?g|png|webp|gif|avif|tiff?|bmp)$/i.test(url)) return false
  try {
    const path = decodeURIComponent(new URL(url).pathname)
    // Public CDN filenames commonly contain camera dates or Unix timestamps.
    return !secretReference.test(path) && !/[@\\?#\x00-\x1f\x7f]|%[a-f0-9]{2}|\/(?:pending-(?:media|video)|medusa-private)\//i.test(path)
  } catch { return false }
}

export function feedImages(p:FeedProduct) {
  const gallery = Array.isArray(p.gallery) ? p.gallery.filter(i=>i?.type!=='video') : []
  return mediaGallery([p.thumbnail,...p.images,p.legacy_image,...gallery])
    .filter(m=>m.type==='image' && publicImage(m.url))
    .slice(0,11).map(m=>m.url)
}

export function feedItems(p:FeedProduct, variants:FeedVariant[], now:number, stock?:Set<string>, holds:unknown[]=[]): CatalogFeedItem[] {
  if (!feedEligible(p)) return []
  const title = plain(p.title,150)
  if (!title) return []
  const [image_link,...additional_image_links] = feedImages(p)
  if (!image_link) return []
  const description = plain(p.description,5000) || title+' — Ready-to-ship jewelry by 365D4U.'
  const link = 'https://www.365d4u.com/product/'+encodeURIComponent(p.handle)
  const classification = category(p,title)
  // Select the same channel as the anonymous PDP before applying feed-only exclusions.
  const {priced,channel} = pricedVariants(p,variants,holds,'usd',now,stock)
  const retail = priced.flatMap(row=>{
    const active = usd(row.v.calculated_price?.calculated_amount)
    return active && retailVariant(row.v,p) ? [{...row,active}] : []
  })
  const items: CatalogFeedItem[] = []
  for (const {v,price,original,availableIn,active} of retail) {
    const regular = original!=null && original>price ? usd(v.calculated_price.original_amount) : undefined
    const attrs = attributes(v)
    const sku = v.sku && !privateReference(v.sku) ? metaProductContentId(v.sku) : undefined
    items.push({
      id:v.id,item_group_id:p.id,title:retail.length>1 ? itemTitle(title,v,attrs) : title,description,
      link,image_link,additional_image_links,availability:availableIn(channel) ? 'in stock' : 'out of stock',
      price:regular ?? active,...(regular && {sale_price:active}),brand:'365D4U',condition:'new',
      ...classification,...attrs,...(sku && {sku}),
    })
  }
  return items
}

export function catalogFeed(items:CatalogFeedItem[], now:number): CatalogFeedResponse {
  const ordered = [...items].sort((a,b)=>a.id<b.id ? -1 : a.id>b.id ? 1 : 0)
  if (ordered.some((item,i)=>i>0 && item.id===ordered[i-1].id)) throw new Error('Duplicate catalog variant')
  return {generated_at:new Date(now).toISOString(),currency:'USD',item_count:ordered.length,
    product_count:new Set(ordered.map(i=>i.item_group_id)).size,
    id_scheme:{id:'variant_id',item_group_id:'product_id',content_type:'product'},items:ordered}
}

// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { purchaseSignals, type PurchaseSignal } from './tracking'
import { normalizeCustomProductPricingInput, type StoreCustomProductPricing } from './custom-product-pricing'
import { ContractValidationError } from './errors'
import type { WishlistResult } from './account'

export type CatalogSort = 'menu_order' | 'popularity' | 'rating' | 'date' | 'price' | 'price-desc'
export interface CatalogProductsQuery {
  ids?: string[]
  exclude_product_ids?: string[]
  q?: string
  category_id?: string
  collection_id?: string
  legacy_collection?: string
  tag?: string
  sort?: CatalogSort
  feed?: 'fresh' | 'flash' | 'live'
  region_id?: string
  limit: number
  offset: number
}
export interface CatalogProductCard {
  id: string
  sales_channel_id: string
  region_id: string
  handle: string
  title: string
  subtitle: string | null
  thumbnail: string | null
  hover_image: string | null
  /** Exclusive video for home, catalog/waterfall, wishlist and shared cards only.
   * Never add it to the product detail gallery or use it as the detail video. */
  cover_video_url?: string | null
  cover_video_width?: number | null
  cover_video_height?: number | null
  detail_video_width?: number | null
  detail_video_height?: number | null
  image_width?: number | null
  image_height?: number | null
  /** Detail media only. detail_video_width/height are aliases of video_width/height. */
  video_url: string | null
  video_width: number | null
  video_height: number | null
  currency_code: string
  from_price: string | null
  compare_at_price: string | null
  has_price_range: boolean
  is_ready_to_ship: boolean
  requires_quote: boolean
  /** Null for standard items. Quotes always carry public pricing, even without an estimate. */
  custom_pricing: StoreCustomProductPricing | null
  in_stock: boolean
  sale: { active: boolean; label?: string; ends_at?: string; remaining?: number; is_live?: boolean } | null
  rating_avg: number | null
  review_count: number
  favorites_count: number
  category_handles: string[]
  created_at: string
}
export interface CatalogProductsResponse { products: CatalogProductCard[]; count: number; limit: number; offset: number }

/** Public, plain-text Store projection. The XML serializer must escape each value once. */
export interface CatalogFeedItem {
  id: string
  item_group_id: string
  title: string
  description: string
  link: string
  image_link: string
  additional_image_links: string[]
  availability: 'in stock' | 'out of stock'
  price: string
  sale_price?: string
  brand: '365D4U'
  condition: 'new'
  google_product_category: string
  product_type: string
  color?: string
  size?: string
  material?: string
  sku?: string
}

export interface CatalogFeedResponse {
  generated_at: string
  currency: 'USD'
  item_count: number
  product_count: number
  id_scheme: {id:'variant_id'; item_group_id:'product_id'; content_type:'product'}
  items: CatalogFeedItem[]
}

export interface CatalogRegion {
  id: string
  name: string
  currency_code: string
  countries: {iso_2: string; display_name: string}[]
}
export interface CatalogContextResponse {
  region: CatalogRegion
  sales_channel_ids: string[]
  default_sales_channel_id: string
}
export interface CatalogProductDetail extends Omit<CatalogProductCard, 'cover_video_url'> {
  description: string
  specifications: string
  media: {type: 'image' | 'video'; url: string; width?: number | null; height?: number | null}[]
  options: {id: string; title: string; values: string[]}[]
  categories: {id: string; name: string; handle: string}[]
  tags: {id: string; value: string}[]
  variants: {
    id: string; title: string; sku: string | null
    options: {option_id: string; value: string}[]
    price: string; compare_at_price: string | null; in_stock: boolean
    sale: CatalogProductCard['sale']
  }[]
}
export type CatalogProductDetailResponse = {product: CatalogProductDetail; region: CatalogRegion} | {redirect_to: string}

export interface ActiveCartQuery { sales_channel_id?: string }
export type ActiveCartResponse<Cart = Record<string,unknown>> =
  | { cart_id: string; cart: Cart }
  | { cart_id: null; cart: null }

export interface CartMergeItem {
  item_id: string
  variant_id: string
  quantity: number
}
export interface CartMergeSummary {
  /** New lines and increments report only the quantity accepted from the guest cart. */
  added_items: CartMergeItem[]
  incremented_items: CartMergeItem[]
  clamped_items: (CartMergeItem & { requested_quantity: number; reason: 'stock' | 'sale' | 'order_limit' })[]
  dropped_items: { item_id: string; variant_id: string | null; quantity: number; reason: 'unavailable' | 'stock' | 'sale' | 'order_limit' }[]
}
/** Always adopt cart_id. A merge retains the member cart and retires the guest cart.
 * Retrying a retired guest ID as its owner returns the same cart with merged=false. */
export interface CartBindResponse<Cart = Record<string,unknown>> {
  cart_id: string
  cart: Cart
  merged: boolean
  merged_from_cart_id?: string | null
  merge_summary?: CartMergeSummary
}

export interface StorefrontCheckoutAttemptInput {
  cart_id: string
  provider_id: string
  cart_revision: string
  return_profile?: 'next_storefront'
}
export type CheckoutState = 'initiating' | 'awaiting_provider' | 'verifying' | 'completed' |
  'captured_order_pending' | 'declined' | 'cancelled' | 'expired'
export type CheckoutAction = { kind: 'paypal_redirect'; approval_url: string } |
  { kind: 'ocean_redirect'; method: 'Klarna' | 'Afterpay'; sandbox: boolean; approval_url: string } |
  { kind: 'ocean_embedded' | 'ocean_hosted'; method: 'Credit Card' | 'ApplePay'; sandbox: boolean; fields: Record<string, string> }
export interface StorefrontCheckoutAttemptView {
  safe_to_retry: boolean
  klarna_approved?: true
  afterpay_approved?: true
  attempt_ref: string
  capability_token?: string
  state: CheckoutState
  provider_id: string
  cart_id: string
  cart_revision: string
  amount: string
  currency_code: string
  expires_at: string
  action?: CheckoutAction
  order?: { tracking_purchases?: PurchaseSignal[]; id: string; display_id: string; total: string; currency_code: string; status: string }
  retry_after_seconds?: number
  failure_code?: string
}
export type StorefrontCheckoutCompleteResponse = StorefrontCheckoutAttemptView

const touchKeys = ['utm_source','utm_medium','utm_campaign','utm_term','utm_content','utm_adset','utm_id','fbclid','gclid','ttclid','landing_path','captured_at'] as const
type Touch = Partial<Record<typeof touchKeys[number], string>>
export interface AttributionV1 { first_touch?: Touch; last_touch?: Touch }

export class StorefrontInputError extends Error {}
function invalid(field: string): never { throw new StorefrontInputError('Invalid ' + field) }
function record(value: unknown, keys: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype,null].includes(Object.getPrototypeOf(value)) ||
      Object.keys(value).some(k => !keys.includes(k))) invalid('fields')
  return value as Record<string,unknown>
}
function string(value: unknown, key: string, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) invalid(key)
  return value.trim()
}
function integer(value: unknown, key: string, min: number, max: number) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) invalid(key)
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > max) invalid(key)
  return n
}
export function parseActiveCartQuery(value: unknown): ActiveCartQuery {
  const r = record(value,['sales_channel_id'])
  return r.sales_channel_id === undefined ? {} : {sales_channel_id:string(r.sales_channel_id,'sales_channel_id')}
}
export function parseCatalogProductsQuery(value: unknown): CatalogProductsQuery {
  const keys = ['q','category_id','collection_id','legacy_collection','tag','region_id'] as const
  const r = record(value,[...keys,'sort','feed','limit','offset','ids','exclude_product_ids'])
  const result: CatalogProductsQuery = { limit: r.limit === undefined ? 24 : integer(r.limit,'limit',1,100),
    offset: r.offset === undefined ? 0 : integer(r.offset,'offset',0,100000) }
  for (const k of keys) if (r[k] !== undefined) result[k] = string(r[k],k,k === 'q' ? 120 : 200)
  if (r.ids !== undefined) {
    if (typeof r.ids !== 'string' || r.ids.length > 6500) invalid('ids')
    const ids = r.ids.split(',')
    if (ids.length > 50 || ids.some(id=>!/^prod_[A-Za-z0-9_-]{1,120}$/.test(id))) invalid('ids')
    result.ids = [...new Set(ids)]
    if (r.limit === undefined) result.limit = result.ids.length
    if (r.region_id !== undefined) invalid('region_id')
  }
  if (r.exclude_product_ids !== undefined && r.exclude_product_ids !== '') {
    const raw = r.exclude_product_ids
    if (typeof raw !== 'string' || raw.length > 60 * 126) invalid('exclude_product_ids')
    const ids = raw.split(',')
    if (ids.length > 60 || ids.some(id=>!/^prod_[A-Za-z0-9_-]{1,120}$/.test(id))) invalid('exclude_product_ids')
    result.exclude_product_ids = [...new Set(ids)]
  }
  if (r.sort !== undefined) {
    if (!['menu_order','popularity','rating','date','price','price-desc'].includes(String(r.sort)) || typeof r.sort !== 'string') invalid('sort')
    result.sort = r.sort as CatalogSort
  }
  if (r.feed !== undefined) {
    if (r.feed !== 'fresh' && r.feed !== 'flash' && r.feed !== 'live') invalid('feed')
    result.feed = r.feed
  }
  return result
}
export function parseStorefrontCheckoutAttemptInput(value: unknown): StorefrontCheckoutAttemptInput {
  const r = record(value,['cart_id','cart_revision','provider_id','return_profile'])
  if (r.return_profile !== undefined && r.return_profile !== 'next_storefront') invalid('return_profile')
  return { cart_id: string(r.cart_id,'cart_id'), cart_revision: string(r.cart_revision,'cart_revision'),
    provider_id: string(r.provider_id,'provider_id'), return_profile: 'next_storefront' }
}
export function parseAttributionV1(value: unknown): AttributionV1 {
  const r = record(value,['first_touch','last_touch'])
  const result: AttributionV1 = {}
  for (const k of ['first_touch','last_touch'] as const) {
    if (r[k] === undefined) continue
    const input = record(r[k],touchKeys)
    const touch: Touch = {}
    for (const field of touchKeys) {
      if (input[field] === undefined) continue
      const raw = input[field]
      if (typeof raw !== 'string' || raw.length > (field === 'landing_path' ? 1024 : field === 'fbclid' ? 512 : 256)) invalid(field)
      const clean = raw.replace(/[\x00-\x1f\x7f-\x9f]/g,'').trim()
      if (field === 'fbclid' && !/^[a-zA-Z0-9_.-]{1,512}$/.test(raw)) invalid(field)
      if (field === 'landing_path') {
        let decoded: string
        try { decoded = decodeURIComponent(clean) } catch { return invalid(field) }
        if (!/^\/(?!\/)/.test(decoded) || /[%?#\\\x00-\x1f\x7f]/.test(decoded)) invalid(field)
        const path = new URL(decoded,'https://store.invalid').pathname
        if (path.startsWith('//') || /^\/(pay|payit|account|checkout|share-collection|invoices)(?:\/|$)/i.test(path)) invalid(field)
        touch[field] = path
        continue
      }
      if (field === 'captured_at' && (!/^\d{4}-\d\d-\d\dT/.test(clean) || !Number.isFinite(Date.parse(clean)))) invalid(field)
      touch[field] = clean
    }
    result[k] = touch
  }
  return result
}

/** Native money can contain trailing precision zeros even when JSON serializes to a number. */
export function storefrontAmount(value: unknown): string {
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(value))
  if (!match) throw new StorefrontInputError('Invalid payment amount')
  return match[1].replace(/^0+(?=\d)/,'')+'.'+(match[2] ?? '').padEnd(2,'0')
}

/** Hash this UTF-8 payload with SHA-256 (lowercase hex) for cart_revision. */
export function storefrontCartRevisionPayload(cart: {
  id: string; region_id: string; sales_channel_id: string; customer_id?: string | null; customer?: {id?:string} | null
  email?: string | null; currency_code: string; total: unknown
  shipping_address?: Record<string,unknown> | null; billing_address?: Record<string,unknown> | null
  items: {id:string;variant_id:string;quantity:unknown;unit_price:unknown}[]
  promotions?: {code:string | null}[]; shipping_methods: {shipping_option_id:string;amount:unknown}[]
}) {
  const address = (row?: Record<string,unknown> | null) => ['first_name','last_name','company','address_1','address_2','city','province','postal_code','country_code','phone'].map(k=>row?.[k] ?? '')
  const sorted = (rows: string[][]) => rows.sort((a,b)=>a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  return JSON.stringify([cart.id,cart.region_id,cart.sales_channel_id,cart.customer_id ?? cart.customer?.id ?? null,
    cart.email,cart.currency_code,storefrontAmount(cart.total),address(cart.shipping_address),address(cart.billing_address),
    sorted(cart.items.map(i=>[i.id,i.variant_id,String(Number(i.quantity)),storefrontAmount(i.unit_price)])),
    (cart.promotions ?? []).map(p=>p.code).filter((code): code is string=>typeof code==='string' && !!code.trim()).sort(),
    sorted(cart.shipping_methods.map(m=>[m.shipping_option_id,storefrontAmount(m.amount)]))])
}

function responseText(value: unknown, field: string) {
  if (typeof value !== 'string') invalid(field)
  return value
}
function timestamp(value: unknown, field: string) {
  const text = responseText(value,field)
  if (!Number.isFinite(Date.parse(text))) invalid(field)
  return text
}
function bool(value: unknown, field: string) {
  if (typeof value !== 'boolean') invalid(field)
  return value
}
function major(value: unknown, field: string) {
  const text = responseText(value,field)
  if (!/^\d+(?:\.\d+)?$/.test(text)) invalid(field)
  return text
}
export function storefrontHttpsUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || !/^https:\/\/[^/@?#]+(?:[/?#]|$)/i.test(value) ||
      /[\\\s\x00-\x1f\x7f]|%(?![\da-f]{2})/i.test(value)) return null
  try { return new URL(value) } catch { return null }
}

/** Newly published product videos must be public MP4 files. Imported gallery formats are separate. */
export function storefrontProductVideoUrl(value: unknown): string | null {
  if (typeof value !== 'string' || /[?#]/.test(value)) return null
  const url = storefrontHttpsUrl(value)
  if (!url || !['https://img.365d4u.com','https://img.3654u.top'].includes(url.origin) ||
      !value.startsWith(url.origin + '/') || !/\/[^/]+\.mp4$/i.test(url.pathname)) return null
  try {
    for (const segment of value.slice(url.origin.length + 1).split('/')) {
      const name = decodeURIComponent(segment)
      if (!name || name === '.' || name === '..' || /[/\\\x00-\x1f\x7f]|%[a-f\d]{2}/i.test(name)) return null
    }
  } catch { return null }
  return url.href
}

function videoDimension(value: unknown) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 8192 ? n : null
}

export function catalogVideoDimensions(width: unknown, height: unknown) {
  const video_width = videoDimension(width)
  const video_height = videoDimension(height)
  return video_width !== null && video_height !== null
    ? {video_width, video_height} : {video_width:null, video_height:null}
}

function parseCardPricing(value: unknown, requiresQuote: boolean): StoreCustomProductPricing | null {
  if (value == null && !requiresQuote) return null
  try {
    const pricing = normalizeCustomProductPricingInput(value ?? {pricing_mode:'custom_quote'})
    if (!requiresQuote || pricing.pricing_mode !== 'custom_quote') invalid('custom_pricing')
    return pricing
  } catch (error) {
    if (error instanceof ContractValidationError) invalid('custom_pricing')
    throw error
  }
}

function favoritesCount(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid('favorites_count')
  return value
}

export function parseWishlistResult(value: unknown): WishlistResult {
  const r = record(value,['ids','saved','favorites_count'])
  if (!Array.isArray(r.ids)) invalid('ids')
  const result: WishlistResult = {ids:r.ids.map(id=>string(id,'ids',128)),saved:bool(r.saved,'saved')}
  if (r.favorites_count !== undefined) result.favorites_count = favoritesCount(r.favorites_count)
  return result
}

export function parseCatalogProductCard(value: unknown): CatalogProductCard {
  const r = record(value,['id','sales_channel_id','region_id','handle','title','subtitle','thumbnail','hover_image','currency_code','from_price','compare_at_price',
    'cover_video_url','cover_video_width','cover_video_height','detail_video_width','detail_video_height','image_width','image_height','video_url','video_width','video_height','has_price_range','is_ready_to_ship','requires_quote','custom_pricing','in_stock','sale','rating_avg','review_count','favorites_count','category_handles','created_at'])
  const requires_quote = bool(r.requires_quote,'requires_quote')
  const custom_pricing = parseCardPricing(r.custom_pricing,requires_quote)
  const cover_video_url = r.cover_video_url == null ? null : storefrontProductVideoUrl(r.cover_video_url) ?? invalid('cover_video_url')
  const video_url = r.video_url == null ? null : storefrontHttpsUrl(r.video_url)?.href ?? invalid('video_url')
  const cover = catalogVideoDimensions(cover_video_url && r.cover_video_width,cover_video_url && r.cover_video_height)
  const image = catalogVideoDimensions(r.thumbnail && r.image_width,r.thumbnail && r.image_height)
  const detail = catalogVideoDimensions(video_url && r.video_width,video_url && r.video_height)
  let sale: CatalogProductCard['sale'] = null
  if (r.sale !== null) {
    const s = record(r.sale,['active','label','ends_at','remaining','is_live'])
    sale = {active:bool(s.active,'active')}
    if (s.label !== undefined) sale.label = responseText(s.label,'label')
    if (s.ends_at !== undefined) sale.ends_at = timestamp(s.ends_at,'ends_at')
    if (s.remaining !== undefined) sale.remaining = integer(s.remaining,'remaining',0,Number.MAX_SAFE_INTEGER)
    if (s.is_live !== undefined) sale.is_live = bool(s.is_live,'is_live')
  }
  const handles = r.category_handles
  if (!Array.isArray(handles)) invalid('category_handles')
  const rating = r.rating_avg
  if (rating !== null && !(typeof rating === 'number' && rating >= 1 && rating <= 5)) invalid('rating_avg')
  return {id:string(r.id,'id'),sales_channel_id:string(r.sales_channel_id,'sales_channel_id'),region_id:string(r.region_id,'region_id'),
    handle:responseText(r.handle,'handle'),title:responseText(r.title,'title'),
    subtitle:r.subtitle===null?null:responseText(r.subtitle,'subtitle'),thumbnail:r.thumbnail===null?null:responseText(r.thumbnail,'thumbnail'),
    hover_image:r.hover_image===null?null:responseText(r.hover_image,'hover_image'),currency_code:string(r.currency_code,'currency_code',3),
    ...(r.cover_video_url !== undefined && {cover_video_url}),
    ...(r.cover_video_width !== undefined && {cover_video_width:cover.video_width,cover_video_height:cover.video_height}),
    ...(r.image_width !== undefined && {image_width:image.video_width,image_height:image.video_height}),
    ...(r.detail_video_width !== undefined && {detail_video_width:detail.video_width,detail_video_height:detail.video_height}),
    video_url,...detail,
    from_price:r.from_price===null?null:major(r.from_price,'from_price'),compare_at_price:r.compare_at_price===null?null:major(r.compare_at_price,'compare_at_price'),
    has_price_range:bool(r.has_price_range,'has_price_range'),is_ready_to_ship:bool(r.is_ready_to_ship,'is_ready_to_ship'),
    requires_quote,custom_pricing,in_stock:bool(r.in_stock,'in_stock'),sale,rating_avg:rating,
    favorites_count:r.favorites_count === undefined ? 0 : favoritesCount(r.favorites_count),
    review_count:integer(r.review_count,'review_count',0,Number.MAX_SAFE_INTEGER),category_handles:handles.map(v=>responseText(v,'category_handles')),
    created_at:timestamp(r.created_at,'created_at')}
}
export function parseCatalogProductsResponse(value: unknown): CatalogProductsResponse {
  const r = record(value,['products','count','limit','offset'])
  if (!Array.isArray(r.products)) invalid('products')
  return {products:r.products.map(parseCatalogProductCard),count:integer(r.count,'count',0,Number.MAX_SAFE_INTEGER),
    limit:integer(r.limit,'limit',1,100),offset:integer(r.offset,'offset',0,100000)}
}
function parseAction(value: unknown): CheckoutAction {
  const kind = (value as {kind?:unknown} | null)?.kind
  if (kind === 'paypal_redirect') {
    const r = record(value,['kind','approval_url'])
    const approval_url = responseText(r.approval_url,'approval_url')
    let url: URL
    try { url=new URL(approval_url) } catch { return invalid('approval_url') }
    if (url.protocol !== 'https:' || url.username || url.password ||
      !['paypal.com','www.paypal.com','sandbox.paypal.com','www.sandbox.paypal.com'].includes(url.host)) invalid('approval_url')
    return {kind,approval_url}
  }
  if (kind === 'ocean_redirect') {
    const r = record(value,['kind','method','sandbox','approval_url'])
    const sandbox = bool(r.sandbox,'sandbox')
    const approval_url = responseText(r.approval_url,'approval_url')
    let url: URL
    try { url=new URL(approval_url) } catch { return invalid('approval_url') }
    if (url.protocol !== 'https:' || url.username || url.password ||
        url.host !== (sandbox ? 'test-secure.oceanpayment.com' : 'secure.oceanpayment.com')) invalid('approval_url')
    if (r.method !== 'Klarna' && r.method !== 'Afterpay') return invalid('method')
    return {kind,method:r.method,sandbox,approval_url}
  }
  const r = record(value,['kind','method','sandbox','fields'])
  if ((kind !== 'ocean_embedded' && kind !== 'ocean_hosted') ||
      (kind === 'ocean_hosted' && r.method !== 'ApplePay') ||
      (r.method !== 'Credit Card' && r.method !== 'ApplePay')) invalid('action')
  if (!r.fields || typeof r.fields !== 'object' || Array.isArray(r.fields)) invalid('fields')
  return {kind,method:r.method,sandbox:bool(r.sandbox,'sandbox'),
    fields:Object.fromEntries(Object.entries(r.fields).map(([k,v])=>[k,responseText(v,'fields')]))}
}
export function parseStorefrontCheckoutAttemptView(value: unknown): StorefrontCheckoutAttemptView {
  const r = record(value,['attempt_ref','capability_token','state','provider_id','cart_id','cart_revision','amount','currency_code','expires_at',
    'action','order','retry_after_seconds','failure_code','safe_to_retry','klarna_approved','afterpay_approved'])
  const state = string(r.state,'state')
  if (!['initiating','awaiting_provider','verifying','completed','captured_order_pending','declined','cancelled','expired'].includes(state)) invalid('state')
  const result: StorefrontCheckoutAttemptView = {attempt_ref:string(r.attempt_ref,'attempt_ref'),state:state as CheckoutState,
    safe_to_retry:bool(r.safe_to_retry,'safe_to_retry'),
    provider_id:string(r.provider_id,'provider_id'),cart_id:string(r.cart_id,'cart_id'),cart_revision:string(r.cart_revision,'cart_revision'),
    amount:major(r.amount,'amount'),currency_code:string(r.currency_code,'currency_code',3),expires_at:timestamp(r.expires_at,'expires_at')}
  for (const plan of ['klarna','afterpay'] as const) {
    const flag = `${plan}_approved` as const
    if (r[flag] === undefined) continue
    if (r[flag] !== true || result.provider_id !== `pp_oceanpayment-${plan}_oceanpayment` ||
        state !== 'verifying' || result.safe_to_retry || r.action !== undefined || r.order !== undefined) invalid(flag)
    result[flag] = true
  }
  if (r.capability_token !== undefined) result.capability_token = string(r.capability_token,'capability_token')
  if (r.failure_code !== undefined) result.failure_code = string(r.failure_code,'failure_code')
  if (r.retry_after_seconds !== undefined) result.retry_after_seconds = integer(r.retry_after_seconds,'retry_after_seconds',0,86400)
  if (r.action !== undefined) {
    if (state !== 'awaiting_provider') invalid('action')
    result.action = parseAction(r.action)
  }
  if (state === 'completed' || r.order !== undefined) {
    const o = record(r.order,['id','display_id','total','currency_code','status','tracking_purchases'])
    result.order = {...(o.tracking_purchases !== undefined && {tracking_purchases:purchaseSignals(o.tracking_purchases)}),id:string(o.id,'id'),display_id:string(o.display_id,'display_id'),total:major(o.total,'total'),
      currency_code:string(o.currency_code,'currency_code',3),status:string(o.status,'status')}
  }
  return result
}
export const parseStorefrontCheckoutCompleteResponse = parseStorefrontCheckoutAttemptView

/**
 * Decodes RFC 3986 unreserved percent-encoded octets (ALPHA / DIGIT / "-" / "." / "_" / "~")
 * while preserving path case and keeping reserved/non-ASCII octets percent-encoded in uppercase hex.
 */
export function normalizeUnreservedPercentEncoding(pathname: string): string {
  return pathname.replace(/%([0-9a-fA-F]{2})/g, (_, hex: string) => {
    const code = Number.parseInt(hex, 16)
    const isUnreserved =
      (code >= 0x41 && code <= 0x5a) || // A-Z
      (code >= 0x61 && code <= 0x7a) || // a-z
      (code >= 0x30 && code <= 0x39) || // 0-9
      code === 0x2d || // -
      code === 0x2e || // .
      code === 0x5f || // _
      code === 0x7e // ~
    return isUnreserved ? String.fromCharCode(code) : `%${hex.toUpperCase()}`
  })
}

export function normalizeComparableVideoUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const url = storefrontHttpsUrl(trimmed)
  if (!url) return null
  url.hash = ''
  return `${url.origin}${normalizeUnreservedPercentEncoding(url.pathname)}${url.search}`
}

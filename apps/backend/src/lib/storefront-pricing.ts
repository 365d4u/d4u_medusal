import { normalizeCustomProductPricingInput, type CustomProductPricingSpec } from '../shared/contracts'
import { isDeposit } from './catalog-pricing'
import { sha256 } from '../modules/payment-shared/security'

export function priceAmount(value: unknown): number | null {
  if (value == null || value === '') return null
  const amount = Number(value)
  return Number.isFinite(amount) && amount >= 0 ? amount : null
}

export function comparePrice(x: number | null, y: number | null, descending: boolean) {
  if (x === null || y === null) return Number(x === null)-Number(y === null)
  return descending ? y-x : x-y
}

export function hasNativeCategories(product:any): boolean {
  return !!(product.has_native_categories || product.category_handles?.length || product.categories?.length)
}

export function legacyHighCustom(product: any) {
  if (product.product_spec) return product.product_spec.pricing_mode === 'custom_quote'
  const metadata = product.metadata
  const ready = metadata?.is_ready_to_ship ?? metadata?.legacy?.is_ready_to_ship
  const legacySlugs = metadata?.legacy?.category_slugs
  return ready !== true && (product.is_high_custom === true || product.category_handles?.includes('high-custom') === true ||
    product.categories?.some(c=>c.handle === 'high-custom' && c.is_active !== false && !c.deleted_at) === true ||
    (!hasNativeCategories(product) && Array.isArray(legacySlugs) && legacySlugs.includes('high-custom')))
}

export function quoteOnlyProduct(product: any): boolean {
  if (product.product_spec) return product.product_spec.pricing_mode === 'custom_quote'
  return !!product.metadata?.requires_quote || legacyHighCustom(product)
}

export function publicQuotePricing(spec?: CustomProductPricingSpec | null) {
  return normalizeCustomProductPricingInput(spec ?? {pricing_mode:'custom_quote'})
}

export function importedStockAvailable(variant: {
  metadata?: Record<string,unknown> | null; manage_inventory?: boolean; allow_backorder?: boolean
}) {
  return variant.manage_inventory === true || variant.allow_backorder === true ||
    variant.metadata?.source_stock_status !== 'outofstock'
}

function depositValue(value: unknown) {
  return /^(?:first[\s_-]+)?deposit$/i.test(String(value ?? '').trim())
}

export function standardVariant(variant: any, product: any) {
  if (quoteOnlyProduct(product) || variant.metadata?.requires_quote) return false
  if (/(?:^|[\s/_|:-])(?:first[\s_-]+)?deposit(?:$|[\s/_|:-])/i.test(variant.sku ?? '')) return false
  const values = variant.options ?? []
  const options = Object.fromEntries(values.map(v => [
    v.option?.title ?? product.options?.find(o => o.id === v.option_id)?.title ?? '', v.value,
  ]))
  const depositTitle = (title:unknown) => String(title ?? '').split(/[\/|–—-]/).some(depositValue)
  if (depositTitle(variant.title) || values.some(v=>depositValue(v.value)) || isDeposit({title:variant.title,options})) return false
  // Only an explicit reclassification can retire an archive-only marker.
  // A generic native title alone does not prove the deposit was converted.
  if (variant.metadata?.is_deposit === false) return true
  const imported = variant.metadata?.catalog_pricing ?? {}
  return variant.metadata?.is_deposit !== true && !depositTitle(imported.title) &&
    !Object.values(imported.options ?? {}).some(depositValue) && !isDeposit(imported)
}

export function saleVersion(legacy: any, sale: any) {
  return sha256(JSON.stringify([legacy?.sale_price_list_id ?? null,sale?.version ?? null,sale?.end_ts ?? 0,
    sale?.price ?? null,!!sale?.for_live]))
}

export function catalogOffer(product: any, variant: any, price: number, currency: string, now = Date.now()) {
  const legacy = product.metadata?.legacy
  const campaign = legacy?.seckill
  const own = variant.metadata?.catalog_pricing?.sale ?? variant.metadata?.sale
  const sale = campaign ?? own
  if (!sale || (!campaign && !own?.enabled) || currency.toLowerCase() !== 'usd') return null
  const unit = priceAmount(own?.price ?? sale.price)
  const regular = priceAmount(variant.calculated_price?.original_amount)
  if (unit == null || unit !== price) return null
  const end = Math.min(...[own?.end_ts,campaign?.end_ts].map(Number).filter(x=>x>0),Infinity)
  const productLimit = priceAmount(campaign?.total)
  const variantLimit = priceAmount(own?.total)
  const remaining = Math.min(productLimit ?? Infinity, variantLimit ?? Infinity)
  const expired = !sale.enabled || end * 1000 <= now
  if ((expired || remaining === 0) && regular !== null &&
      priceAmount(variant.calculated_price?.calculated_amount) === regular) return null
  return {
    active: !expired && remaining > 0,
    expired,
    productLimit, variantLimit, remaining, end, live: !!sale.for_live,
    version: saleVersion(legacy,sale),
  }
}

// Share sale limits and the PDP choice of one fulfillable sales channel with the feed.
export function pricedVariants(p: any, variants: any[], holds: any[], currency: string, now: number, stock?: Set<string>) {
  let hasStandardPrice = false
  const priced = variants.flatMap(v=>{
    const price = priceAmount(v.calculated_price?.calculated_amount)
    if (price == null) return []
    hasStandardPrice = true
    const original = priceAmount(v.calculated_price?.original_amount)
    const offer = catalogOffer(p,v,price,currency,now)
    if (offer && holds.length) {
      const usage = holds.filter(h=>h.sale_version===offer.version)
      const productUsed = usage.reduce((n,h)=>n+Number(h.product_reserved),0)
      const variantUsed = usage.filter(h=>h.variant_id===v.id).reduce((n,h)=>n+Number(h.variant_reserved),0)
      offer.remaining = Math.max(0,Math.min((offer.productLimit ?? Infinity)-productUsed,(offer.variantLimit ?? Infinity)-variantUsed))
      offer.active = offer.active && offer.remaining>0
    }
    if (offer && !offer.active) return []
    const availableIn = (channel: string) => !!v.allow_backorder || (importedStockAvailable(v) &&
      (!v.manage_inventory || (stock ? stock.has(channel+'/'+v.id) : v.inventory_quantity > 0)))
    return [{price,original,offer,availableIn,v,id:v.id}]
  }).sort((a,b)=>a.price-b.price || a.id.localeCompare(b.id))
  const channel = p.preferred_channel_id ?? p.channel_ids?.find(id=>priced.some(v=>v.availableIn(id))) ??
    p.sales_channel_id ?? p.channel_ids?.[0]
  const available = priced.filter(v=>v.availableIn(channel))
  return {hasStandardPrice, priced, channel, available}
}

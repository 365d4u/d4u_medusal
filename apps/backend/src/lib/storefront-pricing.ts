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

export function legacyHighCustom(product: any) {
  const metadata = product.metadata
  const ready = metadata?.is_ready_to_ship ?? metadata?.legacy?.is_ready_to_ship
  const legacySlugs = metadata?.legacy?.category_slugs
  return ready !== true && (product.is_high_custom === true || product.category_handles?.includes('high-custom') === true ||
    product.categories?.some(c=>c.handle === 'high-custom' && c.is_active !== false && !c.deleted_at) === true ||
    (Array.isArray(legacySlugs) && legacySlugs.includes('high-custom')))
}

export function quoteOnlyProduct(product: any): boolean {
  if (product.product_spec) return product.product_spec.pricing_mode === 'custom_quote'
  return !!product.metadata?.requires_quote || legacyHighCustom(product)
}

export function publicQuotePricing(spec?: CustomProductPricingSpec | null) {
  return normalizeCustomProductPricingInput(spec ?? {pricing_mode:'custom_quote'})
}

export function importedStockAvailable(metadata: Record<string,unknown> | null | undefined, allowBackorder: boolean) {
  return metadata?.source_stock_status !== 'outofstock' || allowBackorder === true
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
  const imported = variant.metadata?.catalog_pricing ?? {}
  const depositTitle = [variant.title,imported.title].some(title=>String(title ?? '').split(/[\/|–—-]/).some(depositValue))
  return !depositTitle && !values.some(v=>depositValue(v.value)) &&
    !Object.values(imported.options ?? {}).some(depositValue) && !isDeposit({title:variant.title,options}) && !isDeposit(imported)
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
  const regular = priceAmount(variant.metadata?.catalog_pricing?.regular_price ?? variant.calculated_price?.original_amount)
  if (unit == null || unit !== price) return null
  const end = Math.min(...[own?.end_ts,campaign?.end_ts].map(Number).filter(x=>x>0),Infinity)
  const productLimit = priceAmount(campaign?.total)
  const variantLimit = priceAmount(own?.total)
  const remaining = Math.min(productLimit ?? Infinity, variantLimit ?? Infinity)
  const expired = !sale.enabled || end * 1000 <= now
  if (expired && regular === price) return null
  return {
    active: !expired && remaining > 0,
    expired,
    productLimit, variantLimit, remaining, end, live: !!sale.for_live,
    version: saleVersion(legacy,sale),
  }
}

import { isDeposit } from './catalog-pricing'
import { sha256 } from '../modules/payment-shared/security'

export function priceAmount(value: unknown): number | null {
  if (value == null || value === '') return null
  const amount = Number(value)
  return Number.isFinite(amount) && amount >= 0 ? amount : null
}

export function standardVariant(variant: any, product: any) {
  const options = Object.fromEntries((variant.options ?? []).map(v => [
    v.option?.title ?? product.options?.find(o => o.id === v.option_id)?.title ?? '', v.value,
  ]))
  const depositSegment = String(variant.title ?? '').split(/[\/|–—-]/).some(part=>part.trim().toLowerCase() === 'deposit')
  return !depositSegment && !product.metadata?.requires_quote && !variant.metadata?.requires_quote &&
    !isDeposit({ title: variant.title, options }) && !isDeposit(variant.metadata?.catalog_pricing ?? {})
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

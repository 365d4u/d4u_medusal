// The legacy "total" is the remaining promotional allocation, not lifetime stock.
export type Sale = {enabled?: boolean; price?: number|null; total?: number|null; sold?: number; end_ts?: number; for_live?: boolean}
export function activeSale(sale?: Sale, now=Date.now()) {
  return Boolean(sale?.enabled && (sale.total == null || sale.total > 0) && (!sale.end_ts || sale.end_ts * 1000 > now))
}
export function isDeposit(variant:any) {
  const options=variant.options||{}
  return Object.entries(options).some(([key,value])=>/payment/i.test(key)&&/deposit/i.test(String(value))) || /(?:^|\s\/\s)deposit(?:$|\s\/\s)/i.test(variant.title||'')
}
export function isSemiFullPaymentOnly(legacy?: Record<string, any> | null): boolean {
  if (!legacy || typeof legacy !== 'object') return false
  if (legacy.semi_full_payment_only !== undefined) return Boolean(legacy.semi_full_payment_only)
  return Boolean(legacy.full_payment_only)
}
export function variantPrice(variant:any, sale?:Sale, now=Date.now()) {
  const regular=Number(variant.regular_price ?? variant.price)
  if(isDeposit(variant))return regular
  const own=variant.sale||{}
  const price=own.price ?? sale?.price
  if(activeSale({...sale,total:own.total ?? sale?.total,end_ts:own.end_ts||sale?.end_ts},now)&&Number(price)>0)return Number(price)
  const standard=Number(variant.sale_price)
  if(standard>0 && standard<regular && (!variant.sale_from || variant.sale_from*1000<=now) && (!variant.sale_to || variant.sale_to*1000>now))return standard
  return regular
}
export function catalogPresentation(product:any, now=Date.now()) {
  const all=product.pricing_variants||product.variants||[]
  const available=all.filter((v:any)=>Number.isFinite(Number(v.regular_price ?? v.price))&&(v.regular_price ?? v.price)!=null)
  const full=available.filter((v:any)=>!isDeposit(v)),pool=full.length?full:available
  const sale=product.seckill
  const enabled=activeSale(sale,now)
  const prices=pool.map((v:any)=>variantPrice(v,sale,now))
  const regular=pool.map((v:any)=>Number(v.regular_price ?? v.price))
  return {...product,price:prices.length?Math.min(...prices).toFixed(2):product.price,
    regular_price:regular.length?Math.max(...regular).toFixed(2):product.regular_price,
    tags:(product.tags||[]).map((t:any)=>({...t,type:Number(t.type??t.display_type??0)})),
    seckill_enabled:enabled,seckill:sale?{...sale,active:enabled?1:0,now_ts:Math.floor(now/1000)}:undefined}
}
export function freshDropsWeight(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}
export function freshDrops(products:any[]) {
  return products.filter(p=>!p.is_ready_to_ship&&!(p.category_slugs||[]).includes('ready-to-ship'))
    .sort((a,b)=>freshDropsWeight(b.fresh_drops_weight)-freshDropsWeight(a.fresh_drops_weight) ||
      String(b.created_at||'').localeCompare(String(a.created_at||''))||b.id-a.id).slice(0,12)
}
export function homepageReviews(reviews:any[],random=Math.random){
 const pool=reviews.filter(r=>String(r.review_date||'')>='2025-01-01'&&(r.media||[]).some((m:any)=>['image','video'].includes(m.type)&&m.url))
 for(let i=pool.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[pool[i],pool[j]]=[pool[j],pool[i]]}
 return pool.slice(0,10)
}

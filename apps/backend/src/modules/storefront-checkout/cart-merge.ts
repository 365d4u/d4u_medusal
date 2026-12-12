import type { MedusaContainer } from '@medusajs/framework/types'
import type { CartMergeSummary } from '../../shared/contracts'
import { highCustomProducts } from '../../lib/storefront-categories'
import type { Connection } from '../customization/store'
import { checkoutVariants } from './cart'
import { CheckoutError } from './database'
import { checkStandardItem, saleHoldUsage } from './holds'

// The Store bag quantity selector allows 20 per SKU. Metadata splits do
// not give a second stock allocation, order allowance or campaign quota.
const maxPerOrder = 20
type Line = {
  id: string; cart_id: string; variant_id: string | null; product_id: string | null
  quantity: number; compatibility: string; is_custom_price: boolean
}
type Group = { line: Line; existing: number; requested: number }
type Context = { id: string; currency_code: string; sales_channel_id: string; region_id: string | null; customer: unknown }
type Rejection = CartMergeSummary['dropped_items'][number]['reason']

export async function planCartMerge(db: Connection, scope: MedusaContainer, member: Context, guestId: string) {
  // PostgreSQL jsonb canonicalizes object key order, including nested customizations.
  // Keep the member line ID when possible, and allocate scarce units in stable order.
  const {rows} = await db.query<Line>(`SELECT id,cart_id,variant_id,product_id,quantity,is_custom_price,
      jsonb_build_array(variant_id,product_id,coalesce(metadata,'{}'::jsonb),is_discountable,is_giftcard,requires_shipping)::text AS compatibility
    FROM cart_line_item WHERE cart_id=ANY($1::text[]) AND deleted_at IS NULL
    ORDER BY (cart_id=$2) DESC,created_at,id FOR UPDATE`,[[member.id,guestId],member.id])
  const summary: CartMergeSummary = {added_items:[],incremented_items:[],clamped_items:[],dropped_items:[]}
  const groups = new Map<string,Group>()
  function drop(line: Line, reason: Rejection, quantity = line.quantity) {
    summary.dropped_items.push({item_id:line.id,variant_id:line.variant_id,quantity,reason})
  }
  for (const line of rows) {
    if (!line.variant_id || !line.product_id || line.is_custom_price || !Number.isSafeInteger(line.quantity) || line.quantity < 1) {
      drop(line,'unavailable')
      continue
    }
    const group = groups.get(line.compatibility) ?? {line,existing:0,requested:0}
    group.requested += line.quantity
    if (line.cart_id === member.id) group.existing += line.quantity
    groups.set(line.compatibility,group)
  }
  const ids = [...new Set([...groups.values()].map(g=>g.line.variant_id!))]
  if (!ids.length) return {summary, changes:[], hasMemberItems:false}
  const {variants,stock,managed} = await checkoutVariants(scope,member,ids)
  const products = [...new Set([...variants.values()].map(v=>v.product_id!))]
  const bespoke = await highCustomProducts(db,products)
  const holds = await saleHoldUsage(db,products)
  const productUsage = new Map<string,number>()
  const variantUsage = new Map<string,number>()
  const changes: {id:string; quantity:number}[] = []
  let hasMemberItems = false

  for (const {line,existing,requested} of groups.values()) {
    const id = line.variant_id!, productId = line.product_id!
    const variant = variants.get(id)
    if (!variant || variant.product_id !== productId || !variant.product?.sales_channels?.some(c=>c?.id===member.sales_channel_id)) {
      drop(line,'unavailable',requested)
      continue
    }
    let offer: ReturnType<typeof checkStandardItem>
    try {
      const price = (variant as {calculated_price?:{calculated_amount?:unknown}}).calculated_price
      offer = checkStandardItem({variant,quantity:requested,unit_price:price?.calculated_amount,
        product:{...variant.product,is_high_custom:bespoke.has(productId)}},member.currency_code)
    } catch (err) {
      if (!(err instanceof CheckoutError)) throw err
      if (err.code==='SALE_QUOTA_EXHAUSTED') summary.clamped_items.push({
        item_id:line.id,variant_id:id,quantity:0,requested_quantity:requested,reason:'sale',
      })
      drop(line,err.code.startsWith('SALE_') ? 'sale' : 'unavailable',requested)
      continue
    }
    const used = variantUsage.get(id) ?? 0
    let limit = maxPerOrder - used
    let reason: CartMergeSummary['clamped_items'][number]['reason'] = 'order_limit'
    if (managed.includes(id)) {
      const available = Number(stock[id]?.availability ?? 0)
      const free = Number.isFinite(available) ? Math.floor(available) - used : 0
      if (free < limit) { limit = free; reason = 'stock' }
    }
    if (offer) {
      const campaign = holds.filter(h=>h.product_id===productId && h.sale_version===offer.version)
      const reserved = campaign.reduce((n,h)=>n+Number(h.product_reserved),0)
      const reservedSku = campaign.filter(h=>h.variant_id===id).reduce((n,h)=>n+Number(h.variant_reserved),0)
      const free = Math.floor(Math.min((offer.productLimit ?? Infinity) - reserved - (productUsage.get(productId) ?? 0),
        (offer.variantLimit ?? Infinity) - reservedSku - used))
      if (free < limit) { limit = free; reason = 'sale' }
    }
    const quantity = Math.max(0,Math.min(limit,requested))
    const item = {item_id:line.id,variant_id:id,quantity}
    if (quantity < requested) summary.clamped_items.push({...item,requested_quantity:requested,reason})
    if (!quantity) { drop(line,reason,requested); continue }
    changes.push({id:line.id,quantity})
    if (existing) hasMemberItems = true
    if (quantity > existing) {
      if (existing) summary.incremented_items.push({...item,quantity:quantity-existing})
      else summary.added_items.push(item)
    }
    variantUsage.set(id,used+quantity)
    if (offer) productUsage.set(productId,(productUsage.get(productId) ?? 0)+quantity)
  }
  return {summary,changes,hasMemberItems}
}

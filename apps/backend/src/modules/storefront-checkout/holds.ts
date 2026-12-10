import { randomUUID } from 'node:crypto'
import type { Connection } from '../customization/store'
import { catalogOffer, priceAmount, standardVariant } from '../../lib/storefront-pricing'
import { CheckoutError } from './database'

export function checkStandardItem(item: any, currency: string) {
  const v = item.variant, p = item.product
  const price = priceAmount(item.unit_price)
  const current = priceAmount(v?.calculated_price?.calculated_amount)
  if (!p || p.status !== 'published' || !v || !standardVariant(v,p) || price == null || current == null ||
      !Number.isSafeInteger(Number(item.quantity)) || Number(item.quantity) < 1)
    throw new CheckoutError(409,'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT')
  const offer = catalogOffer(p,v,price,currency)
  if (offer?.expired) throw new CheckoutError(409,'SALE_EXPIRED')
  if (offer && !offer.active) throw new CheckoutError(409,'SALE_QUOTA_EXHAUSTED')
  if (current !== price) throw new CheckoutError(409,'CART_CHANGED')
  if (v.metadata?.source_stock_status === 'outofstock' && !v.allow_backorder)
    throw new CheckoutError(409,'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT')
  return offer
}

export async function reserveSales(db: Connection, cart: any, attemptId: string, expires: Date, standard = true) {
  const lines = [...cart.items].sort((a,b)=>a.product_id.localeCompare(b.product_id) || a.variant_id.localeCompare(b.variant_id))
  // Re-read the mutable remaining quantity under the same row lock as catalog-paid.
  const limited = lines.filter(item=>{
    const offer = standard ? checkStandardItem(item,cart.currency_code) : catalogOffer(item.product,item.variant,Number(item.unit_price),cart.currency_code)
    return offer && (offer.productLimit != null || offer.variantLimit != null)
  })
  const grouped = new Map<string,any>()
  for (const item of limited) {
    const old = grouped.get(item.variant_id)
    grouped.set(item.variant_id,{...item,quantity:Number(item.quantity)+(old?.quantity ?? 0)})
  }
  for (const item of grouped.values()) {
    const {rows:[product]} = await db.query('SELECT metadata FROM product WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[item.product_id])
    const {rows:[variant]} = await db.query('SELECT metadata FROM product_variant WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[item.variant_id])
    if (!product || !variant) throw new CheckoutError(409,'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT')
    const offer = catalogOffer(product,variant,Number(item.unit_price),cart.currency_code)
    if (!offer || offer.expired) throw new CheckoutError(409,'SALE_EXPIRED')
    if (!standard) {
      // The native workflow deletes the previous session before replacing it.
      // Reuse this cart's allocation after a confirmed native deletion.
      await db.query(`UPDATE d4u_catalog_sale_hold h SET status='released',updated_at=now()
        WHERE cart_id=$1 AND product_id=$2 AND status='held' AND attempt_id<>$3 AND starts_with(attempt_id,'native:')
        AND NOT EXISTS (SELECT 1 FROM payment_session s WHERE 'native:'||s.id=h.attempt_id AND s.deleted_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM d4u_content_record r WHERE r.key='ocean-receipt:'||substr(h.attempt_id,8)
          AND r.payload->>'payment_status'='1' AND r.deleted_at IS NULL)`,[cart.id,item.product_id,attemptId])
    }
    const usage = await saleHoldUsage(db,[item.product_id],attemptId,item.variant_id)
    const campaign = usage.filter(h=>h.sale_version===offer.version)
    const productUsed = campaign.reduce((sum,h)=>sum+Number(h.product_reserved),0)
    const variantUsed = campaign.filter(h=>h.variant_id===item.variant_id).reduce((sum,h)=>sum+Number(h.variant_reserved),0)
    if ((offer.productLimit != null && productUsed+item.quantity > offer.productLimit) ||
        (offer.variantLimit != null && variantUsed+item.quantity > offer.variantLimit)) throw new CheckoutError(409,'SALE_QUOTA_EXHAUSTED')
    await db.query(`INSERT INTO d4u_catalog_sale_hold(id,product_id,variant_id,sale_version,cart_id,attempt_id,quantity,status,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'held',$8) ON CONFLICT(attempt_id,variant_id) DO NOTHING`,
      [randomUUID(),item.product_id,item.variant_id,offer.version,cart.id,attemptId,item.quantity,expires])
  }
}

export async function saleHoldUsage(db: Connection, productIds: string[], attemptId: string | null = null, variantId: string | null = null) {
  // Product remaining is decremented by catalog-paid. Variant limits come
  // from imported campaign metadata and therefore always count conversions.
  const {rows} = await db.query(`SELECT h.product_id,h.variant_id,h.sale_version,sum(h.quantity) AS variant_reserved,
    coalesce(sum(h.quantity) FILTER (WHERE h.status='held' OR paid.id IS NULL),0) AS product_reserved
    FROM d4u_catalog_sale_hold h LEFT JOIN d4u_storefront_checkout_attempt a ON a.id=h.attempt_id AND a.deleted_at IS NULL
    LEFT JOIN order_cart oc ON h.cart_id=oc.cart_id AND oc.deleted_at IS NULL
    LEFT JOIN d4u_content_record paid ON paid.key='catalog-paid:'||oc.order_id AND paid.deleted_at IS NULL
    WHERE h.product_id=ANY($1::text[]) AND h.deleted_at IS NULL
    AND ($2::text IS NULL OR h.attempt_id<>$2 OR h.variant_id<>$3)
    AND (h.status='held' AND (h.expires_at>now() OR a.state='verifying') OR h.status='converted')
    GROUP BY h.product_id,h.variant_id,h.sale_version`,[productIds,attemptId,variantId])
  return rows
}

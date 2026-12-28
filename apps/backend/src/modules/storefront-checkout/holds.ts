import { oceanCapturedSql } from '../payment-shared/ocean-finality'
import { randomUUID } from 'node:crypto'
import type { Connection } from '../customization/store'
import { catalogOffer, importedStockAvailable, priceAmount, standardVariant } from '../../lib/storefront-pricing'
import { CheckoutError } from './database'

export const verificationGraceMs = 5 * 60_000
export const lostSaleHold = 'SALE_HOLD_RECONCILIATION_REQUIRED'

// Serialize a conversion with another cart reserving the last unit at expiry.
// catalog-paid takes product locks before the attempt and hold locks as well.
export async function lockHeldSaleProducts(db: Connection, ref: string) {
  await db.query(`SELECT p.id FROM product p WHERE p.id IN (
    SELECT h.product_id FROM d4u_catalog_sale_hold h JOIN d4u_storefront_checkout_attempt a ON a.id=h.attempt_id
    WHERE a.attempt_ref=$1 AND h.status IN ('held','expired','released') AND h.deleted_at IS NULL
  ) ORDER BY p.id FOR UPDATE`,[ref])
}

// A late debit can use an unsold unit, but cannot displace a newer reservation.
// Callers take product locks in order before locking the attempt.
async function reclaimExpired(db:Connection,attemptId:string) {
  const stale=await db.query(`SELECT 1 FROM d4u_catalog_sale_hold WHERE attempt_id=$1 AND deleted_at IS NULL
    AND (status IN ('expired','released') OR (status='held' AND expires_at<=statement_timestamp())) LIMIT 1`,[attemptId])
  if (!stale.rows.length) return
  const {rows}=await db.query(`SELECT h.*,p.metadata AS product_meta,v.metadata AS variant_meta
    FROM d4u_catalog_sale_hold h JOIN product p ON p.id=h.product_id AND p.deleted_at IS NULL
    JOIN product_variant v ON v.id=h.variant_id AND v.deleted_at IS NULL
    WHERE h.attempt_id=$1 AND h.deleted_at IS NULL AND (h.status IN ('expired','released') OR
      (h.status='held' AND h.expires_at<=statement_timestamp())) ORDER BY h.product_id,h.variant_id FOR UPDATE OF h,v`,[attemptId])
  for (const h of rows) {
    const v=h.variant_meta
    const price=priceAmount(v?.catalog_pricing?.sale?.price ?? v?.sale?.price ?? h.product_meta?.legacy?.seckill?.price)
    if (price===null || price===undefined) continue
    const offer=catalogOffer({metadata:h.product_meta},{metadata:v},price,'usd')
    if (!offer || offer.version!==h.sale_version) continue
    const usage=(await saleHoldUsage(db,[h.product_id],attemptId,h.variant_id)).filter(r=>r.sale_version===h.sale_version)
    const product=usage.reduce((n,r)=>n+Number(r.product_reserved),0)
    const variant=usage.filter(r=>r.variant_id===h.variant_id).reduce((n,r)=>n+Number(r.variant_reserved),0)
    if (product+Number(h.quantity)>(offer.productLimit ?? Infinity) || variant+Number(h.quantity)>(offer.variantLimit ?? Infinity)) continue
    await db.query(`UPDATE d4u_catalog_sale_hold SET status='converted',expires_at=statement_timestamp(),
      updated_at=statement_timestamp() WHERE id=$1`,[h.id])
  }
}

export async function extendClearingWindow(db:Connection,ref:string,session:string) {
  await lockHeldSaleProducts(db,ref)
  await db.query(`WITH payment AS (
    UPDATE d4u_storefront_checkout_attempt SET state='verifying',
      expires_at=greatest(expires_at,now()+interval '6 hours'),updated_at=now(),
      gateway_binding=coalesce(gateway_binding,'{}'::jsonb)||'{"clearing":true}'::jsonb
    WHERE attempt_ref=$1 AND payment_session_id=$2 AND deleted_at IS NULL AND recovery_status='pending'
      AND gateway_binding->>'clearing' IS DISTINCT FROM 'true'
      AND state IN ('awaiting_provider','verifying','expired') RETURNING id,expires_at
  ) UPDATE d4u_catalog_sale_hold h SET expires_at=greatest(h.expires_at,payment.expires_at),updated_at=now()
    FROM payment WHERE h.attempt_id=payment.id AND h.status='held' AND h.expires_at>now() AND h.deleted_at IS NULL`,[ref,session])
}

// Called while the attempt is locked. A repeated receipt must preserve the
// original conversion timestamp, including after the reservation has expired.
export async function settleCapturedHolds(db: Connection, attemptId: string) {
  await reclaimExpired(db,attemptId)
  await db.query(`UPDATE d4u_catalog_sale_hold
    SET status=CASE WHEN expires_at > statement_timestamp() THEN 'converted' ELSE 'expired' END,updated_at=statement_timestamp()
    WHERE attempt_id=$1 AND status='held' AND deleted_at IS NULL`,[attemptId])
  const {rows} = await db.query(`SELECT 1 FROM d4u_catalog_sale_hold WHERE attempt_id=$1 AND deleted_at IS NULL
    AND (status<>'converted' OR updated_at>expires_at) LIMIT 1`,[attemptId])
  return rows.length === 0
}

export function checkStandardItem(item: any, currency: string, priceLocked=false) {
  const v = item.variant, p = item.product
  const price = priceAmount(item.unit_price)
  const current = priceAmount(v?.calculated_price?.calculated_amount)
  if (!p || p.status !== 'published' || !v || !standardVariant(v,p) || price == null || current == null ||
      !Number.isSafeInteger(Number(item.quantity)) || Number(item.quantity) < 1)
    throw new CheckoutError(409,'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT')
  if (!priceLocked && current !== price) throw new CheckoutError(409,'CART_CHANGED')
  const offer = catalogOffer(p,v,price,currency)
  if (!priceLocked && offer?.expired) throw new CheckoutError(409,'SALE_EXPIRED')
  if (!priceLocked && offer && !offer.active) throw new CheckoutError(409,'SALE_QUOTA_EXHAUSTED')
  if (!importedStockAvailable(v))
    throw new CheckoutError(409,'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT')
  return offer
}

export async function reserveSales(db: Connection, cart: any, attemptId: string, expires: Date, standard = true, renew = false) {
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
    const offer = catalogOffer(product,{...variant,calculated_price:item.variant.calculated_price},Number(item.unit_price),cart.currency_code)
    if (!offer || offer.expired) throw new CheckoutError(409,'SALE_EXPIRED')
    if (!standard) {
      // The native workflow deletes the previous session before replacing it.
      // Reuse this cart's allocation after a confirmed native deletion.
      await db.query(`UPDATE d4u_catalog_sale_hold h SET status='released',updated_at=now()
        WHERE cart_id=$1 AND product_id=$2 AND status='held' AND attempt_id<>$3 AND starts_with(attempt_id,'native:')
        AND NOT EXISTS (SELECT 1 FROM payment_session s WHERE 'native:'||s.id=h.attempt_id AND s.deleted_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM d4u_content_record r WHERE r.key='ocean-receipt:'||substr(h.attempt_id,8)
          AND ${oceanCapturedSql('r.payload','substr(h.attempt_id,8)')} AND r.deleted_at IS NULL)`,[cart.id,item.product_id,attemptId])
    }
    const usage = await saleHoldUsage(db,[item.product_id],attemptId,item.variant_id)
    const campaign = usage.filter(h=>h.sale_version===offer.version)
    const productUsed = campaign.reduce((sum,h)=>sum+Number(h.product_reserved),0)
    const variantUsed = campaign.filter(h=>h.variant_id===item.variant_id).reduce((sum,h)=>sum+Number(h.variant_reserved),0)
    if ((offer.productLimit != null && productUsed+item.quantity > offer.productLimit) ||
        (offer.variantLimit != null && variantUsed+item.quantity > offer.variantLimit)) throw new CheckoutError(409,'SALE_QUOTA_EXHAUSTED')
    // A receipt can outlive the price list that created this allocation.
    const holdExpiry = standard && !attemptId.startsWith('upi_') ? new Date(Math.min(expires.getTime(),offer.end*1000)) : expires
    await db.query(`INSERT INTO d4u_catalog_sale_hold(id,product_id,variant_id,sale_version,cart_id,attempt_id,quantity,status,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'held',$8) ON CONFLICT(attempt_id,variant_id)
        ${renew ? `DO UPDATE SET status='held',expires_at=EXCLUDED.expires_at,updated_at=now()
          WHERE d4u_catalog_sale_hold.status IN ('held','expired')
          AND d4u_catalog_sale_hold.sale_version=EXCLUDED.sale_version
          AND d4u_catalog_sale_hold.quantity=EXCLUDED.quantity` : 'DO NOTHING'}`,
      [randomUUID(),item.product_id,item.variant_id,offer.version,cart.id,attemptId,item.quantity,holdExpiry])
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
    AND (h.status='converted' OR (h.status='held' AND (h.expires_at>now() OR
      (a.state='verifying' AND a.expires_at + ${verificationGraceMs} * interval '1 millisecond' > now()))))
    GROUP BY h.product_id,h.variant_id,h.sale_version`,[productIds,attemptId,variantId])
  return rows
}

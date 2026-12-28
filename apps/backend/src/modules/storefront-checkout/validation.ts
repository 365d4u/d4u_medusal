import { postingContext } from '../unified-payment/posting'
import { assertCatalogSession, standardCartItemsEligible } from '../../lib/catalog-checkout'
import type { MedusaContainer } from '@medusajs/framework/types'
import { MedusaError } from '@medusajs/framework/utils'
import { checkoutNative, cartRevision } from './cart'
import { database } from '../payment-shared/security'
import { checkStandardItem, verificationGraceMs } from './holds'
import { catalogOffer } from '../../lib/storefront-pricing'
import { CheckoutError } from './database'

export async function validateCheckoutHolds(cart: any, scope: MedusaContainer) {
  const db = database(process.env.DATABASE_URL!)
  const sessions = (cart.payment_collection?.payment_sessions ?? []).map(s=>s.id)
  const posting=postingContext.getStore()
  if (posting) {
    const {row}=posting
    const live=await checkoutNative(scope).cart(cart.id)
    const {rows:holds}=await db.query(`SELECT *,status='converted' AND updated_at<=expires_at AS converted_in_time
      FROM d4u_catalog_sale_hold WHERE attempt_id=$1 AND deleted_at IS NULL`,[row.id])
    if (row.target_type!=='cart' || row.target_id!==cart.id || row.target_revision!==cartRevision(live) ||
        sessions.length!==1 || !(await db.query(`SELECT 1 FROM d4u_payment_intent WHERE id=$1 AND posting_session_id=$2
          AND status='captured_pending_fulfillment' AND recovery_lease_token=$3 AND recovery_lease_until>now()`,
          [row.id,sessions[0],row.recovery_lease_token])).rows.length)
      throw new MedusaError(MedusaError.Types.CONFLICT,'POSTING_CART_CHANGED')
    validateAllocatedLines(live,live.items,holds,true)
    return
  }
  const {rows:[attempt]} = await db.query(`SELECT * FROM d4u_storefront_checkout_attempt WHERE cart_id=$1 AND deleted_at IS NULL
    AND (payment_session_id=ANY($2::text[]) OR state IN ('initiating','awaiting_provider','verifying','captured_order_pending'))
    ORDER BY (state='captured_order_pending') DESC,(payment_session_id=ANY($2::text[])) DESC NULLS LAST,created_at DESC LIMIT 1`,[cart.id,sessions])
  let standardLines: any[] = []
  const paid = attempt?.state === 'captured_order_pending'
  if (attempt) {
    if (attempt.recovery_status==='manual_resolution_required')
      throw new MedusaError(MedusaError.Types.CONFLICT,'MANUAL_RESOLUTION_REQUIRED')
    if (sessions.length !== 1 || (sessions[0] !== attempt.payment_session_id && (!paid || sessions[0]!==attempt.gateway_binding?.posting_session)))
      throw new MedusaError(MedusaError.Types.CONFLICT,'PAYMENT_SESSION_CHANGED')
    const native = checkoutNative(scope)
    const current = await native.cart(cart.id)
    if (attempt.cart_revision !== cartRevision(current)) throw new MedusaError(MedusaError.Types.CONFLICT,'CART_CHANGED')
    const grace = attempt.provider_id==='pp_paypal_paypal' && attempt.state==='verifying' ? verificationGraceMs : 0
    if (['expired','declined','cancelled'].includes(attempt.state) || (!paid && new Date(attempt.expires_at).getTime()+grace <= Date.now()))
      throw new MedusaError(MedusaError.Types.CONFLICT,'SALE_EXPIRED')
    try {
      if (!paid) await native.validate(current)
      standardLines = current.items
    } catch (err) {
      if (err instanceof CheckoutError) throw new MedusaError(MedusaError.Types.CONFLICT,err.code)
      throw err
    }
  }
  // Existing native sessions can predate V9. Admit their limited lines under
  // the same product lock before the native workflow authorizes payment.
  if (!attempt) {
    if (sessions.length===1) await assertCatalogSession(process.env.DATABASE_URL!,sessions[0],false,false,scope)
    else if (!await standardCartItemsEligible(db,cart.id,'cart'))
      throw new MedusaError(MedusaError.Types.CONFLICT,'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT')
  }
  const ids = attempt ? [attempt.id] : sessions.map(id=>'native:'+id)
  const {rows:holds} = await db.query(`SELECT product_id,variant_id,sale_version,quantity,status,expires_at,
    (status='converted' AND updated_at<=expires_at) AS converted_in_time FROM d4u_catalog_sale_hold
    WHERE attempt_id=ANY($1::text[]) AND deleted_at IS NULL`,[ids])
  validateAllocatedLines(cart,standardLines,holds,paid)
}

export function validateAllocatedLines(cart: any, standardLines: any[], holds: any[], paid: boolean) {
  for (const item of standardLines) {
    // Payment fixes the cart revision and the campaign allocation. The live
    // price list may have closed by the time order creation is retried.
    const offer = paid ? catalogOffer(item.product,item.variant,Number(item.unit_price),cart.currency_code) : checkStandardItem(item,cart.currency_code)
    if (paid && offer && offer.remaining < Number(item.quantity))
      throw new MedusaError(MedusaError.Types.CONFLICT,'SALE_QUOTA_EXHAUSTED')
    if (offer && (offer.productLimit != null || offer.variantLimit != null) &&
        !holds.some(h=>h.product_id===item.product_id && h.variant_id===item.variant_id && (paid || h.sale_version===offer.version)))
      throw new MedusaError(MedusaError.Types.CONFLICT,'SALE_QUOTA_EXHAUSTED')
  }
  for (const h of holds) {
    const quantity = cart.items.filter(i=>i.variant_id===h.variant_id).reduce((n,i)=>n+Number(i.quantity),0)
    const allocated = paid ? h.converted_in_time : h.status==='converted' || (h.status==='held' && new Date(h.expires_at).getTime()>Date.now())
    if (quantity !== h.quantity || !allocated)
      throw new MedusaError(MedusaError.Types.CONFLICT,'SALE_QUOTA_EXHAUSTED')
  }
}

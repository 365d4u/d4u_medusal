import { assertCatalogSession } from '../../lib/catalog-checkout'
import type { MedusaContainer } from '@medusajs/framework/types'
import { MedusaError } from '@medusajs/framework/utils'
import { checkoutNative, cartRevision } from './cart'
import { database } from '../payment-shared/security'
import { checkStandardItem } from './holds'
import { CheckoutError } from './database'

export async function validateCheckoutHolds(cart: any, scope: MedusaContainer) {
  const db = database(process.env.DATABASE_URL!)
  const sessions = (cart.payment_collection?.payment_sessions ?? []).map(s=>s.id)
  const {rows:[attempt]} = await db.query(`SELECT * FROM d4u_storefront_checkout_attempt WHERE cart_id=$1 AND deleted_at IS NULL
    AND (payment_session_id=ANY($2::text[]) OR state IN ('initiating','awaiting_provider','verifying','captured_order_pending'))
    ORDER BY (payment_session_id=ANY($2::text[])) DESC NULLS LAST,created_at DESC LIMIT 1`,[cart.id,sessions])
  let standardLines: any[] = []
  if (attempt) {
    if (sessions.length !== 1 || sessions[0] !== attempt.payment_session_id)
      throw new MedusaError(MedusaError.Types.CONFLICT,'PAYMENT_SESSION_CHANGED')
    const native = checkoutNative(scope)
    const current = await native.cart(cart.id)
    if (attempt.cart_revision !== cartRevision(current)) throw new MedusaError(MedusaError.Types.CONFLICT,'CART_CHANGED')
    if (['expired','declined','cancelled'].includes(attempt.state) || (attempt.state !== 'captured_order_pending' && new Date(attempt.expires_at).getTime() <= Date.now()))
      throw new MedusaError(MedusaError.Types.CONFLICT,'SALE_EXPIRED')
    try { await native.validate(current); standardLines = current.items } catch (err) {
      if (err instanceof CheckoutError) throw new MedusaError(MedusaError.Types.CONFLICT,err.code)
      throw err
    }
  }
  // Existing native sessions can predate V9. Admit their limited lines under
  // the same product lock before the native workflow authorizes payment.
  if (!attempt && sessions.length===1) await assertCatalogSession(process.env.DATABASE_URL!,sessions[0])
  const ids = attempt ? [attempt.id] : sessions.map(id=>'native:'+id)
  const {rows:holds} = await db.query(`SELECT variant_id,sale_version,quantity,status,expires_at FROM d4u_catalog_sale_hold
    WHERE attempt_id=ANY($1::text[]) AND deleted_at IS NULL`,[ids])
  for (const item of standardLines) {
    const offer = checkStandardItem(item,cart.currency_code)
    if (offer && (offer.productLimit != null || offer.variantLimit != null) &&
        !holds.some(h=>h.variant_id===item.variant_id && h.sale_version===offer.version))
      throw new MedusaError(MedusaError.Types.CONFLICT,'SALE_QUOTA_EXHAUSTED')
  }
  for (const h of holds) {
    const quantity = cart.items.filter(i=>i.variant_id===h.variant_id).reduce((n,i)=>n+Number(i.quantity),0)
    if ((attempt?.state === 'captured_order_pending' && new Date(h.expires_at).getTime() <= Date.now()) || quantity !== h.quantity || (h.status!=='converted' && (h.status!=='held' || new Date(h.expires_at).getTime()<=Date.now())))
      throw new MedusaError(MedusaError.Types.CONFLICT,'SALE_QUOTA_EXHAUSTED')
  }
}

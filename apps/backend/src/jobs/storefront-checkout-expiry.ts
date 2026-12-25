import { pollOceanSessions } from '../modules/oceanpayment/reconcile'
import { recoverPayPalAttempt } from '../modules/storefront-checkout/attempts'
import { checkoutNative } from '../modules/storefront-checkout/cart'
import type { MedusaContainer } from '@medusajs/framework/types'
import { database } from '../modules/payment-shared/security'
import { oceanCapturedSql } from '../modules/payment-shared/ocean-finality'
import { verificationGraceMs } from '../modules/storefront-checkout/holds'

const grace = `a.state='verifying' AND a.expires_at + ${verificationGraceMs} * interval '1 millisecond' > now()`
const captured = (session: string) => `EXISTS (SELECT 1 FROM payment p WHERE p.payment_session_id=${session}
    AND p.captured_at IS NOT NULL AND p.deleted_at IS NULL)
  OR EXISTS (SELECT 1 FROM payment_session s WHERE s.id=${session} AND s.status='captured')
  OR EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.session_id=${session})
  OR EXISTS (SELECT 1 FROM d4u_content_record r WHERE r.key='ocean-receipt:'||${session}
    AND r.deleted_at IS NULL AND ${oceanCapturedSql('r.payload',session)})`

const checkPayPal = `a.provider_id='pp_paypal_paypal' AND a.state='awaiting_provider'
  AND a.payment_session_id IS NOT NULL`

export default async function expireStorefrontCheckouts(container: MedusaContainer) {
  const db = database(process.env.DATABASE_URL!)
  await pollOceanSessions('checkout')
  // No row locks across provider I/O. Unapproved orders expire immediately. An
  // unavailable lookup can be retried only within the fixed verification grace.
  const {rows} = await db.query(`SELECT a.id,a.cart_id,a.payment_session_id FROM d4u_storefront_checkout_attempt a
    WHERE a.deleted_at IS NULL AND a.expires_at<=now() AND ${checkPayPal}
      AND NOT (${captured('a.payment_session_id')}) ORDER BY a.updated_at,a.id LIMIT 100`)
  for (let i=0; i<rows.length; i+=4) {
    await Promise.all(rows.slice(i,i+4).map(async row=>{
      try { await recoverPayPalAttempt(checkoutNative(container),row.cart_id,row.payment_session_id) }
      catch { console.warn(JSON.stringify({event:'storefront_paypal_expiry_check_deferred'})) }
    }))
  }
  await db.query(`WITH due AS (
    SELECT a.id FROM d4u_storefront_checkout_attempt a WHERE a.deleted_at IS NULL AND a.expires_at<=now()
      AND a.state IN ('initiating','awaiting_provider','verifying') AND NOT (${grace})
      AND (NOT (${checkPayPal}) OR (a.id=ANY($1::text[])
        AND a.expires_at + ${verificationGraceMs} * interval '1 millisecond' <= now()))
      AND NOT (${captured('a.payment_session_id')})
    ORDER BY a.expires_at,a.id LIMIT 100 FOR UPDATE SKIP LOCKED
  ) UPDATE d4u_storefront_checkout_attempt a SET state='expired',action_ciphertext=NULL,updated_at=now()
    FROM due WHERE a.id=due.id`,[rows.map(row=>row.id)])
  await db.query(`WITH due AS (
    SELECT h.id FROM d4u_catalog_sale_hold h WHERE h.status='held' AND h.expires_at<=now() AND h.deleted_at IS NULL
      AND NOT starts_with(h.attempt_id,'upi_') AND NOT starts_with(h.attempt_id,'d4u_pi_')
      AND NOT EXISTS (SELECT 1 FROM d4u_storefront_checkout_attempt a WHERE a.id=h.attempt_id AND a.deleted_at IS NULL
        AND (a.state IN ('captured_order_pending','completed') OR (${grace}) OR (${checkPayPal}) OR ${captured('a.payment_session_id')}))
      AND NOT (starts_with(h.attempt_id,'native:') AND (${captured('substr(h.attempt_id,8)')}))
    ORDER BY h.expires_at,h.id LIMIT 100 FOR UPDATE SKIP LOCKED
  ) UPDATE d4u_catalog_sale_hold h SET status='expired',updated_at=now() FROM due WHERE h.id=due.id`)
}

export const config = {name:'d4u-storefront-checkout-expiry',schedule:'* * * * *'}

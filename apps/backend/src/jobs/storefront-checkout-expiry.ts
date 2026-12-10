import type { MedusaContainer } from '@medusajs/framework/types'
import { database } from '../modules/payment-shared/security'
import { verificationGraceMs } from '../modules/storefront-checkout/holds'

export default async function expireStorefrontCheckouts(_container: MedusaContainer) {
  const db = database(process.env.DATABASE_URL!)
  // Uncertain charges remain fenced against a new collection. Late verified
  // receipts can promote an expired attempt to captured_order_pending.
  await db.query(`UPDATE d4u_storefront_checkout_attempt SET state='expired',action_ciphertext=NULL,updated_at=now()
    WHERE deleted_at IS NULL AND expires_at<=now() AND (state IN ('initiating','awaiting_provider')
      OR (state='verifying' AND expires_at + ${verificationGraceMs} * interval '1 millisecond' <= now()))`)
  await db.query(`UPDATE d4u_catalog_sale_hold SET status='expired',updated_at=now()
    WHERE status='held' AND expires_at<=now() AND deleted_at IS NULL AND NOT EXISTS (
      SELECT 1 FROM d4u_storefront_checkout_attempt a WHERE a.id=d4u_catalog_sale_hold.attempt_id
      AND a.state='verifying' AND a.expires_at + ${verificationGraceMs} * interval '1 millisecond' > now() AND a.deleted_at IS NULL)`)
}
export const config = {name:'d4u-storefront-checkout-expiry',schedule:'* * * * *'}

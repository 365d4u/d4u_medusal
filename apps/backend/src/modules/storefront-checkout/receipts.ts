import { blockedByUnified, cartKey } from '../payment-shared/target'
import { businessEnvironment } from '../payment-shared/environment'
import type { Connection } from '../customization/store'
import { database } from '../payment-shared/security'
import { accountDatabase } from '../customer-account/database'
import { extendClearingWindow, lockHeldSaleProducts, lostSaleHold, settleCapturedHolds, verificationGraceMs } from './holds'

export async function recordCheckoutReceipt(url: string, ref: string, sessionId: string, captured: boolean) {
  return accountDatabase(database(url)).run(work=>work.transaction(db=>applyCheckoutReceipt(db,ref,sessionId,captured)))
}

export async function applyCheckoutReceipt(db: Connection, ref: string, sessionId: string, captured: boolean) {
  if (captured) await lockHeldSaleProducts(db,ref)
  const {rows:[row]} = await db.query(`UPDATE d4u_storefront_checkout_attempt SET state=$3,action_ciphertext=NULL,
    failure_code=NULL,updated_at=now() WHERE attempt_ref=$1 AND payment_session_id=$2 AND deleted_at IS NULL
    AND recovery_status='pending' AND state<>'completed' AND (state<>'captured_order_pending' OR $4) RETURNING id`,
    [ref,sessionId,captured?'captured_order_pending':'declined',captured])
  if (!row && captured) {
    const completed = await db.query(`SELECT 1 FROM d4u_storefront_checkout_attempt
      WHERE attempt_ref=$1 AND payment_session_id=$2 AND deleted_at IS NULL AND state='completed'`,[ref,sessionId])
    return completed.rows.length > 0
  }
  if (!row) return true
  if (captured) {
    if (await settleCapturedHolds(db,row.id)) return true
    await db.query('UPDATE d4u_storefront_checkout_attempt SET failure_code=$2 WHERE id=$1',[row.id,lostSaleHold])
    return false
  }
  await db.query(`UPDATE d4u_catalog_sale_hold SET status='released',updated_at=now()
    WHERE attempt_id=$1 AND status='held' AND deleted_at IS NULL`,[row.id])
  return true
}

export async function beginStorefrontCapture(url: string, ref: string, sessionId: string, pending=false) {
  if (pending) return accountDatabase(database(url)).run(work=>work.transaction(db=>extendClearingWindow(db,ref,sessionId)))
  return accountDatabase(database(url)).run(work=>work.transaction(async db=>{
    const {rows:[row]}=await db.query(`SELECT cart_id,payment_collection_id FROM d4u_storefront_checkout_attempt
      WHERE attempt_ref=$1 AND payment_session_id=$2 AND deleted_at IS NULL
      AND state IN ('awaiting_provider','verifying')`,[ref,sessionId])
    if (!row || await blockedByUnified(db,[cartKey(row.cart_id)],undefined,true) ||
        (await db.query(`SELECT 1 FROM d4u_payment_gateway_evidence WHERE business_env=$1
          AND target_type='storefront_checkout' AND target_ref IN ($2,$3)
          AND allocation_status IN ('allocated','manual_resolution_required') LIMIT 1`,
          [businessEnvironment(),row.cart_id,row.payment_collection_id])).rows.length)
      throw new Error('Checkout is no longer eligible for capture')
    const {rows} = await db.query(`UPDATE d4u_storefront_checkout_attempt SET state='verifying',updated_at=now()
    WHERE attempt_ref=$1 AND payment_session_id=$2 AND deleted_at IS NULL AND recovery_status='pending'
    AND EXISTS (SELECT 1 FROM payment_session s WHERE s.id=$2 AND s.deleted_at IS NULL
      AND s.status NOT IN ('canceled','error'))
    AND (expires_at>now() OR (provider_id='pp_paypal_paypal' AND state='verifying'
      AND expires_at + ${verificationGraceMs} * interval '1 millisecond' > now()))
    AND state IN ('awaiting_provider','verifying') RETURNING id`,[ref,sessionId])
    if (!rows.length) throw new Error('Checkout is no longer eligible for capture')
    await extendClearingWindow(db,ref,sessionId)
  }))
}

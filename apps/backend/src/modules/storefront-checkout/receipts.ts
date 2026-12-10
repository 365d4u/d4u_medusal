import { database } from '../payment-shared/security'
import { accountDatabase } from '../customer-account/database'

export async function recordCheckoutReceipt(url: string, ref: string, sessionId: string, captured: boolean) {
  await accountDatabase(database(url)).run(work=>work.transaction(async db=>{
    const {rows:[row]} = await db.query(`UPDATE d4u_storefront_checkout_attempt SET state=$3,action_ciphertext=NULL,
      failure_code=NULL,updated_at=now() WHERE attempt_ref=$1 AND payment_session_id=$2 AND deleted_at IS NULL
      AND state<>'completed' AND (state<>'captured_order_pending' OR $4) RETURNING id`,
      [ref,sessionId,captured?'captured_order_pending':'declined',captured])
    if (row) await db.query(`UPDATE d4u_catalog_sale_hold SET status=$2,updated_at=now()
      WHERE attempt_id=$1 AND status<>'converted'`,[row.id,captured?'converted':'released'])
  }))
}

export async function beginStorefrontCapture(url: string, ref: string, sessionId: string) {
  const {rows} = await database(url).query(`UPDATE d4u_storefront_checkout_attempt SET state='verifying',updated_at=now()
    WHERE attempt_ref=$1 AND payment_session_id=$2 AND deleted_at IS NULL AND expires_at>now()
    AND state IN ('awaiting_provider','verifying') RETURNING id`,[ref,sessionId])
  if (!rows.length) throw new Error('Checkout is no longer eligible for capture')
}

import { protectedCardSQL } from '../payment-shared/custom-protection'
import { customKeys, hasUnifiedPayments, lockTarget } from '../payment-shared/target'
import { update, type Connection } from './store'

// Only reclaim untouched guest drafts. Even a terminal intent may still carry
// a late provider result. Those drafts stay with payment reconciliation.
const untouched = `
  o.source='storefront_self_serve' AND o.spec_json->>'origin'='guest_self_serve'
  AND o.status='draft' AND o.deleted_at IS NULL AND o.paid_total_cents=0
  AND o.medusa_order_id IS NULL AND o.promoted_at IS NULL
  AND c.status IN ('open','expired') AND c.deleted_at IS NULL AND c.expires_at <= now()
  AND c.source=o.source AND c.customer_id=o.customer_id AND c.paid_at IS NULL
  AND c.receipt_json IS NULL AND c.provider_payment_id IS NULL
  AND jsonb_array_length(c.items_json)=1 AND c.items_json->0->>'custom_order_id'=o.id
  AND NOT EXISTS (SELECT 1 FROM d4u_custom_payment_intent i WHERE
    i.payment_card_id=c.id OR i.custom_order_id=o.id OR i.selected_order_ids_json ? o.id)
  AND NOT EXISTS (SELECT 1 FROM d4u_custom_payment_tranche t WHERE t.custom_order_id=o.id OR t.payment_card_id=c.id)
  AND NOT EXISTS (SELECT 1 FROM d4u_custom_payment_card other WHERE other.id<>c.id
    AND other.items_json @> jsonb_build_array(jsonb_build_object('custom_order_id',o.id)))`

export function expireGuestDeposits(rt: { transaction<T>(work: (tx: Connection) => Promise<T>): Promise<T> }) {
  return rt.transaction(async tx => {
    // Lock in the same order as settlement. Recheck in a fresh statement
    // after locking so even an intent committed while scanning wins.
    const {sql,params}=await protectedCardSQL(tx)
    const noAttempt=await hasUnifiedPayments(tx)
      ?`AND NOT EXISTS (SELECT 1 FROM d4u_payment_intent u WHERE u.business_env=$1
          AND u.resource_keys && ARRAY['card:'||c.id,'custom:'||o.id])`:''
    const candidates=`SELECT c.id,o.id AS draft FROM d4u_custom_payment_card c
      JOIN d4u_custom_order o ON o.spec_json->>'guest_card_id'=c.id WHERE ${untouched} AND NOT ${sql} ${noAttempt}`
    const scan=await tx.query(candidates+' ORDER BY c.expires_at,c.id LIMIT 100',params)
    if (!scan.rows.length) return 0
    await lockTarget(tx,scan.rows.flatMap(r=>customKeys(r.id,[r.draft])))
    const { rows }=await tx.query(candidates+` AND c.id=ANY($${params.length+1}::text[])
      ORDER BY c.id FOR UPDATE OF c,o SKIP LOCKED`,[...params,scan.rows.map(r=>r.id)])
    if (!rows.length) return 0
    const drafts = await tx.query(`SELECT c.id AS card_id, o.id, o.spec_json FROM d4u_custom_payment_card c
      JOIN d4u_custom_order o ON o.spec_json->>'guest_card_id'=c.id
      WHERE c.id=ANY($1::text[]) AND ${untouched}`, [rows.map(row => row.id)])
    for (const draft of drafts.rows) {
      const cancelled_at = new Date().toISOString()
      await update(tx, 'payment_card', draft.card_id, { status: 'expired' })
      await update(tx, 'order', draft.id, { status: 'cancelled', cancelled_at,
        spec_json: { ...draft.spec_json, guest_expiry: { reason: 'unpaid_card_expired', cancelled_at } } })
    }
    return drafts.rows.length
  })
}

import type { Connection } from '../customization/store'
import { businessEnvironment } from './environment'
import { cartKey, hasUnifiedPayments, lockTarget } from './target'

export const cartEditKey=(id:string)=>'storefront-cart:'+id

// An edit may commit through multiple Medusa connections. Acquire its existing
// barrier BEFORE the payment target and before any lease, intent or ledger row.
// This transaction always ends before a provider lookup or capture begins.
export async function lockPaymentTargets(db:Connection,keys:string[]) {
  for (const key of [...new Set(keys)].sort()) {
    if (key.startsWith('cart:')) await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      ['d4u-account:'+cartEditKey(key.slice(5))])
  }
  await lockTarget(db,keys)
}

// Caller owns the edit barrier until the actual write finishes. Recheck
// after acquiring the target, even on rollback. Unpaid links stay editable.
export async function protectedCart(db:Connection,id:string) {
  await lockTarget(db,[cartKey(id)])
  const args=[businessEnvironment(),id]
  if (await hasUnifiedPayments(db) && (await db.query(`SELECT 1 FROM d4u_payment_intent
      WHERE business_env=$1 AND target_type='cart' AND target_id=$2 AND status IN
      ('capturing','awaiting_clearing','captured_pending_fulfillment','manual_review_required','settled') LIMIT 1`,args)).rows.length)
    return true
  if (!(await db.query("SELECT to_regclass('d4u_payment_gateway_evidence') IS NOT NULL AS installed")).rows[0]?.installed)
    return false
  return !!(await db.query(`SELECT 1 FROM d4u_payment_gateway_evidence e
    WHERE business_env=$1 AND target_type='storefront_checkout'
      AND allocation_status IN ('allocated','manual_resolution_required')
      AND (target_ref=$2 OR target_ref IN (SELECT payment_collection_id FROM cart_payment_collection
        WHERE cart_id=$2 AND deleted_at IS NULL)) LIMIT 1`,args)).rows.length
}

import type { Connection } from '../modules/customization/store'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { hasUnifiedPayments } from '../modules/payment-shared/target'

// Shared by the invoice detail, the rollback storefront and the staff bill list.
// A later failed attempt must never hide an older debit or authorization.
export function invoiceAttemptSql(order: '$2' | 'o.id' | 'd.payment_target_id') {
  return `SELECT u.id,u.provider_id,u.status,u.clearing_kind,u.amount_cents/100.0 AS amount,u.currency_code,
      u.created_at,u.authorized_at,u.captured_at,u.posting_session_id,
      u.status NOT IN ('failed','cancelled','expired') AS active,
      CASE WHEN u.status='awaiting_clearing' AND u.channel IN ('klarna','afterpay')
            AND u.clearing_kind='ocean_80000' THEN 'approved'
        WHEN u.status IN ('awaiting_clearing','captured_pending_fulfillment','manual_review_required','settled')
          OR (u.status='capturing' AND (u.capture_lease_until IS NULL OR u.capture_lease_until>now()))
          THEN 'on_hold' END AS protection
    FROM d4u_payment_intent u
    WHERE u.business_env=$1 AND u.target_type='invoice' AND u.target_id=${order}
    ORDER BY CASE WHEN u.status IN ('manual_review_required','captured_pending_fulfillment','settled') THEN 0
      WHEN u.status='awaiting_clearing' THEN 1 WHEN u.status IN ('created','awaiting_customer','capturing') THEN 2
      ELSE 3 END,u.created_at DESC,u.id DESC LIMIT 1`
}

export async function invoiceEvidence(db: Connection, order: string) {
  const {rows} = await db.query(`SELECT allocation_status FROM d4u_payment_gateway_evidence
    WHERE business_env=$1 AND target_type='invoice' AND target_ref=$2
      AND allocation_status IN ('allocated','manual_resolution_required')
    ORDER BY (allocation_status='manual_resolution_required') DESC LIMIT 1`,[businessEnvironment(),order])
  return rows[0]?.allocation_status
}

async function invoiceAttempt(db: Connection, order: string) {
  if (!await hasUnifiedPayments(db)) return
  try {
    return (await db.query(invoiceAttemptSql('$2'),[businessEnvironment(),order])).rows[0]
  } catch (error) {
    // A rollback can drop the relation between the probe and this pool read.
    if ((error as {code?: string}).code !== '42P01') throw error
  }
}

export async function invoiceProtection(db: Connection, order: string) {
  const attempt = await invoiceAttempt(db,order)
  const evidence = await invoiceEvidence(db,order)
  const status = evidence==='manual_resolution_required' ? 'on_hold' : attempt?.protection
  const payment_reason = status==='on_hold' && attempt?.clearing_kind==='paypal_pending' ? ('echeck' as const) : undefined
  return { attempt, status, ...(payment_reason ? { payment_reason } : {}) }
}

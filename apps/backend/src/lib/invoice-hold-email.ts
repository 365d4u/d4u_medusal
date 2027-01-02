import type { Connection, Row } from '../modules/customization/store'
import { installmentProvider, plans } from '../modules/oceanpayment/installments'
import { ordinaryOrderSql } from './custom-native-order'
import { installmentApprovedSql } from '../modules/payment-shared/ocean-finality'
import { hasUnifiedPayments } from '../modules/payment-shared/target'
import { hasD4uInvoiceTable } from './invoice-pg'
import { chinaTime, internalHoldEmail, notificationTargets, saveInternalNotification } from './payment-notification-outbox'

// A successful receipt awaiting local posting must not generate a stale hold.
const legacyHeldInvoices = `SELECT o.id, o.display_id::text AS order_no, o.currency_code, o.created_at,
    f.session_id, f.provider_id, f.contact_json, pc.amount, r.created_at AS held_at,
    r.payload->>'payment_id' AS transaction_id, r.payload->>'reason' AS reason
  FROM d4u_payment_contact f
  JOIN payment_session s ON s.id=f.session_id AND s.payment_collection_id=f.collection_id
    AND s.provider_id=f.provider_id AND s.deleted_at IS NULL
  JOIN payment_collection pc ON pc.id=f.collection_id AND pc.deleted_at IS NULL
  JOIN order_payment_collection l ON l.payment_collection_id=pc.id AND l.order_id=f.target_id AND l.deleted_at IS NULL
  JOIN "order" o ON o.id=l.order_id AND o.deleted_at IS NULL
  JOIN d4u_content_record i ON i.key='invoice:'||o.display_id AND i.deleted_at IS NULL
    AND i.payload->>'order_id'=o.id AND i.payload->>'payment_collection_id'=pc.id
  JOIN d4u_content_record r ON r.key=(CASE WHEN s.provider_id='pp_paypal_paypal'
    THEN 'paypal-receipt:' ELSE 'ocean-receipt:' END)||s.id AND r.deleted_at IS NULL
  WHERE f.business_env=$1 AND f.target_type='invoice' AND r.created_at >= $2::timestamptz
    AND s.data->>'invoice_number'=o.display_id::text AND s.status::text NOT IN ('error','canceled','captured')
    AND o.status::text NOT IN ('canceled','cancelled','completed') AND ${ordinaryOrderSql}
    AND coalesce(pc.captured_amount,0)=0 AND coalesce(pc.refunded_amount,0)=0
    AND NOT EXISTS (SELECT 1 FROM order_payment_collection other JOIN payment p
      ON p.payment_collection_id=other.payment_collection_id AND p.captured_at IS NOT NULL AND p.deleted_at IS NULL
      WHERE other.order_id=o.id AND other.deleted_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.business_env=$1
      AND e.target_type='invoice' AND e.target_ref=o.id AND e.allocation_status<>'resolved')
    AND ((s.provider_id='pp_paypal_paypal' AND r.payload->>'status'='pending')
      OR (s.provider_id=ANY($3::text[]) AND s.data->>'mode'='installment'
        AND NOT coalesce(${installmentApprovedSql('r.payload','s')},false)
        AND r.payload->>'payment_status'='-1' AND r.payload->>'notice_type'='transaction'
        AND r.payload->>'response_type'='1' AND r.payload->>'order_number'=coalesce(s.data->'binding'->>'order_number',s.id)
        AND r.payload->>'payment_id'=s.data->'binding'->>'trade_id'))`

// Carbon P1-03: Unified PayPal eCheck (clearing_kind='paypal_pending') hold scan
// (explicitly excludes ocean_80000 which uses its own Klarna/Afterpay notice pipeline).
function unifiedPayPalHoldsSql(hasD4uInvoice: boolean) {
  const d4uJoin = hasD4uInvoice
    ? `LEFT JOIN public.d4u_invoice di ON di.payment_target_id = u.target_id
        AND di.business_env = u.business_env AND di.deleted_at IS NULL`
    : ''
  const idExpr = hasD4uInvoice ? `coalesce(di.id, o.id)` : `o.id`
  const createdExpr = hasD4uInvoice ? `coalesce(di.created_at, o.created_at, u.created_at)` : `coalesce(o.created_at, u.created_at)`
  const targetMatch = hasD4uInvoice
    ? `((di.id IS NOT NULL AND di.display_id::text = u.target_display_ref AND di.status = 'unpaid' AND di.captured_cents = 0)
        OR (di.id IS NULL AND o.id IS NOT NULL AND o.status::text NOT IN ('canceled','cancelled','completed') AND ${ordinaryOrderSql}))`
    : `(o.id IS NOT NULL AND o.status::text NOT IN ('canceled','cancelled','completed') AND ${ordinaryOrderSql})`
  return `SELECT ${idExpr} AS id, u.target_display_ref AS order_no, u.currency_code, ${createdExpr} AS created_at,
      u.intent_no AS session_id, u.provider_id, f.contact_json, (u.amount_cents / 100.0) AS amount,
      coalesce(u.authorized_at, u.updated_at) AS held_at,
      coalesce(u.authorized_trade, u.provider_session_id, '') AS transaction_id,
      'ECHECK'::text AS reason
    FROM d4u_payment_intent u
    JOIN d4u_payment_contact f ON f.business_env = u.business_env
      AND f.session_id = u.intent_no
      AND f.target_type = 'invoice'
      AND f.target_id = u.target_id
      AND f.provider_id = u.provider_id
    ${d4uJoin}
    LEFT JOIN "order" o ON o.id = u.target_id AND o.deleted_at IS NULL
    WHERE u.business_env = $1 AND u.target_type = 'invoice'
      AND u.status = 'awaiting_clearing' AND u.clearing_kind = 'paypal_pending'
      AND coalesce(u.authorized_at, u.updated_at) >= $2::timestamptz
      AND ${targetMatch}
      AND NOT EXISTS (SELECT 1 FROM d4u_payment_intent settled WHERE settled.business_env = $1
        AND settled.target_type = 'invoice' AND settled.target_id = u.target_id AND settled.status = 'settled')
      AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.business_env = $1
        AND e.target_type = 'invoice' AND e.target_ref = u.target_id AND e.allocation_status <> 'resolved')`
}

async function heldInvoicesSql(db: Connection) {
  const unified = await hasUnifiedPayments(db)
  if (!unified) return `WITH held AS (${legacyHeldInvoices})`
  const hasD4u = await hasD4uInvoiceTable(db)
  return `WITH held AS (${legacyHeldInvoices} UNION ALL ${unifiedPayPalHoldsSql(hasD4u)})`
}

function params(environment: string) {
  const cutoff=process.env.PAID_NOTIFICATIONS_START_AT
  if (!cutoff || !Number.isFinite(Date.parse(cutoff))) throw new Error('Notification start time is required')
  return [environment,cutoff,plans.map(p=>p.id)]
}

export async function holdStillActive(db: Connection, notice: Row) {
  const cte = await heldInvoicesSql(db)
  const {rows}=await db.query(cte + ' SELECT 1 FROM held h WHERE h.id=$4 AND h.session_id=$5 AND h.order_no=$6',
    [...params(notice.environment),notice.order_id,notice.session_id,notice.order_no])
  return rows.length===1
}

// Called immediately after a pending receipt and by the minute job if the
// contact snapshot arrived later or the original enqueue was interrupted.
export async function enqueueInvoiceHolds(db: Connection, sessionId?: string) {
  if (process.env.PAID_NOTIFICATIONS_ENABLED!=='true') return
  const targets=notificationTargets()
  const cte = await heldInvoicesSql(db)
  const {rows}=await db.query(cte + `
    SELECT h.* FROM held h
    WHERE ($4::text IS NULL OR h.session_id=$4)
      AND NOT EXISTS (SELECT 1 FROM d4u_content_record n WHERE n.deleted_at IS NULL
        AND n.key='paid-notification:'||$1||':'||h.id||':on_hold_email')
    ORDER BY h.held_at,h.session_id LIMIT 100`,[...params(targets.environment),sessionId??null])
  for (const row of rows) {
    const contact=row.contact_json
    const details={order_no:row.order_no,status:'On Hold',amount:Number(row.amount),
      method:installmentProvider(row.provider_id)?.label??'PayPal',transaction_id:row.transaction_id??'',
      reason:row.reason??'',hold_time:chinaTime(row.held_at),order_date:chinaTime(row.created_at),
      email:contact.email,shipping:contact.shipping_address,billing:contact.billing_address}
    const email=internalHoldEmail(details,row.currency_code,process.env.STOREFRONT_URL!)
    await saveInternalNotification(db,targets,row.id,{channel:'on_hold_email',order_no:row.order_no,
      session_id:row.session_id,email_body:email})
  }
}

export async function notifyInvoiceHold(db:Connection, sessionId:string) {
  try { await enqueueInvoiceHolds(db,sessionId) }
  catch { console.warn('Invoice hold email deferred to notification reconciliation') }
}

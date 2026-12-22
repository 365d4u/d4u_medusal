import type { Connection, Row } from '../modules/customization/store'
import { installmentProvider } from '../modules/oceanpayment/installments'
import { KLARNA_PROVIDER, klarnaApprovedSql, oceanDeclinedSql } from '../modules/payment-shared/ocean-finality'
import { ordinaryOrderSql } from './custom-native-order'
import { mailEscape } from './mail-escape'
import { notificationKey, notificationTargets, saveInternalNotification } from './payment-notification-outbox'

// A server-created marker survives replacement of the signed receipt. Never
// infer prior approval from the latest decline, the return URL or an audit log.
const candidates = `WITH candidates AS (
  SELECT f.target_id, f.target_type, f.session_id, f.contact_json, o.metadata,
    coalesce(o.display_id::text,k.payload->>'order_number') AS order_no,
    k.payload->>'payment_id' AS trade, k.payload->>'amount' AS amount,
    k.payload->>'currency' AS currency, k.created_at,
    CASE WHEN ${oceanDeclinedSql('r.payload','s.id')}
        OR (s.status='canceled' AND r.payload->>'payment_status'='-1')
      THEN 'klarna_failed_email'
      WHEN f.target_type='invoice' AND s.status NOT IN ('error','canceled','captured')
        AND s.deleted_at IS NULL AND o.status NOT IN ('canceled','completed')
        AND r.payload->>'payment_status'='-1' AND ${klarnaApprovedSql('r.payload','s')}
        AND coalesce(s.data->>'invoice_payment_version','0')=coalesce(i.payload->>'payment_version','0')
        AND coalesce(i.payload->>'payment_provider',s.provider_id)=s.provider_id
        AND coalesce(pc.captured_amount,0)=0 AND coalesce(pc.refunded_amount,0)=0
        AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.business_env=$1
          AND e.target_type='invoice' AND e.target_ref=o.id AND e.allocation_status<>'resolved')
      THEN 'klarna_approved_email' END AS channel
  FROM d4u_content_record k
  JOIN payment_session s ON s.id=k.payload->>'session_id' AND k.key='klarna-approval:'||s.id
    AND s.provider_id='${KLARNA_PROVIDER}' AND s.data#>>'{binding,session_id}'=s.id
    AND s.data#>>'{binding,trade_id}'=k.payload->>'payment_id' AND s.data#>>'{binding,method}'='Klarna'
  JOIN d4u_content_record r ON r.key='ocean-receipt:'||s.id AND r.deleted_at IS NULL
    AND r.payload->>'payment_id'=k.payload->>'payment_id' AND r.payload->>'order_number'=k.payload->>'order_number'
    AND lower(r.payload->>'methods')='klarna' AND r.payload->>'response_type'='1' AND r.payload->>'notice_type'='transaction'
  JOIN d4u_payment_contact f ON f.session_id=s.id AND f.collection_id=s.payment_collection_id
    AND f.provider_id=s.provider_id AND f.business_env=$1
  JOIN payment_collection pc ON pc.id=f.collection_id
  LEFT JOIN "order" o ON f.target_type='invoice' AND o.id=f.target_id AND o.deleted_at IS NULL
  LEFT JOIN d4u_content_record i ON i.key='invoice:'||o.display_id AND i.deleted_at IS NULL
  WHERE k.deleted_at IS NULL AND k.key LIKE 'klarna-approval:%' AND k.payload->>'environment'=$1
    AND k.created_at >= $2::timestamptz AND ($3::text IS NULL OR s.id=$3)
    AND ((f.target_type='invoice' AND i.payload->>'order_id'=o.id AND i.payload->>'payment_collection_id'=pc.id
      AND s.data->>'invoice_number'=o.display_id::text AND ${ordinaryOrderSql})
      OR (f.target_type='cart' AND k.payload->>'attempt_ref'=s.data#>>'{binding,attempt_ref}'))
    AND NOT EXISTS (SELECT 1 FROM payment p WHERE p.payment_session_id=s.id
      AND p.captured_at IS NOT NULL AND p.deleted_at IS NULL)
)`

function params(environment: string, session?: string) {
  const cutoff=process.env.PAID_NOTIFICATIONS_START_AT
  if (!cutoff || !Number.isFinite(Date.parse(cutoff))) throw new Error('Notification start time is required')
  return [environment,cutoff,session??null]
}

function approvalEmail(row: Row) {
  // Load template management only when needed, outside the provider initialization cycle.
  const {paymentEmailDetails, paymentSuccessEmail}: typeof import('./payment-success-email') = require('./payment-success-email')
  const details=paymentEmailDetails({
    display_id:row.order_no, total:row.amount, email:row.payer, metadata:row.metadata,
    shipping_address:row.shipping_address, billing_address:row.billing_address,
  },installmentProvider(KLARNA_PROVIDER)!.woo)
  return paymentSuccessEmail(details,row.currency,'klarna_approved')
}

function failureEmail(row: Row) {
  const label=row.target_type==='cart'?'Checkout':'Order'
  return {
    subject:`${label} Pay Failed#${row.order_no}`,
    html:`<h2>Klarna payment failed or was canceled after approval</h2><p>Pause fulfillment and check the latest payment status before requesting another payment.</p><p>${label} #${mailEscape(row.order_no)}<br>
      ${mailEscape(row.amount)} ${mailEscape(row.currency)}<br>Klarna transaction ${mailEscape(row.trade)}<br>
      ${mailEscape(row.payer??'')}</p>`,
  }
}

export async function enqueueKlarnaNotices(db: Connection, session?: string) {
  if (process.env.PAID_NOTIFICATIONS_ENABLED!=='true') return
  const targets=notificationTargets()
  const {rows}=await db.query(candidates+`
    SELECT target_id,target_type,session_id,order_no,channel,trade,amount,currency,contact_json->>'email' AS payer,
      CASE WHEN channel='klarna_approved_email' THEN contact_json->'shipping_address' END AS shipping_address,
      CASE WHEN channel='klarna_approved_email' THEN contact_json->'billing_address' END AS billing_address,
      CASE WHEN channel='klarna_approved_email' THEN metadata END AS metadata
    FROM candidates c WHERE channel IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM d4u_content_record n WHERE n.deleted_at IS NULL
      AND n.key='paid-notification:'||$1||':'||c.target_id||':'||c.channel||':'||c.session_id)
    ORDER BY c.created_at LIMIT 100`,params(targets.environment,session))
  for (const row of rows) {
    const email=row.channel==='klarna_failed_email' ? failureEmail(row) : await approvalEmail(row)
    await saveInternalNotification(db,targets,row.target_id,{channel:row.channel,order_no:row.order_no,
      session_id:row.session_id,email_body:email})
  }
}

export async function notifyKlarnaChange(db: Connection, session: string) {
  try { await enqueueKlarnaNotices(db,session) }
  catch { console.warn('Klarna notice deferred to notification reconciliation') }
}

export async function klarnaNoticeCurrent(db: Connection, p: Row) {
  if (!p.session_id) return false
  const {rows}=await db.query(candidates+' SELECT 1 FROM candidates WHERE target_id=$4 AND order_no=$5 AND channel=$6',
    [...params(p.environment,p.session_id),p.order_id,p.order_no,p.channel])
  return rows.length===1
}

// Suppress only the internal success mail for this exact trade. Customer
// receipts, accounting and the order_paid queue still require full capture.
export async function klarnaApprovalNotified(db: Connection, p: Row) {
  if (!p.session_id) return false
  const key=notificationKey(p.environment,p.order_id,'klarna_approved_email:'+p.session_id)
  const {rows}=await db.query(`SELECT 1 FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL
    AND payload->>'state' IN ('sent','sending','uncertain')`,[key])
  return rows.length>0
}

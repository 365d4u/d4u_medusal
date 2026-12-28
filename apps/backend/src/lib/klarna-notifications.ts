import { installmentFacts } from '../modules/unified-payment/payment-fact'
import { createHash } from 'node:crypto'
import type { Connection, Row } from '../modules/customization/store'
import { installmentProvider, plans } from '../modules/oceanpayment/installments'
import { installmentApprovedSql, oceanDeclinedSql } from '../modules/payment-shared/ocean-finality'
import { ordinaryOrderSql } from './custom-native-order'
import { installmentMailStart, retryChannel, retryKey, retryLink, retryMessage, saveCustomerRetry } from './installment-customer-mail'
import { mailEscape } from './mail-escape'
import { notificationKey, notificationTargets, saveInternalNotification } from './payment-notification-outbox'

// A server-created marker survives replacement of the signed receipt. Never
// infer prior approval from the latest decline, the return URL or an audit log.
const candidates = `WITH candidates AS (
  SELECT f.target_id, f.target_type, f.session_id, f.contact_json, o.metadata, s.provider_id,
    f.collection_id,f.payment_version,k.payload->>'attempt_ref' AS attempt_ref,
    i.payload->>'token' AS token,
    (s.deleted_at IS NULL AND pc.deleted_at IS NULL AND coalesce(pc.captured_amount,0)=0
      AND coalesce(pc.refunded_amount,0)=0 AND s.status<>'captured'
      AND f.contact_json->>'amount'=k.payload->>'amount'
      AND f.contact_json->>'currency_code'=lower(k.payload->>'currency')
      AND s.data#>>'{binding,amount}'=k.payload->>'amount'
      AND s.data#>>'{binding,currency}'=k.payload->>'currency'
      AND (f.target_type='cart' OR (
        o.status::text NOT IN ('canceled','cancelled','completed','archived') AND NOT o.is_draft_order
        AND lower(trim(coalesce(o.email,'')))=f.contact_json->>'owner_email'
        AND o.metadata->>'is_invoice'='true'
        AND lower(i.payload->>'currency_code')=lower(pc.currency_code)
        AND CASE WHEN i.payload->>'amount' ~ '^[0-9]{1,12}([.][0-9]{1,2})?$'
          THEN (i.payload->>'amount')::numeric=pc.amount ELSE false END
        AND o.customer_id IS NOT DISTINCT FROM (f.contact_json->>'customer_id')
        AND f.payment_version=coalesce(i.payload->>'payment_version','0')
        AND f.payment_version=coalesce(s.data->>'invoice_payment_version','0')
        AND coalesce(i.payload->>'payment_provider',s.provider_id)=s.provider_id
        AND i.payload->>'display_id'=o.display_id::text AND i.payload->>'token' ~ '^[a-f0-9]{64}$'
        AND NOT EXISTS (SELECT 1 FROM payment_session newer WHERE newer.payment_collection_id=f.collection_id
          AND newer.deleted_at IS NULL AND newer.created_at>s.created_at)
      ))
    ) AS retry_candidate,
    coalesce(o.display_id::text,k.payload->>'order_number') AS order_no,
    k.payload->>'payment_id' AS trade, k.payload->>'amount' AS amount,
    k.payload->>'currency' AS currency, k.created_at,
    CASE WHEN ${oceanDeclinedSql('r.payload','s.id')}
        OR (s.status='canceled' AND r.payload->>'payment_status'='-1')
      THEN lower(s.data#>>'{binding,method}')||'_failed_email'
      WHEN f.target_type='invoice' AND s.status NOT IN ('error','canceled','captured')
        AND s.deleted_at IS NULL AND o.status NOT IN ('canceled','completed')
        AND r.payload->>'payment_status'='-1' AND ${installmentApprovedSql('r.payload','s')}
        AND coalesce(s.data->>'invoice_payment_version','0')=coalesce(i.payload->>'payment_version','0')
        AND coalesce(i.payload->>'payment_provider',s.provider_id)=s.provider_id
        AND coalesce(pc.captured_amount,0)=0 AND coalesce(pc.refunded_amount,0)=0
        AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.business_env=$1
          AND e.target_type='invoice' AND e.target_ref=o.id AND e.allocation_status<>'resolved')
      THEN lower(s.data#>>'{binding,method}')||'_approved_email' END AS channel
  FROM d4u_content_record k
  JOIN payment_session s ON s.id=k.payload->>'session_id' AND k.key=lower(s.data#>>'{binding,method}')||'-approval:'||s.id
    AND (s.provider_id,s.data#>>'{binding,method}') IN (${plans.map(p=>`('${p.id}','${p.method}')`).join(',')})
    AND s.data#>>'{binding,session_id}'=s.id
    AND s.data#>>'{binding,trade_id}'=k.payload->>'payment_id'
  JOIN d4u_content_record r ON r.key='ocean-receipt:'||s.id AND r.deleted_at IS NULL
    AND r.payload->>'payment_id'=k.payload->>'payment_id' AND r.payload->>'order_number'=k.payload->>'order_number'
    AND lower(r.payload->>'methods')=lower(s.data#>>'{binding,method}') AND r.payload->>'response_type'='1' AND r.payload->>'notice_type'='transaction'
  JOIN d4u_payment_contact f ON f.session_id=s.id AND f.collection_id=s.payment_collection_id
    AND f.provider_id=s.provider_id AND f.business_env=$1
  JOIN payment_collection pc ON pc.id=f.collection_id
  LEFT JOIN "order" o ON f.target_type='invoice' AND o.id=f.target_id AND o.deleted_at IS NULL
  LEFT JOIN d4u_content_record i ON i.key='invoice:'||o.display_id AND i.deleted_at IS NULL
  WHERE k.deleted_at IS NULL AND (k.key LIKE 'klarna-approval:%' OR k.key LIKE 'afterpay-approval:%') AND k.payload->>'environment'=$1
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
  const plan=installmentProvider(row.provider_id)!
  const details=paymentEmailDetails({
    display_id:row.order_no, total:row.amount, email:row.payer, metadata:row.metadata,
    shipping_address:row.shipping_address, billing_address:row.billing_address,
  },plan.woo)
  return paymentSuccessEmail(details,row.currency,plan.method==='Klarna'?'klarna_approved':'afterpay_approved')
}

export function failureEmail(row: Row) {
  const method=installmentProvider(row.provider_id)!.method
  const label=row.target_type==='cart'?'Checkout':'Order'
  return {
    subject:`${label} Pay Failed#${row.order_no}`,
    html:`<h2>${method} payment failed or was canceled after approval</h2><p>Pause fulfillment and check the latest payment status before requesting another payment.</p><p>${label} #${mailEscape(row.order_no)}<br>
      ${mailEscape(row.amount)} ${mailEscape(row.currency)}<br>${method} transaction ${mailEscape(row.trade)}<br>
      ${mailEscape(row.payer??'')}</p>`,
  }
}

export async function enqueueInstallmentNotices(db: Connection, session?: string) {
  if (process.env.PAID_NOTIFICATIONS_ENABLED!=='true') return
  const targets=notificationTargets()
  const {rows}=await db.query(candidates+`
    SELECT target_id,target_type,provider_id,session_id,order_no,channel,trade,amount,currency,contact_json->>'email' AS payer,
      CASE WHEN channel IN ('klarna_approved_email','afterpay_approved_email') THEN contact_json->'shipping_address' END AS shipping_address,
      CASE WHEN channel IN ('klarna_approved_email','afterpay_approved_email') THEN contact_json->'billing_address' END AS billing_address,
      CASE WHEN channel IN ('klarna_approved_email','afterpay_approved_email') THEN metadata END AS metadata
    FROM candidates c WHERE channel IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM d4u_content_record n WHERE n.deleted_at IS NULL
      AND n.key='paid-notification:'||$1||':'||c.target_id||':'||c.channel||':'||c.session_id)
    ORDER BY c.created_at LIMIT 100`,params(targets.environment,session))
  const additional=await installmentFacts(db,targets.environment,process.env.PAID_NOTIFICATIONS_START_AT!,session)
  for (const row of [...rows,...additional]) {
    const email=row.channel.endsWith('_failed_email') ? failureEmail(row) : await approvalEmail(row)
    await saveInternalNotification(db,targets,row.target_id,{channel:row.channel,order_no:row.order_no,
      session_id:row.session_id,email_body:email})
  }
  const start=await installmentMailStart(db,targets.environment)
  const failures=await db.query(customerFailures+`
    AND c.created_at >= $4::timestamptz
    AND NOT EXISTS (SELECT 1 FROM d4u_content_record n WHERE n.deleted_at IS NULL
      AND n.key='paid-notification:'||$1||':'||c.target_id||':${retryChannel}:'||c.session_id)
    ORDER BY c.created_at LIMIT 100`,[...params(targets.environment,session),new Date(start).toISOString()])
  for (const row of failures.rows) await saveCustomerRetry(db,row)
  for (const row of additional) if (row.retry_candidate && new Date(row.created_at).getTime()>=start)
    await saveCustomerRetry(db,row)
}

// A payment attempt can be closed while the order is already paid by
// another attempt. Check the whole target, not just the failed session.
const customerFailures=candidates+`
  SELECT c.*, c.contact_json->>'email' AS payer
  FROM candidates c JOIN payment_collection pc ON pc.id=c.collection_id
  WHERE c.channel IN ('klarna_failed_email','afterpay_failed_email') AND c.retry_candidate
    AND lower(pc.currency_code)=lower(c.currency)
    AND CASE WHEN c.amount ~ '^[0-9]{1,12}[.][0-9]{2}$' THEN c.amount::numeric=pc.amount AND pc.amount>0 ELSE false END
    AND NOT EXISTS (SELECT 1 FROM payment p WHERE p.payment_collection_id=c.collection_id
      AND p.captured_at IS NOT NULL AND p.deleted_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.business_env=$1
      AND (e.session_id=c.session_id OR e.target_ref IN (c.target_id,c.collection_id)) AND e.allocation_status<>'resolved')
    AND NOT EXISTS (SELECT 1 FROM order_payment_collection l JOIN payment_collection x ON x.id=l.payment_collection_id
      WHERE l.order_id=c.target_id AND l.deleted_at IS NULL AND x.deleted_at IS NULL AND x.captured_amount>0)`

async function canRetryCart(db:Connection,row:Row) {
  const {rows}=await db.query(`SELECT 1 FROM d4u_storefront_checkout_attempt a
    JOIN cart t ON t.id=a.cart_id AND t.deleted_at IS NULL AND t.completed_at IS NULL
      AND t.customer_id IS NOT DISTINCT FROM a.customer_id AND lower(trim(t.email))=$8
    WHERE a.cart_id=$1 AND a.payment_session_id=$2 AND a.payment_collection_id=$3 AND a.attempt_ref=$4
      AND a.provider_id=$5 AND a.cart_revision=$6 AND a.customer_id IS NOT DISTINCT FROM $7
      AND a.deleted_at IS NULL AND a.state IN ('declined','cancelled') AND a.order_id IS NULL
      AND a.recovery_status='pending'
      AND NOT EXISTS (SELECT 1 FROM order_cart l WHERE l.cart_id=a.cart_id AND l.deleted_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM d4u_storefront_checkout_attempt b WHERE b.cart_id=a.cart_id
        AND b.deleted_at IS NULL AND b.id<>a.id AND (b.created_at>a.created_at OR b.state IN ('completed','captured_order_pending')))`,
    [row.target_id,row.session_id,row.collection_id,row.attempt_ref,row.provider_id,row.payment_version,row.contact_json.customer_id,row.payer])
  return rows.length===1
}

export async function prepareCustomerRetry(db:Connection,p:Row) {
  if (!p.session_id || !p.recipient || p.message_id!==createHash('sha256')
    .update(retryKey(p.environment,p.order_id,p.session_id)).digest('hex')) return 'INVALID_INSTALLMENT_RETRY'
  const unified=/^d4u_(pi|ci)_/.test(p.session_id)
  const {rows}=unified ? {rows:(await installmentFacts(db,p.environment,process.env.PAID_NOTIFICATIONS_START_AT!,p.session_id,true))
    .filter(r=>r.target_id===p.order_id && r.order_no===p.order_no && r.retry_candidate)}
    : await db.query(customerFailures+' AND c.target_id=$4 AND c.order_no=$5',
    [...params(p.environment,p.session_id),p.order_id,p.order_no])
  const row=rows[0]
  if (rows.length!==1 || row.provider_id!==p.provider_id || row.payment_version!==p.payment_version ||
      row.payer!==p.recipient || (!unified && row.target_type==='cart' && !await canRetryCart(db,row))) return 'RETRY_NO_LONGER_VALID'
  p.email_body=retryMessage(row,retryLink(row))
  return null
}

export async function notifyInstallmentChange(db: Connection, session: string) {
  try { await enqueueInstallmentNotices(db,session) }
  catch { console.warn('Installment notice deferred to notification reconciliation') }
}

export async function installmentNoticeCurrent(db: Connection, p: Row) {
  if (!p.session_id) return false
  if (/^d4u_(pi|ci)_/.test(p.session_id)) {
    const facts=await installmentFacts(db,p.environment,process.env.PAID_NOTIFICATIONS_START_AT!,p.session_id,true)
    return facts.length===1 && facts[0].target_id===p.order_id && facts[0].order_no===p.order_no && facts[0].channel===p.channel
  }
  const {rows}=await db.query(candidates+' SELECT 1 FROM candidates WHERE target_id=$4 AND order_no=$5 AND channel=$6',
    [...params(p.environment,p.session_id),p.order_id,p.order_no,p.channel])
  return rows.length===1
}

// Suppress only the internal success mail for this exact trade. Customer
// receipts, accounting and the order_paid queue still require full capture.
export async function installmentApprovalSuppression(db: Connection, p: Row) {
  if (!p.session_id) return null
  const plan=plans.find(v=>v.woo===p.payload?.method)
  if (!plan) return null
  const key=notificationKey(p.environment,p.order_id,plan.method.toLowerCase()+'_approved_email:'+p.session_id)
  const {rows}=await db.query(`SELECT 1 FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL
    AND payload->>'state' IN ('sent','sending','uncertain')`,[key])
  return rows.length ? plan.method.toUpperCase()+'_APPROVAL_NOTIFIED' : null
}

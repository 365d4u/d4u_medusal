import { database } from '../payment-shared/security'
import { businessEnvironment } from '../payment-shared/environment'
import { oceanCapturedSql, oceanDeclinedSql } from '../payment-shared/ocean-finality'
import { recordOceanNotice } from '../payment-shared/native-receipts'
import { checkoutOceanData } from './checkout-binding'
import { cancelOceanCheckout, retiredOcean } from './cancel-checkout'

// Poll outside workflow/transaction locks. Avoid closing a form the shopper
// may still be filling in. A signed absence retires a previously pending
// receipt only after the propagation window.
export async function pollOceanSessions(target:'checkout'|'invoice', post?:(record:any)=>Promise<void>) {
  const db=database(process.env.DATABASE_URL!)
  const invoice=target==='invoice'
  // Medusa may remove the previous session on a cart recalculation. The
  // attempt still owns its original order number, signed binding and terminal.
  const sessions=invoice ? 'payment_session' : `(
    SELECT a.payment_session_id AS id,a.provider_id,a.attempt_ref,a.amount_major,a.currency_code,
      coalesce(p.created_at,a.created_at) AS created_at,
      p.id IS NULL OR p.deleted_at IS NOT NULL AS detached,
      CASE WHEN p.id IS NULL OR p.deleted_at IS NOT NULL THEN coalesce(a.gateway_binding,p.data) ELSE p.data END AS data
    FROM d4u_storefront_checkout_attempt a LEFT JOIN payment_session p ON p.id=a.payment_session_id
    WHERE a.deleted_at IS NULL AND a.payment_session_id IS NOT NULL AND a.recovery_status='pending'
      AND a.state IN ('awaiting_provider','verifying','expired')
      AND (p.id IS NULL OR (p.payment_collection_id=a.payment_collection_id AND p.provider_id=a.provider_id
        AND (p.deleted_at IS NOT NULL OR p.status='pending'))))`
  const {rows}=await db.query(`SELECT s.id,s.data,r.payload AS receipt,
      ${invoice ? 'false AS detached' : 's.detached,s.provider_id,s.attempt_ref,s.amount_major,s.currency_code,s.id AS payment_session_id'},
      ${invoice ? 'i.payload' : 'NULL'} AS invoice, s.created_at<now()-interval '15 minutes' AS mature
    FROM ${sessions} s
    ${invoice ? `JOIN d4u_content_record i ON i.key='invoice:'||(s.data->>'invoice_number') AND i.deleted_at IS NULL
      AND i.payload->>'payment_collection_id'=s.payment_collection_id
      JOIN payment_collection pc ON pc.id=s.payment_collection_id AND pc.deleted_at IS NULL AND coalesce(pc.captured_amount,0)<pc.amount
      JOIN "order" o ON o.id=i.payload->>'order_id' AND o.deleted_at IS NULL AND o.canceled_at IS NULL`
    : ''}
    LEFT JOIN d4u_content_record r ON r.key='ocean-receipt:'||s.id AND r.deleted_at IS NULL
    LEFT JOIN d4u_content_record last_check ON last_check.key='ocean-check:'||s.id AND last_check.deleted_at IS NULL
    WHERE s.provider_id LIKE 'pp_oceanpayment%' ${invoice ? "AND s.deleted_at IS NULL AND s.status='pending'" : ''}
      AND (s.data#>>'{binding,session_id}'=s.id ${invoice ? '' : "OR (s.detached AND s.data->'binding' IS NOT NULL)"})
      AND s.created_at < now()-interval '2 minutes'
      AND (s.created_at>now()-interval '48 hours' OR r.payload->>'payment_status'='-1'
        ${invoice ? "OR s.id IN (i.payload->>'installment_return_session_id',i.payload->>'klarna_return_session_id')" : ''})
      AND NOT coalesce(${oceanCapturedSql('r.payload','s.id')} OR ${oceanDeclinedSql('r.payload','s.id')},false)
      AND (last_check.updated_at IS NULL OR last_check.updated_at<now()-interval '2 minutes')
    ORDER BY last_check.updated_at NULLS FIRST,s.created_at DESC LIMIT 24`)
  for (let index=0;index<rows.length;index+=4) await Promise.all(rows.slice(index,index+4).map(async row=>{
    try {
      await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
        VALUES($1,$1,'{}',now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO UPDATE SET updated_at=now()`,
        ['ocean-check:'+row.id])
      const secret=process.env.COOKIE_SECRET!
      const data=row.detached ? checkoutOceanData(row,row.data,secret) : row.data
      if (!data) return
      const status=await cancelOceanCheckout(data,secret,row.receipt,false)
      if (status==='paid' && row.invoice) await post?.(row.invoice)
      if (retiredOcean(status) && (status==='closed' || (row.mature && (row.detached || row.receipt ||
          row.invoice?.installment_return_session_id===row.id || row.invoice?.klarna_return_session_id===row.id)))) {
        const b=data.binding
        await recordOceanNotice(process.env.DATABASE_URL!,b,{query_closed:true,payment_status:'0',payment_authType:'0',
          order_number:b.order_number || b.ocean_order_number || b.session_id,order_currency:b.currency,order_amount:b.amount,
          payment_id:b.trade_id ?? row.receipt?.payment_id,methods:b.method,notice_type:'transaction',response_type:'1'})
      }
    } catch { console.warn(JSON.stringify({event:'ocean_recovery_deferred',target})) }
  }))
}

// Re-drive the original winning session after a worker crash or workflow error.
// completeInvoicePayment selects ledger evidence first, including prior versions.
export async function retryInvoicePosting(post:(record:any)=>Promise<void>) {
  const {rows}=await database(process.env.DATABASE_URL!).query(`SELECT i.payload
    FROM d4u_payment_gateway_evidence e JOIN payment_session s ON s.id=e.session_id AND s.deleted_at IS NULL
    JOIN d4u_content_record i ON i.key='invoice:'||(s.data->>'invoice_number') AND i.deleted_at IS NULL
      AND i.payload->>'order_id'=e.target_ref AND i.payload->>'payment_collection_id'=s.payment_collection_id
    JOIN payment_collection pc ON pc.id=s.payment_collection_id AND pc.deleted_at IS NULL
    WHERE e.business_env=$1 AND e.target_type='invoice' AND e.allocation_status='allocated'
      AND coalesce(pc.captured_amount,0)<pc.amount AND e.updated_at<now()-interval '2 minutes'
    ORDER BY e.updated_at LIMIT 25`,[businessEnvironment()])
  for (const row of rows) {
    try { await post(row.payload) }
    catch { console.warn(JSON.stringify({event:'invoice_posting_deferred'})) }
  }
}

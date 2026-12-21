import { businessEnvironment } from '../modules/payment-shared/environment'
import { database } from '../modules/payment-shared/security'
import { plans } from '../modules/oceanpayment/installments'
import { ordinaryOrderSql } from './custom-native-order'
import { completeInvoicePayment } from './invoices'
import { enqueuePaidOrder } from './paid-notifications'

// A gateway can promote an authorization after the browser has gone away.
// Only a recorded pending -> success transition on the same trade may retry.
// The audit snapshot identifies candidates. It is never proof of payment.
const candidates = `
  SELECT DISTINCT i.payload->>'display_id' AS display_id, o.id AS order_id,
    pc.id AS payment_collection_id, s.id AS session_id, r.payload->>'payment_id' AS transaction_id
  FROM d4u_invoice_audit a
  JOIN d4u_content_record i ON i.key='invoice:'||a.invoice_number AND i.deleted_at IS NULL
  JOIN "order" o ON o.id=i.payload->>'order_id' AND o.display_id::text=a.invoice_number
  JOIN order_payment_collection l ON l.order_id=o.id AND l.deleted_at IS NULL
  JOIN payment_collection pc ON pc.id=l.payment_collection_id AND pc.id=i.payload->>'payment_collection_id'
  JOIN payment_session s ON s.payment_collection_id=pc.id AND s.deleted_at IS NULL
  JOIN d4u_payment_contact f ON f.business_env=$1 AND f.target_type='invoice' AND f.target_id=o.id
    AND f.collection_id=pc.id AND f.session_id=s.id AND f.provider_id=s.provider_id
  JOIN d4u_content_record r ON r.key='ocean-receipt:'||s.id AND r.deleted_at IS NULL
  WHERE a.source='ocean_receipt' AND a.operation='UPDATE' AND a.provenance='recorded'
    AND a.occurred_at BETWEEN greatest(now()-interval '48 hours',$3::timestamptz) AND now()-interval '2 minutes'
    AND a.before_value->>'payment_status'='-1' AND a.after_value->>'payment_status'='1'
    AND a.before_value->>'payment_id'=a.after_value->>'payment_id'
    AND a.after_value->>'payment_id'=r.payload->>'payment_id'
    AND a.after_value->>'order_number'=r.payload->>'order_number'
    AND i.payload->>'display_id'=a.invoice_number AND s.data->>'invoice_number'=a.invoice_number
    AND o.deleted_at IS NULL AND o.canceled_at IS NULL AND o.status='pending' AND ${ordinaryOrderSql}
    AND pc.deleted_at IS NULL AND pc.status='not_paid' AND coalesce(pc.captured_amount,0)=0
    AND coalesce(pc.authorized_amount,0)=0 AND coalesce(pc.refunded_amount,0)=0
    AND s.status='pending' AND s.provider_id=ANY($2::text[]) AND s.data->>'mode'='installment'
    AND s.data->'binding'->>'session_id'=s.id AND s.data->'binding'->>'trade_id'=r.payload->>'payment_id'
    AND r.payload->>'payment_status'='1' AND r.payload->>'payment_authType' IN ('1','3')
    AND r.payload->>'response_type'='1' AND r.payload->>'notice_type'='transaction'
    AND s.amount=pc.amount AND s.currency_code=pc.currency_code
    AND NOT EXISTS (SELECT 1 FROM payment p WHERE p.payment_collection_id=pc.id)
    AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.business_env=$1
      AND ((e.target_type='invoice' AND e.target_ref=o.id) OR
        (e.gateway_family='ocean' AND e.psp_transaction_id=r.payload->>'payment_id'))
      AND NOT (e.allocation_status='allocated' AND e.session_id=s.id AND e.target_type='invoice'
        AND e.target_ref=o.id AND e.gateway_family='ocean' AND e.psp_transaction_id=r.payload->>'payment_id'))
  ORDER BY display_id LIMIT 25`

export async function recoverInstallmentInvoices(scope:any) {
  const cutoff=process.env.PAID_NOTIFICATIONS_START_AT
  if (!cutoff || !Number.isFinite(Date.parse(cutoff))) return
  const db=database(process.env.DATABASE_URL!)
  const {rows}=await db.query(candidates,[businessEnvironment(),plans.map(p=>p.id),cutoff])
  for (const row of rows) {
    try {
      // The provider rechecks the original signature, sealed binding and
      // amount under the invoice lock. No checkout, debit or PayPal fallback.
      const {invoice}=await completeInvoicePayment(scope,row,{
        sessionId:row.session_id,transactionId:row.transaction_id,
      })
      if (invoice.status!=='paid') throw new Error('Installment still unconfirmed')
      await enqueuePaidOrder(scope,row.order_id)
    } catch {
      scope.resolve('logger').warn('Installment confirmation requires review for invoice '+row.display_id)
    }
  }
}

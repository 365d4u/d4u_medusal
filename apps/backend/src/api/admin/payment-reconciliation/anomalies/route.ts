import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { hasFinanceAccess } from '../../../../lib/staff-access'
import { businessEnvironment } from '../../../../modules/payment-shared/environment'
import { database } from '../../../../modules/payment-shared/security'

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control','private, no-store')
  if (!await hasFinanceAccess(req)) return res.status(403).json({code:'FORBIDDEN'})
  const limit = Math.max(1,Math.min(100,Math.floor(Number(req.query.limit)||50)))
  const offset = Math.max(0,Math.floor(Number(req.query.offset)||0))
  const {rows} = await database(process.env.DATABASE_URL!).query(`
    SELECT 'capture' AS kind,gateway_family,psp_transaction_id,target_type,target_ref,session_id,
      amount_minor,currency_code,allocation_status AS status,note,NULL AS psp_refund_id,updated_at
    FROM d4u_payment_gateway_evidence WHERE business_env=$1 AND allocation_status IN
      ('unallocated_extra_capture','manual_resolution_required')
    UNION ALL
    SELECT 'refund','paypal',capture_id,'refund',request_key,session_id,amount_minor,lower(currency_code),
      status,NULL,psp_refund_id,updated_at FROM d4u_payment_refund_guard
      WHERE business_env=$1 AND status IN ('pending_reconciliation','in_progress')
    UNION ALL
    SELECT 'external_notice',payload->>'family',payload->>'capture','notice',
      coalesce(payload->>'dispute',payload->>'event_id',key),payload->>'reference',
      (payload->>'amount_minor')::numeric,payload->>'currency','pending_reconciliation',payload->>'event',payload->>'refund',updated_at
    FROM d4u_content_record WHERE deleted_at IS NULL AND key LIKE 'psp-notice:'||$1||':%'
    UNION ALL
    SELECT 'checkout',e.gateway_family,e.psp_transaction_id,'storefront_checkout',a.cart_id,a.payment_session_id,
      (a.amount_major::numeric*100)::bigint,a.currency_code,a.recovery_status,a.failure_code,NULL,a.updated_at
    FROM d4u_storefront_checkout_attempt a LEFT JOIN d4u_payment_gateway_evidence e
      ON e.session_id=a.payment_session_id AND e.business_env=$1 AND e.target_type='storefront_checkout'
      AND e.allocation_status IN ('allocated','manual_resolution_required')
    WHERE a.state='captured_order_pending' AND a.order_id IS NULL AND a.deleted_at IS NULL
      AND e.allocation_status IS DISTINCT FROM 'manual_resolution_required'
    ORDER BY updated_at DESC,kind,target_ref,psp_transaction_id LIMIT $2 OFFSET $3`,[businessEnvironment(),limit,offset])
  return res.json({anomalies:rows,limit,offset})
}

import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { hasFinanceAccess } from '../../../../lib/staff-access'
import { hasD4uInvoiceTable } from '../../../../lib/invoice-pg'
import { businessEnvironment } from '../../../../modules/payment-shared/environment'
import { database } from '../../../../modules/payment-shared/security'
import { unifiedPaymentSchema } from '../../../../modules/payment-shared/target'

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control','private, no-store')
  if (!await hasFinanceAccess(req)) return res.status(403).json({code:'FORBIDDEN'})
  const limit = Math.max(1,Math.min(100,Math.floor(Number(req.query.limit)||50)))
  const offset = Math.max(0,Math.floor(Number(req.query.offset)||0))
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : ''
  const db = database(process.env.DATABASE_URL!)
  const [uSchema, hasD4u] = await Promise.all([
    unifiedPaymentSchema(db),
    hasD4uInvoiceTable(db),
  ])
  const d4uSettledExclusion = hasD4u
    ? `AND NOT EXISTS (SELECT 1 FROM public.d4u_invoice di
        WHERE di.payment_target_id=e.target_ref AND di.business_env=e.business_env AND di.deleted_at IS NULL
          AND di.status IN ('paid','refunded') AND lower(di.currency_code)=e.currency_code
          AND di.captured_cents>=di.amount_cents AND di.captured_cents>=e.amount_minor)`
    : ''
  const legacyDirectSettledExclusion = uSchema.installed
    ? `AND NOT EXISTS (SELECT 1 FROM d4u_payment_intent u
        JOIN "order" o ON o.id=u.target_id AND o.deleted_at IS NULL
          AND o.metadata->>'is_invoice'='true' AND o.status<>'canceled'
          AND lower(o.currency_code)=e.currency_code
        JOIN d4u_content_record inv ON inv.key='invoice:'||o.display_id AND inv.deleted_at IS NULL
          AND inv.payload->>'order_id'=o.id
        WHERE u.business_env=e.business_env AND u.target_type='invoice'
          AND u.target_id=e.target_ref AND u.status='settled' AND u.posting_session_id IS NULL
          AND u.intent_no=e.session_id AND u.provider_payment_id=e.psp_transaction_id
          AND lower(u.currency_code)=e.currency_code
          AND u.amount_cents>=e.amount_minor
          AND u.amount_cents>=round((inv.payload->>'amount')::numeric*100))`
    : ''
  const hasUpi = uSchema.installed && (uSchema.hasIntentNo || uSchema.hasGatewayOrderNo)
  const gwExpr = uSchema.hasGatewayOrderNo ? 'u.gateway_order_no' : 'NULL::text'
  const intentExpr = uSchema.hasIntentNo ? 'u.intent_no' : 'NULL::text'
  const upiJoin = hasUpi
    ? `LEFT JOIN LATERAL (
        SELECT ${gwExpr} AS gateway_order_no, ${intentExpr} AS intent_no
        FROM d4u_payment_intent u
        WHERE u.business_env=$1 AND (
          ${uSchema.hasIntentNo ? 'u.intent_no=base.session_id OR ' : ''}u.posting_session_id=base.session_id
          ${uSchema.hasGatewayOrderNo ? ' OR u.gateway_order_no=base.session_id' : ''}
        )
        ORDER BY u.created_at DESC LIMIT 1
      ) upi ON true`
    : 'LEFT JOIN LATERAL (SELECT NULL::text AS gateway_order_no, NULL::text AS intent_no) upi ON true'
  const {rows} = await db.query(`
    WITH base AS (
      SELECT 'capture' AS kind,gateway_family,psp_transaction_id,target_type,target_ref,session_id,
        amount_minor,currency_code,allocation_status AS status,note,NULL AS psp_refund_id,updated_at
      FROM d4u_payment_gateway_evidence WHERE business_env=$1 AND allocation_status IN
        ('unallocated_extra_capture','manual_resolution_required')
      UNION ALL
      SELECT 'capture',e.gateway_family,e.psp_transaction_id,e.target_type,e.target_ref,e.session_id,
        e.amount_minor,e.currency_code,'allocated_invoice_unsettled','INVOICE_POSTING_REQUIRED',NULL,e.updated_at
      FROM d4u_payment_gateway_evidence e
      WHERE e.business_env=$1 AND e.target_type='invoice' AND e.allocation_status='allocated'
        AND NOT EXISTS (SELECT 1 FROM order_payment_collection l JOIN payment_collection pc
          ON pc.id=l.payment_collection_id AND pc.deleted_at IS NULL
          WHERE l.order_id=e.target_ref AND l.deleted_at IS NULL AND lower(pc.currency_code)=e.currency_code
            AND pc.captured_amount>=pc.amount AND pc.captured_amount*100>=e.amount_minor)
        ${d4uSettledExclusion}
        ${legacyDirectSettledExclusion}
      UNION ALL
      SELECT 'capture','paypal',r.payload->>'capture',coalesce(e.target_type,'paypal'),coalesce(e.target_ref,r.payload->>'resource'),
        coalesce(e.session_id,r.payload->>'session'),e.amount_minor,e.currency_code,'external_review',r.payload->>'event',NULL,r.updated_at
      FROM d4u_content_record r LEFT JOIN d4u_payment_gateway_evidence e ON e.business_env=$1 AND e.gateway_family='paypal'
        AND e.psp_transaction_id=r.payload->>'capture'
      WHERE r.key LIKE 'paypal-exception:%' AND r.payload->>'env'=$1 AND r.deleted_at IS NULL AND r.payload->>'event_id' IS NULL
      UNION ALL
      SELECT 'refund','paypal',capture_id,'refund',request_key,session_id,amount_minor,lower(currency_code),
        status,NULL,psp_refund_id,updated_at FROM d4u_payment_refund_guard
        WHERE business_env=$1 AND status IN ('pending_reconciliation','in_progress')
      UNION ALL
      SELECT 'external_notice',payload->>'family',payload->>'capture','notice',
        coalesce(payload->>'dispute',payload->>'event_id',key),coalesce(payload->>'reference',payload->>'session'),
        (payload->>'amount_minor')::numeric,payload->>'currency','pending_reconciliation',payload->>'event',payload->>'refund',updated_at
      FROM d4u_content_record WHERE deleted_at IS NULL AND (
        key LIKE 'psp-notice:'||$1||':%' OR
        (key LIKE 'paypal-exception:%' AND payload->>'env'=$1 AND payload->>'event_id' IS NOT NULL))
      UNION ALL
      SELECT 'checkout',e.gateway_family,e.psp_transaction_id,'storefront_checkout',a.cart_id,a.payment_session_id,
        (a.amount_major::numeric*100)::bigint,a.currency_code,a.recovery_status,a.failure_code,NULL,a.updated_at
      FROM d4u_storefront_checkout_attempt a LEFT JOIN d4u_payment_gateway_evidence e
        ON e.session_id=a.payment_session_id AND e.business_env=$1 AND e.target_type='storefront_checkout'
        AND e.allocation_status IN ('allocated','manual_resolution_required')
      WHERE a.state='captured_order_pending' AND a.order_id IS NULL AND a.deleted_at IS NULL
        AND e.allocation_status IS DISTINCT FROM 'manual_resolution_required'
    )
    SELECT base.*, upi.gateway_order_no, upi.intent_no
    FROM base
    ${upiJoin}
    WHERE ($4='' OR strpos(lower(concat_ws(' ',
      base.psp_transaction_id, base.target_ref, base.session_id, base.note,
      upi.gateway_order_no, upi.intent_no)), lower($4))>0)
    ORDER BY base.updated_at DESC,base.kind,base.target_ref,base.psp_transaction_id LIMIT $2 OFFSET $3`,
    [businessEnvironment(),limit,offset,q])
  return res.json({anomalies:rows,limit,offset})
}

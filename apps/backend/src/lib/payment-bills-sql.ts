import { depositSql } from './deposit-bill'
import { decimal } from '../adapters/order-center-invoices'
import { installmentApprovedSql, oceanDeclinedSql } from '../modules/payment-shared/ocean-finality'
import type { UnifiedPaymentSchema } from '../modules/payment-shared/target'
import { ordinaryOrderSql } from './custom-native-order'
import { invoiceAttemptSql } from './invoice-payment-protection'
import { invoiceCaptureCTE } from './invoice-reporting'
import { KLARNA_INVOICE_PROVIDER } from './invoice-payment-status'

type UnifiedFlags = Pick<UnifiedPaymentSchema, 'installed' | 'hasIntentNo' | 'hasGatewayOrderNo' | 'hasOrderCart'>

function unifiedRefsLateral(flags: UnifiedFlags, whereClause: string) {
  if (!flags.installed || (!flags.hasIntentNo && !flags.hasGatewayOrderNo)) {
    return 'SELECT NULL::text AS gateway_order_no,NULL::text AS intent_no,NULL::text AS search_ids'
  }
  const gw = flags.hasGatewayOrderNo ? 'u.gateway_order_no' : 'NULL::text'
  const intent = flags.hasIntentNo ? 'u.intent_no' : 'NULL::text'
  const gwOrder = flags.hasGatewayOrderNo ? '(u.gateway_order_no IS NOT NULL) DESC,' : ''
  return `SELECT
    (array_agg(${gw} ORDER BY (u.status='settled') DESC,
      (u.status IN ('captured_pending_fulfillment','manual_review_required','awaiting_clearing')) DESC,
      ${gwOrder} u.created_at DESC, u.id DESC))[1] AS gateway_order_no,
    (array_agg(${intent} ORDER BY (u.status='settled') DESC,
      (u.status IN ('captured_pending_fulfillment','manual_review_required','awaiting_clearing')) DESC,
      u.created_at DESC, u.id DESC))[1] AS intent_no,
    string_agg(concat_ws(' ',${gw},${intent}),' ') AS search_ids
  FROM d4u_payment_intent u
  WHERE u.business_env=$1 AND (${whereClause})`
}

// Only explicitly public fields can participate in a search. In particular never
// stringify a payment, a Woo order, a binding, or an entire metadata object.
const array = (field: string) => `CASE WHEN jsonb_typeof(${field})='array' THEN ${field} ELSE '[]'::jsonb END`
const addressFields = (a: string) => `${a}->>'first_name',${a}->>'last_name',${a}->>'phone',${a}->>'email',
  regexp_replace(${a}->>'phone','[^0-9]','','g')`
const lineNames = (field: string) => `(SELECT string_agg(concat_ws(' ',v->>'title',v->>'name'),' ')
  FROM jsonb_array_elements(${array(field)}) v)`
const publicIds = (p: string) => `${p}.data->>'capture_id',${p}.data->>'ocean_payment_id',${p}.data->>'last_refund_id',
  ${p}.data#>>'{binding,order_id}',${p}.data#>>'{binding,trade_id}'`
const match = (fields: string) => `strpos(lower(concat_ws(' ',${fields})),lower($2::text))>0`
const nativeSearch = match(`o.display_id,o.id,o.email,i.payload->>'email',i.payload->>'invoice_email_recipient',
  i.payload->>'note',i.payload->>'customer_note',i.payload->>'title',${lineNames("i.payload->'items'")},
  o.metadata->>'_crm',o.metadata->>'crm_id',o.metadata->>'_respond',o.metadata->>'cd_no',o.metadata->>'cdNo',
  o.metadata->>'delivery_no',o.metadata->>'tracking_number',o.metadata->>'woo_bill_number',
  ${addressFields('to_jsonb(ba)')},${addressFields('to_jsonb(sa)')},
  f.contact->>'email',${addressFields("(f.contact->'billing_address')")},${addressFields("(f.contact->'shipping_address')")},
  ds.contact_json->>'email',${addressFields("(ds.contact_json->'billing_address')")},${addressFields("(ds.contact_json->'shipping_address')")},
  ds.provider_payment_id,ds.provider_session_id,
  pay.ids,attempt.ids,ev.ids,upi_refs.search_ids,(SELECT string_agg(g.psp_refund_id,' ') FROM d4u_payment_refund_guard g
    JOIN payment p ON p.payment_session_id=g.session_id WHERE g.business_env=$1 AND p.payment_collection_id=pc.id),
  (SELECT string_agg(l.title,' ') FROM order_item oi JOIN order_line_item l ON l.id=oi.item_id AND l.deleted_at IS NULL
    WHERE oi.order_id=o.id AND oi.version=o.version AND oi.deleted_at IS NULL)`)

const wooSearch = match(`n.number,n.transaction_id,n.method,n.attempt_ids,n.paypal_order,n.deferred_id,n.deferred_ref,w.transaction_id,w.legacy_capture_id,
  w.medusa_invoice_id,b.payload->>'billing_email',b.payload->>'customer_note',b.payload->>'note',b.payload->>'title',
  b.payload->>'customer_name',b.payload->>'billing_phone',b.payload->>'crm_id',b.payload->>'_crm',
  b.payload->>'delivery_no',b.payload->>'cd_no',b.payload->>'cdNo',b.payload->>'tracking_number',
  b.payload->>'paypal_order_id',b.payload#>>'{woo_rest,transaction_id}',b.payload#>>'{woo_rest,customer_note}',
  ${addressFields("(b.payload#>'{woo_rest,billing}')")},${addressFields("(b.payload#>'{woo_rest,shipping}')")},
  ${lineNames("b.payload#>'{woo_rest,line_items}'")},${lineNames("b.payload#>'{woo_rest,fee_lines}'")},
  ${lineNames("b.payload->'items'")},
  ${addressFields("(b.payload->'billing')")},${addressFields("(b.payload->'shipping')")},
  (SELECT string_agg(concat_ws(' ',${addressFields('a')}),' ') FROM jsonb_array_elements(${array("b.payload->'addresses'")}) a),
  (SELECT string_agg(m->>'value',' ') FROM jsonb_array_elements((${array("b.payload->'meta_data'")}) ||
    (${array("b.payload#>'{woo_rest,meta_data}'")})) m
    WHERE jsonb_typeof(m->'value') IN ('string','number') AND m->>'key' IN ('_crm','crm_id','_respond','cdNo','cd_no','delivery_no','_ppcp_paypal_order_id',
      '_ppcp_paypal_capture_id','_transaction_id','_oceanpayment_payment_id','_paypal_order_id'))`)

// Extend the existing running-sum report with the winning payment and its
// timestamp provenance. Never join raw refunds to raw captures (fan-out).
const d4uNativeSearch = match(`d.display_id,d.id,d.recipient_email,d.payer_email,d.note,d.customer_note,
  d.crm_ref,d.woo_bill_number,d.paid_transaction_id,d.paid_paypal_order_id,d.paid_gateway_order_no,
  d.metadata_json->>'_crm',d.metadata_json->>'crm_id',d.metadata_json->>'_respond',
  d.metadata_json->>'cd_no',d.metadata_json->>'cdNo',d.metadata_json->>'delivery_no',d.metadata_json->>'tracking_number',
  ${addressFields('d.billing_address_json')},${addressFields('d.shipping_address_json')},
  ev.ids,upi_refs.search_ids,
  (SELECT string_agg(it.title,' ') FROM public.d4u_invoice_item it WHERE it.invoice_id=d.id)`)

function d4uNativeBranchSql(search: boolean, unified: UnifiedFlags) {
  return `UNION ALL
    SELECT d.id AS medusa_id, d.display_id::text AS number,
      d.created_at, d.paid_at,
      coalesce(d.paid_time_basis, CASE WHEN d.status IN ('paid','refunded') THEN 'payment_captured_at' ELSE 'unpaid' END) AS basis,
      d.woo_bill_number AS woo_number,
      d.origin,
      coalesce(d.paid_provider_id, CASE WHEN upi.active THEN upi.provider_id END, d.payment_provider) AS gateway,
      d.paid_transaction_id AS tx,
      d.paid_paypal_order_id AS paypal,
      coalesce(d.paid_gateway_order_no, upi_refs.gateway_order_no) AS gateway_order_no,
      upi_refs.intent_no AS intent_no,
      CASE WHEN d.paid_transaction_id IS NOT NULL THEN
        ARRAY[(CASE WHEN d.paid_channel='paypal' THEN 'paypal:' ELSE 'ocean:' END)||d.paid_transaction_id]
      END AS transactions,
      (d.amount_cents / 100.0)::numeric AS gross,
      (d.captured_cents / 100.0)::numeric AS captured,
      (d.refunded_cents / 100.0)::numeric AS refunded,
      CASE WHEN d.status='paid' AND d.captured_cents>=d.amount_cents THEN 'paid'
           WHEN d.status='refunded' THEN 'paid'
           WHEN d.status='canceled' THEN 'canceled'
           WHEN d.captured_cents>0 THEN 'pending_review'
           WHEN ev.unresolved THEN 'on_hold'
           WHEN upi.protection IS NOT NULL THEN upi.protection
           WHEN upi.status='failed' THEN 'failed'
           ELSE 'unpaid' END AS state,
      array_remove(ARRAY[
        CASE WHEN d.captured_cents>d.amount_cents OR (d.captured_cents>0 AND d.captured_cents<d.amount_cents)
          OR d.refunded_cents>d.captured_cents OR d.amount_cents<=0
          THEN 'INVOICE_MISMATCH' END,
        CASE WHEN ev.extra THEN 'UNALLOCATED_EXTRA_CAPTURE' END,
        CASE WHEN ev.unresolved THEN 'UNRESOLVED_CAPTURE' END,
        CASE WHEN EXISTS (SELECT 1 FROM d4u_notification_review v
          WHERE v.business_env=$1 AND v.source_id=d.id AND v.job='receipt' AND v.state<>'resolved')
          THEN 'CONTACT_CONFLICT' END
      ], NULL) AS issues,
      jsonb_build_object(
        'storage_backend', 'd4u_invoice',
        'billing', d.billing_address_json,
        'shipping', d.shipping_address_json,
        'payer', d.payer_email,
        'order_status', CASE WHEN d.status='canceled' THEN 'canceled' WHEN d.completed_at IS NOT NULL THEN 'completed' ELSE 'pending' END,
        'no_ocean_limit', d.no_ocean_limit,
        'authorized', false,
        'active', coalesce(upi.active, false),
        'unified_active', coalesce(upi.active, false)
      ) AS info,
      ${search ? d4uNativeSearch : 'true'} AS matches
    FROM public.d4u_invoice d
    LEFT JOIN LATERAL (${unified.installed ? invoiceAttemptSql('d.payment_target_id') :
      'SELECT NULL::text AS provider_id,NULL::text AS status,NULL::text AS protection,false AS active'}) upi ON true
    LEFT JOIN LATERAL (${unifiedRefsLateral(unified, "u.target_type='invoice' AND u.target_id=d.payment_target_id")}) upi_refs ON true
    LEFT JOIN LATERAL (
      SELECT bool_or(e.allocation_status='unallocated_extra_capture') AS extra,
        bool_or(e.allocation_status='manual_resolution_required') AS unresolved,
        string_agg(e.psp_transaction_id,' ') AS ids
      FROM d4u_payment_gateway_evidence e
      WHERE e.business_env=$1 AND e.target_type='invoice' AND e.target_ref=d.payment_target_id
        ${search ? '' : "AND e.allocation_status IN ('unallocated_extra_capture','manual_resolution_required')"}
    ) ev ON true
    WHERE d.business_env=$1 AND d.deleted_at IS NULL`
}

function nativeSql(search: boolean, unified: UnifiedFlags, hasD4uInvoice = false) {
  const currentAttempt = `coalesce(a.data->>'invoice_payment_version','0')=coalesce(i.payload->>'payment_version','0')
    AND (i.payload->>'payment_provider' IS NULL OR i.payload->>'payment_provider'=a.provider_id)`
  // A detail lookup still needs migration counterparts. Compute running
  // totals once, even when PostgreSQL chooses a nested loop over invoices.
  return invoiceCaptureCTE + `, settlements AS MATERIALIZED (
    SELECT c.payment_collection_id,sum(c.amount) AS captured,
      (array_agg(c.paid_at ORDER BY c.paid_at,c.id) FILTER (WHERE c.running_amount>=${decimal("r.payload->>'amount'")}))[1] AS paid_at,
      (array_agg(c.time_basis ORDER BY c.paid_at,c.id) FILTER (WHERE c.running_amount>=${decimal("r.payload->>'amount'")}))[1] AS basis,
      (array_agg(c.payment_id ORDER BY c.paid_at,c.id) FILTER (WHERE c.running_amount>=${decimal("r.payload->>'amount'")}))[1] AS winner
    FROM cumulative c JOIN records r ON c.payment_collection_id=r.payload->>'payment_collection_id'
    GROUP BY c.payment_collection_id
  ), native AS MATERIALIZED (
    SELECT o.id AS medusa_id,o.display_id::text AS number,
      coalesce(${timestamp("i.payload->>'created_at'")},i.created_at) AS created_at,coalesce(s.paid_at,ds.paid_at) AS paid_at,
      coalesce(s.basis,ds.basis,CASE WHEN pc.captured_amount>=pc.amount AND pc.amount>0 THEN 'missing_review' ELSE 'unpaid' END) AS basis,
      CASE WHEN i.payload->>'created_by'='api:woo-bill' THEN o.metadata->>'woo_bill_number' END AS woo_number,
      CASE WHEN i.payload->>'created_by'='api:woo-bill' THEN 'woo_migrated'
           WHEN o.metadata->>'woo_mobile_staff_id' IS NOT NULL THEN 'woo_mobile'
           WHEN i.payload->>'created_by' IN ('api:woocommerce-compat','api:crm') OR o.metadata->>'_crm' IS NOT NULL
             OR o.metadata->>'is_crm_order' IN ('1','true') THEN 'crm' ELSE 'manual' END AS origin,
      coalesce(pay.provider,ds.provider_id,CASE WHEN upi.active THEN upi.provider_id END,attempt.provider,i.payload->>'payment_provider') AS gateway,
      CASE WHEN s.winner IS NOT NULL THEN pay.tx WHEN ds.id IS NOT NULL THEN ds.provider_payment_id ELSE coalesce(pay.tx,attempt.tx) END AS tx,
      CASE WHEN s.winner IS NOT NULL THEN pay.paypal WHEN ds.id IS NOT NULL THEN CASE WHEN ds.channel='paypal' THEN ds.provider_session_id END ELSE coalesce(pay.paypal,attempt.paypal) END AS paypal,
      coalesce(upi_refs.gateway_order_no,pay.ocean_order_no,attempt.ocean_order_no) AS gateway_order_no,
      upi_refs.intent_no AS intent_no,
      coalesce(pay.transactions,CASE WHEN ds.provider_payment_id IS NOT NULL THEN
        ARRAY[(CASE WHEN ds.channel='paypal' THEN 'paypal:' ELSE 'ocean:' END)||ds.provider_payment_id] END) AS transactions,
      coalesce(${decimal("i.payload->>'amount'")},0) AS gross,
      CASE WHEN coalesce(s.captured,0)>0 THEN s.captured WHEN ds.id IS NOT NULL THEN ds.amount ELSE 0 END AS captured,
      coalesce(ref.amount,pc.refunded_amount,0) AS refunded,
      CASE WHEN s.paid_at IS NOT NULL OR ds.paid_at IS NOT NULL THEN 'paid'
           WHEN o.status='canceled' THEN 'canceled'
           WHEN coalesce(s.captured,0)>0 OR pc.captured_amount>0 THEN 'pending_review'
           WHEN ev.unresolved THEN 'on_hold'
           WHEN upi.protection IS NOT NULL THEN upi.protection
           WHEN attempt.approved THEN 'approved'
           WHEN attempt.held THEN 'on_hold' WHEN attempt.failed THEN 'failed' ELSE 'unpaid' END AS state,
      array_remove(ARRAY[
        CASE WHEN pc.id IS NULL OR pc.amount IS DISTINCT FROM ${decimal("i.payload->>'amount'")}
          OR coalesce(pc.captured_amount,0)<>coalesce(s.captured,0) OR s.captured>pc.amount
          OR (s.captured>0 AND s.captured<pc.amount) OR ref.amount>coalesce(s.captured,0)
          OR coalesce(pc.refunded_amount,0)<>coalesce(ref.amount,0)
          OR lower(pc.currency_code)<>lower(o.currency_code) OR lower(i.payload->>'currency_code')<>lower(o.currency_code)
          OR i.payload->>'display_id' IS DISTINCT FROM o.display_id::text OR pc.amount<=0
          OR NOT EXISTS (SELECT 1 FROM order_payment_collection l WHERE l.order_id=o.id
            AND l.payment_collection_id=pc.id AND l.deleted_at IS NULL)
          OR EXISTS (SELECT 1 FROM order_payment_collection l WHERE l.payment_collection_id=pc.id
            AND l.order_id<>o.id AND l.deleted_at IS NULL)
          THEN 'INVOICE_MISMATCH' END,
        CASE WHEN ev.extra THEN 'UNALLOCATED_EXTRA_CAPTURE' END,
        CASE WHEN ev.unresolved THEN 'UNRESOLVED_CAPTURE' END,
        CASE WHEN f.conflict OR EXISTS (SELECT 1 FROM d4u_notification_review v
          WHERE v.business_env=$1 AND v.source_id=o.id AND v.job='receipt' AND v.state<>'resolved')
          THEN 'CONTACT_CONFLICT' END,
        CASE WHEN i.payload->>'legacy_receipt_review'='true' OR o.metadata->>'legacy_receipt_review'='true'
          THEN 'LEGACY_RECEIPT_REVIEW' END
      ],NULL) AS issues,
      jsonb_build_object('billing',coalesce(f.contact->'billing_address',ds.contact_json->'billing_address',to_jsonb(ba)),
        'shipping',coalesce(f.contact->'shipping_address',ds.contact_json->'shipping_address',to_jsonb(sa)),
        'payer',coalesce(f.contact->>'email',ds.contact_json->>'email'),
        'order_status',o.status,'no_ocean_limit',o.metadata->'no_ocean_limit',
        'authorized',pc.authorized_amount>coalesce(pc.captured_amount,0),'active',attempt.active OR pay.active,
        'unified_active',CASE WHEN ds.id IS NOT NULL THEN false ELSE upi.active END) AS info,
      ${search ? nativeSearch : 'true'} AS matches
    FROM records i JOIN "order" o ON o.id=i.payload->>'order_id' AND o.deleted_at IS NULL
    LEFT JOIN payment_collection pc ON pc.id=i.payload->>'payment_collection_id' AND pc.deleted_at IS NULL
    LEFT JOIN settlements s ON s.payment_collection_id=i.payload->>'payment_collection_id'
    LEFT JOIN LATERAL (${unified.hasIntentNo ? `
      SELECT u.id, u.provider_id, u.channel, u.provider_payment_id, u.provider_session_id,
        coalesce(u.captured_at, u.settled_at) AS paid_at,
        CASE WHEN u.channel='paypal' THEN 'payment_captured_at' ELSE 'receipt_received_at' END AS basis,
        (u.amount_cents / 100.0)::numeric AS amount,
        fc.contact_json
      FROM d4u_payment_intent u
      JOIN d4u_payment_gateway_evidence ge ON ge.business_env=u.business_env AND ge.session_id=u.intent_no
        AND ge.psp_transaction_id=u.provider_payment_id AND ge.target_type='invoice' AND ge.target_ref=o.id
        AND ge.allocation_status='allocated' AND ge.amount_minor=u.amount_cents AND lower(ge.currency_code)=lower(o.currency_code)
      JOIN d4u_payment_contact fc ON fc.business_env=u.business_env AND fc.session_id=u.intent_no
        AND fc.target_type='invoice' AND fc.target_id=o.id AND fc.provider_id=u.provider_id
      WHERE u.business_env=$1 AND u.target_type='invoice' AND u.target_id=o.id
        AND u.status='settled' AND u.posting_session_id IS NULL
        AND (u.fulfilled_order_id IS NULL OR u.fulfilled_order_id=o.id)
        AND lower(u.currency_code)=lower(o.currency_code)
        AND u.amount_cents=round(coalesce(${decimal("i.payload->>'amount'")},0)*100)
      ORDER BY u.settled_at DESC NULLS LAST, u.created_at DESC, u.id DESC LIMIT 1
    ` : `SELECT NULL::text AS id, NULL::text AS provider_id, NULL::text AS channel,
      NULL::text AS provider_payment_id, NULL::text AS provider_session_id,
      NULL::timestamptz AS paid_at, NULL::text AS basis, NULL::numeric AS amount,
      NULL::jsonb AS contact_json`}) ds ON true
    LEFT JOIN LATERAL (${unified.installed ? invoiceAttemptSql('o.id') :
      'SELECT NULL::text AS provider_id,NULL::text AS protection,false AS active'}) upi ON true
    LEFT JOIN LATERAL (${unifiedRefsLateral(unified, "u.target_type='invoice' AND u.target_id=o.id")}) upi_refs ON true
    LEFT JOIN order_address ba ON ba.id=o.billing_address_id AND ba.deleted_at IS NULL
    LEFT JOIN order_address sa ON sa.id=o.shipping_address_id AND sa.deleted_at IS NULL
    LEFT JOIN LATERAL (
      SELECT sum(r.amount) AS amount FROM refund r JOIN payment p ON p.id=r.payment_id AND p.deleted_at IS NULL
      WHERE p.payment_collection_id=pc.id AND r.deleted_at IS NULL AND r.status='succeeded'
    ) ref ON true
    LEFT JOIN LATERAL (
      SELECT bool_or(e.allocation_status='unallocated_extra_capture') AS extra,
        bool_or(e.allocation_status='manual_resolution_required') AS unresolved,
        string_agg(e.psp_transaction_id,' ') AS ids
      FROM d4u_payment_gateway_evidence e WHERE e.business_env=$1 AND e.target_type='invoice' AND e.target_ref=o.id
        ${search ? '' : "AND e.allocation_status IN ('unallocated_extra_capture','manual_resolution_required')"}
    ) ev ON true
    LEFT JOIN LATERAL (
      SELECT (array_agg(p.provider_id ORDER BY (p.id=s.winner) DESC,p.created_at DESC))[1] AS provider,
        (array_agg(coalesce(p.data->>'capture_id',p.data->>'ocean_payment_id',r.payload->>'payment_id',
          p.data#>>'{binding,trade_id}') ORDER BY (p.id=s.winner) DESC,p.created_at DESC))[1] AS tx,
        array_agg((CASE WHEN p.provider_id='pp_paypal_paypal' THEN 'paypal:' ELSE 'ocean:' END)||
          coalesce(p.data->>'capture_id',p.data->>'ocean_payment_id',r.payload->>'payment_id',
          p.data#>>'{binding,trade_id}')) FILTER (WHERE p.captured_at IS NOT NULL OR EXISTS
          (SELECT 1 FROM capture c WHERE c.payment_id=p.id AND c.deleted_at IS NULL)) AS transactions,
        (array_agg(CASE WHEN p.provider_id='pp_paypal_paypal' THEN p.data#>>'{binding,order_id}' END
          ORDER BY (p.id=s.winner) DESC,p.created_at DESC))[1] AS paypal,
        (array_agg(r.payload->>'order_number' ORDER BY (p.id=s.winner) DESC,p.created_at DESC)
          FILTER (WHERE r.payload->>'order_number' IS NOT NULL))[1] AS ocean_order_no,
        bool_or(p.canceled_at IS NULL) AS active,
        string_agg(concat_ws(' ',${publicIds('p')},r.payload->>'payment_id',r.payload->>'order_number'),' ') AS ids
      FROM payment p LEFT JOIN d4u_content_record r ON r.key='ocean-receipt:'||p.payment_session_id AND r.deleted_at IS NULL
      WHERE p.payment_collection_id=pc.id AND p.deleted_at IS NULL
    ) pay ON true
    LEFT JOIN LATERAL (
      SELECT (array_agg(a.provider_id ORDER BY a.created_at DESC))[1] AS provider,
        (array_agg(a.data#>>'{binding,order_id}' ORDER BY a.created_at DESC) FILTER (WHERE a.provider_id='pp_paypal_paypal'))[1] AS paypal,
        (array_agg(r.payload->>'payment_id' ORDER BY a.created_at DESC))[1] AS tx,
        (array_agg(r.payload->>'order_number' ORDER BY a.created_at DESC)
          FILTER (WHERE r.payload->>'order_number' IS NOT NULL))[1] AS ocean_order_no,
        bool_or(${currentAttempt} AND a.data->>'mode'='installment' AND a.status NOT IN ('error','canceled')
          AND ${installmentApprovedSql('r.payload','a')} AND ${decimal("r.payload->>'order_amount'")}=pc.amount) AS approved,
        bool_or((a.status='pending_authorization' AND NOT coalesce(${oceanDeclinedSql('r.payload','a.id')},false))
          OR r.payload->>'status' IN ('pending','completed') OR
          (a.data->>'mode'='installment' AND a.id=coalesce(i.payload->>'installment_return_session_id',
            CASE WHEN a.provider_id='${KLARNA_INVOICE_PROVIDER}' THEN i.payload->>'klarna_return_session_id' END)
            AND ${currentAttempt} AND a.status NOT IN ('error','canceled') AND r.payload IS NULL) OR
          (a.data->>'mode'='installment' AND r.payload IS NOT NULL
            AND NOT (a.status='canceled' AND r.payload->>'payment_status'='-1')
            AND NOT coalesce(${oceanDeclinedSql('r.payload','a.id')},false))) AS held,
        (array_agg(a.status IN ('error','canceled') OR r.payload->>'status'='failed' OR ${oceanDeclinedSql('r.payload','a.id')}
          ORDER BY a.created_at DESC) FILTER (WHERE ${currentAttempt}))[1] AS failed,
        bool_or(a.status NOT IN ('error','canceled')) AS active,
        string_agg(concat_ws(' ',${publicIds('a')},r.payload->>'payment_id',r.payload->>'order_number',r.payload->>'capture_id'),' ') AS ids
      FROM payment_session a LEFT JOIN d4u_content_record r ON r.deleted_at IS NULL AND r.key=
        (CASE WHEN a.provider_id='pp_paypal_paypal' THEN 'paypal-receipt:' ELSE 'ocean-receipt:' END)||a.id
      WHERE a.payment_collection_id=pc.id AND a.deleted_at IS NULL
    ) attempt ON true
    LEFT JOIN LATERAL (
      SELECT CASE WHEN valid THEN contact_json END AS contact,valid IS NOT TRUE AS conflict FROM (
        SELECT f.contact_json,f.target_type='invoice' AND f.target_id=o.id AND f.provider_id=p.provider_id AND f.collection_id=pc.id
          AND coalesce(p.data#>>'{binding,session_id}',p.payment_session_id)=p.payment_session_id
          AND p.amount=pc.amount AND o.metadata->>'is_invoice'='true'
          AND f.payment_version=coalesce(p.data->>'invoice_payment_version','0')
          AND f.contact_json->>'currency_code'=lower(o.currency_code) AND ${decimal("f.contact_json->>'amount'")}=p.amount
          AND f.contact_json->>'customer_id' IS NOT DISTINCT FROM o.customer_id
          AND f.contact_json->>'owner_email'=lower(trim(coalesce(o.email,''))) AND NOT coalesce(ev.extra OR ev.unresolved,false)
          AND length(f.contact_json->>'email')<=254 AND f.contact_json->>'email' ~ '^[^ @]+@[^ @]+[.][^ @]+$'
          AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence g
            WHERE g.business_env=f.business_env AND g.allocation_status<>'resolved'
              AND (g.session_id=f.session_id OR (g.target_type IN ('invoice','storefront_checkout')
                AND g.target_ref IN (f.target_id,f.collection_id)))
              AND (g.allocation_status<>'allocated' OR g.session_id<>f.session_id
                OR g.target_type<>'invoice' OR g.target_ref<>f.target_id))
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(jsonb_build_array(
            f.contact_json->'billing_address',f.contact_json->'shipping_address')) a
            WHERE coalesce(a->>'address_1','')='' OR coalesce(a->>'city','')='' OR coalesce(a->>'country_code','')='') AS valid
        FROM payment p JOIN d4u_payment_contact f ON f.session_id=p.payment_session_id AND f.business_env=$1
        WHERE p.id=s.winner
      ) checked
    ) f ON true
    WHERE ${ordinaryOrderSql}
    ${hasD4uInvoice ? d4uNativeBranchSql(search, unified) : ''}
  )`
}

// Old imports use GMT without a suffix. Reject zero dates and malformed archived
// values without aborting the report. Never infer settlement from link/replay time.
function timestamp(field: string) {
  const utc = `CASE WHEN length(${field})=19 THEN ${field}||'Z' ELSE ${field} END`
  return `CASE WHEN ${field} IS NOT NULL AND length(${field})>=19 AND left(${field},1) IN ('1','2') AND pg_input_is_valid(${utc},'timestamptz')
    THEN (${utc})::timestamptz END`
}

function legacySql(search: boolean, both: boolean, selected: boolean) {
  const scope = selected ? 'order_number=ANY($3::int[])' : 'true'
  // Only money movements split a bill. A failed retry must not take part
  // in matching the original transaction to its archived payment date.
  return `receipts AS (
    SELECT order_number,method,transaction_id,min(created_at) FILTER (WHERE state='captured') AS received,
      bool_or(state='captured') AS has_capture,bool_or(state='refunded') AS has_refunded,
      max(amount) FILTER (WHERE state='captured') AS debit,max(amount) FILTER (WHERE state='refunded') AS returned,
      max(amount) AS amount,min(created_at) AS first_event
    FROM public.d4u_woo_receipt WHERE ${scope} AND state IN ('captured','refunded')
    GROUP BY order_number,method,transaction_id
  ), order_attempts AS (
    SELECT order_number,bool_or(state='declined') AS has_declined,bool_or(state='pending') AS has_pending,
      min(created_at) AS first_event,max(amount) AS attempted,
      (array_agg(method ORDER BY created_at DESC NULLS LAST,method,transaction_id))[1] AS attempt_method,
      (array_agg(transaction_id ORDER BY created_at DESC NULLS LAST,method,transaction_id))[1] AS attempt_tx
      ${search ? ",string_agg(concat_ws(' ',method,transaction_id),' ') AS attempt_ids" : ''}
    FROM public.d4u_woo_receipt WHERE ${scope} AND state IN ('declined','pending')
    GROUP BY order_number
  ), numbers AS (
    SELECT order_number::text AS number,l.amount AS expected,l.paypal_order,l.created_at AS issued,
      ${search ? 'l.deferred_id,l.deferred_ref,t.attempt_ids,' : ''}
      r.method,r.transaction_id,r.received,r.has_capture,r.has_refunded,r.debit,r.returned,r.amount,
      t.has_declined,t.has_pending,t.attempted,t.attempt_method,t.attempt_tx,coalesce(r.first_event,t.first_event) AS first_event
    FROM (SELECT order_number,amount,paypal_order,created_at${search ? ',deferred_id,deferred_ref' : ''} FROM public.d4u_woo_payment_link WHERE ${scope}) l
    FULL JOIN receipts r USING(order_number)
    FULL JOIN order_attempts t USING(order_number)
  ), snapshots AS (
    SELECT n.*,w.status,w.payment_method,w.legacy_payment_hold,w.legacy_receipt_review,w.medusa_invoice_id,
      coalesce(nullif(w.transaction_id,''),w.legacy_capture_id) AS historical_tx,
      n.transaction_id IS NULL OR n.transaction_id=coalesce(nullif(w.transaction_id,''),w.legacy_capture_id) AS same_tx,
      ${timestamp('w.payment_date')} AS historical_date,
      coalesce(${timestamp('w.date_created_gmt')},n.issued,n.first_event) AS created_at,
      ${decimal('w.total_amount')} AS total,
      CASE WHEN b.key IS NULL THEN n.attempted END AS orphan_attempt_amount,
      ${search ? wooSearch : 'true'} AS matches
    FROM numbers n LEFT JOIN d4u_content_record b ON b.key='order:'||n.number AND b.deleted_at IS NULL
    LEFT JOIN LATERAL jsonb_to_record(b.payload) w(status text,payment_method text,legacy_payment_hold text,
      legacy_receipt_review text,medusa_invoice_id text,transaction_id text,legacy_capture_id text,payment_date text,
      date_created_gmt text,total_amount text) ON true
    -- Avoid repeated parsing of timestamps and archived amounts when the
    -- planner flattens the status, sort and aggregate expressions.
    OFFSET 0
  ), legacy_facts AS (
    SELECT x.*,coalesce(received,CASE WHEN same_tx THEN historical_date END) AS paid_at,
      coalesce(has_capture OR has_refunded OR (same_tx AND (historical_date IS NOT NULL OR
        status IN ('wc-paid','wc-completed','wc-processing','wc-refunded'))),false) AS collected,
      coalesce(debit,amount,expected,total,orphan_attempt_amount,0) AS gross,
      coalesce(returned,CASE WHEN same_tx AND status='wc-refunded' THEN coalesce(debit,amount,expected,total) END,0) AS refunded,
      coalesce(transaction_id,historical_tx) AS tx,coalesce(method,payment_method) AS gateway
    FROM snapshots x
  ), legacy AS MATERIALIZED (
    SELECT x.number,CASE WHEN x.transaction_id IS NULL THEN x.number ELSE x.number||'~'||
        encode(convert_to(x.method,'UTF8'),'hex')||'~'||encode(convert_to(x.transaction_id,'UTF8'),'hex') END AS ref,
      x.created_at,x.paid_at,x.gross,x.refunded,
      CASE WHEN x.collected THEN x.tx ELSE coalesce(x.attempt_tx,x.tx) END AS tx,
      CASE WHEN x.collected THEN x.gateway ELSE coalesce(x.attempt_method,x.gateway) END AS gateway,
      x.paypal_order AS paypal,x.collected,
      coalesce(x.has_capture OR x.has_refunded,false) AS receipt_debit,
      CASE WHEN x.received IS NOT NULL THEN 'receipt_received_at' WHEN x.paid_at IS NOT NULL THEN 'legacy_payment_date'
           WHEN x.collected THEN 'missing_review' ELSE 'unpaid' END AS basis,
      CASE WHEN x.collected THEN 'paid' WHEN x.has_declined OR x.status='wc-failed' THEN 'failed'
           WHEN x.status IN ('wc-cancelled','wc-canceled') THEN 'canceled'
           WHEN x.has_pending OR x.status='wc-on-hold' OR x.legacy_payment_hold='true' THEN 'on_hold'
           ELSE 'unpaid' END AS state,
      array_remove(ARRAY[
        CASE WHEN x.legacy_receipt_review='true' THEN 'LEGACY_RECEIPT_REVIEW' END,
        CASE WHEN x.collected AND x.paid_at IS NULL THEN 'MISSING_PAID_AT' END,
        CASE WHEN x.expected<>x.gross OR x.total<>x.gross OR x.refunded>x.gross OR x.gross<=0 THEN 'INVOICE_MISMATCH' END
      ],NULL) AS issues,x.matches,
      ${both ? `coalesce(a.medusa_id,m.medusa_id) AS linked,
        (coalesce(a.paid_at,m.paid_at) IS NOT NULL OR coalesce(a.captured,m.captured,0)>0) AS native_paid,
        coalesce((CASE WHEN x.gateway IN ('ppcp-gateway','paypal') THEN 'paypal:' ELSE 'ocean:' END)||x.tx
          =ANY(coalesce(a.transactions,m.transactions)),false) AS same_capture,
        coalesce(a.matches,m.matches,false) AS native_matches` :
        'NULL::text AS linked,false AS native_paid,false AS same_capture,false AS native_matches'}
    FROM legacy_facts x
    ${both ? `LEFT JOIN native a ON a.medusa_id=x.medusa_invoice_id
      LEFT JOIN native m ON a.medusa_id IS NULL AND m.woo_number=x.number` : ''}
  )`
}

// One row per formal checkout. Aggregate captures and refunds independently
// per payment before rolling up collections, including multi-payment orders.
function checkoutSql(search:boolean,selected:boolean,unified:UnifiedFlags) {
  const term=match(`o.id,o.display_id,o.email,o.customer_id,d.order_no,d.customer_no,identity.customer_no,
    o.metadata->>'gateway_order_no',o.metadata->>'gateway_base_order_no',upi_refs.search_ids,
    pay.search_ids,${addressFields('to_jsonb(ba)')},${addressFields('to_jsonb(sa)')}`)
  const checkoutUpiWhere = unified.hasOrderCart
    ? `u.fulfilled_order_id=o.id OR (u.target_type='cart' AND EXISTS (SELECT 1 FROM order_cart oc
         WHERE oc.cart_id=u.target_id AND oc.order_id=o.id AND oc.deleted_at IS NULL))`
    : `u.fulfilled_order_id=o.id`
  return `SELECT 'standard_checkout'::text source,o.display_id::text number,o.display_id::text ref,o.id medusa_id,
    o.created_at,CASE WHEN pay.captured>=pay.gross AND pay.gross>0 THEN pay.paid_at END paid_at,
    CASE WHEN pay.captured>=pay.gross AND pay.gross>0 THEN pay.basis ELSE 'unpaid' END basis,
    pay.gross,pay.captured,
    CASE WHEN pay.captured>=pay.gross AND pay.gross>0 THEN 'paid'
         WHEN o.status='canceled' THEN 'canceled' WHEN pay.captured>0 THEN 'pending_review'
         WHEN pay.authorized THEN 'approved' ELSE 'unpaid' END state,
    pay.gateway,pay.tx,pay.paypal,
    jsonb_build_object('billing',to_jsonb(ba),'shipping',to_jsonb(sa),'payer',o.email,'currency_code',o.currency_code,
      'order_status',o.status,'collections',pay.collections,'customer_no',coalesce(d.customer_no,identity.customer_no)) info,
    NULL::text woo_number,'standard_checkout'::text origin,pay.refunded,${search?term:'true'} matches,
    array_remove(ARRAY[CASE WHEN pay.drift OR pay.refunded>pay.captured OR pay.captured>pay.gross
      OR (pay.captured>0 AND pay.captured<pay.gross) THEN 'CHECKOUT_MISMATCH' END,
      CASE WHEN pay.unresolved THEN 'UNRESOLVED_CAPTURE' END],NULL) issues,
    coalesce(upi_refs.gateway_order_no,nullif(trim(o.metadata->>'gateway_order_no'),'')) gateway_order_no,
    upi_refs.intent_no intent_no
  FROM "order" o
  LEFT JOIN order_address ba ON ba.id=o.billing_address_id AND ba.deleted_at IS NULL
  LEFT JOIN order_address sa ON sa.id=o.shipping_address_id AND sa.deleted_at IS NULL
  LEFT JOIN d4u_order d ON d.medusa_order_id=o.id AND d.deleted_at IS NULL
  LEFT JOIN LATERAL (${unifiedRefsLateral(unified, checkoutUpiWhere)}) upi_refs ON true
  LEFT JOIN LATERAL (SELECT min(customer_no) customer_no FROM d4u_customer_identity
    WHERE medusa_customer_id=o.customer_id AND status='active' HAVING count(*)=1) identity ON true
  JOIN LATERAL (
    SELECT array_agg(pc.id) collections,sum(pc.amount) gross,sum(t.captured) captured,sum(t.refunded) refunded,
      max(t.paid_at) paid_at,(array_agg(t.basis ORDER BY t.paid_at DESC NULLS LAST))[1] basis,
      (array_agg(t.gateway ORDER BY t.paid_at DESC NULLS LAST))[1] gateway,
      (array_agg(t.tx ORDER BY t.paid_at DESC NULLS LAST))[1] tx,
      (array_agg(t.paypal ORDER BY t.paid_at DESC NULLS LAST))[1] paypal,
      bool_or(pc.authorized_amount>0) authorized,bool_or(t.unresolved) unresolved,
      bool_or(coalesce(pc.captured_amount,0)<>t.captured OR coalesce(pc.refunded_amount,0)<>t.refunded
        OR pc.currency_code<>o.currency_code) drift,string_agg(t.search_ids,' ') search_ids
    FROM payment_collection pc
    CROSS JOIN LATERAL (
      SELECT coalesce(sum(x.amount),0) captured,coalesce(sum(r.amount),0) refunded,max(x.at) paid_at,
        (array_agg(x.basis ORDER BY x.at DESC NULLS LAST,p.id))[1] basis,
        (array_agg(p.provider_id ORDER BY x.at DESC NULLS LAST,p.id))[1] gateway,
        (array_agg(coalesce(ev.tx,p.data->>'capture_id',p.data->>'ocean_payment_id',p.data#>>'{binding,trade_id}')
          ORDER BY x.at DESC NULLS LAST,p.id))[1] tx,
        (array_agg(p.data#>>'{binding,order_id}' ORDER BY x.at DESC NULLS LAST,p.id)
          FILTER (WHERE p.provider_id LIKE '%paypal%'))[1] paypal,
        bool_or(ev.unresolved) unresolved,string_agg(concat_ws(' ',ev.tx,${publicIds('p')}),' ') search_ids
      FROM payment p
      CROSS JOIN LATERAL (SELECT coalesce(sum(c.amount),CASE WHEN p.captured_at IS NOT NULL THEN p.amount END) amount,
        coalesce(max(c.created_at),p.captured_at) at,
        CASE WHEN count(*)>0 THEN 'capture_settled_at' ELSE 'payment_captured_at' END basis
        FROM capture c WHERE c.payment_id=p.id AND c.deleted_at IS NULL) x
      CROSS JOIN LATERAL (SELECT sum(amount) amount FROM refund
        WHERE payment_id=p.id AND status='succeeded' AND deleted_at IS NULL) r
      CROSS JOIN LATERAL (SELECT min(psp_transaction_id) FILTER (WHERE allocation_status='allocated') tx,
        bool_or(allocation_status NOT IN ('allocated','resolved')) unresolved
        FROM d4u_payment_gateway_evidence WHERE business_env=$1 AND target_type='storefront_checkout'
          AND session_id=p.payment_session_id) ev
      WHERE p.payment_collection_id=pc.id AND p.deleted_at IS NULL
    ) t
    WHERE pc.deleted_at IS NULL AND EXISTS (SELECT 1 FROM order_payment_collection l
      WHERE l.order_id=o.id AND l.payment_collection_id=pc.id AND l.deleted_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM order_payment_collection l
        WHERE l.order_id<>o.id AND l.payment_collection_id=pc.id AND l.deleted_at IS NULL)
  ) pay ON pay.gross IS NOT NULL
  WHERE o.deleted_at IS NULL AND NOT o.is_draft_order AND o.status<>'draft' AND o.display_id IS NOT NULL
    AND o.metadata->>'is_invoice' IS DISTINCT FROM 'true' AND ${ordinaryOrderSql}
    AND NOT EXISTS (SELECT 1 FROM d4u_custom_order x WHERE x.medusa_order_id=o.id)
    AND NOT EXISTS (SELECT 1 FROM d4u_content_record i WHERE i.deleted_at IS NULL AND i.key LIKE 'invoice:%'
      AND i.payload->>'order_id'=o.id)
    AND NOT EXISTS (SELECT 1 FROM order_payment_collection l JOIN d4u_content_record i
      ON i.payload->>'payment_collection_id'=l.payment_collection_id AND i.deleted_at IS NULL AND i.key LIKE 'invoice:%'
      WHERE l.order_id=o.id AND l.deleted_at IS NULL)
    ${selected?"AND 'standard_checkout:'||o.display_id=ANY($4::text[])":''}`
}

// Join once per payment, never multiply the gross by its number of splits.
// Provider refunds already present in the native tables are not additional
// returns. Manual facts are separate and must also affect filters and totals.
function withLinks(search:boolean,orders:boolean) {
  return `SELECT b.source,b.number,b.ref,b.medusa_id,b.created_at,b.paid_at,b.basis,b.gross,b.captured,b.state,
    b.gateway,b.tx,b.paypal,b.info,b.woo_number,b.origin,
    greatest(b.refunded,coalesce(l.provider,0))+coalesce(l.manual,0) refunded,
    b.matches OR ${search && orders?match('l.search_ids'):'false'} matches,b.issues,
    b.gateway_order_no,b.intent_no,
    l.manual_events,${orders?'l.links':'NULL::jsonb'} links,${orders?'l.customer_no':'NULL::text'} customer_no
  FROM combined b LEFT JOIN LATERAL (
    SELECT -sum(a.delta_cents) FILTER (WHERE a.entry_kind='refund' AND a.manual_refund IS NOT NULL)/100::numeric manual,
      -sum(a.delta_cents) FILTER (WHERE a.entry_kind='refund' AND a.manual_refund IS NULL)/100::numeric provider,
      jsonb_agg(jsonb_build_object('id',a.id,'amount_cents',-a.delta_cents,'created_at',a.occurred_at)
        ORDER BY a.occurred_at DESC,a.id) FILTER (WHERE a.manual_refund IS NOT NULL) manual_events,
      min(o.customer_no) customer_no,string_agg(concat_ws(' ',o.customer_no,o.order_no),' ') search_ids,
      jsonb_agg(jsonb_build_object('id',a.id,'gateway_family',a.gateway_family,'entry_kind',a.entry_kind,
        'target_kind',a.target_kind,'order_id',a.order_id,'order_no',o.order_no,'delta_cents',a.delta_cents::text,
        'currency_code',a.currency_code,'occurred_at',a.occurred_at,'manual_refund',a.manual_refund,
        'invoice_ref',CASE WHEN b.source='medusa_invoice' THEN b.number END) ORDER BY a.occurred_at,a.id) links
    FROM (
      SELECT a.* FROM order_payment_collection pc JOIN payment p USING(payment_collection_id)
      JOIN d4u_order_payment_link a ON a.source_ref=p.id AND a.business_env=$1
        AND a.source_kind=CASE WHEN b.source='medusa_invoice' THEN 'invoice' ELSE 'native' END
      WHERE b.source IN ('medusa_invoice','standard_checkout') AND pc.order_id=b.medusa_id AND pc.deleted_at IS NULL
      UNION ALL
      SELECT a.* FROM d4u_order_payment_link a
      WHERE b.source='medusa_invoice' AND a.business_env=$1 AND a.source_kind='invoice' AND a.source_ref=b.medusa_id
      UNION ALL
      SELECT a.* FROM d4u_order_source s JOIN d4u_order_payment_link a ON a.order_id=s.order_id AND a.business_env=$1
      WHERE b.source='self_serve_deposit' AND s.source_system='legacy_custom_order' AND s.source_key=b.ref
        AND a.external_tx_id=b.tx AND EXISTS (SELECT 1 FROM d4u_custom_payment_tranche t
          WHERE t.custom_order_id=b.ref AND t.provider_payment_id=b.tx AND
            ((a.source_kind='card' AND t.payment_card_id=a.source_ref) OR (a.source_kind='tranche' AND t.id=a.source_ref)))
    ) a LEFT JOIN d4u_order o ON o.id=a.order_id
  ) l ON true`
}

// Migration decisions precede all filters, including source. A number alone is
// never an association. An operator with just one grant only queries that source.
export function billProjection(native: boolean, legacy: boolean, search: boolean, selected: boolean, deposits = false,
  checkout = false, links = false, orders = false, unified: boolean | UnifiedFlags = false, hasD4uInvoice = false) {
  const uFlags: UnifiedFlags = typeof unified === 'boolean'
    ? { installed: unified, hasIntentNo: false, hasGatewayOrderNo: false, hasOrderCart: false }
    : unified
  const both = native && legacy
  // Keep bind positions stable for both single-source variants.
  const args = 'args AS (SELECT $1::text AS env,$2::text AS term,$3::int[] AS numbers)'
  const ctes = [native ? nativeSql(search,uFlags,hasD4uInvoice)+', '+args : 'WITH '+args]
  if (legacy) ctes.push(legacySql(search,both,selected))
  if (both) ctes.push(`migration AS (
    SELECT linked,min(number) AS number,bool_or(collected) AS paid,bool_or(receipt_debit AND NOT same_capture) AS different,
      bool_or('LEGACY_RECEIPT_REVIEW'=ANY(issues)) AS review,bool_or(matches) AS matches,
      max(refunded) FILTER (WHERE same_capture) AS refunded
    FROM legacy WHERE linked IS NOT NULL GROUP BY linked
  )`)
  const branches: string[] = []
  if (checkout) branches.push(checkoutSql(search,selected,uFlags))
  if (native) branches.push(`SELECT 'medusa_invoice'::text AS source,a.number,a.number AS ref,a.medusa_id,
      a.created_at,a.paid_at,a.basis,a.gross,a.captured,a.state,a.gateway,a.tx,a.paypal,a.info,
      ${both ? `coalesce(m.number,a.woo_number) AS woo_number,CASE WHEN m.linked IS NOT NULL THEN 'woo_migrated' ELSE a.origin END AS origin,
        greatest(a.refunded,m.refunded) AS refunded,a.matches OR coalesce(m.matches,false) AS matches,
        a.issues||array_remove(ARRAY[CASE WHEN m.different THEN 'DUAL_PATH_CAPTURE' END,
          CASE WHEN m.review THEN 'LEGACY_RECEIPT_REVIEW' END],NULL) AS issues,
        a.gateway_order_no,a.intent_no
        FROM native a LEFT JOIN migration m ON m.linked=a.medusa_id
        WHERE a.paid_at IS NOT NULL OR a.captured>0 OR NOT coalesce(m.paid,false)` :
        `a.woo_number,a.origin,a.refunded,a.matches,a.issues,a.gateway_order_no,a.intent_no FROM native a`}`)
  if (legacy) branches.push(`SELECT 'woo_legacy'::text AS source,number,ref,linked AS medusa_id,
      created_at,paid_at,basis,gross,CASE WHEN collected THEN gross ELSE 0 END AS captured,state,gateway,tx,paypal,NULL::jsonb AS info,
      number AS woo_number,CASE WHEN linked IS NULL THEN 'woo_legacy' ELSE 'woo_migrated' END AS origin,
      refunded,matches OR native_matches AS matches,
      CASE WHEN native_paid AND collected THEN array_append(issues,'DUAL_PATH_CAPTURE') ELSE issues END AS issues,
      NULL::text AS gateway_order_no,NULL::text AS intent_no
    FROM legacy WHERE linked IS NULL OR (collected AND (NOT native_paid OR (receipt_debit AND NOT same_capture)))`)
  if (deposits) {
    ctes.push(`deposits AS MATERIALIZED (${depositSql(selected ? 'selected' : 'list')})`)
    const term = match(`d.number,d.ref,d.tx,upi_refs.search_ids,d.info->>'custom_order_no',d.info->>'customer_email',d.info->>'customer_name',d.info->>'customer_phone',d.info->>'preferred_contact',
      regexp_replace(d.info->>'customer_phone','[^0-9]','','g'),d.info->>'reference_product_title',d.info->>'reference_product_sku'`)
    branches.push(`SELECT 'self_serve_deposit'::text AS source,d.number,d.ref,d.medusa_id,d.created_at,d.paid_at,
      'payment_captured_at'::text AS basis,d.gross,d.gross AS captured,'paid'::text AS state,d.gateway,d.tx,NULL::text AS paypal,d.info,
      NULL::text AS woo_number,'self_serve_deposit'::text AS origin,d.refunded,${search ? term : 'true'} AS matches,
      CASE WHEN d.refunded>d.gross THEN ARRAY['INVOICE_MISMATCH'] ELSE ARRAY[]::text[] END AS issues,
      upi_refs.gateway_order_no,upi_refs.intent_no
      FROM deposits d
      LEFT JOIN LATERAL (${unifiedRefsLateral(uFlags,
        `(u.target_type='payment_card' AND u.target_id=d.payment_card_id) OR u.id=d.payment_intent_id`)}) upi_refs ON true`)
  }
  return ctes.join(',\n') + `, combined AS (${branches.join('\nUNION ALL\n')}), bills AS (
    SELECT *,source||':'||ref AS bill_key,
      CASE WHEN refunded>0 AND refunded>=captured THEN 'refunded' WHEN refunded>0 THEN 'partially_refunded'
           WHEN basis='missing_review' THEN 'pending_review' ELSE state END AS status,
      CASE WHEN cardinality(issues)>0 THEN 'review' ELSE 'clear' END AS risk
    FROM (${links?withLinks(search,orders):'SELECT * FROM combined'}) enriched
  )`
}

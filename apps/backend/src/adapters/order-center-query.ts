import { legacyNativeOrderSql } from '../lib/custom-native-order'
import { businessEnvironment } from '../modules/payment-shared/environment'
import type { OrderKind, OrderQuery } from '../shared/contracts'
import { decimal, invoiceFields, invoiceLedger, summaryJoin } from './order-center-invoices'
import { allocations, customLedger, nativeLedger, nativeLedgerDirectSettled, nativeProductLedger } from './order-center-ledgers'

export interface OrderAccess {
  customerId: string | null
  kinds: OrderKind[]
  finance: boolean
  readSelfServe?: boolean
  manage?: boolean
  nativeFulfillment?: boolean
  nativeAdmin?: boolean
}

// Shared by Order Center and the customer search projection. Keep attribution
// independent of addresses, payment ledgers and the staff-only self-serve grant.
const duplicateAnchors = `duplicate_anchors AS (
  SELECT metadata->>'custom_order_id' AS custom_id FROM "order" WHERE deleted_at IS NULL
    AND metadata->>'custom_order_id' IS NOT NULL
  GROUP BY metadata->>'custom_order_id' HAVING count(*)>1
)`
const orderKindAndOwner = `CASE WHEN c.id IS NOT NULL OR archived.medusa_order_id IS NOT NULL OR NOT (${legacyNativeOrderSql}) THEN 'custom'
      WHEN o.metadata->>'is_invoice'='true' OR i.payload->>'order_id'=o.id THEN 'invoice'
      ELSE 'standard' END AS order_kind,
    c.id IS NOT NULL AND dup.custom_id IS NULL AND archived.medusa_order_id IS NULL
      AND c.customer_id=o.customer_id AND c.id=o.metadata->>'custom_order_id'
      AND coalesce(o.metadata->>'order_kind','custom_bespoke')='custom_bespoke'
      AND coalesce(o.metadata->>'d4u_ledger_authority','customization_module')='customization_module'
      AND i.payload->>'order_id' IS DISTINCT FROM o.id AND o.metadata->>'is_invoice' IS DISTINCT FROM 'true' AS valid_owner`
const identityJoins = `
  LEFT JOIN d4u_custom_order c ON c.medusa_order_id=o.id AND c.deleted_at IS NULL
  LEFT JOIN duplicate_anchors dup ON dup.custom_id=c.id
  LEFT JOIN (SELECT DISTINCT medusa_order_id FROM d4u_custom_order WHERE deleted_at IS NOT NULL) archived
    ON archived.medusa_order_id=o.id
  LEFT JOIN d4u_content_record i ON i.key='invoice:'||o.display_id AND i.deleted_at IS NULL`
const publishedOrders = `
  o.deleted_at IS NULL AND o.is_draft_order=false AND o.status IS DISTINCT FROM 'draft'
    AND c.status IS DISTINCT FROM 'draft'
    AND NOT EXISTS (SELECT 1 FROM d4u_custom_order draft WHERE draft.id=o.metadata->>'custom_order_id'
      AND (draft.status='draft' OR (draft.medusa_order_id IS NULL AND draft.promoted_at IS NULL)) AND draft.deleted_at IS NULL)`
const customerOwner = "order_kind<>'custom' OR valid_owner"
// Staff search uses the invoice alias. The Order Center binds its customer scope at $2.
const orderNumber = (customerIdSql: 'NULL' | '$2') => `
    CASE WHEN order_kind='invoice' THEN 'INV-'||display_id
      WHEN custom_source='storefront_self_serve' AND valid_owner AND promoted_at IS NOT NULL AND display_id IS NOT NULL
        THEN (CASE WHEN ${customerIdSql} IS NULL THEN 'INV-' ELSE '#' END)||display_id
      WHEN order_kind='custom' THEN coalesce(custom_number,'#'||display_id)
      ELSE '#'||display_id END AS order_no`

// $1 is always a concrete permission intersection. NULL customer IDs cannot
// participate in either a reverse lookup or an account's order count.
export const customerOrderAttribution = `
  WITH ${duplicateAnchors}, identities AS (
    SELECT o.id,o.display_id::text AS display_id,o.customer_id,
      c.order_no AS custom_number,c.source AS custom_source,c.promoted_at,${orderKindAndOwner}
    FROM "order" o ${identityJoins}
    WHERE ${publishedOrders} AND o.customer_id IS NOT NULL
    UNION ALL
    SELECT c.id,nullif(to_jsonb(c)->>'display_id','') AS display_id,c.customer_id,
      c.order_no AS custom_number,c.source AS custom_source,c.promoted_at,
      'custom'::text AS order_kind,
      NOT EXISTS (SELECT 1 FROM "order" ox WHERE ox.deleted_at IS NULL AND ox.metadata->>'custom_order_id'=c.id) AS valid_owner
    FROM d4u_custom_order c
    WHERE c.deleted_at IS NULL AND c.medusa_order_id IS NULL AND c.promoted_at IS NOT NULL
      AND c.status<>'draft' AND c.customer_id IS NOT NULL
  )
  SELECT id,customer_id,display_id,custom_number,${orderNumber('NULL')}
  FROM identities WHERE order_kind=ANY($1::text[]) AND (${customerOwner})`

// The index uses the exact same draft, ownership, grant and search rules.
// Address hashes, invoice totals and ledger joins belong only to visible rows.
function identityScope(mode: 'all' | 'index' | 'page' | 'products') {
  const indexOnly = mode === 'index'
  return `
WITH ${duplicateAnchors}, identities AS (
  SELECT o.id,o.display_id::text AS display_id,o.created_at,o.updated_at,o.version AS native_version,
    o.status::text AS native_status,true AS has_native_anchor,o.customer_id,lower(o.currency_code) AS currency_code,
    ${indexOnly ? '' : `CASE WHEN nullif(trim(addr.first_name),'') IS NOT NULL AND nullif(trim(addr.last_name),'') IS NOT NULL
      AND nullif(trim(addr.address_1),'') IS NOT NULL AND nullif(trim(addr.city),'') IS NOT NULL
      AND nullif(trim(addr.postal_code),'') IS NOT NULL AND addr.country_code ~ '^[A-Za-z]{2}$'
      AND nullif(trim(addr.phone),'') IS NOT NULL
      THEN encode(sha256(convert_to(jsonb_build_array(addr.id,extract(epoch FROM addr.updated_at),addr.first_name,
        addr.last_name,addr.company,addr.address_1,addr.address_2,addr.city,addr.province,addr.country_code,
        addr.postal_code,addr.phone)::text,'UTF8')),'hex') END AS address_digest,
    addr.updated_at AS address_updated,
    cur.decimal_digits AS minor_digits,power(10::numeric,cur.decimal_digits) AS scale,`}
    CASE WHEN coalesce(o.metadata->>'cd_no',o.metadata->>'cdNo') ~ '^[a-zA-Z0-9_-]{1,100}$'
      THEN coalesce(o.metadata->>'cd_no',o.metadata->>'cdNo') END AS cd_no,
    c.id AS custom_id,c.order_no AS custom_number,c.version AS custom_version,c.updated_at AS custom_updated,
    c.status AS custom_status,c.source AS custom_source,c.promoted_at,
    ${indexOnly ? '' : `${decimal("c.cancellation_summary_json->>'final_retained_cents'")} AS retained,
    ${decimal("c.cancellation_summary_json->>'approved_refund_cents'")} AS approved_refund,
    ${decimal("c.cancellation_summary_json->>'refunded_at_cancellation_cents'")} AS prior_refunds,
    c.product_total_cents,c.shipping_fee_cents,c.paid_total_cents,c.refunded_total_cents,
    c.threshold_policy_snapshot_json AS policy,c.custom_stage_thresholds_json AS overrides,
    CASE WHEN c.stage_started THEN c.current_stage WHEN c.id IS NOT NULL THEN 0 END AS custom_stage,`}
    ${orderKindAndOwner}
    ${indexOnly ? '' : `,lower(c.currency_code) IS DISTINCT FROM lower(o.currency_code) AS custom_currency_mismatch,
    (legacy.payload->>'legacy_receipt_review'='true' OR i.payload->>'legacy_receipt_review'='true'
      OR o.metadata->>'legacy_receipt_review'='true') AS legacy_review,
    ${invoiceFields}`}
  FROM "order" o
  ${mode === 'page' ? 'JOIN page_keys pk ON pk.id=o.id' : ''}
  ${indexOnly ? '' : `LEFT JOIN order_address addr ON addr.id=o.shipping_address_id AND addr.deleted_at IS NULL
  LEFT JOIN currency cur ON cur.code=lower(o.currency_code) AND cur.deleted_at IS NULL AND cur.decimal_digits BETWEEN 0 AND 6`}
  ${identityJoins}
  ${indexOnly ? '' : `LEFT JOIN d4u_content_record legacy ON legacy.key='order:'||coalesce(o.metadata->>'woo_bill_number',o.display_id::text)
    AND legacy.deleted_at IS NULL AND (legacy.payload->>'medusa_invoice_id'=o.id
      OR (i.payload->>'created_by'='api:woo-bill' AND o.metadata->>'woo_bill_number' IS NOT NULL))
  ${summaryJoin}`}
  WHERE ${publishedOrders}
    AND ${mode === 'products' ? 'o.customer_id=$2::text' : '($2::text IS NULL OR o.customer_id=$2)'}
    AND ($4::text IS NULL OR o.id=$4)
    AND ($5::text IS NULL OR lower(o.currency_code)=$5)
  UNION ALL
  SELECT c.id,nullif(to_jsonb(c)->>'display_id','') AS display_id,c.created_at,c.updated_at,NULL::int AS native_version,
    CASE WHEN c.status='cancelled' THEN 'canceled' WHEN c.status='completed' THEN 'completed' ELSE 'pending' END AS native_status,
    false AS has_native_anchor,c.customer_id,lower(c.currency_code) AS currency_code,
    ${indexOnly ? '' : `CASE WHEN jsonb_typeof(to_jsonb(c)->'shipping_address_json')='object'
      AND nullif(trim(to_jsonb(c)->'shipping_address_json'->>'first_name'),'') IS NOT NULL
      AND nullif(trim(to_jsonb(c)->'shipping_address_json'->>'last_name'),'') IS NOT NULL
      AND nullif(trim(to_jsonb(c)->'shipping_address_json'->>'address_1'),'') IS NOT NULL
      AND nullif(trim(to_jsonb(c)->'shipping_address_json'->>'city'),'') IS NOT NULL
      AND nullif(trim(to_jsonb(c)->'shipping_address_json'->>'postal_code'),'') IS NOT NULL
      AND (to_jsonb(c)->'shipping_address_json'->>'country_code') ~ '^[A-Za-z]{2}$'
      AND nullif(trim(to_jsonb(c)->'shipping_address_json'->>'phone'),'') IS NOT NULL
      THEN encode(sha256(convert_to(jsonb_build_array(
        c.id,extract(epoch FROM coalesce(nullif(to_jsonb(c)->>'shipping_address_updated_at','')::timestamptz,c.updated_at)),
        to_jsonb(c)->'shipping_address_json'->>'first_name',to_jsonb(c)->'shipping_address_json'->>'last_name',
        to_jsonb(c)->'shipping_address_json'->>'company',to_jsonb(c)->'shipping_address_json'->>'address_1',
        to_jsonb(c)->'shipping_address_json'->>'address_2',to_jsonb(c)->'shipping_address_json'->>'city',
        to_jsonb(c)->'shipping_address_json'->>'province',to_jsonb(c)->'shipping_address_json'->>'country_code',
        to_jsonb(c)->'shipping_address_json'->>'postal_code',to_jsonb(c)->'shipping_address_json'->>'phone'
      )::text,'UTF8')),'hex') END AS address_digest,
    nullif(to_jsonb(c)->>'shipping_address_updated_at','')::timestamptz AS address_updated,
    coalesce(cur.decimal_digits,CASE WHEN lower(c.currency_code)='usd' THEN 2 END) AS minor_digits,
    power(10::numeric,coalesce(cur.decimal_digits,CASE WHEN lower(c.currency_code)='usd' THEN 2 END)) AS scale,`}
    NULL::text AS cd_no,
    c.id AS custom_id,c.order_no AS custom_number,c.version AS custom_version,c.updated_at AS custom_updated,
    c.status AS custom_status,c.source AS custom_source,c.promoted_at,
    ${indexOnly ? '' : `${decimal("c.cancellation_summary_json->>'final_retained_cents'")} AS retained,
    ${decimal("c.cancellation_summary_json->>'approved_refund_cents'")} AS approved_refund,
    ${decimal("c.cancellation_summary_json->>'refunded_at_cancellation_cents'")} AS prior_refunds,
    c.product_total_cents,c.shipping_fee_cents,c.paid_total_cents,c.refunded_total_cents,
    c.threshold_policy_snapshot_json AS policy,c.custom_stage_thresholds_json AS overrides,
    CASE WHEN c.stage_started THEN c.current_stage ELSE 0 END AS custom_stage,`}
    'custom'::text AS order_kind,
    NOT EXISTS (SELECT 1 FROM "order" ox WHERE ox.deleted_at IS NULL AND ox.metadata->>'custom_order_id'=c.id) AS valid_owner
    ${indexOnly ? '' : `,false AS custom_currency_mismatch,
    false AS legacy_review,
    false AS bad_invoice,NULL::numeric AS invoice_total,NULL::text AS invoice_collection,
    NULL::numeric AS native_total,NULL::numeric AS original_total,NULL::numeric AS credit_total,NULL::numeric AS summary_refunded`}
  FROM d4u_custom_order c
  ${mode === 'page' ? 'JOIN page_keys pk ON pk.id=c.id' : ''}
  ${indexOnly ? '' : `LEFT JOIN currency cur ON cur.code=lower(c.currency_code) AND cur.deleted_at IS NULL AND cur.decimal_digits BETWEEN 0 AND 6`}
  WHERE c.deleted_at IS NULL AND c.medusa_order_id IS NULL AND c.promoted_at IS NOT NULL AND c.status<>'draft'
    AND ${mode === 'products' ? 'c.customer_id=$2::text' : '($2::text IS NULL OR c.customer_id=$2)'}
    AND ($4::text IS NULL OR c.id=$4)
    AND ($5::text IS NULL OR lower(c.currency_code)=$5)
),
numbered AS (
  SELECT i.*,
    ${orderNumber('$2')},
    CASE WHEN order_kind='standard' THEN 'storefront' WHEN order_kind='invoice' THEN 'manual_invoice'
      WHEN custom_source IN ('crm_inbox','admin_workbench','storefront_self_serve') THEN custom_source ELSE 'customization' END AS source
  FROM identities i
  WHERE (order_kind=ANY($3::text[]) OR
    ($2 IS NULL AND 'storefront_self_serve'=ANY($3::text[]) AND order_kind='custom'
      AND custom_source='storefront_self_serve' AND valid_owner AND promoted_at IS NOT NULL))
    AND ($2 IS NULL OR ${customerOwner})
),
scoped AS (
  SELECT * FROM numbered
  WHERE ($6::text IS NULL OR id=$6 OR order_no=$6 OR custom_number=$6
    OR ($2 IS NULL AND $6 IN (display_id,custom_id,cd_no))
    OR ($2 IS NOT NULL AND source='storefront_self_serve' AND valid_owner AND promoted_at IS NOT NULL
      AND $6 IN (display_id,'INV-'||display_id)))
    AND ($7::text IS NULL OR source=$7)
)`
}

const identities = identityScope('all')

const facts = `
action_history AS (
  SELECT b.id,max(h.updated_at) FILTER (WHERE h.state='applied') AS updated_at,
    bool_or(h.state='uncertain') AS uncertain_action,
    max(h.id) FILTER (WHERE h.state IN ('running','uncertain')
      OR h.action='refund' AND h.state='applied' AND h.result->>'status'='pending') AS busy_id,
    bool_or(h.action='verify_address' AND h.state='applied' AND h.address_digest=b.address_digest) AS address_verified
  FROM scoped b JOIN d4u_order_action h ON h.business_env=$1 AND h.order_id=b.id GROUP BY b.id
),
shipping AS (
  SELECT b.id,max(f.updated_at) AS updated_at,bool_and(f.delivered_at IS NOT NULL) AS delivered,
    bool_or(f.delivered_at IS NOT NULL) AS any_delivered,bool_or(f.shipped_at IS NULL) AS has_unshipped,
    bool_or(f.shipped_at IS NOT NULL AND f.delivered_at IS NULL) AS has_undelivered,
    bool_and(f.shipped_at IS NOT NULL) AS shipped,bool_or(f.shipped_at IS NOT NULL) AS any_shipped
  FROM scoped b JOIN order_fulfillment l ON l.order_id=b.id AND l.deleted_at IS NULL
  JOIN fulfillment f ON f.id=l.fulfillment_id AND f.deleted_at IS NULL AND f.canceled_at IS NULL
  GROUP BY b.id
),
line_progress AS (
  SELECT b.id,max(i.updated_at) AS updated_at,
    bool_and(i.fulfilled_quantity=i.quantity) AS fulfilled,bool_or(i.fulfilled_quantity>0) AS any_fulfilled,
    bool_and(i.shipped_quantity=i.quantity) AS shipped,bool_or(i.shipped_quantity>0) AS any_shipped,
    bool_and(i.delivered_quantity=i.quantity) AS delivered,bool_or(i.delivered_quantity>0) AS any_delivered,
    bool_or(i.quantity IS NULL OR i.quantity<0 OR i.fulfilled_quantity IS NULL OR i.shipped_quantity IS NULL
      OR i.delivered_quantity IS NULL OR i.delivered_quantity<0 OR i.delivered_quantity>i.shipped_quantity
      OR i.shipped_quantity>i.fulfilled_quantity OR i.fulfilled_quantity>i.quantity) AS invalid
  FROM scoped b JOIN order_item i ON i.order_id=b.id AND i.version=b.native_version AND i.deleted_at IS NULL
  WHERE b.order_kind='standard' AND i.quantity IS DISTINCT FROM 0 GROUP BY b.id
),
reviews AS (
  SELECT b.id,bool_or(a.review_status='pending_review') AS pending,
    array_agg(DISTINCT a.stage) FILTER (WHERE a.customer_confirmed_at IS NOT NULL AND a.review_status='approved') AS approved
  FROM scoped b JOIN d4u_custom_artifact a ON a.custom_order_id=b.custom_id AND a.deleted_at IS NULL GROUP BY b.id
),
facts AS (
  SELECT b.*,greatest(b.updated_at,b.custom_updated,q.updated_at,p.updated_at,f.updated_at,
    pc.updated_at,e.updated_at,u.updated_at,bill.updated_at,lines.updated_at,bc.updated_at,
    b.address_updated,h.updated_at) AS changed_at,
    h.busy_id,coalesce(h.address_verified,false) AS address_verified,
    NOT lines.fulfilled AND NOT lines.invalid AS has_remaining,f.has_unshipped,f.has_undelivered,
    pc.single_capture,pc.open_authorization,
    CASE WHEN q.custom_order_id IS NULL THEN b.product_total_cents ELSE q.product END AS product,
    CASE WHEN q.custom_order_id IS NULL THEN b.shipping_fee_cents ELSE q.shipping END AS shipping,
    b.order_kind='custom' AND p.refunded>0 AND NOT q.gap AND NOT EXISTS (
      SELECT 1 FROM d4u_custom_refund r
      LEFT JOIN revisions rev ON rev.custom_order_id=r.custom_order_id AND rev.confirmed AND NOT rev.inconsistent
        AND rev.revision_no::text=r.metadata_json->'authorization'->>'revision'
      WHERE r.custom_order_id=b.custom_id AND r.status='succeeded' AND (
        r.metadata_json->'authorization'->>'purpose' IS DISTINCT FROM 'confirmed_reduction'
        OR rev.revision_no IS NULL OR rev.revision_no>q.confirmed_no OR r.deleted_at IS NOT NULL
        OR r.provider_refund_id IS NULL OR r.completed_at IS NULL OR r.amount_cents<=0
        OR coalesce(${decimal("r.metadata_json->'authorization'->>'limit_minor'")},0)<r.amount_cents
        OR rev.new_product_total_cents::numeric+rev.new_shipping_fee_cents+r.amount_cents>
          greatest((SELECT max(h.new_product_total_cents::numeric+h.new_shipping_fee_cents) FROM revisions h
            WHERE h.custom_order_id=r.custom_order_id AND h.confirmed AND h.revision_no<rev.revision_no),
            (SELECT h.prev_product_total_cents::numeric+h.prev_shipping_fee_cents FROM revisions h
            WHERE h.custom_order_id=r.custom_order_id AND h.revision_no=1))
      )
    ) AS reductions_only,
    q.approved_ceiling,q.pending_no,q.proposed_product,q.proposed_shipping,q.gap,
    coalesce(q.confirmed_no,0) AS quote_revision,q.confirmed_stages,coalesce(a.pending,false) AS pending_review,
    coalesce(a.approved,'{}') AS approved,
    CASE WHEN b.order_kind='custom' AND b.custom_status='cancelled' THEN
        CASE WHEN b.retained+b.approved_refund+coalesce(b.prior_refunds,0)=p.captured
          AND b.approved_refund=trunc(b.approved_refund) THEN b.retained END
      WHEN b.native_status='canceled' THEN NULL
      WHEN b.order_kind='custom' AND q.custom_order_id IS NOT NULL THEN q.product::numeric+q.shipping
      WHEN b.order_kind='custom' THEN b.product_total_cents::numeric+b.shipping_fee_cents
      ELSE b.native_total*b.scale END AS total,
    coalesce(p.captured,0) AS captured,coalesce(p.refunded,0) AS refunded,
    coalesce(p.reserved,0) AS reserved,coalesce(p.uncertain,false) AS uncertain,
    CASE WHEN b.native_status='canceled' OR b.custom_status='cancelled' THEN 'cancelled'
      WHEN b.native_status IS NULL OR b.native_status NOT IN ('pending','completed') THEN 'review'
      WHEN b.order_kind='custom' AND b.custom_status IS NULL THEN 'review'
      WHEN b.order_kind='custom' AND b.custom_status='completed' OR b.order_kind<>'custom' AND b.native_status='completed'
        THEN 'completed' ELSE 'active' END AS order_status,
    CASE WHEN b.order_kind='invoice' THEN 'manual'
      WHEN b.order_kind='custom' THEN CASE WHEN b.custom_status='completed' THEN 'delivered'
        WHEN b.custom_status='shipped' THEN 'shipped' WHEN b.custom_stage=4 THEN 'ready_to_ship'
        WHEN b.custom_stage=3 THEN 'production' WHEN b.custom_stage IN (1,2) THEN 'design'
        WHEN b.custom_stage=0 THEN 'unfulfilled' ELSE 'review' END
      WHEN lines.invalid OR (f.id IS NOT NULL)<>coalesce(lines.any_fulfilled,false)
        OR coalesce(f.any_shipped,false)<>coalesce(lines.any_shipped,false)
        OR coalesce(f.any_delivered,false)<>coalesce(lines.any_delivered,false) THEN 'review'
      WHEN f.delivered AND lines.delivered THEN 'delivered' WHEN f.any_delivered THEN 'partially_delivered'
      WHEN f.shipped AND lines.shipped THEN 'shipped' WHEN f.any_shipped THEN 'partially_shipped'
      WHEN lines.fulfilled THEN 'fulfilled' WHEN lines.any_fulfilled THEN 'partially_fulfilled'
      ELSE 'unfulfilled' END AS fulfillment_status,
    b.scale IS NULL OR coalesce(p.bad_currency,false) OR coalesce(pc.bad_currency,false)
      OR (b.order_kind='custom' AND (b.custom_currency_mismatch OR b.minor_digits<>2)) AS bad_currency,
    array_remove(ARRAY[
      CASE WHEN h.uncertain_action THEN 'STATE_REVIEW' END,
      CASE WHEN b.order_kind='custom' AND b.valid_owner IS NOT TRUE THEN 'CUSTOM_LINK' END,
      CASE WHEN b.order_kind='invoice' AND b.legacy_review THEN 'LEGACY_RECEIPT_REVIEW' END,
      CASE WHEN bill.invalid THEN 'INVOICE_MISMATCH' END,
      CASE WHEN b.order_kind='custom' AND ((b.native_status='canceled')<>(b.custom_status='cancelled')
        OR (b.native_status='completed' AND b.custom_status<>'completed') OR f.id IS NOT NULL) THEN 'NATIVE_CONFLICT' END,
      CASE WHEN q.pending_no IS NOT NULL OR q.gap OR q.product<>b.product_total_cents
        OR q.shipping<>b.shipping_fee_cents THEN 'QUOTE_REVIEW' END,
      CASE WHEN b.order_kind='custom' AND (b.promoted_at IS NULL OR p.captured IS NULL OR p.captured<>b.paid_total_cents
        OR p.refunded<>b.refunded_total_cents OR pc.captured>0 OR pc.refunded>0) THEN 'CUSTOM_LEDGER' END,
      CASE WHEN b.custom_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM d4u_custom_refund r LEFT JOIN d4u_custom_payment_tranche t
          ON t.id=r.tranche_id AND t.custom_order_id=r.custom_order_id AND t.deleted_at IS NULL
        WHERE r.custom_order_id=b.custom_id AND r.status<>'failed' AND t.id IS NULL
      ) THEN 'PAYMENT_MISMATCH' END,
      CASE WHEN b.custom_id IS NOT NULL AND (jsonb_typeof(b.policy) IS DISTINCT FROM 'object'
        OR b.policy->>'policy_id' IS NULL) THEN 'POLICY_REVIEW' END,
      CASE WHEN pc.drift OR (b.order_kind<>'custom' AND pc.id IS NULL) THEN 'NATIVE_LEDGER' END,
      CASE WHEN pc.bad_link OR pc.invalid OR p.bad_payment OR bc.custom_id IS NOT NULL THEN 'PAYMENT_MISMATCH' END,
      CASE WHEN u.id IS NOT NULL OR e.unresolved THEN 'UNRESOLVED_CAPTURE' END,
      CASE WHEN p.uncertain OR p.reserved>0 THEN 'REFUND_RESERVED' END,
      CASE WHEN b.custom_stage>1 AND NOT (coalesce(a.approved,'{}') @> (ARRAY[1,2,3])[1:b.custom_stage-1])
        THEN 'PRIOR_APPROVAL' END
    ],NULL) AS issues
  FROM scoped b LEFT JOIN cash p ON p.id=b.id LEFT JOIN collection_totals pc ON pc.id=b.id
  LEFT JOIN action_history h ON h.id=b.id
  LEFT JOIN invoice_checks bill ON bill.id=b.id
  LEFT JOIN native_evidence e ON e.id=b.id LEFT JOIN shipping f ON f.id=b.id
  LEFT JOIN line_progress lines ON lines.id=b.id
  LEFT JOIN quotes q ON q.custom_order_id=b.custom_id LEFT JOIN reviews a ON a.id=b.id
  LEFT JOIN unresolved_intents u ON u.id=b.custom_id
  LEFT JOIN batch_conflicts bc ON bc.custom_id=b.custom_id
),
balances AS (
  SELECT *,captured-refunded AS net,
    NOT bad_currency AND total IS NOT NULL AND total BETWEEN 0 AND 9007199254740991 AND total=trunc(total)
    AND captured BETWEEN refunded AND 9007199254740991 AND refunded>=0
    AND captured=trunc(captured) AND refunded=trunc(refunded) AND reserved=trunc(reserved)
    AND reserved BETWEEN 0 AND 9007199254740991 AND NOT ('PAYMENT_MISMATCH'=ANY(issues))
    AND NOT (issues && ARRAY['INVOICE_MISMATCH','NATIVE_LEDGER','CUSTOM_LEDGER','UNRESOLVED_CAPTURE'])
    AND NOT (order_kind='custom' AND captured=0) AS priced
  FROM facts
),
states AS (
  SELECT *,CASE WHEN NOT priced OR uncertain OR reserved>0 THEN 'review' WHEN net>total THEN 'overpaid' WHEN net=total THEN 'settled'
      WHEN order_status='cancelled' OR refunded>0 AND net=0 THEN 'review'
      WHEN net>0 THEN 'partial' ELSE 'unpaid' END AS payment_status,
    CASE WHEN uncertain OR bad_currency OR refunded>captured THEN 'review' WHEN reserved>0 THEN 'pending'
      WHEN refunded=0 THEN 'none' WHEN refunded=captured THEN 'full' ELSE 'partial' END AS refund_status,
    issues || array_remove(ARRAY[
      CASE WHEN bad_currency THEN 'CURRENCY_MISMATCH' END,CASE WHEN NOT priced THEN 'AMOUNT_UNAVAILABLE' END,
      CASE WHEN order_status='review' OR fulfillment_status='review' THEN 'STATE_REVIEW' END,
      CASE WHEN net>total THEN 'OVERPAID' END,
      CASE WHEN net<total AND ((refunded>0 AND reductions_only IS NOT TRUE) OR order_status<>'active' OR fulfillment_status IN
        ('delivered','shipped','partially_delivered','partially_shipped'))
        THEN 'BALANCE_REVIEW' END
    ],NULL) AS reasons
  FROM balances
),
filtered AS (
  SELECT *,CASE WHEN cardinality(reasons)>0 THEN 'review' ELSE 'clear' END AS risk_status
  FROM states WHERE ($8::text IS NULL OR order_status=$8) AND ($9::text IS NULL OR payment_status=$9)
    AND ($10::text IS NULL OR refund_status=$10) AND ($11::text IS NULL OR fulfillment_status=$11)
    AND ($12::text IS NULL OR (cardinality(reasons)>0)=($12='review'))
)`

const page = `
, totals AS (
  SELECT currency_code,minor_digits,count(*) AS count,sum(total)::text AS total_minor,
    sum(captured)::text AS captured_minor,sum(refunded)::text AS refunded_minor,sum(net)::text AS net_minor,
    sum(greatest(total-net,0))::text AS due_minor,sum(greatest(net-total,0))::text AS overpaid_minor
  FROM filtered WHERE priced GROUP BY currency_code,minor_digits
), stats AS (
  SELECT count(*) AS count,count(*) FILTER (WHERE NOT priced) AS unpriced_count,
    (SELECT json_agg(t ORDER BY currency_code) FROM totals t) AS totals FROM filtered
), page AS (
  SELECT * FROM filtered ORDER BY created_at DESC,id LIMIT $13 OFFSET $14
)
SELECT stats.*,page.* FROM stats LEFT JOIN page ON true ORDER BY created_at DESC,id`

const detail = `
SELECT f.*,f.native_total*f.scale AS native_minor,
  (SELECT json_agg(json_build_object('id',a.id,'stage',a.stage,'kind',a.kind,'review_status',a.review_status)
    ORDER BY a.created_at,a.id) FROM d4u_custom_artifact a WHERE a.custom_order_id=f.custom_id
    AND a.deleted_at IS NULL) AS artifacts,
  CASE WHEN $13::boolean THEN (SELECT json_agg(json_build_object('allocation_id',p.allocation_id,
    'captured_minor',p.captured::text,'refunded_minor',p.refunded::text,'reserved_minor',p.reserved::text)
    ORDER BY p.allocation_id) FROM allocations p WHERE p.id=f.id AND p.captured>0) END AS allocations
FROM filtered f`

const orderFacts = [identities,nativeLedger,invoiceLedger,customLedger(),allocations,facts].join(',\n')
const orderFactsDirect = [identities,nativeLedgerDirectSettled,invoiceLedger,customLedger(),allocations,facts].join(',\n')
// A prepared Products query must keep an indexable customer equality even
// with a generic plan. This read has no staff/all-customers variant.
const productFacts = [identityScope('products'),nativeProductLedger,invoiceLedger,customLedger(),allocations,facts].join(',\n')
// One snapshot. The window precedes all payment and fulfillment calculations;
// an empty window still returns the full authorized count. No monetary values
// from the window are presented as totals for the entire collection.
const pageScope = `WITH eligible AS MATERIALIZED (
  ${identityScope('index')}
  SELECT id,created_at FROM scoped
), page_keys AS MATERIALIZED (
  SELECT id FROM eligible ORDER BY created_at DESC,id LIMIT $13 OFFSET $14
), scoped AS MATERIALIZED (
  ${identityScope('page')}
  SELECT * FROM scoped
)`
const pageFacts = [pageScope,nativeLedger,invoiceLedger,customLedger(),allocations,facts].join(',\n')
const pageFactsDirect = [pageScope,nativeLedgerDirectSettled,invoiceLedger,customLedger(),allocations,facts].join(',\n')
const pageRows = `
SELECT stats.*,f.* FROM (SELECT count(*) AS count FROM eligible) stats
LEFT JOIN filtered f ON true ORDER BY f.created_at DESC,f.id`

const captureFacts = [identities,nativeLedger,invoiceLedger,customLedger(true),allocations,facts].join(',\n')
const captureFactsDirect = [identities,nativeLedgerDirectSettled,invoiceLedger,customLedger(true),allocations,facts].join(',\n')

function factParams(access: OrderAccess, query: Partial<OrderQuery>, id?: string) {
  const kinds: string[] = access.kinds.filter(kind => !query.order_kind || query.order_kind === kind)
  if (access.readSelfServe && access.customerId===null && (!query.order_kind || query.order_kind==='custom'))
    kinds.push('storefront_self_serve')
  return [businessEnvironment(),access.customerId,kinds,id ?? null,query.currency_code ?? null,
    query.q ?? null,query.source ?? null,query.order_status ?? null,query.payment_status ?? null,
    query.refund_status ?? null,query.fulfillment_status ?? null,query.risk_status ?? null]
}

// Post-ledger filters must be evaluated before pagination. Only the bare
// admin list opts in; existing callers retain the complete OrderPage contract.
export function orderWindowQuery(access: OrderAccess, query: OrderQuery, includeDirectSettled = false) {
  if (access.customerId !== null || Object.keys(query).some(k => k !== 'limit' && k !== 'offset'))
    throw new Error('Expected an unfiltered staff order window')
  return { sql: (includeDirectSettled ? pageFactsDirect : pageFacts) + pageRows, params: [...factParams(access,query),query.limit,query.offset] }
}

export function orderCenterQuery(access: OrderAccess, query: OrderQuery, id?: string, exceptIntent?: string, includeDirectSettled = false) {
  const params = [...factParams(access,query,id),...(id === undefined ? [query.limit,query.offset] : [access.finance])]
  if (id && exceptIntent) return {sql:(includeDirectSettled ? captureFactsDirect : captureFacts)+detail,params:[...params,exceptIntent]}
  return { sql: (includeDirectSettled ? orderFactsDirect : orderFacts) + (id === undefined ? page : detail), params }
}

// Products needs the complete customer ledger, with no administrative fields,
// invoices or pagination. "priced" is the same gate used by summary().amounts.
export function paidProductOrdersQuery(customerId: string, kinds: OrderKind[]) {
  const params = factParams({ customerId, finance: false,
    kinds: kinds.filter(kind => kind === 'custom' || kind === 'standard') }, {})
  return { params, sql: productFacts + `
    SELECT f.id AS order_id, f.order_no, f.order_kind, f.order_status, f.fulfillment_status,
      f.currency_code, f.minor_digits, f.net::bigint AS net_minor,
      left(CASE WHEN f.order_kind='custom' THEN
        (SELECT c.title FROM d4u_custom_order c WHERE c.id=f.custom_id AND c.deleted_at IS NULL)
      ELSE
        (SELECT l.title FROM order_item i JOIN order_line_item l ON l.id=i.item_id
          WHERE i.order_id=f.id AND i.version=f.native_version AND i.deleted_at IS NULL
            AND l.deleted_at IS NULL ORDER BY i.item_id LIMIT 1)
      END,160) AS title
    FROM filtered f WHERE f.priced AND f.net>0 AND f.order_kind IN ('standard','custom')
    ORDER BY f.created_at DESC,f.id` }
}

// The account header is also a payment prompt. Keep its legacy DTO, but only
// include verified, collectible balances, never drafts or orders under review.
export function accountOrderQuery(customerId: string) {
  const params = factParams({ customerId, kinds: ['custom'], finance: false },{ order_status: 'active' })
  return { sql: orderFacts + `
    SELECT upper(currency_code) AS currency_code, count(*) AS active_count,
      sum(CASE WHEN risk_status='clear' AND busy_id IS NULL AND (refund_status='none' OR reductions_only) AND payment_status='partial'
        THEN total-net ELSE 0 END) AS amount_cents,
      (SELECT count(*) FROM d4u_custom_artifact a JOIN filtered b ON b.custom_id=a.custom_order_id
        WHERE a.review_status='pending_review' AND a.deleted_at IS NULL AND b.currency_code=f.currency_code
          AND b.custom_status='active' AND b.risk_status='clear' AND b.busy_id IS NULL) AS pending
    FROM filtered f WHERE f.custom_status='active' GROUP BY currency_code ORDER BY currency_code`, params }
}

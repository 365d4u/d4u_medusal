import { legacyNativeOrderSql } from '../lib/custom-native-order'
import { businessEnvironment } from '../modules/payment-shared/environment'
import type { OrderKind, OrderQuery } from '../shared/contracts'
import { allocations, customLedger, nativeLedger } from './order-center-ledgers'

export interface OrderAccess {
  customerId: string | null
  kinds: OrderKind[]
  finance: boolean
}

// Decimal JSON is accepted only when PostgreSQL can represent the entire value.
// Never substitute a collection's authorization, a draft quote or zero for a missing price.
function decimal(field: string) {
  return `CASE WHEN (${field}) ~ '^[0-9]{1,16}([.][0-9]{1,32})?$' THEN (${field})::numeric END`
}

const identities = `
WITH identities AS (
  SELECT o.id,o.display_id::text AS display_id,o.created_at,o.updated_at,o.version AS native_version,
    o.status::text AS native_status,o.customer_id,lower(o.currency_code) AS currency_code,
    cur.decimal_digits AS minor_digits,power(10::numeric,cur.decimal_digits) AS scale,
    CASE WHEN coalesce(o.metadata->>'cd_no',o.metadata->>'cdNo') ~ '^[a-zA-Z0-9_-]{1,100}$'
      THEN coalesce(o.metadata->>'cd_no',o.metadata->>'cdNo') END AS cd_no,
    c.id AS custom_id,c.order_no AS custom_number,c.version AS custom_version,c.updated_at AS custom_updated,
    c.status AS custom_status,c.source AS custom_source,c.promoted_at,
    ${decimal("c.cancellation_summary_json->>'final_retained_cents'")} AS retained,
    ${decimal("c.cancellation_summary_json->>'approved_refund_cents'")} AS approved_refund,
    ${decimal("c.cancellation_summary_json->>'refunded_at_cancellation_cents'")} AS prior_refunds,
    c.product_total_cents,c.shipping_fee_cents,c.paid_total_cents,c.refunded_total_cents,
    c.threshold_policy_snapshot_json AS policy,c.custom_stage_thresholds_json AS overrides,
    CASE WHEN c.stage_started THEN c.current_stage WHEN c.id IS NOT NULL THEN 0 END AS custom_stage,
    CASE WHEN c.id IS NOT NULL OR NOT (${legacyNativeOrderSql}) THEN 'custom'
      WHEN o.metadata->>'is_invoice'='true' OR i.payload->>'order_id'=o.id THEN 'invoice'
      ELSE 'standard' END AS order_kind,
    c.id IS NOT NULL AND c.customer_id=o.customer_id AND c.id=o.metadata->>'custom_order_id'
      AND i.payload->>'order_id' IS DISTINCT FROM o.id AND o.metadata->>'is_invoice' IS DISTINCT FROM 'true' AS valid_owner,
    lower(c.currency_code) IS DISTINCT FROM lower(o.currency_code) AS custom_currency_mismatch,
    i.payload->>'order_id' IS DISTINCT FROM o.id OR lower(i.payload->>'currency_code') IS DISTINCT FROM lower(o.currency_code)
      OR i.payload->>'display_id' IS DISTINCT FROM o.display_id::text AS bad_invoice,
    ${decimal("i.payload->>'amount'")} AS invoice_total,
    i.payload->>'payment_collection_id' AS invoice_collection,
    s.native_total,s.original_total,s.credit_total,s.summary_refunded
  FROM "order" o
  LEFT JOIN currency cur ON cur.code=lower(o.currency_code) AND cur.deleted_at IS NULL AND cur.decimal_digits BETWEEN 0 AND 6
  LEFT JOIN d4u_custom_order c ON c.medusa_order_id=o.id AND c.deleted_at IS NULL
  LEFT JOIN d4u_content_record i ON i.key='invoice:'||o.display_id AND i.deleted_at IS NULL
  LEFT JOIN LATERAL (
    SELECT CASE WHEN count(*)=1 THEN max(${decimal("s.totals->>'current_order_total'")}) END AS native_total,
      max(${decimal("s.totals->>'original_order_total'")}) AS original_total,
      max(${decimal("s.totals->>'credit_line_total'")}) AS credit_total,
      max(${decimal("s.totals->>'refunded_total'")}) AS summary_refunded
    FROM order_summary s WHERE s.order_id=o.id AND s.version=o.version AND s.deleted_at IS NULL
  ) s ON true
  WHERE o.deleted_at IS NULL AND o.is_draft_order=false AND o.status IS DISTINCT FROM 'draft'
    AND c.status IS DISTINCT FROM 'draft'
    AND NOT EXISTS (SELECT 1 FROM d4u_custom_order draft WHERE draft.id=o.metadata->>'custom_order_id'
      AND draft.status='draft' AND draft.deleted_at IS NULL)
    AND ($2::text IS NULL OR o.customer_id=$2)
    AND ($4::text IS NULL OR o.id=$4)
    AND ($5::text IS NULL OR lower(o.currency_code)=$5)
),
numbered AS (
  SELECT i.*,
    CASE WHEN order_kind='custom' THEN coalesce(custom_number,'#'||display_id)
      WHEN order_kind='invoice' THEN 'INV-'||display_id ELSE '#'||display_id END AS order_no,
    CASE WHEN order_kind='standard' THEN 'storefront' WHEN order_kind='invoice' THEN 'manual_invoice'
      WHEN custom_source IN ('crm_inbox','admin_workbench') THEN custom_source ELSE 'customization' END AS source
  FROM identities i
  WHERE order_kind=ANY($3::text[]) AND ($2 IS NULL OR order_kind<>'custom' OR valid_owner)
),
scoped AS (
  SELECT * FROM numbered
  WHERE ($6::text IS NULL OR id=$6 OR order_no=$6 OR ($2 IS NULL AND $6 IN (display_id,custom_id,cd_no)))
    AND ($7::text IS NULL OR source=$7)
)`

const facts = `
-- Medusa carries credit lines into the current version, but its summary
-- reports only this revision's change against the previous order total.
invoice_history AS (
  SELECT b.id,
    CASE WHEN count(*) FILTER (WHERE s.version=1)=1 THEN
      max(${decimal("s.totals->>'original_order_total'")}) FILTER (WHERE s.version=1) END AS first_total,
    CASE WHEN count(*) FILTER (WHERE s.version=b.native_version-1)=1 THEN
      max(${decimal("s.totals->>'current_order_total'")}) FILTER (WHERE s.version=b.native_version-1) END AS previous_total
  FROM scoped b JOIN order_summary s ON s.order_id=b.id AND s.version IN (1,b.native_version-1) AND s.deleted_at IS NULL
  WHERE b.order_kind='invoice' GROUP BY b.id
),
invoice_credits AS (
  SELECT b.id,sum(l.amount) AS amount,max(l.updated_at) AS updated_at,
    bool_or(l.reference IS DISTINCT FROM 'payment_collection'
      OR l.reference_id IS DISTINCT FROM b.invoice_collection OR l.amount<=0) AS invalid
  FROM scoped b JOIN order_credit_line l ON l.order_id=b.id AND l.version=b.native_version AND l.deleted_at IS NULL
  WHERE b.order_kind='invoice' GROUP BY b.id
),
invoice_refunds AS (
  SELECT b.id,sum(-t.amount) AS amount,count(*)<>count(DISTINCT t.reference_id)
    OR bool_or(r.refund_id IS NULL OR r.amount IS DISTINCT FROM -t.amount*b.scale
      OR lower(t.currency_code) IS DISTINCT FROM b.currency_code) AS invalid
  FROM scoped b JOIN order_transaction t ON t.order_id=b.id AND t.reference='refund'
    AND t.version<=b.native_version AND t.deleted_at IS NULL
  LEFT JOIN native_refunds r ON r.id=b.id AND r.refund_id=t.reference_id AND r.status='succeeded'
  WHERE b.order_kind='invoice' GROUP BY b.id
),
shipping AS (
  SELECT b.id,max(f.updated_at) AS updated_at,bool_and(f.delivered_at IS NOT NULL) AS delivered,
    bool_or(f.delivered_at IS NOT NULL) AS any_delivered,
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
    pc.updated_at,e.updated_at,u.updated_at,credit.updated_at,lines.updated_at,bc.updated_at) AS changed_at,
    CASE WHEN q.custom_order_id IS NULL THEN b.product_total_cents ELSE q.product END AS product,
    CASE WHEN q.custom_order_id IS NULL THEN b.shipping_fee_cents ELSE q.shipping END AS shipping,
    q.reduced,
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
      CASE WHEN b.order_kind='custom' AND b.valid_owner IS NOT TRUE THEN 'CUSTOM_LINK' END,
      CASE WHEN b.order_kind='invoice' THEN 'INVOICE_MANUAL' END,
      CASE WHEN b.order_kind='invoice' AND (b.bad_invoice OR b.invoice_total IS NULL OR b.invoice_collection IS NULL
        OR b.invoice_collection IS DISTINCT FROM pc.single_collection OR b.invoice_total IS DISTINCT FROM pc.amount
        OR b.invoice_total IS DISTINCT FROM history.first_total
        OR (b.native_version>1 AND b.original_total IS DISTINCT FROM history.previous_total)
        OR b.native_total IS DISTINCT FROM b.original_total-b.credit_total
        OR b.native_total IS DISTINCT FROM b.invoice_total-coalesce(credit.amount,0) OR credit.invalid OR tx.invalid
        OR b.summary_refunded IS DISTINCT FROM coalesce(tx.amount,0) OR credit.amount>b.summary_refunded
        OR b.summary_refunded*b.scale IS DISTINCT FROM coalesce(p.refunded,0))
        THEN 'INVOICE_MISMATCH' END,
      CASE WHEN b.order_kind='custom' AND ((b.native_status='canceled')<>(b.custom_status='cancelled')
        OR (b.native_status='completed' AND b.custom_status<>'completed') OR f.id IS NOT NULL) THEN 'NATIVE_CONFLICT' END,
      CASE WHEN q.confirmed_no<>q.latest_no OR q.gap OR q.product<>b.product_total_cents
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
  LEFT JOIN invoice_credits credit ON credit.id=b.id LEFT JOIN invoice_refunds tx ON tx.id=b.id
  LEFT JOIN invoice_history history ON history.id=b.id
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
      CASE WHEN net<total AND (refunded>0 OR order_status<>'active' OR fulfillment_status IN ('delivered','shipped'))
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
SELECT f.*,
  (SELECT json_agg(json_build_object('id',a.id,'stage',a.stage,'kind',a.kind,'review_status',a.review_status)
    ORDER BY a.created_at,a.id) FROM d4u_custom_artifact a WHERE a.custom_order_id=f.custom_id
    AND a.deleted_at IS NULL) AS artifacts,
  CASE WHEN $13::boolean THEN (SELECT json_agg(json_build_object('allocation_id',p.allocation_id,
    'captured_minor',p.captured::text,'refunded_minor',p.refunded::text,'reserved_minor',p.reserved::text)
    ORDER BY p.allocation_id) FROM allocations p WHERE p.id=f.id AND p.captured>0) END AS allocations
FROM filtered f`

const orderFacts = [identities,nativeLedger,customLedger,allocations,facts].join(',\n')

function factParams(access: OrderAccess, query: Partial<OrderQuery>, id?: string) {
  const kinds = access.kinds.filter(kind => !query.order_kind || query.order_kind === kind)
  return [businessEnvironment(),access.customerId,kinds,id ?? null,query.currency_code ?? null,
    query.q ?? null,query.source ?? null,query.order_status ?? null,query.payment_status ?? null,
    query.refund_status ?? null,query.fulfillment_status ?? null,query.risk_status ?? null]
}

export function orderCenterQuery(access: OrderAccess, query: OrderQuery, id?: string) {
  const params = [...factParams(access,query,id),...(id === undefined ? [query.limit,query.offset] : [access.finance])]
  return { sql: orderFacts + (id === undefined ? page : detail), params }
}

// The account header is also a payment prompt. Keep its legacy DTO, but only
// include verified, collectible balances, never drafts or orders under review.
export function accountOrderQuery(customerId: string) {
  const params = factParams({ customerId, kinds: ['custom'], finance: false },{ order_status: 'active' })
  return { sql: orderFacts + `
    SELECT upper(currency_code) AS currency_code, count(*) AS active_count,
      sum(CASE WHEN risk_status='clear' AND refund_status='none' AND payment_status='partial'
        THEN total-net ELSE 0 END) AS amount_cents,
      (SELECT count(*) FROM d4u_custom_artifact a JOIN filtered b ON b.custom_id=a.custom_order_id
        WHERE a.review_status='pending_review' AND a.deleted_at IS NULL AND b.currency_code=f.currency_code
          AND b.custom_status='active' AND b.risk_status='clear') AS pending
    FROM filtered f WHERE f.custom_status='active' GROUP BY currency_code ORDER BY currency_code`, params }
}

import { oceanPaidTimeSql } from '../modules/payment-shared/ocean-payment-time'

// Read-only projections over Medusa links. The report and order center bind
// business_env as $1 per request and supply the same scoped order keys.
function nativeLedgerSql(includePaidAt: boolean, includeDirectSettled = false) {
  const directCte = includeDirectSettled ? `,
direct_settled_invoices AS (
  SELECT b.id,c.collection_id,b.scale,b.currency_code,
    u.id AS allocation_id,u.intent_no AS payment_session_id,
    u.updated_at,coalesce(u.captured_at,u.settled_at) AS captured_at,
    ${includePaidAt ? `CASE WHEN u.channel<>'paypal' THEN coalesce(u.captured_at,u.settled_at) END` : 'NULL::timestamptz'} AS callback_at,
    CASE WHEN u.channel='paypal' THEN u.provider_payment_id END AS paypal_id,
    CASE WHEN u.channel<>'paypal' THEN u.provider_payment_id END AS ocean_id,
    lower(u.currency_code) IS DISTINCT FROM b.currency_code AS bad_currency,
    u.amount_cents::numeric AS captured_minor
  FROM scoped b
  JOIN collections c ON c.id=b.id AND c.captured=0 AND c.refunded=0
  JOIN d4u_payment_intent u ON u.business_env=$1 AND u.target_type='invoice'
    AND u.target_id=b.id AND u.status='settled' AND u.posting_session_id IS NULL
    AND (u.fulfilled_order_id IS NULL OR u.fulfilled_order_id=b.id)
  WHERE b.order_kind='invoice'
    AND NOT EXISTS (
      SELECT 1 FROM payment p WHERE p.payment_collection_id=c.collection_id AND p.deleted_at IS NULL
    )
)` : ''
  const directAllocUnion = includeDirectSettled ? `
  UNION ALL
  SELECT d.id,d.collection_id,d.scale,d.currency_code,d.allocation_id,d.payment_session_id,
    d.updated_at,d.captured_at,d.callback_at,d.paypal_id,d.ocean_id,d.bad_currency,
    1::bigint AS captures,d.updated_at AS changed_at,
    d.captured_minor AS captured,0::numeric AS refunded,0::numeric AS reserved,
    false AS uncertain,false AS guard_currency,
    (d.captured_minor<=0 OR d.captured_at IS NULL OR (d.paypal_id IS NULL AND d.ocean_id IS NULL)) AS bad_payment
  FROM direct_settled_invoices d` : ''
  const directCollectionJoin = includeDirectSettled
    ? `LEFT JOIN (SELECT DISTINCT id,collection_id FROM direct_settled_invoices) ds USING(id,collection_id)`
    : ''
  const collectionCapturedExpr = includeDirectSettled
    ? `sum(CASE WHEN ds.id IS NOT NULL THEN coalesce(a.captured,0) ELSE c.captured END) AS captured`
    : `sum(c.captured) AS captured`
  const collectionDriftExpr = includeDirectSettled
    ? `bool_or((ds.id IS NULL AND c.captured IS DISTINCT FROM coalesce(a.captured,0))
      OR c.refunded IS DISTINCT FROM coalesce(a.refunded,0)) AS drift`
    : `bool_or(c.captured IS DISTINCT FROM coalesce(a.captured,0)
      OR c.refunded IS DISTINCT FROM coalesce(a.refunded,0)) AS drift`
  const directEvidenceUnion = includeDirectSettled ? `
  UNION SELECT d.id,e.gateway_family,e.psp_transaction_id FROM direct_settled_invoices d
    JOIN live_evidence e ON e.session_id=d.payment_session_id AND e.target_type='invoice'` : ''
  return `
collections AS (
  SELECT b.id,b.currency_code,b.scale,pc.id AS collection_id,pc.amount,
    pc.updated_at,coalesce(pc.captured_amount,0)*b.scale AS captured,
    coalesce(pc.authorized_amount,0)>coalesce(pc.captured_amount,0) AS open_authorization,
    coalesce(pc.refunded_amount,0)*b.scale AS refunded,
    lower(pc.currency_code) IS DISTINCT FROM b.currency_code AS bad_currency,
    pc.status IS NULL OR EXISTS (
      SELECT 1 FROM order_payment_collection other WHERE other.payment_collection_id=l.payment_collection_id
        AND other.order_id<>b.id AND other.deleted_at IS NULL
    ) AS bad_link
  FROM scoped b
  JOIN order_payment_collection l ON l.order_id=b.id AND l.deleted_at IS NULL
  LEFT JOIN payment_collection pc ON pc.id=l.payment_collection_id AND pc.deleted_at IS NULL
)${directCte},
native_payments AS (
  SELECT c.id,c.collection_id,c.scale,c.currency_code,p.id AS allocation_id,p.payment_session_id,
    p.updated_at,p.captured_at,${includePaidAt ? oceanPaidTimeSql : 'NULL::timestamptz'} AS callback_at,p.data->>'capture_id' AS paypal_id,
    coalesce(p.data->>'ocean_payment_id',r.payload->>'payment_id') AS ocean_id,
    lower(p.currency_code) IS DISTINCT FROM c.currency_code AS bad_currency
  FROM collections c JOIN payment p ON p.payment_collection_id=c.collection_id AND p.deleted_at IS NULL
  LEFT JOIN d4u_content_record r ON r.key='ocean-receipt:'||p.payment_session_id AND r.deleted_at IS NULL
),
native_captures AS (
  SELECT p.id,p.allocation_id,count(*) AS captures,sum(a.amount*p.scale) AS amount,max(a.updated_at) AS updated_at,
    bool_or(a.amount<=0 OR a.amount*p.scale<>trunc(a.amount*p.scale)) AS invalid
  FROM native_payments p JOIN capture a ON a.payment_id=p.allocation_id AND a.deleted_at IS NULL
  GROUP BY p.id,p.allocation_id
),
native_refunds AS (
  SELECT p.id,p.allocation_id,f.id AS refund_id,f.amount*p.scale AS amount,f.status,f.updated_at,
    encode(sha256(convert_to(coalesce(f.idempotency_key,f.id),'UTF8')),'hex') AS request_key
  FROM native_payments p JOIN refund f ON f.payment_id=p.allocation_id AND f.deleted_at IS NULL
),
refund_totals AS (
  SELECT id,allocation_id,sum(amount) FILTER (WHERE status='succeeded') AS amount,
    sum(amount) FILTER (WHERE status='pending') AS reserved,
    bool_or(status IS NULL OR status NOT IN ('pending','succeeded','failed')) AS uncertain,
    bool_or(amount<=0 OR amount<>trunc(amount)) AS invalid,max(updated_at) AS updated_at
  FROM native_refunds GROUP BY id,allocation_id
),
-- Match each guard once. A historical refund of a larger amount proves
-- nothing about this request. An unmatched success reserves, never posts.
guards AS MATERIALIZED (
  SELECT * FROM d4u_payment_refund_guard WHERE business_env=$1 AND status<>'failed_confirmed'
),
guard_bindings AS (
  SELECT p.id,p.allocation_id,h.request_key FROM guards h JOIN native_payments p ON p.payment_session_id=h.session_id
  UNION SELECT p.id,p.allocation_id,h.request_key FROM guards h JOIN native_payments p ON p.paypal_id=h.capture_id
),
guard_totals AS (
  SELECT p.id,p.allocation_id,max(h.updated_at) AS updated_at,
    sum(h.amount_minor) FILTER (WHERE f.refund_id IS NULL) AS reserved,
    bool_or(h.status='pending_reconciliation' OR (h.status='succeeded')<>coalesce(f.status='succeeded',false)) AS uncertain,
    bool_or(lower(h.currency_code)<>p.currency_code) AS bad_currency,
    bool_or(h.capture_id IS DISTINCT FROM p.paypal_id OR h.session_id IS DISTINCT FROM p.payment_session_id
      OR f.amount<>h.amount_minor)
      OR count(*)<>count(DISTINCT h.request_key) AS invalid
  FROM guard_bindings m JOIN native_payments p USING(id,allocation_id) JOIN guards h USING(request_key)
  LEFT JOIN native_refunds f ON f.id=p.id AND f.allocation_id=p.allocation_id AND f.request_key=h.request_key
    AND f.status IN ('pending','succeeded')
  GROUP BY p.id,p.allocation_id
),
native_allocations AS (
  SELECT p.*,cap.captures,greatest(p.updated_at,cap.updated_at,r.updated_at,g.updated_at) AS changed_at,
    coalesce(cap.amount,0) AS captured,coalesce(r.amount,0) AS refunded,
    coalesce(r.reserved,0)+coalesce(g.reserved,0) AS reserved,
    coalesce(g.uncertain,false) OR coalesce(r.uncertain,false) AS uncertain,
    coalesce(g.bad_currency,false) AS guard_currency,
    coalesce(cap.invalid,false) OR coalesce(r.invalid,false) OR coalesce(g.invalid,false)
      OR (p.captured_at IS NOT NULL AND cap.amount IS NULL) AS bad_payment
  FROM native_payments p
  LEFT JOIN native_captures cap USING (id,allocation_id)
  LEFT JOIN refund_totals r USING (id,allocation_id)
  LEFT JOIN guard_totals g USING (id,allocation_id)${directAllocUnion}
),
-- Medusa inserts capture before provider confirmation. Only the collection
-- updated after confirmation proves its amount. Check each link separately,
-- including partial captures where payment.captured_at is still null.
collection_checks AS (
  SELECT id,collection_id,sum(captured) AS captured,sum(refunded) AS refunded,
    max(coalesce(CASE WHEN captures=1 THEN callback_at END,captured_at)) AS paid_at,
    bool_or(captures=1 AND captured_at IS NOT NULL AND captured>refunded) AS single_capture,
    bool_or(bad_currency OR guard_currency OR bad_payment OR refunded+reserved>captured) AS invalid,
    bool_or(uncertain OR reserved>0) AS refund_review
  FROM native_allocations GROUP BY id,collection_id
),
collection_totals AS (
  SELECT c.id,max(c.updated_at) AS updated_at,${collectionCapturedExpr},sum(c.refunded) AS refunded,
    bool_or(a.single_capture) AS single_capture,bool_or(c.open_authorization) AS open_authorization,
    bool_or(c.bad_currency) AS bad_currency,max(a.paid_at) AS paid_at,sum(c.amount) AS amount,
    CASE WHEN count(*)=1 THEN max(c.collection_id) END AS single_collection,
    bool_or(c.bad_link) OR count(*)<>count(DISTINCT c.collection_id) AS bad_link,
    ${collectionDriftExpr},
    bool_or(a.invalid) AS invalid,bool_or(a.refund_review) AS refund_review
  FROM collections c LEFT JOIN collection_checks a USING(id,collection_id) ${directCollectionJoin} GROUP BY c.id
),
evidence_targets AS (
  SELECT id,'invoice' AS target_type,id AS target_ref FROM scoped WHERE order_kind='invoice'
  UNION SELECT b.id,'storefront_checkout',c.collection_id FROM scoped b JOIN collections c USING(id)
    WHERE b.order_kind='standard'
  UNION SELECT b.id,'storefront_checkout',oc.cart_id FROM scoped b
    JOIN order_cart oc ON oc.order_id=b.id AND oc.deleted_at IS NULL WHERE b.order_kind='standard'
  UNION SELECT c.id,'storefront_checkout',cc.cart_id FROM collections c JOIN scoped b USING(id)
    JOIN cart_payment_collection cc ON cc.payment_collection_id=c.collection_id AND cc.deleted_at IS NULL
    WHERE b.order_kind='standard'
  UNION SELECT b.id,'storefront_checkout',a.cart_id FROM scoped b
    JOIN d4u_storefront_checkout_attempt a ON a.order_id=b.id WHERE b.order_kind='standard'
  UNION SELECT c.id,'storefront_checkout',a.cart_id FROM collections c JOIN scoped b USING(id)
    JOIN d4u_storefront_checkout_attempt a ON a.payment_collection_id=c.collection_id
    WHERE b.order_kind='standard' AND (a.order_id IS NULL OR a.order_id=b.id)
),
live_evidence AS (
  SELECT * FROM d4u_payment_gateway_evidence WHERE business_env=$1 AND allocation_status<>'resolved'
),
-- A gateway debit can outlive the session. UNION deduplicates the same
-- environment/family/transaction reached via both its target and session.
evidence_keys AS (
  SELECT t.id,e.gateway_family,e.psp_transaction_id FROM evidence_targets t
    JOIN live_evidence e USING(target_type,target_ref)
  UNION SELECT c.id,e.gateway_family,e.psp_transaction_id FROM collections c
    JOIN payment_session s ON s.payment_collection_id=c.collection_id
    JOIN live_evidence e ON e.session_id=s.id AND e.target_type<>'custom_order'
  UNION SELECT p.id,e.gateway_family,e.psp_transaction_id FROM native_payments p
    JOIN live_evidence e ON e.session_id=p.payment_session_id AND e.target_type<>'custom_order'${directEvidenceUnion}
),
native_evidence AS (
  SELECT k.id,max(e.updated_at) AS updated_at,
    bool_or(e.allocation_status<>'allocated' OR a.allocation_id IS NULL OR e.amount_minor<>a.captured
      OR lower(e.currency_code)<>a.currency_code OR t.id IS NULL
      OR e.psp_transaction_id IS DISTINCT FROM CASE WHEN e.gateway_family='paypal' THEN a.paypal_id ELSE a.ocean_id END
    ) OR count(*)<>count(DISTINCT a.allocation_id) AS unresolved
  FROM evidence_keys k JOIN live_evidence e USING(gateway_family,psp_transaction_id)
  LEFT JOIN native_allocations a ON a.id=k.id AND a.payment_session_id=e.session_id
  LEFT JOIN evidence_targets t ON t.id=k.id AND t.target_type=e.target_type AND t.target_ref=e.target_ref
  GROUP BY k.id
)`
}
export const nativeLedger = nativeLedgerSql(true, false)
export const nativeLedgerDirectSettled = nativeLedgerSql(true, true)
// Products does not expose receipt timestamps. Keep the same capture and
// refund checks without requiring the optional invoice audit log.
export const nativeProductLedger = nativeLedgerSql(false, false)

function jsonArray(expression: string) {
  return `CASE WHEN jsonb_typeof(${expression})='array' THEN ${expression} ELSE '[]'::jsonb END`
}

export const customLedger = (exceptIntent = false) => `
revisions AS (
  SELECT q.custom_order_id,q.revision_no,q.deleted_at,q.updated_at,
    (q.deleted_at IS NULL AND q.customer_agreed IS TRUE AND q.agreed_at IS NOT NULL
      AND q.snapshot_json->>'voided_at' IS NULL) AS confirmed,
    q.customer_agreed IS DISTINCT FROM (q.agreed_at IS NOT NULL)
      OR (q.customer_agreed AND q.snapshot_json->>'voided_at' IS NOT NULL)
      OR q.snapshot_json->>'revision_id' IS DISTINCT FROM q.id
      OR q.snapshot_json->>'custom_order_id' IS DISTINCT FROM q.custom_order_id
      OR q.snapshot_json->>'revision_no' IS DISTINCT FROM q.revision_no::text
      OR q.snapshot_json->>'customer_acknowledged' IS DISTINCT FROM q.customer_agreed::text
      OR q.snapshot_json->>'previous_product_total_cents' IS DISTINCT FROM q.prev_product_total_cents::text
      OR q.snapshot_json->>'previous_shipping_fee_cents' IS DISTINCT FROM q.prev_shipping_fee_cents::text
      OR q.snapshot_json->>'new_product_total_cents' IS DISTINCT FROM q.new_product_total_cents::text
      OR q.snapshot_json->>'new_shipping_fee_cents' IS DISTINCT FROM q.new_shipping_fee_cents::text AS inconsistent,
    q.deleted_at IS NULL AND NOT q.customer_agreed AND q.agreed_at IS NULL
      AND q.snapshot_json->>'voided_at' IS NULL AS pending,
    q.prev_product_total_cents,q.new_product_total_cents,q.prev_shipping_fee_cents,q.new_shipping_fee_cents,
    q.snapshot_json->'new_thresholds'->'stages' AS new_stages,
    q.snapshot_json->'previous_thresholds'->'stages' AS previous_stages,
    row_number() OVER (PARTITION BY q.custom_order_id ORDER BY
      (q.deleted_at IS NULL AND q.customer_agreed IS TRUE AND q.agreed_at IS NOT NULL AND q.snapshot_json->>'voided_at' IS NULL) DESC,
      q.revision_no DESC) AS confirmed_rank
  FROM scoped b JOIN d4u_custom_quote_revision q ON q.custom_order_id=b.custom_id
),
-- A tombstone still proves there was a revision. The mutable order snapshot
-- may already contain its rejected price. Only revision 1 proves the baseline.
quotes AS (
  SELECT custom_order_id,
    coalesce(max(new_product_total_cents) FILTER (WHERE confirmed_rank=1 AND confirmed),
      max(prev_product_total_cents) FILTER (WHERE revision_no=1)) AS product,
    coalesce(max(new_shipping_fee_cents) FILTER (WHERE confirmed_rank=1 AND confirmed),
      max(prev_shipping_fee_cents) FILTER (WHERE revision_no=1)) AS shipping,
    coalesce(max(revision_no) FILTER (WHERE confirmed),0) AS confirmed_no,
    coalesce((jsonb_agg(new_stages) FILTER (WHERE confirmed_rank=1 AND confirmed))->0,
      (jsonb_agg(previous_stages) FILTER (WHERE revision_no=1))->0) AS confirmed_stages,
    greatest(max(new_product_total_cents::numeric+new_shipping_fee_cents) FILTER (WHERE confirmed_rank>1 AND confirmed),
      max(prev_product_total_cents::numeric+prev_shipping_fee_cents) FILTER (WHERE revision_no=1)) AS approved_ceiling,
    max(revision_no) FILTER (WHERE pending) AS pending_no,
    max(new_product_total_cents) FILTER (WHERE pending) AS proposed_product,
    max(new_shipping_fee_cents) FILTER (WHERE pending) AS proposed_shipping,
    count(*)<>max(revision_no) OR bool_or(deleted_at IS NOT NULL OR inconsistent)
      OR count(*) FILTER (WHERE pending)>1
      OR coalesce(max(revision_no) FILTER (WHERE pending) < max(revision_no),false) AS gap,
    max(greatest(updated_at,deleted_at)) AS updated_at
  FROM revisions GROUP BY custom_order_id
),
custom_tranches AS (
  SELECT b.id,b.currency_code AS order_currency,t.id AS allocation_id,t.custom_order_id,
    t.payment_card_id,t.currency_code,t.amount_cents,t.provider,t.provider_payment_id,t.updated_at,t.status
  FROM scoped b JOIN d4u_custom_payment_tranche t ON t.custom_order_id=b.custom_id AND t.deleted_at IS NULL
),
-- Every view, even one order by id, checks the entire captured card.
-- Include paid cards by owner as well as by tranche so a removed tranche
-- cannot make the affected order disappear from the reconciliation set.
batch_cards AS (
  SELECT c.id,c.customer_id,c.currency_code,c.provider,c.provider_payment_id,c.card_no,c.status,c.updated_at,
    c.deleted_at,c.receipt_json AS receipt,c.receipt_json->'card' AS snapshot,
    ${jsonArray('c.items_json')} AS items,
    ${jsonArray("c.receipt_json->'card'->'settled_items'")} AS settled,
    ${jsonArray("c.receipt_json->'card'->'deselected_order_ids'")} AS omitted,
    ${jsonArray("c.receipt_json->'receipts'")} AS receipts
  FROM d4u_custom_payment_card c
  WHERE c.id IN (SELECT payment_card_id FROM custom_tranches WHERE payment_card_id IS NOT NULL)
    OR (c.status='paid' AND c.customer_id IN (SELECT customer_id FROM scoped WHERE custom_id IS NOT NULL))
),
batch_members AS (
  SELECT id,coalesce(item->>'custom_order_id',item->>'shipping_fee_bill_id') AS custom_id,'offer' AS kind FROM batch_cards
    CROSS JOIN LATERAL jsonb_array_elements(items) item
  UNION ALL SELECT id,coalesce(item->>'custom_order_id',item->>'shipping_fee_bill_id'),'settled' FROM batch_cards
    CROSS JOIN LATERAL jsonb_array_elements(settled) item
  UNION ALL SELECT id,item#>>'{}','omitted' FROM batch_cards
    CROSS JOIN LATERAL jsonb_array_elements(omitted) item
  UNION ALL SELECT id,item->'order'->>'id','receipt' FROM batch_cards
    CROSS JOIN LATERAL jsonb_array_elements(receipts) item
  UNION ALL SELECT c.id,t.custom_order_id,'posted' FROM batch_cards c
    JOIN d4u_custom_payment_tranche t ON t.payment_card_id=c.id AND t.deleted_at IS NULL
  UNION ALL SELECT c.id,b.id,'posted' FROM batch_cards c
    JOIN d4u_shipping_fee_bill b ON b.paid_payment_card_id=c.id AND b.deleted_at IS NULL
),
batch_pairs AS (
  SELECT id,custom_id,count(*) FILTER (WHERE kind='offer') AS offered,
    count(*) FILTER (WHERE kind='settled') AS selected,count(*) FILTER (WHERE kind='omitted') AS omitted,
    count(*) FILTER (WHERE kind='receipt') AS receipts,count(*) FILTER (WHERE kind='posted') AS posted
  FROM batch_members GROUP BY id,custom_id
),
batch_checks AS (
  SELECT p.id,sum(coalesce(t.amount_cents,b.paid_total_cents)) AS charged,
    bool_or(p.custom_id IS NULL OR p.offered<>1 OR p.selected+p.omitted<>1 OR p.selected<>p.receipts+CASE WHEN b.id IS NULL THEN 0 ELSE 1 END
      OR p.selected<>p.posted OR (p.omitted=1 AND NOT c.omitted @> jsonb_build_array(p.custom_id))
      OR (b.id IS NOT NULL AND (
        b.status NOT IN ('paid','refunded') OR b.customer_id IS DISTINCT FROM c.customer_id
        OR b.currency_code<>c.currency_code OR b.provider_payment_id IS DISTINCT FROM c.provider_payment_id
        OR b.provider IS DISTINCT FROM c.provider
        OR NOT c.items @> jsonb_build_array(jsonb_build_object('item_type','shipping_fee_bill',
          'shipping_fee_bill_id',b.id,'bill_no',b.bill_no,'suggested_amount_cents',b.amount_cents))
        OR NOT c.settled @> jsonb_build_array(jsonb_build_object('item_type','shipping_fee_bill',
          'shipping_fee_bill_id',b.id,'bill_no',b.bill_no,'allocated_amount_cents',b.paid_total_cents))
      ))
      OR (p.posted>0 AND b.id IS NULL AND (
        t.status<>'captured' OR t.currency_code<>c.currency_code OR t.provider_payment_id IS DISTINCT FROM c.provider_payment_id
        OR t.provider IS DISTINCT FROM c.provider OR o.customer_id IS DISTINCT FROM c.customer_id
        OR o.currency_code IS DISTINCT FROM c.currency_code OR (o.medusa_order_id IS NULL AND o.promoted_at IS NULL)
        OR NOT c.items @> jsonb_build_array(jsonb_build_object('custom_order_id',o.id,'custom_order_no',o.order_no))
        OR NOT c.settled @> jsonb_build_array(jsonb_build_object('custom_order_id',o.id,
          'custom_order_no',o.order_no,'allocated_amount_cents',t.amount_cents))
        OR NOT c.receipts @> jsonb_build_array(jsonb_build_object('tranche_id',t.id,'medusa_order_id',o.medusa_order_id,
          'order',jsonb_build_object('id',o.id,'order_no',o.order_no,'currency_code',o.currency_code),
          'events',jsonb_build_array(jsonb_build_object('event_type','custom_order.payment_recorded',
            'payload',jsonb_build_object('payment_tranche_id',t.id,'batch_payment_id',c.id,'amount_cents',t.amount_cents)))))
      ))) AS invalid
  FROM batch_pairs p JOIN batch_cards c USING(id)
  LEFT JOIN d4u_custom_payment_tranche t ON t.payment_card_id=p.id AND t.custom_order_id=p.custom_id AND t.deleted_at IS NULL
  LEFT JOIN d4u_shipping_fee_bill b ON b.paid_payment_card_id=p.id AND b.id=p.custom_id AND b.deleted_at IS NULL
  LEFT JOIN d4u_custom_order o ON o.id=p.custom_id AND o.deleted_at IS NULL
  GROUP BY p.id
),
batches AS (
  SELECT c.id,c.updated_at,c.status<>'paid' OR c.deleted_at IS NOT NULL OR a.invalid OR a.charged IS NULL
    OR to_jsonb(a.charged) IS DISTINCT FROM c.receipt->'total_charged_cents'
    OR to_jsonb(a.charged) IS DISTINCT FROM c.snapshot->'settled_total_cents'
    OR c.snapshot->>'currency_code' IS DISTINCT FROM c.currency_code OR c.snapshot->>'card_no' IS DISTINCT FROM c.card_no
    OR jsonb_typeof(c.snapshot->'deselected_order_ids') IS DISTINCT FROM 'array' AS invalid
  FROM batch_cards c LEFT JOIN batch_checks a USING(id)
),
batch_conflicts AS (
  SELECT p.custom_id,max(c.updated_at) AS updated_at FROM batches c JOIN batch_pairs p USING(id)
  WHERE c.invalid GROUP BY p.custom_id
),
custom_allocations AS (
  SELECT t.id,t.allocation_id,greatest(t.updated_at,r.updated_at,card.updated_at) AS updated_at,
    CASE WHEN t.status='captured' THEN t.amount_cents ELSE 0 END AS captured,
    coalesce(r.amount,0) AS refunded,coalesce(r.reserved,0) AS reserved,coalesce(r.uncertain,false) AS uncertain,
    lower(t.currency_code)<>t.order_currency OR coalesce(r.bad_currency,false) AS bad_currency,
    t.status<>'captured' OR r.invalid OR (t.payment_card_id IS NOT NULL AND (card.invalid OR card.id IS NULL)) AS bad_payment
  FROM custom_tranches t LEFT JOIN batches card ON card.id=t.payment_card_id
  LEFT JOIN LATERAL (
    SELECT sum(f.amount_cents) FILTER (WHERE f.status='succeeded') AS amount,
      sum(f.amount_cents) FILTER (WHERE f.status='pending') AS reserved,
      bool_or(f.status='pending' AND f.failure_reason IS NOT NULL) AS uncertain,
      bool_or(lower(f.currency_code)<>t.order_currency) AS bad_currency,
      bool_or(f.custom_order_id IS DISTINCT FROM t.custom_order_id OR f.deleted_at IS NOT NULL
        OR f.status NOT IN ('succeeded','pending','failed')) AS invalid,max(f.updated_at) AS updated_at
    FROM d4u_custom_refund f WHERE f.tranche_id=t.allocation_id
  ) r ON true
),
-- Expand only arrays for orders in scope. If selection is corrupt, use
-- the server version map and the originating card, never the payer email.
pending_intents AS (
  SELECT i.custom_order_id,coalesce(c.customer_id,i.customer_id) AS customer_id,i.updated_at,
    CASE WHEN jsonb_typeof(i.order_versions_json)='object' THEN i.order_versions_json ELSE '{}'::jsonb END AS versions,
    ${jsonArray('i.selected_order_ids_json')} AS selected,${jsonArray('c.items_json')} AS items
  FROM d4u_custom_payment_intent i LEFT JOIN d4u_custom_payment_card c ON c.id=i.payment_card_id
  WHERE i.deleted_at IS NULL ${exceptIntent ? 'AND i.id<>$14' : ''} AND i.status IN ('pending_gateway','captured_pending_allocation','unallocated_needs_refund')
    AND (i.custom_order_id IN (SELECT custom_id FROM scoped WHERE custom_id IS NOT NULL)
      OR coalesce(c.customer_id,i.customer_id) IN (SELECT customer_id FROM scoped WHERE custom_id IS NOT NULL))
),
card_targets AS (
  SELECT i.customer_id,v#>>'{}' AS id,i.updated_at FROM pending_intents i
    CROSS JOIN LATERAL jsonb_array_elements(i.selected) v WHERE i.custom_order_id IS NULL AND jsonb_typeof(v)='string'
  UNION ALL SELECT i.customer_id,k,i.updated_at FROM pending_intents i
    CROSS JOIN LATERAL jsonb_object_keys(i.versions) k WHERE i.custom_order_id IS NULL
  UNION ALL SELECT i.customer_id,b.custom_id,i.updated_at FROM pending_intents i
    JOIN scoped b ON b.customer_id=i.customer_id AND b.custom_id IS NOT NULL
    WHERE i.custom_order_id IS NULL AND i.versions='{}'
      AND (i.selected='[]' OR EXISTS (SELECT 1 FROM jsonb_array_elements(i.selected) v
        WHERE jsonb_typeof(v)<>'string' OR v#>>'{}'=''))
      AND (i.items='[]' OR i.items @> jsonb_build_array(jsonb_build_object('custom_order_id',b.custom_id)))
),
unresolved_intents AS (
  SELECT id,max(updated_at) AS updated_at FROM (
    SELECT custom_order_id AS id,updated_at FROM pending_intents WHERE custom_order_id IS NOT NULL
    UNION ALL SELECT t.id,t.updated_at FROM card_targets t
      JOIN scoped b ON b.custom_id=t.id AND b.customer_id=t.customer_id
  ) targets GROUP BY id
)`

export const allocations = `
allocations AS (
  SELECT id,allocation_id,updated_at,captured,refunded,reserved,uncertain,bad_currency,bad_payment FROM custom_allocations
  UNION ALL
  SELECT a.id,a.allocation_id,a.changed_at,a.captured,a.refunded,a.reserved,a.uncertain,a.bad_currency OR a.guard_currency,a.bad_payment
  FROM native_allocations a JOIN scoped b ON b.id=a.id AND b.order_kind<>'custom'
),
cash AS (
  SELECT id,sum(captured) AS captured,sum(refunded) AS refunded,sum(reserved) AS reserved,max(updated_at) AS updated_at,
    bool_or(uncertain) AS uncertain,bool_or(bad_currency) AS bad_currency,
    bool_or(bad_payment OR refunded+reserved>captured) AS bad_payment
  FROM allocations GROUP BY id
)`

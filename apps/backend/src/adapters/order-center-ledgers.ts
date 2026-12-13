// Read-only projections over Medusa links. The report and order center bind
// business_env as $1 per request and supply the same scoped order keys.
export const nativeLedger = `
collections AS (
  SELECT b.id,b.currency_code,b.scale,pc.id AS collection_id,pc.amount,
    pc.updated_at,coalesce(pc.captured_amount,0)*b.scale AS captured,
    coalesce(pc.refunded_amount,0)*b.scale AS refunded,
    lower(pc.currency_code) IS DISTINCT FROM b.currency_code AS bad_currency,
    pc.status IS NULL OR EXISTS (
      SELECT 1 FROM order_payment_collection other WHERE other.payment_collection_id=l.payment_collection_id
        AND other.order_id<>b.id AND other.deleted_at IS NULL
    ) AS bad_link
  FROM scoped b
  JOIN order_payment_collection l ON l.order_id=b.id AND l.deleted_at IS NULL
  LEFT JOIN payment_collection pc ON pc.id=l.payment_collection_id AND pc.deleted_at IS NULL
),
native_payments AS (
  SELECT c.id,c.collection_id,c.scale,c.currency_code,p.id AS allocation_id,p.payment_session_id,
    p.updated_at,p.captured_at,p.data->>'capture_id' AS paypal_id,
    coalesce(p.data->>'ocean_payment_id',r.payload->>'payment_id') AS ocean_id,
    lower(p.currency_code) IS DISTINCT FROM c.currency_code AS bad_currency
  FROM collections c JOIN payment p ON p.payment_collection_id=c.collection_id AND p.deleted_at IS NULL
  LEFT JOIN d4u_content_record r ON r.key='ocean-receipt:'||p.payment_session_id AND r.deleted_at IS NULL
),
native_captures AS (
  SELECT p.id,p.allocation_id,sum(a.amount*p.scale) AS amount,max(a.updated_at) AS updated_at,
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
  SELECT p.*,greatest(p.updated_at,cap.updated_at,r.updated_at,g.updated_at) AS changed_at,
    coalesce(cap.amount,0) AS captured,coalesce(r.amount,0) AS refunded,
    coalesce(r.reserved,0)+coalesce(g.reserved,0) AS reserved,
    coalesce(g.uncertain,false) OR coalesce(r.uncertain,false) AS uncertain,
    coalesce(g.bad_currency,false) AS guard_currency,
    coalesce(cap.invalid,false) OR coalesce(r.invalid,false) OR coalesce(g.invalid,false)
      OR (p.captured_at IS NOT NULL AND cap.amount IS NULL) AS bad_payment
  FROM native_payments p
  LEFT JOIN native_captures cap USING (id,allocation_id)
  LEFT JOIN refund_totals r USING (id,allocation_id)
  LEFT JOIN guard_totals g USING (id,allocation_id)
),
-- Medusa inserts capture before provider confirmation. Only the collection
-- updated after confirmation proves its amount. Check each link separately,
-- including partial captures where payment.captured_at is still null.
collection_checks AS (
  SELECT id,collection_id,sum(captured) AS captured,sum(refunded) AS refunded,max(captured_at) AS paid_at,
    bool_or(bad_currency OR guard_currency OR bad_payment OR refunded+reserved>captured) AS invalid,
    bool_or(uncertain OR reserved>0) AS refund_review
  FROM native_allocations GROUP BY id,collection_id
),
collection_totals AS (
  SELECT c.id,max(c.updated_at) AS updated_at,sum(c.captured) AS captured,sum(c.refunded) AS refunded,
    bool_or(c.bad_currency) AS bad_currency,max(a.paid_at) AS paid_at,sum(c.amount) AS amount,
    CASE WHEN count(*)=1 THEN max(c.collection_id) END AS single_collection,
    bool_or(c.bad_link) OR count(*)<>count(DISTINCT c.collection_id) AS bad_link,
    bool_or(c.captured IS DISTINCT FROM coalesce(a.captured,0)
      OR c.refunded IS DISTINCT FROM coalesce(a.refunded,0)) AS drift,
    bool_or(a.invalid) AS invalid,bool_or(a.refund_review) AS refund_review
  FROM collections c LEFT JOIN collection_checks a USING(id,collection_id) GROUP BY c.id
),
evidence_targets AS (
  SELECT id,'invoice' AS target_type,id AS target_ref FROM scoped WHERE order_kind='invoice'
  UNION SELECT b.id,'storefront_checkout',c.collection_id FROM scoped b JOIN collections c USING(id)
    WHERE b.order_kind='standard'
  UNION SELECT b.id,'storefront_checkout',oc.cart_id FROM scoped b
    JOIN order_cart oc ON oc.order_id=b.id AND oc.deleted_at IS NULL WHERE b.order_kind='standard'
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
    JOIN live_evidence e ON e.session_id=p.payment_session_id AND e.target_type<>'custom_order'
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

export const customLedger = `
revisions AS (
  SELECT q.custom_order_id,q.revision_no,q.deleted_at,q.updated_at,
    (q.deleted_at IS NULL AND q.customer_agreed IS TRUE AND q.agreed_at IS NOT NULL) AS confirmed,
    q.prev_product_total_cents,q.new_product_total_cents,q.prev_shipping_fee_cents,q.new_shipping_fee_cents,
    q.snapshot_json->'new_thresholds'->'stages' AS new_stages,
    q.snapshot_json->'previous_thresholds'->'stages' AS previous_stages,
    row_number() OVER (PARTITION BY q.custom_order_id ORDER BY
      (q.deleted_at IS NULL AND q.customer_agreed IS TRUE AND q.agreed_at IS NOT NULL) DESC,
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
    max(new_product_total_cents::numeric+new_shipping_fee_cents) FILTER (WHERE confirmed_rank=1 AND confirmed) <
      coalesce(max(new_product_total_cents::numeric+new_shipping_fee_cents) FILTER (WHERE confirmed_rank=2 AND confirmed),
        max(prev_product_total_cents::numeric+prev_shipping_fee_cents) FILTER (WHERE revision_no=1)) AS reduced,
    max(revision_no) AS latest_no,count(*)<>max(revision_no) OR bool_or(deleted_at IS NOT NULL) AS gap,
    max(greatest(updated_at,deleted_at)) AS updated_at
  FROM revisions GROUP BY custom_order_id
),
custom_tranches AS (
  SELECT b.id,b.currency_code AS order_currency,t.id AS allocation_id,t.custom_order_id,
    t.payment_card_id,t.currency_code,t.amount_cents,t.provider,t.provider_payment_id,t.updated_at,t.status
  FROM scoped b JOIN d4u_custom_payment_tranche t ON t.custom_order_id=b.custom_id AND t.deleted_at IS NULL
),
batches AS (
  SELECT card.id,card.updated_at,
    card.status<>'paid' OR sum(t.amount_cents)::text IS DISTINCT FROM card.receipt_json->>'total_charged_cents'
    OR count(*)<>count(DISTINCT t.custom_order_id) OR bool_or(t.currency_code<>card.currency_code
      OR t.provider_payment_id IS DISTINCT FROM card.provider_payment_id OR t.provider<>card.provider
      OR owner.customer_id IS DISTINCT FROM card.customer_id) AS invalid
  FROM (SELECT DISTINCT payment_card_id FROM custom_tranches WHERE payment_card_id IS NOT NULL) selected
  JOIN d4u_custom_payment_card card ON card.id=selected.payment_card_id AND card.deleted_at IS NULL
  JOIN d4u_custom_payment_tranche t ON t.payment_card_id=card.id AND t.deleted_at IS NULL AND t.status='captured'
  LEFT JOIN d4u_custom_order owner ON owner.id=t.custom_order_id AND owner.deleted_at IS NULL
  GROUP BY card.id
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
unresolved_intents AS (
  SELECT target.id,max(i.updated_at) AS updated_at
  FROM d4u_custom_payment_intent i
  CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN i.custom_order_id IS NOT NULL
    THEN jsonb_build_array(i.custom_order_id) ELSE i.selected_order_ids_json END) target(id)
  WHERE i.deleted_at IS NULL AND i.status IN ('pending_gateway','captured_pending_allocation','unallocated_needs_refund')
  GROUP BY target.id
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

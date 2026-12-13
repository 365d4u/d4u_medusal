// Read-only projections over the Medusa links and the customization module.
// Aggregate each child relation before joining. A payment can have many captures,
// many refunds and several guard attempts. Joining their raw rows multiplies cash.
export const nativeLedger = `
collections AS (
  SELECT b.id, b.currency_code, b.scale, pc.id AS collection_id,
    pc.updated_at, coalesce(pc.captured_amount,0) * b.scale AS captured,
    coalesce(pc.refunded_amount,0) * b.scale AS refunded,
    lower(pc.currency_code) IS DISTINCT FROM b.currency_code AS bad_currency,
    pc.status IS NULL OR EXISTS (
      SELECT 1 FROM order_payment_collection other WHERE other.payment_collection_id=l.payment_collection_id
        AND other.order_id<>b.id AND other.deleted_at IS NULL
    ) AS bad_link
  FROM scoped b
  JOIN order_payment_collection l ON l.order_id=b.id AND l.deleted_at IS NULL
  LEFT JOIN payment_collection pc ON pc.id=l.payment_collection_id AND pc.deleted_at IS NULL
),
collection_totals AS (
  SELECT id, max(updated_at) AS updated_at, sum(captured) AS captured, sum(refunded) AS refunded,
    bool_or(bad_currency) AS bad_currency,
    bool_or(bad_link) OR count(*)<>count(DISTINCT collection_id) AS bad_link
  FROM collections GROUP BY id
),
native_allocations AS (
  SELECT c.id,p.id AS allocation_id, p.payment_session_id,
    greatest(p.updated_at,cap.updated_at,r.updated_at,g.updated_at) AS updated_at,
    coalesce(cap.amount,0) AS captured, coalesce(r.amount,0) AS refunded,
    coalesce(r.reserved,0)+coalesce(g.reserved,0) AS reserved,
    coalesce(g.uncertain,false) OR coalesce(r.uncertain,false) AS uncertain,
    lower(p.currency_code) IS DISTINCT FROM c.currency_code OR coalesce(g.bad_currency,false) AS bad_currency,
    cap.invalid OR r.invalid OR coalesce(g.succeeded,0)>coalesce(r.amount,0)
      OR (p.captured_at IS NOT NULL AND cap.amount IS NULL) AS bad_payment
  FROM collections c JOIN payment p ON p.payment_collection_id=c.collection_id AND p.deleted_at IS NULL
  LEFT JOIN LATERAL (
    SELECT sum(a.amount*c.scale) AS amount, max(a.updated_at) AS updated_at,
      bool_or(a.amount<=0 OR a.amount*c.scale<>trunc(a.amount*c.scale)) AS invalid
    FROM capture a WHERE a.payment_id=p.id AND a.deleted_at IS NULL
  ) cap ON true
  LEFT JOIN LATERAL (
    SELECT sum(f.amount*c.scale) FILTER (WHERE f.status='succeeded') AS amount,
      sum(f.amount*c.scale) FILTER (WHERE f.status='pending') AS reserved,
      bool_or(f.status IS NULL OR f.status NOT IN ('pending','succeeded','failed')) AS uncertain,
      bool_or(f.amount<=0 OR f.amount*c.scale<>trunc(f.amount*c.scale)) AS invalid,
      max(f.updated_at) AS updated_at
    FROM refund f WHERE f.payment_id=p.id AND f.deleted_at IS NULL
  ) r ON true
  LEFT JOIN LATERAL (
    -- Provider timeout may leave a guard even when the native refund failed.
    -- Medusa passes the refund's idempotency key (or its id) to the provider.
    SELECT sum(h.amount_minor) FILTER (WHERE h.status IN ('in_progress','pending_reconciliation')
      AND NOT EXISTS (SELECT 1 FROM refund f WHERE f.payment_id=p.id AND f.status='pending'
        AND f.deleted_at IS NULL AND encode(sha256(convert_to(coalesce(f.idempotency_key,f.id),'UTF8')),'hex')=h.request_key)
    ) AS reserved,
    sum(h.amount_minor) FILTER (WHERE h.status='succeeded') AS succeeded,
    bool_or(h.status='pending_reconciliation' OR h.capture_id IS DISTINCT FROM p.data->>'capture_id') AS uncertain,
    bool_or(lower(h.currency_code)<>c.currency_code) AS bad_currency,max(h.updated_at) AS updated_at
    FROM d4u_payment_refund_guard h
    WHERE h.business_env=$1 AND h.session_id=p.payment_session_id
  ) g ON true
),
native_evidence AS (
  SELECT c.id,max(e.updated_at) AS updated_at,
    bool_or(e.allocation_status<>'allocated' OR a.allocation_id IS NULL OR e.amount_minor<>a.captured
      OR lower(e.currency_code)<>c.currency_code) AS unresolved
  FROM collections c
  JOIN payment_session ps ON ps.payment_collection_id=c.collection_id
  JOIN d4u_payment_gateway_evidence e ON e.session_id=ps.id AND e.business_env=$1 AND e.allocation_status<>'resolved'
  LEFT JOIN native_allocations a ON a.id=c.id AND a.payment_session_id=ps.id
  GROUP BY c.id
)`

export const customLedger = `
revisions AS (
  SELECT q.custom_order_id,q.revision_no,q.customer_agreed,q.agreed_at,q.updated_at,
    q.prev_product_total_cents,q.new_product_total_cents,q.prev_shipping_fee_cents,q.new_shipping_fee_cents,
    q.snapshot_json->'new_thresholds'->'stages' AS new_stages,
    q.snapshot_json->'previous_thresholds'->'stages' AS previous_stages,
    row_number() OVER (PARTITION BY q.custom_order_id ORDER BY q.revision_no) AS first_no,
    row_number() OVER (PARTITION BY q.custom_order_id ORDER BY (q.customer_agreed AND q.agreed_at IS NOT NULL) DESC,
      q.revision_no DESC) AS confirmed_rank
  FROM scoped b JOIN d4u_custom_quote_revision q ON q.custom_order_id=b.custom_id AND q.deleted_at IS NULL
),
quotes AS (
  SELECT custom_order_id,
    coalesce(max(new_product_total_cents) FILTER (WHERE confirmed_rank=1 AND customer_agreed AND agreed_at IS NOT NULL),
      max(prev_product_total_cents) FILTER (WHERE first_no=1)) AS product,
    coalesce(max(new_shipping_fee_cents) FILTER (WHERE confirmed_rank=1 AND customer_agreed AND agreed_at IS NOT NULL),
      max(prev_shipping_fee_cents) FILTER (WHERE first_no=1)) AS shipping,
    coalesce(max(revision_no) FILTER (WHERE customer_agreed AND agreed_at IS NOT NULL),0) AS confirmed_no,
    coalesce((jsonb_agg(new_stages) FILTER (WHERE confirmed_rank=1 AND customer_agreed AND agreed_at IS NOT NULL))->0,
      (jsonb_agg(previous_stages) FILTER (WHERE first_no=1))->0) AS confirmed_stages,
    max(revision_no) AS latest_no, count(*)<>max(revision_no) AS gap, max(updated_at) AS updated_at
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
  SELECT a.id,a.allocation_id,a.updated_at,a.captured,a.refunded,a.reserved,a.uncertain,a.bad_currency,a.bad_payment
  FROM native_allocations a JOIN scoped b ON b.id=a.id AND b.order_kind<>'custom'
),
cash AS (
  SELECT id,sum(captured) AS captured,sum(refunded) AS refunded,sum(reserved) AS reserved,max(updated_at) AS updated_at,
    bool_or(uncertain) AS uncertain,bool_or(bad_currency) AS bad_currency,
    bool_or(bad_payment OR refunded+reserved>captured) AS bad_payment
  FROM allocations GROUP BY id
)`

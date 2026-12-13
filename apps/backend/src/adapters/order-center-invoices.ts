// Decimal JSON is accepted only when PostgreSQL can represent the entire value.
// Never substitute a collection's authorization, a draft quote or zero for a missing price.
export function decimal(field: string) {
  return `CASE WHEN (${field}) ~ '^[0-9]{1,16}([.][0-9]{1,32})?$' THEN (${field})::numeric END`
}

// Both read surfaces use one effective summary per order. The Invoice
// record keeps its original issue price and the collection it authorized.
export const invoiceFields = `
    i.payload->>'order_id' IS DISTINCT FROM o.id OR lower(i.payload->>'currency_code') IS DISTINCT FROM lower(o.currency_code)
      OR i.payload->>'display_id' IS DISTINCT FROM o.display_id::text AS bad_invoice,
    ${decimal("i.payload->>'amount'")} AS invoice_total,
    i.payload->>'payment_collection_id' AS invoice_collection,
    s.native_total,s.original_total,s.credit_total,s.summary_refunded`

export const summaryJoin = `
  LEFT JOIN LATERAL (
    SELECT CASE WHEN count(*)=1 THEN max(${decimal("s.totals->>'current_order_total'")}) END AS native_total,
      max(${decimal("s.totals->>'original_order_total'")}) AS original_total,
      max(${decimal("s.totals->>'credit_line_total'")}) AS credit_total,
      max(${decimal("s.totals->>'refunded_total'")}) AS summary_refunded
    FROM order_summary s WHERE s.order_id=o.id AND s.version=o.version AND s.deleted_at IS NULL
  ) s ON true`

export const invoiceLedger = `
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
    -- Native refunds with a reason use its label/code instead of the
    -- collection reference. Accept only a matching posted refund on this bill.
    bool_or(l.amount<=0 OR ((l.reference IS DISTINCT FROM 'payment_collection'
      OR l.reference_id IS DISTINCT FROM b.invoice_collection) AND NOT EXISTS (
        SELECT 1 FROM payment p JOIN refund r ON r.payment_id=p.id AND r.status='succeeded' AND r.deleted_at IS NULL
        JOIN refund_reason reason ON reason.id=r.refund_reason_id
        JOIN order_transaction t ON t.order_id=b.id AND t.reference='refund' AND t.reference_id=r.id
          AND t.deleted_at IS NULL AND t.amount=-r.amount AND t.version<=l.version
        WHERE p.payment_collection_id=b.invoice_collection AND p.deleted_at IS NULL AND r.amount=l.amount
          AND reason.label=l.reference AND reason.code=l.reference_id
      ))) AS invalid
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
invoice_checks AS (
  SELECT b.id,credit.updated_at,
    b.native_total IS NULL OR b.bad_invoice OR b.invoice_total IS NULL OR b.invoice_collection IS NULL
        OR b.invoice_collection IS DISTINCT FROM pc.single_collection OR b.invoice_total IS DISTINCT FROM pc.amount
        OR b.invoice_total IS DISTINCT FROM history.first_total
        OR (b.native_version>1 AND b.original_total IS DISTINCT FROM history.previous_total)
        OR b.native_total IS DISTINCT FROM b.original_total-b.credit_total
        OR b.native_total IS DISTINCT FROM b.invoice_total-coalesce(credit.amount,0) OR credit.invalid OR tx.invalid
        OR b.summary_refunded IS DISTINCT FROM coalesce(tx.amount,0) OR credit.amount>b.summary_refunded
        OR b.summary_refunded*b.scale IS DISTINCT FROM coalesce(pc.refunded,0) AS invalid
  FROM scoped b LEFT JOIN collection_totals pc ON pc.id=b.id
  LEFT JOIN invoice_credits credit ON credit.id=b.id LEFT JOIN invoice_refunds tx ON tx.id=b.id
  LEFT JOIN invoice_history history ON history.id=b.id
  WHERE b.order_kind='invoice'
)`

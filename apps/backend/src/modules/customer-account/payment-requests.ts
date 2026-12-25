import { protectedCardSQL } from '../payment-shared/custom-protection'
import type { Connection } from '../customization/store'
import { cardSharePath } from '../customization/payment-urls'

// Only staff-issued requests owned by this signed-in customer. Checkout deposits
// already have a home under Custom Orders. Never look up a payer by email.
export async function paymentRequests(db: Connection, customerId: string, limit = 20, offset = 0) {
  const {sql,params}=await protectedCardSQL(db,4,false)
  const { rows } = await db.query(`WITH owned AS (
    SELECT id, created_at FROM d4u_custom_payment_card
    WHERE customer_id=$1 AND deleted_at IS NULL AND source IN ('admin_workbench','crm_inbox')
  ), page AS (SELECT id FROM owned ORDER BY created_at DESC,id LIMIT $2 OFFSET $3)
  SELECT (SELECT count(*) FROM owned) AS count, c.card_no,c.currency_code,c.created_at,c.expires_at,c.status,c.status<>'paid' AND ${sql} AS held,
    CASE WHEN c.status='open' AND (c.expires_at IS NULL OR c.expires_at>now()) THEN c.access_token END AS token,
    CASE WHEN c.status='paid' THEN COALESCE(c.receipt_json->'card'->>'settled_total_cents',
      c.receipt_json->>'total_charged_cents') ELSE c.total_amount_cents::text END AS amount,
    ARRAY(SELECT coalesce(item->>'custom_order_no',item->>'bill_no')
      FROM jsonb_array_elements((CASE WHEN c.status='paid' THEN c.receipt_json->'card'->'settled_items'
        ELSE c.items_json END)::jsonb) item) AS refs
  FROM (SELECT 1) seed LEFT JOIN page p ON true LEFT JOIN d4u_custom_payment_card c ON c.id=p.id
  ORDER BY c.created_at DESC,c.id`, [customerId,limit,offset,...params])

  const requests = rows.filter(r => r.card_no).map(r => {
    const expired = r.expires_at != null && new Date(r.expires_at).getTime() <= Date.now()
    const status = r.held ? 'processing' : expired && ['open','processing'].includes(r.status) ? 'expired' : r.status
    const amount = Number(r.amount)
    return {
      card_no: r.card_no, status, currency_code: r.currency_code, created_at: new Date(r.created_at).toISOString(),
      amount_cents: Number.isSafeInteger(amount) && amount > 0 ? amount : null,
      references: r.refs.filter(Boolean),
      ...(status === 'open' && r.token && { payment_path: cardSharePath(r.token) }),
    }
  })
  return { requests, count: Number(rows[0].count), limit, offset }
}

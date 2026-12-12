import { legacyNativeOrderSql } from '../../lib/custom-native-order'
import type { AccountCustomerProfile, AccountStandardOrderSummary } from '../../shared/contracts'
import type { medusaAccount } from '../../adapters/medusa-account'
import type { Connection } from '../customization/store'

export const liveSession = 'deleted_at IS NULL AND revoked_at IS NULL AND rotated_at IS NULL AND expires_at>clock_timestamp()'
export async function profile(db: Connection, native: ReturnType<typeof medusaAccount>, id: string): Promise<AccountCustomerProfile> {
  const { email,first_name,last_name,phone } = await native.get(id)
  const { rows: [summary] } = await db.query(`WITH owned AS (
    SELECT id,status,upper(currency_code) AS currency_code,product_total_cents::bigint+shipping_fee_cents-paid_total_cents+refunded_total_cents AS balance
    FROM d4u_custom_order WHERE customer_id=$1 AND deleted_at IS NULL AND status IN ('draft','active','shipped')), balances AS (
    SELECT currency_code,sum(balance) AS amount_cents FROM owned WHERE balance>0 GROUP BY currency_code)
    SELECT count(*) FILTER (WHERE status='active') AS active_count,(SELECT coalesce(json_agg(b ORDER BY currency_code),'[]') FROM balances b) AS balances,
    (SELECT count(*) FROM d4u_custom_artifact a JOIN owned o ON o.id=a.custom_order_id
      WHERE a.review_status='pending_review' AND a.deleted_at IS NULL) AS pending_review_count,
    (SELECT count(*) FROM d4u_customer_refresh_session WHERE customer_id=$1 AND ${liveSession}) AS sessions,
    ARRAY(SELECT DISTINCT provider FROM d4u_customer_auth_identity WHERE customer_id=$1 AND deleted_at IS NULL ORDER BY provider) AS providers
    FROM owned`, [id])
  return { id,email,first_name: first_name ?? null,last_name: last_name ?? null,phone: phone ?? null,
    has_password: await native.hasPassword(id,email), linked_providers: summary.providers,active_session_count: Number(summary.sessions),
    custom_orders_summary: { active_count: Number(summary.active_count),pending_review_count: Number(summary.pending_review_count),
      unpaid_balances_by_currency: summary.balances,
      ...(summary.balances.length <= 1 && { unpaid_balance_cents: summary.balances[0]?.amount_cents ?? 0 }) } }
}

export async function standardOrders(db: Connection, customerId: string, limit = 20, offset = 0) {
  const from = `FROM "order" o WHERE o.customer_id=$1 AND o.deleted_at IS NULL AND NOT o.is_draft_order AND ${legacyNativeOrderSql}`
  // A single statement keeps the total and page consistent even for empty pages.
  const { rows } = await db.query(`WITH owned AS (
    SELECT o.id,o.display_id::text,o.status::text,o.currency_code,o.created_at,o.version ${from}
  ), page AS (SELECT * FROM owned ORDER BY created_at DESC,id LIMIT $2 OFFSET $3)
  SELECT (SELECT count(*) FROM owned) AS count,p.id,p.display_id,p.status,p.currency_code,p.created_at,
    s.totals->>'current_order_total' AS total FROM (SELECT 1) seed LEFT JOIN page p ON true
    LEFT JOIN order_summary s ON s.order_id=p.id AND s.version=p.version AND s.deleted_at IS NULL
    ORDER BY p.created_at DESC,p.id`, [customerId,limit,offset])
  const orders: AccountStandardOrderSummary[] = rows.filter(r => r.id).map(r => ({
    id: r.id, display_id: r.display_id, status: r.status, currency_code: r.currency_code, total: r.total,
    created_at: new Date(r.created_at).toISOString(),
  }))
  return { orders, count: Number(rows[0].count), limit, offset }
}

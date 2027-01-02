import { isCustomerLiveChatEligible } from './live-chat-eligibility'
import { optionalCustomerNo, resolveRootCustomer } from './customer-root'
import { ordinaryOrderSql } from '../../lib/custom-native-order'
import { accountOrderQuery } from '../../adapters/order-center-query'
import type { AccountCustomerProfile, AccountStandardOrderSummary } from '../../shared/contracts'
import type { medusaAccount } from '../../adapters/medusa-account'
import type { Connection } from '../customization/store'

export const liveSession = 'deleted_at IS NULL AND revoked_at IS NULL AND rotated_at IS NULL AND expires_at>clock_timestamp()'
export async function profile(db: Connection, native: ReturnType<typeof medusaAccount>, id: string,
  options:{customerNo?:string|null,transaction?:boolean}={}): Promise<AccountCustomerProfile> {
  const { email,first_name,last_name,phone } = await native.get(id)
  const { rows: [summary] } = await db.query(`SELECT
    EXISTS (SELECT 1 FROM d4u_custom_order co WHERE co.customer_id=$1 AND co.deleted_at IS NULL
      AND co.status='active' AND (nullif(to_jsonb(co)->>'promoted_at','') IS NOT NULL OR co.medusa_order_id IS NOT NULL)) AS has_orders,
    (SELECT count(*) FROM d4u_customer_refresh_session WHERE customer_id=$1 AND ${liveSession}) AS sessions,
    ARRAY(SELECT DISTINCT provider FROM d4u_customer_auth_identity WHERE customer_id=$1 AND deleted_at IS NULL ORDER BY provider) AS providers`, [id])
  const { sql, params } = accountOrderQuery(id)
  const groups = summary.has_orders ? (await db.query(sql,params)).rows : []
  const balances = groups.filter(row => Number(row.amount_cents)>0).map(row => ({
    currency_code: row.currency_code, amount_cents: Number(row.amount_cents),
  }))
  const customer_no = options.customerNo !== undefined ? options.customerNo : await optionalCustomerNo(db,async()=>
    email ? (await resolveRootCustomer(db,{email,medusa_customer_id:id}))?.root_customer_no ?? null : null,
    !!options.transaction)
  return { id,email,customer_no,first_name: first_name ?? null,last_name: last_name ?? null,phone: phone ?? null,
    live_chat_eligible: await isCustomerLiveChatEligible(db,id,email),
    has_password: await native.hasPassword(id,email), linked_providers: summary.providers,active_session_count: Number(summary.sessions),
    custom_orders_summary: { active_count: groups.reduce((n,row)=>n+Number(row.active_count),0),
      pending_review_count: groups.reduce((n,row)=>n+Number(row.pending),0),
      unpaid_balances_by_currency: balances,
      ...(balances.length <= 1 && { unpaid_balance_cents: balances[0]?.amount_cents ?? 0 }) } }
}

export async function standardOrders(db: Connection, customerId: string, limit = 20, offset = 0) {
  const from = `FROM "order" o WHERE o.customer_id=$1 AND o.deleted_at IS NULL AND NOT o.is_draft_order AND ${ordinaryOrderSql}`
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

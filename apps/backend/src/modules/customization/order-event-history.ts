import { decimal } from '../../adapters/order-center-invoices'
import { eventRouting } from './crm'
import { orderAmounts, type OrderAmounts } from '../../shared/contracts'
import type { Connection, Row } from './store'

type Fact = Row & {id:string; kind:'capture'|'refund'|'price'; amount:number|string; at:Date|null}

async function customHistory(db:Connection,row:Row) {
  const {rows:[order]}=await db.query(`SELECT o.crm_contact_id,o.crm_channel,o.crm_conversation_id,o.crm_agent_id,
      o.cancelled_at,o.crm_contact_id IS NOT NULL AND l.customer_id IS DISTINCT FROM o.customer_id AS untrusted
    FROM d4u_custom_order o LEFT JOIN d4u_crm_contact_link l ON l.crm_contact_id=o.crm_contact_id AND l.deleted_at IS NULL
    WHERE o.id=$1 AND o.customer_id=$2`,[row.custom_id,row.customer_id])
  // A manual entry can be backdated. Its posting order determines the
  // applicable quote, while paid_at remains the occurrence on the wire.
  const {rows}=await db.query<Fact>(`WITH funds AS (
      SELECT t.id,t.paid_at AS at,t.amount_cents AS amount,'capture' AS kind,t.payment_card_id,t.created_at AS posted
      FROM d4u_custom_payment_tranche t WHERE t.custom_order_id=$1 AND t.status='captured' AND t.deleted_at IS NULL
      UNION ALL
      SELECT r.id,r.completed_at,r.amount_cents,'refund',t.payment_card_id,r.completed_at FROM d4u_custom_refund r
      JOIN d4u_custom_payment_tranche t ON t.id=r.tranche_id AND t.custom_order_id=r.custom_order_id
        AND t.status='captured' AND t.deleted_at IS NULL
      WHERE r.custom_order_id=$1 AND r.status='succeeded' AND r.deleted_at IS NULL
    )
    SELECT f.*,c.crm_contact_id,c.crm_channel,c.crm_conversation_id,c.crm_agent_id,
      f.payment_card_id IS NOT NULL AND (c.id IS NULL OR c.crm_contact_id IS NOT NULL AND
        l.customer_id IS DISTINCT FROM c.customer_id) AS untrusted,NULL::int AS previous,NULL::int AS version
    FROM funds f LEFT JOIN d4u_custom_payment_card c ON c.id=f.payment_card_id
      AND c.customer_id=$2 AND c.status='paid' AND c.deleted_at IS NULL
    LEFT JOIN d4u_crm_contact_link l ON l.crm_contact_id=c.crm_contact_id AND l.deleted_at IS NULL
    UNION ALL
    SELECT id,agreed_at,new_product_total_cents::numeric+new_shipping_fee_cents,'price',NULL,agreed_at,NULL,NULL,NULL,NULL,
      false,prev_product_total_cents::numeric+prev_shipping_fee_cents,revision_no
    FROM d4u_custom_quote_revision WHERE custom_order_id=$1 AND customer_agreed AND agreed_at IS NOT NULL
      AND deleted_at IS NULL AND snapshot_json->>'voided_at' IS NULL
    ORDER BY posted,version NULLS LAST,kind,id`,[row.custom_id,row.customer_id])
  const first=rows.find(f=>f.kind==='price')
  return {rows,crm:eventRouting(order),cancelledAt:order.cancelled_at,
    initial:Number(first?.previous??(Number(row.product_total_cents)+Number(row.shipping_fee_cents)))}
}

async function nativeHistory(db:Connection,row:Row) {
  // Only a unique contact belonging to the order owner can supply routing.
  const {rows:links}=await db.query(`SELECT o.canceled_at,l.crm_contact_id,l.crm_channel,
      CASE WHEN o.metadata->>'crm_contact_id'=l.crm_contact_id THEN o.metadata->>'crm_conversation_id' END AS crm_conversation_id,
      CASE WHEN o.metadata->>'crm_contact_id'=l.crm_contact_id THEN o.metadata->>'crm_agent_id' END AS crm_agent_id
    FROM "order" o LEFT JOIN d4u_crm_contact_link l ON o.customer_id=l.customer_id AND l.deleted_at IS NULL
      AND (o.metadata->>'crm_contact_id' IS NULL OR l.crm_contact_id=o.metadata->>'crm_contact_id')
    WHERE o.id=$1 LIMIT 2`,[row.id])
  // These are durable Medusa facts. Transaction.version orders a payment even
  // when timestamps tie. Direct module captures can lack a transaction, so
  // locate those against confirmed changes only. Never use a draft summary.
  const {rows}=await db.query<Fact>(`WITH prices AS (
    SELECT s.version,c.confirmed_at AS at,c.change_type='credit_line' AS credit,
      ${decimal("s.totals->>'current_order_total'")}*$2::numeric AS amount
    FROM order_summary s LEFT JOIN order_change c ON c.order_id=s.order_id AND c.version=s.version
      AND c.status='confirmed' AND c.deleted_at IS NULL
    WHERE s.order_id=$1 AND s.deleted_at IS NULL AND s.version BETWEEN 1 AND $3
  ), funds AS (
    SELECT x.*,t.version FROM order_payment_collection l
    JOIN payment p ON p.payment_collection_id=l.payment_collection_id AND p.deleted_at IS NULL
    CROSS JOIN LATERAL (
      SELECT id,created_at AS at,amount,'capture' AS kind FROM capture WHERE payment_id=p.id AND deleted_at IS NULL
      UNION ALL SELECT id,updated_at,amount,'refund' FROM refund
        WHERE payment_id=p.id AND status='succeeded' AND deleted_at IS NULL
    ) x LEFT JOIN order_transaction t ON t.order_id=l.order_id AND t.reference=x.kind
      AND t.reference_id=x.id AND t.deleted_at IS NULL
    WHERE l.order_id=$1 AND l.deleted_at IS NULL
  ), chronology AS (
    SELECT version,0 AS position,version::text AS id,'price' AS kind,at,amount,credit FROM prices
    UNION ALL
    SELECT coalesce(f.version,(SELECT max(version) FROM prices WHERE at<=f.at),1),
      1,f.id,f.kind,f.at,f.amount*$2::numeric,false FROM funds f
  ) SELECT * FROM chronology ORDER BY version,position,at,kind,id`,[row.id,row.scale,row.native_version])
  return {rows,crm:links.length===1?eventRouting(links[0]):null,cancelledAt:links[0]?.canceled_at,
    initial:Number(rows[0]?.amount)}
}

type Point = {fact:Fact; amounts:OrderAmounts; at:Date|null}
export async function eventHistory(db:Connection,row:Row,current:OrderAmounts) {
  const custom=row.order_kind==='custom'
  const {rows,crm,cancelledAt,initial}=await (custom?customHistory:nativeHistory)(db,row)
  let total=initial,captured=0,refunded=0,version=0
  let certain=true
  const funds:Point[]=[],edges:Point[]=[]
  for (const fact of rows) {
    const amount=Number(fact.amount)
    if (fact.amount==null || !Number.isSafeInteger(amount) || amount<0) return
    const due=total>captured-refunded
    if (fact.kind==='price') {
      if (!custom && fact.version!==++version) return
      if (amount===total) continue
      total=amount
    } else if (fact.kind==='capture') captured+=amount
    else refunded+=amount
    if (!fact.at || !Number.isFinite(new Date(fact.at).getTime())) certain=false
    if (refunded>captured) return
    const amounts=orderAmounts(total,captured,refunded)
    const point={fact,amounts,at:certain?fact.at:null}
    if (fact.kind!=='price') funds.push(point)
    // Posting a refund and its credit can temporarily expose a due balance.
    // Neither the credit nor an approved refund constitutes another payment.
    if (due && total>0 && total===amounts.net_minor && !fact.credit && fact.kind!=='refund' &&
        (!refunded || custom && row.reductions_only)) edges.push(point)
  }
  if ((!custom && version!==row.native_version) || captured!==current.captured_minor ||
      refunded!==current.refunded_minor || (total!==current.total_minor && !(custom && row.custom_status==='cancelled'))) return
  return {funds,edges,crm,cancelledAt}
}

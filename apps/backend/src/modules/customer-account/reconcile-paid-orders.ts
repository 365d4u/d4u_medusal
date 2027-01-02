import type { MedusaContainer } from '@medusajs/framework/types'
import type { Pool } from 'pg'
import { businessEnvironment } from '../payment-shared/environment'
import { database } from '../payment-shared/security'
import { projectPaidOrder } from './paid-order-projection'

// Never lease or acknowledge delivery rows. A card can emit several events,
// including one per tranche and one per delivery channel.
function changesSql(hasD4uInvoice: boolean, hasUnified: boolean) {
  const d4uBranch = hasD4uInvoice && hasUnified ? `
  UNION ALL
  SELECT 'order' kind, di.id, greatest(di.updated_at, u.updated_at, coalesce(e.updated_at, di.updated_at)) changed
  FROM public.d4u_invoice di
  JOIN d4u_payment_intent u ON u.id = di.paid_intent_id AND u.business_env = di.business_env
  LEFT JOIN d4u_payment_gateway_evidence e ON e.session_id = u.intent_no AND e.business_env = $2
  WHERE di.business_env = $2 AND di.deleted_at IS NULL
    AND di.status IN ('paid', 'refunded') AND u.status = 'settled'
    AND ($5::timestamptz IS NULL OR di.created_at >= $5)` : ''
  const legacyDirectBranch = hasUnified ? `
  UNION ALL
  SELECT 'order' kind, o.id, greatest(o.updated_at, u.updated_at, coalesce(e.updated_at, u.updated_at)) changed
  FROM d4u_payment_intent u
  JOIN "order" o ON o.id = u.target_id AND o.deleted_at IS NULL
  JOIN d4u_content_record i ON i.key = 'invoice:' || o.display_id AND i.deleted_at IS NULL AND i.payload->>'order_id' = o.id
  LEFT JOIN d4u_payment_gateway_evidence e ON e.session_id = u.intent_no AND e.business_env = $2
  WHERE u.business_env = $2 AND u.target_type = 'invoice'
    AND u.status = 'settled' AND u.posting_session_id IS NULL
    AND ($5::timestamptz IS NULL OR o.created_at >= $5)
    AND NOT EXISTS (SELECT 1 FROM d4u_custom_order c WHERE c.medusa_order_id = o.id)` : ''
  return `WITH events AS (
  SELECT event_key,aggregate_id,max(updated_at) changed FROM d4u_custom_outbox_event
  WHERE deleted_at IS NULL AND event_type IN ('custom_order.payment_recorded','custom_payment_card.settled',
    'custom_order.refund_recorded','custom_payment_intent.refund_recorded') AND updated_at >= $1
  GROUP BY event_key,aggregate_id
), candidates AS (
  SELECT 'order' kind,o.id,greatest(o.updated_at,l.updated_at,pc.updated_at,p.updated_at,
    a.updated_at,r.updated_at,e.updated_at,g.updated_at,s.updated_at,i.updated_at) changed
  FROM "order" o JOIN order_payment_collection l ON l.order_id=o.id AND l.deleted_at IS NULL
  JOIN payment_collection pc ON pc.id=l.payment_collection_id
  JOIN payment p ON p.payment_collection_id=pc.id AND p.deleted_at IS NULL
  JOIN capture a ON a.payment_id=p.id
  LEFT JOIN refund r ON r.payment_id=p.id
  LEFT JOIN order_summary s ON s.order_id=o.id AND s.version=o.version
  LEFT JOIN d4u_content_record i ON i.key='invoice:'||o.display_id
  LEFT JOIN d4u_payment_gateway_evidence e ON e.session_id=p.payment_session_id AND e.business_env=$2
  LEFT JOIN d4u_payment_refund_guard g ON g.session_id=p.payment_session_id AND g.business_env=$2
  WHERE o.deleted_at IS NULL AND ($5::timestamptz IS NULL OR o.created_at>=$5)
    AND NOT EXISTS (SELECT 1 FROM d4u_custom_order c WHERE c.medusa_order_id=o.id)
  ${d4uBranch}
  ${legacyDirectBranch}
  UNION ALL
  SELECT 'intent',i.id,greatest(i.updated_at,c.updated_at,t.updated_at,b.updated_at,r.updated_at,
    e.updated_at,o.updated_at,x.changed)
  FROM d4u_custom_payment_intent i
  LEFT JOIN d4u_custom_payment_card c ON c.id=i.payment_card_id
  LEFT JOIN d4u_custom_payment_tranche t ON t.provider_payment_id=i.provider_payment_id
    AND (t.payment_card_id=c.id OR t.custom_order_id=i.custom_order_id)
  LEFT JOIN d4u_custom_order o ON o.id=t.custom_order_id
  LEFT JOIN d4u_shipping_fee_bill b ON b.paid_payment_card_id=c.id
  LEFT JOIN d4u_custom_refund r ON r.payment_intent_id=i.id OR r.tranche_id=t.id
  LEFT JOIN d4u_payment_gateway_evidence e ON e.session_id=i.intent_no AND e.business_env=$2
  LEFT JOIN events x ON x.aggregate_id IN (i.id,c.id,t.custom_order_id)
  WHERE i.deleted_at IS NULL AND i.status='settled' AND ($5::timestamptz IS NULL OR i.created_at>=$5)
), distinct_sources AS (
  SELECT kind,id,max(changed) changed FROM candidates WHERE changed>=$1 GROUP BY kind,id
)
SELECT kind,id,changed::text stamp,changed<now()-interval '15 minutes' late FROM distinct_sources
WHERE (changed,kind||':'||id)>($3::timestamptz,$4) ORDER BY changed,kind||':'||id LIMIT 100`
}

export async function reconcilePaidOrders(full = false, scope?: MedusaContainer, pool?: Pool) {
  const db = pool ?? database(process.env.DATABASE_URL!)
  let includeD4u = true
  let includeUnified = true
  let sql = changesSql(true, true)
  const since = full ? '-infinity' : new Date(Date.now() - 48 * 3600000).toISOString()
  let stamp = since,
    cursor = '',
    review = 0,
    scanned = 0
  for (;;) {
    let page
    try {
      page = await db.query(sql, [
        since,
        businessEnvironment(),
        stamp,
        cursor,
        process.env.PAID_ORDER_CUTOVER_AT,
      ])
    } catch (error) {
      if ((includeD4u || includeUnified) && (error as { code?: string })?.code === '42P01') {
        includeD4u = false
        includeUnified = false
        sql = changesSql(false, false)
        page = await db.query(sql, [
          since,
          businessEnvironment(),
          stamp,
          cursor,
          process.env.PAID_ORDER_CUTOVER_AT,
        ])
      } else {
        throw error
      }
    }
    for (const row of page.rows) {
      scanned++
      stamp = row.stamp
      cursor = row.kind + ':' + row.id
      try {
        const result = await projectPaidOrder(row.kind, row.id, { scope, db })
        if ('state' in result && result.state === 'waiting' && row.late) review++
      } catch {
        review++
      }
    }
    if (page.rows.length < 100) break
  }
  if (review) console.warn('Paid order reconciliation needs review', { review })
  return { scanned, review }
}

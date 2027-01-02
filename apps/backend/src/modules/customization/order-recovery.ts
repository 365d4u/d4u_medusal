import type { OrderCommand, OrderCommandReceipt } from '../../shared/contracts'
import type { Connection, Row } from './store'
import { intentProviderSql } from './payment-provider'

// A durable claim may outlive a process or a lost COMMIT reply. Recovery is
// evidence-only: no payment, provider, publication or fulfillment call is made.
export async function recoverOrderEffect(db: Connection,row: Row,key: string,cmd: OrderCommand):
  Promise<Pick<OrderCommandReceipt,'resource_id'|'status'>|{status:'rejected';resource_id:string}|undefined> {
  const id=row.id
  switch (cmd.action) {
    case 'pay': {
      const {rows}=await db.query(`SELECT id FROM d4u_custom_payment_intent WHERE custom_order_id=$1 AND idempotency_key=$2
        AND customer_id=$3 AND currency_code=$4 AND amount_cents=$5 AND ${intentProviderSql}=$6
        AND status IN ('pending_gateway','captured_pending_allocation','settled') AND deleted_at IS NULL`,
        [row.custom_id,key,row.customer_id,cmd.currency_code,cmd.amount_minor,cmd.payment_provider])
      if (rows.length===1) return {status:'applied',resource_id:rows[0].id}
      break
    }
    case 'refund': {
      if (row.order_kind!=='custom' || !row.valid_owner) break
      const {rows}=await db.query(`SELECT r.id,r.status FROM d4u_custom_refund r
        JOIN d4u_custom_payment_tranche t ON t.id=r.tranche_id AND t.custom_order_id=r.custom_order_id
        WHERE r.custom_order_id=$1 AND r.idempotency_key=$2 AND r.tranche_id=$3 AND r.amount_cents=$4
          AND r.currency_code=$5 AND r.deleted_at IS NULL AND t.deleted_at IS NULL AND t.status='captured'
          AND t.currency_code=r.currency_code AND t.provider=coalesce(r.metadata_json->>'payment_method',r.provider)`,
        [row.custom_id,key,cmd.allocation_id,cmd.amount_minor,cmd.currency_code])
      if (rows.length!==1) break
      const {id:resource_id,status}=rows[0]
      if (status==='failed') return {status:'rejected',resource_id}
      if (status==='pending') return {status,resource_id}
      if (status==='succeeded' && row.priced) return {status:'applied',resource_id}
      break
    }
    case 'fulfill':
    case 'ship':
    case 'complete': {
      const reference=cmd.action==='fulfill'?cmd.package_id:cmd.fulfillment_id
      const {rows}=await db.query(`SELECT f.id FROM d4u_order_task t
        JOIN order_fulfillment l ON l.order_id=t.order_id AND l.deleted_at IS NULL
        JOIN fulfillment f ON f.id=l.fulfillment_id AND f.deleted_at IS NULL AND f.canceled_at IS NULL
        WHERE t.order_id=$1 AND t.kind=$2 AND t.reference=$3 AND t.cause=$4 AND
          (t.kind='fulfill' AND f.metadata->>'d4u_action'=t.cause AND f.metadata->>'d4u_package'=t.reference
          OR t.kind='ship' AND f.id=t.reference AND f.shipped_at IS NOT NULL
          OR t.kind='complete' AND f.id=t.reference AND f.delivered_at IS NOT NULL)`,[id,cmd.action,reference,key])
      if (rows.length===1 && row.fulfillment_status!=='review') return {status:'applied',resource_id:rows[0].id}
      break
    }
    case 'set_address': {
      const address={address_2:null,province:null,...cmd.address}
      if (row.order_kind==='custom' && row.has_native_anchor===false) {
        const {rows}=await db.query(`SELECT c.id FROM d4u_custom_order c
          JOIN d4u_order_action h ON h.order_id=c.id AND h.id=$2
          WHERE c.id=$1 AND c.deleted_at IS NULL AND c.medusa_order_id IS NULL
            AND c.shipping_address_updated_at>=h.created_at
            AND c.shipping_address_json @> $3::jsonb`,
          [id,key,address])
        if (rows.length===1 && row.address_digest) return {status:'applied',resource_id:id}
        break
      }
      const {rows}=await db.query(`SELECT o.id FROM "order" o JOIN order_address a ON a.id=o.shipping_address_id
        JOIN d4u_order_action h ON h.order_id=o.id AND h.id=$2
        WHERE o.id=$1 AND a.deleted_at IS NULL AND a.updated_at>=h.created_at AND to_jsonb(a) @> $3::jsonb`,
        [id,key,address])
      if (rows.length===1 && row.address_digest) return {status:'applied',resource_id:id}
      break
    }
    case 'cancel':
      if (row.native_status==='canceled' && (row.order_kind!=='custom' || row.custom_status==='cancelled' && row.valid_owner))
        return {status:'applied',resource_id:row.custom_id??id}
  }
}

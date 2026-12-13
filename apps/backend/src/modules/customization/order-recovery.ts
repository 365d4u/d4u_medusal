import type { OrderCommand, OrderCommandReceipt } from '../../shared/contracts'
import type { Connection, Row } from './store'

// A durable claim may outlive a process or a lost COMMIT reply. Recovery is
// evidence-only: no payment, provider, publication or fulfillment call is made.
export async function recoverOrderEffect(db: Connection,row: Row,key: string,cmd: OrderCommand):
  Promise<Pick<OrderCommandReceipt,'resource_id'|'status'>|undefined> {
  const id=row.id
  switch (cmd.action) {
    case 'pay': {
      const {rows}=await db.query(`SELECT id FROM d4u_custom_payment_intent WHERE custom_order_id=$1 AND idempotency_key=$2
        AND customer_id=$3 AND currency_code=$4 AND amount_cents=$5 AND payment_provider=$6
        AND status IN ('pending_gateway','captured_pending_allocation','settled') AND deleted_at IS NULL`,
        [row.custom_id,key,row.customer_id,cmd.currency_code,cmd.amount_minor,cmd.payment_provider])
      if (rows.length===1) return {status:'applied',resource_id:rows[0].id}
      break
    }
    case 'refund': {
      const custom=row.order_kind==='custom'
      const {rows}=custom ? await db.query(`SELECT id,status FROM d4u_custom_refund WHERE custom_order_id=$1
        AND idempotency_key=$2 AND tranche_id=$3 AND amount_cents=$4 AND currency_code=$5 AND deleted_at IS NULL`,
        [row.custom_id,key,cmd.allocation_id,cmd.amount_minor,cmd.currency_code])
        : await db.query(`SELECT p.id,r.status FROM order_payment_collection l
          JOIN payment p ON p.payment_collection_id=l.payment_collection_id AND p.deleted_at IS NULL
          JOIN refund r ON r.payment_id=p.id AND r.deleted_at IS NULL
          WHERE l.order_id=$1 AND l.deleted_at IS NULL AND r.idempotency_key=$2 AND r.payment_id=$3
          AND r.amount*$4::numeric=$5 AND lower(p.currency_code)=$6`,
          [id,key,cmd.allocation_id,row.scale,cmd.amount_minor,cmd.currency_code])
      if (rows.length===1 && ['succeeded','pending'].includes(rows[0].status))
        return {status:rows[0].status==='succeeded'?'applied':'pending',resource_id:rows[0].id}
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

import type { IOrderModuleService, MedusaContainer } from '@medusajs/framework/types'
import { Modules } from '@medusajs/framework/utils'
import { cancelOrderWorkflow, createOrderFulfillmentWorkflow, createOrderShipmentWorkflow,
  markOrderFulfillmentAsDeliveredWorkflow, refundPaymentWorkflow } from '@medusajs/medusa/core-flows'
import { majorAmount } from './order-refund-recovery'
import type { OrderCommand, UnifiedOrder } from '../shared/contracts'
import { conflict, type Connection, type Row } from '../modules/customization/store'

// One successful capture on this payment is unambiguous. A payment total cannot
// grant authority over any one of several captures.
export async function requireCapture(db: Connection,id: string,payment: string) {
  const {rows}=await db.query(`SELECT p.id FROM order_payment_collection l
    JOIN payment p ON p.payment_collection_id=l.payment_collection_id
    JOIN capture c ON c.payment_id=p.id AND c.deleted_at IS NULL
    WHERE l.order_id=$1 AND p.id=$2 AND l.deleted_at IS NULL AND p.deleted_at IS NULL
      AND p.captured_at IS NOT NULL AND p.canceled_at IS NULL`,[id,payment])
  if (rows.length!==1) conflict('Missing unique capture')
}

// Test the exact package on writes. For readiness, one unit or an entire
// component reservation suffices as a witness. Smaller partial quantities
// only relax the stock checks, except at an exact reservation boundary.
async function executableLines(db: Connection,row: Row,cmd?: Extract<OrderCommand,{action:'fulfill'}>) {
  const requested=cmd
    ? 'SELECT id,quantity,$4::text AS location FROM jsonb_to_recordset($3) AS x(id text,quantity numeric)'
    : `SELECT DISTINCT i.item_id AS id,x.quantity,r.location_id AS location
       FROM order_item i JOIN order_line_item l ON l.id=i.item_id
       JOIN reservation_item r ON r.line_item_id=i.item_id AND r.deleted_at IS NULL
       LEFT JOIN product_variant_inventory_item m ON m.variant_id=l.variant_id AND m.inventory_item_id=r.inventory_item_id
         AND m.deleted_at IS NULL
       CROSS JOIN LATERAL (VALUES (1::numeric),(r.quantity/nullif(coalesce(m.required_quantity,1),0))) x(quantity)
       WHERE i.order_id=$1 AND i.version=$2 AND i.deleted_at IS NULL AND x.quantity>=1 AND x.quantity=trunc(x.quantity)`
  const {rows}=await db.query(`WITH requested AS (${requested})
    SELECT i.item_id,max(r.created_at) AS reserved_at FROM requested x
    JOIN order_item i ON i.item_id=x.id AND i.order_id=$1 AND i.version=$2 AND i.deleted_at IS NULL
    JOIN order_line_item l ON l.id=i.item_id AND l.deleted_at IS NULL AND l.requires_shipping
    JOIN reservation_item r ON r.line_item_id=l.id AND r.deleted_at IS NULL
    LEFT JOIN product_variant_inventory_item m ON m.variant_id=l.variant_id AND m.inventory_item_id=r.inventory_item_id
      AND m.deleted_at IS NULL
    LEFT JOIN inventory_level v ON v.inventory_item_id=r.inventory_item_id AND v.location_id=r.location_id AND v.deleted_at IS NULL
    WHERE x.quantity<=i.quantity-i.fulfilled_quantity-i.written_off_quantity
    GROUP BY i.item_id,l.variant_id,x.quantity,x.location
    HAVING bool_and(r.location_id=x.location AND r.quantity>=x.quantity*coalesce(m.required_quantity,1)
      AND (l.variant_id IS NULL OR m.inventory_item_id IS NOT NULL) AND v.id IS NOT NULL
      AND v.stocked_quantity>=v.reserved_quantity AND v.reserved_quantity>=r.quantity
      -- Medusa adjusts stock before reducing a partial reservation. Its subsequent
      -- update requires nonnegative available stock at that intermediate point.
      AND (r.allow_backorder OR r.quantity=x.quantity*coalesce(m.required_quantity,1)
        OR v.stocked_quantity-v.reserved_quantity>=x.quantity*coalesce(m.required_quantity,1)))
      AND count(*)=count(DISTINCT r.inventory_item_id)
      AND (l.variant_id IS NULL OR count(*)=(SELECT count(*) FROM product_variant_inventory_item m
        WHERE m.variant_id=l.variant_id AND m.deleted_at IS NULL))`,
    [row.id,row.native_version,...(cmd?[JSON.stringify(cmd.items),cmd.location_id]:[])])
  return rows
}

export async function availableStockSince(db: Connection,row: Row) {
  const lines=await executableLines(db,row)
  return lines.length ? Math.min(...lines.map(line=>new Date(line.reserved_at).getTime())) : null
}

export async function requireStock(db: Connection,row: Row,cmd: Extract<OrderCommand,{action:'fulfill'}>) {
  const rows=await executableLines(db,row,cmd)
  if (rows.length!==cmd.items.length) conflict('Unreserved or unavailable items')
}

export async function requirePackage(db: Connection,id: string,fulfillmentId: string|undefined,deliver: boolean) {
  if (!fulfillmentId) conflict('Package required')
  const {rows}=await db.query(`SELECT f.id FROM order_fulfillment link
    JOIN fulfillment f ON f.id=link.fulfillment_id AND f.deleted_at IS NULL AND f.canceled_at IS NULL
    JOIN "order" o ON o.id=link.order_id LEFT JOIN order_address a ON a.id=o.shipping_address_id AND a.deleted_at IS NULL
    LEFT JOIN fulfillment_address d ON d.id=f.delivery_address_id AND d.deleted_at IS NULL
    WHERE link.order_id=$1 AND f.id=$2 AND link.deleted_at IS NULL AND f.delivered_at IS NULL
      AND (f.shipped_at IS NOT NULL)=$3 AND ($3 OR (a.id IS NOT NULL AND d.id IS NOT NULL AND
      (a.first_name,a.last_name,a.company,a.address_1,a.address_2,a.city,a.province,a.country_code,a.postal_code,a.phone)
      IS NOT DISTINCT FROM
      (d.first_name,d.last_name,d.company,d.address_1,d.address_2,d.city,d.province,d.country_code,d.postal_code,d.phone)))`,
    [id,fulfillmentId,deliver])
  if (rows.length!==1) conflict('Package unavailable or address changed')
}

export async function validateNative(db: Connection,row: Row,cmd: OrderCommand) {
  switch (cmd.action) {
    case 'refund':
      if (cmd.offline_reference) conflict('Native refund requires payment workflow')
      return requireCapture(db,row.id,cmd.allocation_id)
    case 'fulfill': return requireStock(db,row,cmd)
    case 'ship':
    case 'complete': return requirePackage(db,row.id,cmd.fulfillment_id,cmd.action==='complete')
    case 'cancel':
    case 'set_address': return
    default: conflict('Invalid operation')
  }
}

export async function applyNative(scope: MedusaContainer,row: Row,cmd: OrderCommand,staffId: string,key: string,reasonId?: string): Promise<string> {
  const common={order_id:row.id,created_by:staffId,no_notification:true}
  switch (cmd.action) {
    case 'set_address': {
      const orders=scope.resolve<IOrderModuleService>(Modules.ORDER)
      await orders.updateOrders(row.id,{shipping_address:cmd.address})
      return row.id
    }
    case 'refund': {
      const amount=majorAmount(cmd.amount_minor,row.minor_digits)
      await refundPaymentWorkflow(scope).run({input:{payment_id:cmd.allocation_id,amount,
        created_by:staffId,note:cmd.reason,idempotency_key:key,refund_reason_id:reasonId}})
      return cmd.allocation_id
    }
    case 'fulfill': {
      const {result}=await createOrderFulfillmentWorkflow(scope).run({input:{...common,items:cmd.items,
        location_id:cmd.location_id,metadata:{d4u_package:cmd.package_id,d4u_action:key}}})
      return result.id
    }
    case 'ship':
      // Medusa derives the shipped line quantities from this fulfillment's items (including kits).
      await createOrderShipmentWorkflow(scope).run({input:{...common,fulfillment_id:cmd.fulfillment_id!,items:[],
        metadata:{carrier:cmd.carrier},labels:cmd.tracking_number?[{tracking_number:cmd.tracking_number,tracking_url:'',label_url:''}]:[]}})
      return cmd.fulfillment_id!
    case 'complete':
      await markOrderFulfillmentAsDeliveredWorkflow(scope).run({input:{orderId:row.id,
        fulfillmentId:cmd.fulfillment_id!,no_notification:true}})
      return cmd.fulfillment_id!
    case 'cancel':
      await cancelOrderWorkflow(scope).run({input:{...common,canceled_by:staffId}})
      return row.id
    default: conflict('Invalid operation')
  }
}

export async function syncNativeMilestone(db:Connection,scope:MedusaContainer,staffId:string,
  order:UnifiedOrder,stage:'shipping'|'delivered'|'cancelled') {
  const {rows:[native]}=await db.query(`SELECT id,version FROM "order"
    WHERE id=$1 AND deleted_at IS NULL AND status<>'canceled'`,[order.medusa_order_id])
  if (!native) return
  const args=[native.id,native.version]
  if (stage==='cancelled') {
    // cancelOrderWorkflow also refunds captures. Only release reservations and cancel the order here.
    const {rows}=await db.query(`SELECT item_id FROM order_item
      WHERE order_id=$1 AND version=$2 AND deleted_at IS NULL`,args)
    if (rows.length) await scope.resolve(Modules.INVENTORY).deleteReservationItemsByLineItem(rows.map(r=>r.item_id))
    await scope.resolve(Modules.ORDER).cancel(native.id)
    return
  }
  // One package per stock location. Kit components share a single order line.
  const {rows:packages}=await db.query(`SELECT location_id,jsonb_agg(jsonb_build_object('id',item_id,'quantity',remaining)) items
    FROM (SELECT DISTINCT r.location_id,i.item_id,i.quantity-i.fulfilled_quantity-i.written_off_quantity remaining
      FROM order_item i JOIN order_line_item l ON l.id=i.item_id AND l.deleted_at IS NULL AND l.requires_shipping
      LEFT JOIN reservation_item r ON r.line_item_id=i.item_id AND r.deleted_at IS NULL
      WHERE i.order_id=$1 AND i.version=$2 AND i.deleted_at IS NULL) lines
    WHERE remaining>0 GROUP BY location_id`,args)
  const key='unified:'+order.id
  const common={version:String(native.version),idempotency_key:key}
  for (const {location_id,items} of packages)
    await applyNative(scope,native,{...common,action:'fulfill',location_id,items,package_id:key},staffId,key)

  // Resume our own packages after a retry, leaving existing staff fulfillments alone.
  const {rows}=await db.query(`SELECT f.id,f.shipped_at FROM order_fulfillment l JOIN fulfillment f ON f.id=l.fulfillment_id
    WHERE l.order_id=$1 AND l.deleted_at IS NULL AND f.deleted_at IS NULL AND f.canceled_at IS NULL
      AND f.delivered_at IS NULL AND f.metadata->>'d4u_package'=$2`,[native.id,key])
  for (const {id,shipped_at} of rows) {
    if (!shipped_at) await applyNative(scope,native,{...common,action:'ship',fulfillment_id:id,
      carrier:order.shipping_carrier??'',tracking_number:order.tracking_number??''},staffId,key)
    if (stage==='delivered') await applyNative(scope,native,{...common,action:'complete',fulfillment_id:id},staffId,key)
  }
}

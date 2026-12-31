import type { IOrderModuleService, MedusaContainer } from '@medusajs/framework/types'
import { Modules } from '@medusajs/framework/utils'
import { cancelOrderWorkflow, createOrderFulfillmentWorkflow, createOrderShipmentWorkflow,
  markOrderFulfillmentAsDeliveredWorkflow } from '@medusajs/medusa/core-flows'
import { executableLines, availableStockSince } from '../modules/customization/order-stock'
import { denyAutomaticRefund } from '../modules/payment-shared/refund-guard'
import type { OrderCommand, UnifiedOrder } from '../shared/contracts'
import { conflict, type Connection, type Row } from '../modules/customization/store'

export { availableStockSince } from '../modules/customization/order-stock'

// Medusa's cancel workflow refunds captures. Only untouched unpaid orders
// can enter it. Recheck on execution as well as when reserving the command.
export function requireUnpaidCancellation(row: Row) {
  if (row.payment_status !== 'unpaid' || Number(row.captured) !== 0 || row.open_authorization)
    denyAutomaticRefund()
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
    case 'refund': denyAutomaticRefund()
    case 'fulfill': return requireStock(db,row,cmd)
    case 'ship':
    case 'complete': return requirePackage(db,row.id,cmd.fulfillment_id,cmd.action==='complete')
    case 'cancel': return requireUnpaidCancellation(row)
    case 'set_address': return
    default: conflict('Invalid operation')
  }
}

export async function applyNative(scope: MedusaContainer,row: Row,cmd: OrderCommand,staffId: string,key: string): Promise<string> {
  const common={order_id:row.id,created_by:staffId,no_notification:true}
  switch (cmd.action) {
    case 'set_address': {
      const orders=scope.resolve<IOrderModuleService>(Modules.ORDER)
      await orders.updateOrders(row.id,{shipping_address:cmd.address})
      return row.id
    }
    case 'refund': denyAutomaticRefund()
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
      requireUnpaidCancellation(row)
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

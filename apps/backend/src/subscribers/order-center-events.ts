import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework'
import { customizationRuntime } from '../adapters/medusa-customization-acl'
import { recordOrderEvents } from '../modules/customization/order-events'

// Native workflows commit independently. A payment can arrive before its order
// link, so both signals and the bounded repair scan use the same source keys.
export default async function run({event,container}:SubscriberArgs<{id:string}>) {
  const rt=customizationRuntime(container)
  const ids=event.name.startsWith('order.') ? [event.data.id] :
    (await rt.reader.query(`SELECT DISTINCT l.order_id FROM order_payment_collection l
      JOIN payment p ON p.payment_collection_id=l.payment_collection_id AND p.deleted_at IS NULL
      WHERE l.deleted_at IS NULL AND p.id=$1`,[event.data.id])).rows.map(r=>r.order_id)
  for (const id of ids) {
    try { await rt.transaction(tx=>recordOrderEvents(tx,id)) }
    catch { container.resolve('logger').warn('Order event projection deferred to reconciliation') }
  }
}
export const config:SubscriberConfig={event:['order.placed','order.canceled','payment.captured','payment.refunded']}

import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { database } from "../modules/payment-shared/security"
import { enqueuePaidOrder, drainPaidNotifications } from "../lib/paid-notifications"
export default async function handler({ event, container }: SubscriberArgs<{id:string}>) {
  if(process.env.PAID_NOTIFICATIONS_ENABLED!=='true')return
  const ids=event.name==='order.placed'?[event.data.id]:(await database(process.env.DATABASE_URL!).query(`SELECT l.order_id FROM order_payment_collection l JOIN payment p ON p.payment_collection_id=l.payment_collection_id WHERE p.id=$1 AND p.deleted_at IS NULL AND l.deleted_at IS NULL`,[event.data.id])).rows.map(r=>r.order_id)
  for(const id of ids)await enqueuePaidOrder(container,id)
  await drainPaidNotifications(container)
}
export const config: SubscriberConfig = { event:['payment.captured','order.placed'] }

import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework'
import { projectPaidOrder } from '../modules/customer-account/paid-order-projection'

export default async function project({event,container}:SubscriberArgs<{id:string}>) {
  if (process.env.PAID_ORDER_PROJECTION_ENABLED!=='true') return
  try {
    await projectPaidOrder(event.name==='order.placed'?'order':'payment',event.data.id,{scope:container})
  } catch {
    // The capture has committed. Recovery belongs to the independent scanner.
    console.warn('Paid order projection deferred')
  }
}
export const config:SubscriberConfig={event:['order.placed','payment.captured','payment.refunded']}

import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework'
import { trackNative } from '../lib/tracking/native'

export default async function trackingSubscriber({event,container}: SubscriberArgs<{id:string}>) {
  try { await trackNative(container,event.data.id,event.name) }
  catch { container.resolve('logger').warn('Tracking native order projection failed') }
}
export const config: SubscriberConfig = {
  event:['order.placed','payment.captured','payment.refunded'],context:{subscriberId:'d4u-tracking'},
}

import type { ExecArgs } from '@medusajs/framework/types'
import { selfServeEvent, enqueueSelfServe } from '../lib/self-serve-paid'
import { notificationTargets } from '../lib/payment-notification-outbox'
import { database } from '../modules/payment-shared/security'

// Explicit historical recovery only. The same unique outbox keys as the live
// scan prevent resetting sent/uncertain jobs. There is no customer mail path.
export default async function notify({container,args}:ExecArgs) {
  const [number,tranche,cents,mode]=args.map(String)
  if (args.length!==4 || !/^[1-9]\d*$/.test(number) || !/^tr_[a-f0-9-]{36}$/.test(tranche) ||
      !/^[1-9]\d*$/.test(cents) || !['preview','enqueue'].includes(mode))
    throw new Error('Expected order number, tranche, cents and preview or enqueue')
  if (process.env.PAID_NOTIFICATIONS_ENABLED!=='true' || notificationTargets().environment!=='production')
    throw new Error('Production notifications required')
  const db=database(process.env.DATABASE_URL!)
  const capture=await selfServeEvent(db,tranche)
  const {event}=capture
  if (event.order_no!==number || Math.round(event.amount*100)!==Number(cents)) throw new Error('Capture mismatch')
  if (mode==='enqueue') await enqueueSelfServe(db,capture)
  container.resolve('logger').info(`Staff payment ${number} ${mode} ${cents} ${event.payment_stage} ${event.payment_sequence}`)
}

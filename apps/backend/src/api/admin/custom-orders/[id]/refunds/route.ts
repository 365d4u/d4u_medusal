import { requireCustomOrderAdminMutations } from '../../../../../lib/flow-transition-guards'
import { endpoint } from '../../../../../lib/customization-http'
import { refundOrder } from '../../../../../workflows/customization/refunds'

export const AUTHENTICATE = false

export const POST = endpoint('staff', (rt,command)=>{
  if (command.body.offline_reference !== undefined) requireCustomOrderAdminMutations()
  return refundOrder(rt,command)
})

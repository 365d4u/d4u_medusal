import { endpoint } from '../../../../../lib/customization-http'
import { staff } from '../../../../../modules/customization/store'
import { dismissProgressQueue } from '../../../../../modules/customer-account/progress-queue'

export const AUTHENTICATE = false
export const POST:ReturnType<typeof endpoint> = (req,res)=>
  endpoint('staff',(rt,{actor})=>dismissProgressQueue(rt.reader,req.params.orderId,staff(actor).id))(req,res)

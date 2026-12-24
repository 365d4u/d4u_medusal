import { endpoint } from '../../../../../lib/customization-http'
import { revokeProgressLink } from '../../../../../modules/customer-account/order-progress'

export const AUTHENTICATE = false
export const POST = endpoint('staff',(rt,{id})=>revokeProgressLink(rt.reader,id!))

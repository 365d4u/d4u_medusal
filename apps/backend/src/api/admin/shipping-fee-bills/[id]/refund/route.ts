import { endpoint } from '../../../../../lib/customization-http'
import { refundShippingFeeBill } from '../../../../../workflows/customization/refunds'

export const AUTHENTICATE = false
export const POST = endpoint('staff', refundShippingFeeBill)

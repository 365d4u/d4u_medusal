import { endpoint } from '../../../../../lib/customization-http'
import { cancelShippingFeeBill } from '../../../../../workflows/customization/shipping-bills'

export const AUTHENTICATE = false
export const POST = endpoint('staff', cancelShippingFeeBill)

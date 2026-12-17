import { endpoint } from '../../../../lib/customization-http'
import { shippingFeeBillDetail } from '../../../../workflows/customization/shipping-bills'

export const AUTHENTICATE = false
export const GET = endpoint('staff', shippingFeeBillDetail)

import { endpoint } from '../../../lib/customization-http'
import { listShippingFeeBills, createShippingFeeBill } from '../../../workflows/customization/shipping-bills'

export const AUTHENTICATE = false
export const GET = endpoint('staff', listShippingFeeBills)
export const POST = endpoint('staff', createShippingFeeBill, 201)

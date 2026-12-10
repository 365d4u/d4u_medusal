import { endpoint } from '../../../../../lib/customization-http'
import { cancelCustomOrder } from '../../../../../workflows/customization/orders'

export const AUTHENTICATE = false

export const POST = endpoint('staff', cancelCustomOrder)

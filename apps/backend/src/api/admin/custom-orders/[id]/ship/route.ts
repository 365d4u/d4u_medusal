import { endpoint } from '../../../../../lib/customization-http'
import { shipCustomOrder } from '../../../../../workflows/customization/fulfillment'

export const AUTHENTICATE = false

export const POST = endpoint('staff', shipCustomOrder)

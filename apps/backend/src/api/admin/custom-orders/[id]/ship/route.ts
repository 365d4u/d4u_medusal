import { customOrderMutation } from '../../../../../lib/customization-http'
import { shipCustomOrder } from '../../../../../workflows/customization/fulfillment'

export const AUTHENTICATE = false

export const POST = customOrderMutation(shipCustomOrder)

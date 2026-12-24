import { customOrderMutation } from '../../../../../lib/customization-http'
import { cancelCustomOrder } from '../../../../../workflows/customization/orders'

export const AUTHENTICATE = false

export const POST = customOrderMutation(cancelCustomOrder)

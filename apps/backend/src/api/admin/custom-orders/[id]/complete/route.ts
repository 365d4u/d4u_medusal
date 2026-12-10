import { endpoint } from '../../../../../lib/customization-http'
import { completeCustomOrder } from '../../../../../workflows/customization/fulfillment'

export const AUTHENTICATE = false

export const POST = endpoint('staff', completeCustomOrder)

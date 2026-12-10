import { endpoint } from '../../../../../lib/customization-http'
import { completeCustomOrder } from '../../../../../workflows/customization/fulfillment'

export const POST = endpoint('staff', completeCustomOrder)

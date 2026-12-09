import { endpoint } from '../../../../../lib/customization-http'
import { cancelCustomOrder } from '../../../../../workflows/customization/orders'

export const POST = endpoint('staff', cancelCustomOrder)

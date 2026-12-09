import { endpoint } from '../../../../../lib/customization-http'
import { refundOrder } from '../../../../../workflows/customization/refunds'

export const POST = endpoint('staff', refundOrder)

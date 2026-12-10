import { endpoint } from '../../../../../../lib/customization-http'
import { closePendingRefund } from '../../../../../../workflows/customization/refunds'

export const AUTHENTICATE = false

export const POST = endpoint('staff', closePendingRefund)

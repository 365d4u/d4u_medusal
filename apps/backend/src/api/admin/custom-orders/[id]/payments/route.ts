import { endpoint } from '../../../../../lib/customization-http'
import { recordCustomPayment } from '../../../../../workflows/customization/payments'

export const POST = endpoint('staff', recordCustomPayment)

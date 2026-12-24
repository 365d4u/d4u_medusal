import { customOrderMutation } from '../../../../../lib/customization-http'
import { recordCustomPayment } from '../../../../../workflows/customization/payments'

export const AUTHENTICATE = false

export const POST = customOrderMutation(recordCustomPayment)

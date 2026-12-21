import { endpoint, cardSessionFields } from '../../../../../lib/customization-http'
import { createPaymentIntent } from '../../../../../workflows/customization/intents'

export const AUTHENTICATE = false
export const POST = endpoint('card', createPaymentIntent, 201, cardSessionFields)

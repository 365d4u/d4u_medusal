import { endpoint } from '../../../../../lib/customization-http'
import { confirmPaymentReturn } from '../../../../../workflows/customization/intents'

export const AUTHENTICATE = false
export const POST = endpoint('return', confirmPaymentReturn, 200, new Set(['return_ref', 'provider_token', 'payer_id', 'cancelled']))

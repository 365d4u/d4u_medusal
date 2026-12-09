import { endpoint, customerCardPayment } from '../../../../../../lib/customization-http'

export const AUTHENTICATE = false
export const POST = endpoint('card', customerCardPayment)

import { endpoint, customerPayment } from '../../../../../lib/customization-http'

export const AUTHENTICATE = false
export const POST = endpoint('customer', customerPayment)

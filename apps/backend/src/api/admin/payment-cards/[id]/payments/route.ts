import { endpoint } from '../../../../../lib/customization-http'
import { settleCombinedPaymentCard } from '../../../../../workflows/customization/cards'

export const AUTHENTICATE = false
export const POST = endpoint('staff', settleCombinedPaymentCard)

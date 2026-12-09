import { endpoint } from '../../../../../../lib/customization-http'
import { cancelPaymentCard } from '../../../../../../workflows/customization/cards'

export const POST = endpoint('staff', cancelPaymentCard)

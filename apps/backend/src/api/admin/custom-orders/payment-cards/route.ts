import { endpoint } from '../../../../lib/customization-http'
import { createCombinedPaymentCard } from '../../../../workflows/customization/cards'

export const POST = endpoint('staff', createCombinedPaymentCard, 201)

import { endpoint } from '../../../../../lib/customization-http'
import { reviseCustomQuote } from '../../../../../workflows/customization/orders'

export const POST = endpoint('staff', reviseCustomQuote)

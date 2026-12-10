import { endpoint, detail } from '../../../../lib/customization-http'
import { updateCustomOrderSpec } from '../../../../workflows/customization/orders'

export const AUTHENTICATE = false

export const GET = endpoint('staff', detail)
export const PATCH = endpoint('staff', updateCustomOrderSpec)

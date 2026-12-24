import { customOrderMutation } from '../../../../../lib/customization-http'
import { advanceCustomStage } from '../../../../../workflows/customization/orders'

export const AUTHENTICATE = false

export const POST = customOrderMutation(advanceCustomStage)

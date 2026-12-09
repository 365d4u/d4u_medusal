import { endpoint } from '../../../../../lib/customization-http'
import { advanceCustomStage } from '../../../../../workflows/customization/orders'

export const POST = endpoint('staff', advanceCustomStage)

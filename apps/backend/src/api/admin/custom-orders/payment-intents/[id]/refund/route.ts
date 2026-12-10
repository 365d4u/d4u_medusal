import { endpoint } from '../../../../../../lib/customization-http'
import { refundUnallocatedIntent } from '../../../../../../workflows/customization/refunds'

export const AUTHENTICATE = false

export const POST = endpoint('staff', refundUnallocatedIntent)

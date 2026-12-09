import { endpoint } from '../../../../../../lib/customization-http'
import { refundUnallocatedIntent } from '../../../../../../workflows/customization/refunds'

export const POST = endpoint('staff', refundUnallocatedIntent)

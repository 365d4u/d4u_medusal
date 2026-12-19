import { endpoint } from '../../../../../../../lib/customization-http'
import { reviewCustomArtifact } from '../../../../../../../workflows/customization/fulfillment'

export const AUTHENTICATE = false

export const POST = endpoint('staff', reviewCustomArtifact)

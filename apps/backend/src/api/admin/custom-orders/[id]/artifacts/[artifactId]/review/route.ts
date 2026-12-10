import { endpoint } from '../../../../../../../lib/customization-http'
import { reviewCustomArtifact } from '../../../../../../../workflows/customization/fulfillment'

export const POST = endpoint('staff', reviewCustomArtifact)

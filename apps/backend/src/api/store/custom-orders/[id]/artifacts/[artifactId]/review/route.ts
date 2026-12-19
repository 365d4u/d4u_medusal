import { endpoint } from '../../../../../../../lib/customization-http'
import { reviewCustomArtifact } from '../../../../../../../workflows/customization/fulfillment'

export const AUTHENTICATE = false
export const POST = endpoint('customer', reviewCustomArtifact, 200, new Set(['decision', 'review_note']))

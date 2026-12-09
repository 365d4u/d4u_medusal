import { endpoint } from '../../../../../lib/customization-http'
import { addCustomArtifact } from '../../../../../workflows/customization/orders'

export const POST = endpoint('staff', addCustomArtifact, 201)

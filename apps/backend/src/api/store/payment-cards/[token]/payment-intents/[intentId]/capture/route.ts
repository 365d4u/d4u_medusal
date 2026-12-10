import { endpoint, captureCardIntent } from '../../../../../../../lib/customization-http'

export const AUTHENTICATE = false
export const POST = endpoint('card', captureCardIntent, 200, new Set())

import { endpoint, capturePublicIntent } from '../../../../../../lib/customization-http'

export const AUTHENTICATE = false
export const POST = endpoint('intent', capturePublicIntent, 200, new Set())

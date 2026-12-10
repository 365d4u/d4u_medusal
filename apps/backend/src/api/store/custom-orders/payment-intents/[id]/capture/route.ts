import { endpoint, capturePublicIntent } from '../../../../../../lib/customization-http'

export const AUTHENTICATE = false
export const POST = endpoint('customer', capturePublicIntent, 200, new Set(['order_id']))

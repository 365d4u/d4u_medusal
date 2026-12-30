import { unifiedOrders } from '../../../../../lib/unified-orders'

export const AUTHENTICATE = false
export const GET = unifiedOrders('notices')
export const POST = unifiedOrders('send-notice')

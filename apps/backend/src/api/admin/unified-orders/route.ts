import { unifiedOrders } from '../../../lib/unified-orders'

// Verified staff IAM session and page grant are required by the handler.
export const AUTHENTICATE = false
export const GET = unifiedOrders('list')
export const POST = unifiedOrders('create')

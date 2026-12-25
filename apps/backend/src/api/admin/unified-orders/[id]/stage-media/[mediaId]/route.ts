import { unifiedOrders } from '../../../../../../lib/unified-orders'

// The shared handler requires a verified staff IAM session and a matching page grant.
export const AUTHENTICATE = false
export const PATCH = unifiedOrders('media-visibility')
export const DELETE = unifiedOrders('media-delete')

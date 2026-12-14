import { createMobileOrder, readWooOrders } from '../../../../../lib/woo-mobile-order-routes'

export const GET = readWooOrders('list')
export const POST = createMobileOrder

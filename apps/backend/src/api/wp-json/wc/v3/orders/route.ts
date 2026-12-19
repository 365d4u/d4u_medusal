import { createMobileOrder, readWooOrders } from '../../../../../compat/woo-mobile/order-routes'
export const GET = readWooOrders('list')
export const POST = createMobileOrder

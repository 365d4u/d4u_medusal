import { discardMobileDraft, readWooOrders, saveMobileDraft } from '../../../../../../compat/woo-mobile/order-routes'
export const GET = readWooOrders('detail')
export const POST = saveMobileDraft
export const PUT = saveMobileDraft
export const DELETE = discardMobileDraft

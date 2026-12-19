import * as native from '@medusajs/medusa/api/store/carts/[id]/promotions/route'
import { cartWriteRoute } from '../../../../../lib/storefront-cart-access'

export const POST = cartWriteRoute(native.POST)
export const DELETE = cartWriteRoute(native.DELETE)

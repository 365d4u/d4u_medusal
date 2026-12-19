import * as native from '@medusajs/medusa/api/store/carts/[id]/shipping-methods/route'
import { cartWriteRoute } from '../../../../../lib/storefront-cart-access'

export const POST = cartWriteRoute(native.POST)

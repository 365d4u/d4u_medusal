import * as native from '@medusajs/medusa/api/store/carts/[id]/line-items/route'
import { cartWriteRoute } from '../../../../../lib/storefront-cart-access'

export const POST = cartWriteRoute(native.POST)

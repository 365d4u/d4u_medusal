import * as native from '@medusajs/medusa/api/store/payment-collections/[id]/payment-sessions/route'
import { cartWriteRoute } from '../../../../../lib/storefront-cart-access'

export const POST = cartWriteRoute(native.POST, 'collection')

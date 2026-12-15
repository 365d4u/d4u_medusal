import * as native from '@medusajs/medusa/api/store/product-variants/[id]/route'
import { pricedStoreRoute } from '../../../../lib/store-product-pricing'

export const GET = pricedStoreRoute(native.GET, true)

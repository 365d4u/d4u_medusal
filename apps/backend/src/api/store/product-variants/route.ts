import * as native from '@medusajs/medusa/api/store/product-variants/route'
import { pricedStoreRoute } from '../../../lib/store-product-pricing'

export const GET = pricedStoreRoute(native.GET, true)

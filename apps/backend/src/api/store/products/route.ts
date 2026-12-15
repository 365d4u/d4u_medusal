import * as native from '@medusajs/medusa/api/store/products/route'
import { pricedStoreRoute } from '../../../lib/store-product-pricing'

export const GET = pricedStoreRoute(native.GET)

import * as native from '@medusajs/medusa/api/store/product-categories/[id]/route'
import { pricedStoreGroupRoute } from '../../../../lib/store-product-pricing'

export const GET = pricedStoreGroupRoute(native.GET)

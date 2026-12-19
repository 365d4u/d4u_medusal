import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { refreshCartItemsWorkflow } from '@medusajs/medusa/core-flows'
import { cartWriteRoute } from '../../../../../lib/storefront-cart-access'

export const POST = cartWriteRoute(async (req: MedusaRequest, res: MedusaResponse) => {
  await refreshCartItemsWorkflow(req.scope).run({input:{cart_id:req.params.id}})
  res.json({refreshed:true})
})

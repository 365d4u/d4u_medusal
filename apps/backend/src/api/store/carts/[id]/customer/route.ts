import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Modules } from '@medusajs/framework/utils'
import { transferCartCustomerWorkflowId } from '@medusajs/medusa/core-flows'
import { withCartLock } from '../../../../../modules/storefront-checkout/database'
import { cartOwnerConflict } from '../../../../../lib/storefront-cart-access'

export async function POST(req: AuthenticatedMedusaRequest<{additional_data?: Record<string,unknown>}>, res: MedusaResponse) {
  const actor = req.auth_context?.actor_id
  if (!actor || req.auth_context.actor_type !== 'customer') return res.status(401).json({code:'AUTH_REQUIRED'})
  return withCartLock(req.params.id,async ()=>{
    const query = req.scope.resolve('query')
    const filters = {id:req.params.id}
    const {data:[cart]} = await query.graph({entity:'cart',filters,fields:['id','customer_id','customer.has_account']})
    if (!cart) return res.status(404).json({code:'CART_NOT_FOUND'})
    if (cartOwnerConflict(cart,actor)) return res.status(403).json({code:'CART_OWNERSHIP_CONFLICT'})
    if (cart.customer_id !== actor || cart.customer?.has_account !== true) {
      await req.scope.resolve(Modules.WORKFLOW_ENGINE).run(transferCartCustomerWorkflowId,{input:{
        id:req.params.id,customer_id:actor,additional_data:req.validatedBody?.additional_data,
      }})
    }
    const {data:[updated]} = await query.graph({entity:'cart',filters,fields:req.queryConfig.fields})
    return res.status(200).json({cart:updated})
  })
}

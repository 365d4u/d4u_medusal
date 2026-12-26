import type { AuthenticatedMedusaRequest, MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { CheckoutError, withMemberCartLock } from '../modules/storefront-checkout/database'
import { prepareCartEdit } from './storefront-cart-access'
import { memberCarts } from '../modules/storefront-checkout/member-cart'
import { parseActiveCartQuery, StorefrontInputError } from '../shared/contracts'

export function memberCartEndpoint(operation: 'active' | 'bind') {
  return async (req: AuthenticatedMedusaRequest<{additional_data?: Record<string,unknown>}>, res: MedusaResponse) => {
    res.setHeader('Cache-Control','private, no-store')
    const actor = req.auth_context?.actor_id
    if (!actor || req.auth_context.actor_type !== 'customer') return res.status(401).json({code:'AUTH_REQUIRED'})
    try {
      const channels = (req as MedusaStoreRequest).publishable_key_context?.sales_channel_ids ?? []
      const channel = operation==='active' ? parseActiveCartQuery(req.query).sales_channel_id : undefined
      if (channel && !channels.includes(channel)) throw new CheckoutError(403,'SALES_CHANNEL_REQUIRED')
      if (operation==='bind' && process.env.UNIFIED_PAYMENT_CART_ENABLED==='true') await prepareCartEdit(req,req.params.id)
      const result = await withMemberCartLock(actor,async db=>{
        const carts = await memberCarts(db,req.scope,actor,channel ? [channel] : channels)
        if (operation==='active') return carts.active()
        return carts.bind(req.params.id,req.queryConfig?.fields ?? [],req.validatedBody?.additional_data)
      })
      return res.status(200).json(result)
    } catch (error) {
      if (error instanceof StorefrontInputError) return res.status(400).json({code:'INVALID_INPUT'})
      if (error instanceof CheckoutError) return res.status(error.status).json({code:error.code})
      throw error
    }
  }
}

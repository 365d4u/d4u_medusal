import type { AuthenticatedMedusaRequest, MedusaStoreRequest } from '@medusajs/framework/http'
import type { MedusaContainer } from '@medusajs/framework/types'
import { customizationRuntime } from '../../adapters/medusa-customization-acl'
import { trackingClient } from '../../lib/tracking/client'
import { paymentIp } from '../../lib/client-ip'
import { enqueuePaidOrder } from '../../lib/paid-notifications'
import { trackDirectSettledInvoice } from '../../lib/tracking/native'
import { cartAccessError } from '../../lib/storefront-cart-access'
import { projectPaidOrder } from '../customer-account/paid-order-projection'
import { database } from '../payment-shared/security'
import { CartCheckoutAdapter } from './adapters/cart'
import { CustomCardAdapter } from './adapters/custom-card'
import { InvoiceAdapter } from './adapters/invoice'
import { UnifiedPaymentCore } from './core'
import { UnifiedPspGateway } from './gateway'
import { absent, isCustom, PaymentError } from './types'

export function paymentCore(scope:MedusaContainer,req?:MedusaStoreRequest) {
  const pool=database(process.env.DATABASE_URL!)
  const auth=(req as AuthenticatedMedusaRequest|undefined)?.auth_context
  const actor=auth?.actor_type==='customer' && /^Bearer\s+\S+/i.test(req?.headers.authorization??'')?auth.actor_id:undefined
  const cartAccess=async(id:string)=>{
    if (!req || (req.headers['x-unified-cart-id'] && req.headers['x-unified-cart-id']!==id)) absent()
    const error=await cartAccessError(req,id,pool)
    if (error) throw new PaymentError(error[1],error[0])
  }
  const ip=req?paymentIp(req):undefined
  const userAgent=typeof req?.headers['user-agent']==='string'?req.headers['user-agent']:undefined
  return new UnifiedPaymentCore({
    cartAccess,
    payerClient:req?trackingClient(req):undefined,
    clientIp:ip,
    userAgent,
    pool,secret:process.env.COOKIE_SECRET!,gateway:new UnifiedPspGateway(ip),
    adapter(type) {
      if (type==='cart') return new CartCheckoutAdapter(scope,pool,cartAccess)
      if (type==='invoice') return new InvoiceAdapter(scope,pool)
      return new CustomCardAdapter(customizationRuntime(scope),actor,req?.publishable_key_context?.sales_channel_ids)
    },
    async publish(i) {
      const custom=isCustom(i.target_type)
      const work:Promise<unknown>[]=[]
      if (process.env.PAID_ORDER_PROJECTION_ENABLED==='true')
        work.push(projectPaidOrder(custom?'intent':'order',custom?i.id:i.fulfilled_order_id!,{scope}))
      if (!custom && i.fulfilled_order_id) {
        work.push(enqueuePaidOrder(scope,i.fulfilled_order_id))
        if (i.target_type==='invoice' && !i.posting_session_id) {
          work.push(
            trackDirectSettledInvoice(pool,i.fulfilled_order_id).catch(() =>
              console.warn('Direct-settled invoice tracking deferred',i.id)),
          )
        }
      }
      await Promise.all(work)
    },
  })
}

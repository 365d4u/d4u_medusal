import type { MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { unifiedConfirmSchema, unifiedCreateSchema, unifiedResolveSchema, ContractValidationError } from '../../shared/contracts'
import { requestLimiter } from '../../lib/account-rate-limit'
import { checkoutPurchases } from '../../lib/tracking/native'
import { checkoutPurchaseSummary } from '../../lib/storefront-checkout-http'
import { paymentIp } from '../../lib/client-ip'
import { AccountError } from '../customer-account/errors'
import { sha256 } from '../payment-shared/security'
import { CustomizationError } from '../customization/store'
import { withGatewayBudget } from '../payment-shared/gateway-budget'
import { CheckoutError } from '../storefront-checkout/database'
import { paymentCore } from './runtime'
import { enabled, PaymentError } from './types'

const limitDeposit=requestLimiter()

type Operation='cart-status'|'resolve'|'create'|'read'|'confirm'|'cancel'|'verify'
export function paymentEndpoint(operation:Operation) {
  return async (req:MedusaStoreRequest,res:MedusaResponse)=>{
    res.setHeader('Cache-Control','private, no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    try {
      const core=paymentCore(req.scope,req)
      const capability=req.get('x-unified-payment-capability')??''
      const view=await withGatewayBudget(async()=>{
        switch (operation) {
          case 'cart-status': {
            if (!/^[\w-]{4,128}$/.test(req.params.id)) throw new PaymentError('CART_NOT_FOUND',404)
            return {current:await core.cartStatus(req.params.id)}
          }
          case 'resolve': return core.resolve(unifiedResolveSchema.parse(req.body))
          case 'create': {
            const input=unifiedCreateSchema.parse(req.body)
            const key=req.get('Idempotency-Key')??''
            // Match guest issuance limits without charging method switches for
            // the same product, mailbox and deposit reference twice.
            if (input.target.kind==='self_serve_deposit' && enabled(input.target.kind) && input.contact &&
                !/^Bearer\s+\S+/i.test(req.headers.authorization??'')) {
              const {deposit_ref,handle}=input.target
              const {email}=input.contact
              await limitDeposit([
                ['guest-deposit:ip:'+(paymentIp(req)||'unknown'),30],
                ['guest-deposit:email:'+sha256(email),10],
                ['guest-deposit:session:'+sha256(deposit_ref),12],
              ],'guest-deposit:replay:'+sha256(JSON.stringify([deposit_ref,handle,email])))
            }
            return core.create(input,key)
          }
          case 'confirm': return core.confirm(unifiedConfirmSchema.parse(req.body))
          case 'cancel': return core.cancel(req.params.ref,capability)
          case 'verify': return core.verify(req.params.ref,capability)
          case 'read': return core.read(req.params.ref,capability)
        }
      })
      const active='current' in view ? view.current : view
      if (active?.target_type==='cart' && active.status==='settled' && active.receipt?.order_id) {
        const purchases=checkoutPurchaseSummary(await checkoutPurchases(req.scope,active.receipt.order_id))
        if (purchases.length) active.receipt.tracking_purchases=purchases
      }
      return res.status('status' in view && ['created','capturing'].includes(view.status)?202:200).json(view)
    } catch (e) {
      if (e instanceof AccountError && e.status===429) {
        res.setHeader('Retry-After',String(e.retryAfter??60))
        return res.status(429).json({code:'RATE_LIMITED'})
      }
      if (e instanceof PaymentError || e instanceof CheckoutError) return res.status(e.status).json({code:e.code})
      if (e instanceof CustomizationError) return res.status(e.httpStatus).json({code:e.code})
      if (e instanceof ContractValidationError || (e instanceof Error && e.name==='ZodError'))
        return res.status(422).json({code:'INVALID_PAYMENT_REQUEST'})
      if (e instanceof Error && 'type' in e && e.type==='not_found') return res.status(404).json({code:'PAYMENT_NOT_FOUND'})
      return res.status(503).json({code:'PAYMENT_UNAVAILABLE'})
    }
  }
}

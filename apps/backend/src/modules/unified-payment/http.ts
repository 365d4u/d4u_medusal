import type { MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { unifiedConfirmSchema, unifiedCreateSchema, unifiedResolveSchema, ContractValidationError } from '../../shared/contracts'
import { CustomizationError } from '../customization/store'
import { withGatewayBudget } from '../payment-shared/gateway-budget'
import { CheckoutError } from '../storefront-checkout/database'
import { paymentCore } from './runtime'
import { PaymentError } from './types'

type Operation='resolve'|'create'|'read'|'confirm'|'cancel'|'verify'
export function paymentEndpoint(operation:Operation) {
  return async (req:MedusaStoreRequest,res:MedusaResponse)=>{
    res.setHeader('Cache-Control','private, no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    try {
      const core=paymentCore(req.scope,req)
      const capability=req.get('x-unified-payment-capability')??''
      const view=await withGatewayBudget(async()=>{
        switch (operation) {
          case 'resolve': return core.resolve(unifiedResolveSchema.parse(req.body))
          case 'create': return core.create(unifiedCreateSchema.parse(req.body),req.get('Idempotency-Key')??'')
          case 'confirm': return core.confirm(unifiedConfirmSchema.parse(req.body))
          case 'cancel': return core.cancel(req.params.ref,capability)
          case 'verify': return core.verify(req.params.ref,capability)
          case 'read': return core.read(req.params.ref,capability)
        }
      })
      return res.status('status' in view && ['created','capturing'].includes(view.status)?202:200).json(view)
    } catch (e) {
      if (e instanceof PaymentError || e instanceof CheckoutError) return res.status(e.status).json({code:e.code})
      if (e instanceof CustomizationError) return res.status(e.httpStatus).json({code:e.code})
      if (e instanceof ContractValidationError || (e instanceof Error && e.name==='ZodError'))
        return res.status(422).json({code:'INVALID_PAYMENT_REQUEST'})
      if (e instanceof Error && 'type' in e && e.type==='not_found') return res.status(404).json({code:'PAYMENT_NOT_FOUND'})
      return res.status(503).json({code:'PAYMENT_UNAVAILABLE'})
    }
  }
}

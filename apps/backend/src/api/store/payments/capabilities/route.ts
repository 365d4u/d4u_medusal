import type { MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { enabled } from '../../../../modules/unified-payment/types'

export function GET(_req:MedusaStoreRequest,res:MedusaResponse) {
  res.setHeader('Cache-Control','private, no-store')
  return res.json({version:1,invoice:enabled('invoice'),card:enabled('payment_card'),cart:enabled('cart')})
}

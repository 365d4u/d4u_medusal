import { paymentIp } from './client-ip'
import type { AuthenticatedMedusaRequest, MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { parseStorefrontCheckoutAttemptInput, StorefrontInputError } from '../shared/contracts'
import { checkoutPurchases } from './tracking/native'
import type { PurchaseSignal, StorefrontCheckoutAttemptView } from '../shared/contracts'
import { byRef, confirmStorefrontReturn, createAttempt, completeAttempt, readAttempt, readPreparedAttempt, cancelCheckoutAttempt } from '../modules/storefront-checkout/attempts'
import { checkoutNative } from '../modules/storefront-checkout/cart'
import { CheckoutError, withCartLock } from '../modules/storefront-checkout/database'
import { database } from '../modules/payment-shared/security'

// Preserve the complete set of event IDs in the signed receipt cookie. Only
// item detail is optional when the serialized summary exceeds its budget.
export function checkoutPurchaseSummary(purchases: PurchaseSignal[]) {
  if (JSON.stringify(purchases).length <= 1500) return purchases
  const compact = purchases.map(purchase=>({...purchase,content_ids:[]}))
  return JSON.stringify(compact).length <= 1500 ? compact : []
}

export function checkoutEndpoint(operation: 'create'|'read'|'recover'|'complete'|'cancel'|'return') {
  return async (req: MedusaStoreRequest, res: MedusaResponse) => {
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    try {
      const channels = req.publishable_key_context?.sales_channel_ids
      if (!channels?.length) throw new CheckoutError(403,'SALES_CHANNEL_REQUIRED')
      const caller = {channels,actor:/^Bearer\s+/i.test(req.headers?.authorization ?? '') ? (req as AuthenticatedMedusaRequest).auth_context?.actor_id : undefined,ip:paymentIp(req),
        capability:req.get('x-d4u-checkout-capability')}
      const native = checkoutNative(req.scope)
      const db = database(process.env.DATABASE_URL!)
      const secret = process.env.COOKIE_SECRET
      if (!secret) throw new Error('Checkout configuration unavailable')
      const respond = async (view: StorefrontCheckoutAttemptView, status = 200) => {
        if (view.state === 'completed' && view.order) {
          const purchases = checkoutPurchaseSummary(await checkoutPurchases(req.scope,view.order.id))
          if (purchases.length) view.order.tracking_purchases = purchases
        }
        return res.status(status).json(view)
      }
      if (operation === 'return') {
        if (!req.get('x-publishable-api-key')) throw new CheckoutError(403,'SALES_CHANNEL_REQUIRED')
        return res.status(200).json(await confirmStorefrontReturn(db,native,req.body,channels,secret))
      }
      if (operation === 'create') {
        const input = parseStorefrontCheckoutAttemptInput(req.body)
        const result = await withCartLock(input.cart_id,work=>createAttempt(work,native,input,req.get('idempotency-key') ?? '',caller,secret))
        return respond(result,201)
      }
      if (operation === 'read') return respond(await readAttempt(db,native,req.params.ref,caller,secret))
      if (operation === 'recover') {
        const cartId = req.query?.cart_id
        if (typeof cartId !== 'string' || !/^[A-Za-z0-9_-]{4,128}$/.test(cartId))
          throw new CheckoutError(400,'INVALID_INPUT')
        return respond(await readPreparedAttempt(db,native,cartId,caller,secret))
      }
      if (req.body && Object.keys(req.body).length) throw new CheckoutError(400,'INVALID_INPUT')
      const row = await byRef(db,req.params.ref,caller)
      const act = operation==='cancel' ? cancelCheckoutAttempt : completeAttempt
      return respond(await withCartLock(row.cart_id,work=>act(work,native,req.params.ref,caller,secret)))
    } catch (err) {
      if (err instanceof StorefrontInputError) return res.status(400).json({code:'INVALID_INPUT'})
      if (err instanceof CheckoutError) return res.status(err.status).json({code:err.code,...(operation!=='return' && err.cart_revision && {cart_revision:err.cart_revision})})
      req.scope.resolve('logger').error('Storefront checkout unavailable')
      return res.status(503).json({code:'CHECKOUT_UNAVAILABLE'})
    }
  }
}

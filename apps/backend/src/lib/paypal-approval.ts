import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Modules } from '@medusajs/framework/utils'
import { database } from '../modules/payment-shared/security'
import { recoverPayPalAttempt } from '../modules/storefront-checkout/attempts'
import { checkoutNative } from '../modules/storefront-checkout/cart'
import { customIntentNumber, customPaymentWebhook } from './custom-payment-webhooks'
import { completeInvoicePayment, invoiceForSession } from './invoices'

export async function approvedPayPalWebhook(req: MedusaRequest, res: MedusaResponse, event: any) {
  res.setHeader('Cache-Control','no-store')
  const orderId = event.resource?.id
  if (typeof orderId!=='string' || !/^[A-Za-z0-9_-]{1,128}$/.test(orderId))
    return res.status(422).json({code:'UNVERIFIED_PAYMENT'})
  try {
    const db = database(process.env.DATABASE_URL!)
    // This lookup only chooses the verifier. Both use their original merchant config.
    let no = event.resource?.purchase_units?.[0]?.custom_id
    if (no == null) {
      const {rows} = await db.query(`SELECT intent_no FROM d4u_custom_payment_intent
        WHERE provider_session_id=$1 AND deleted_at IS NULL LIMIT 2`,[orderId])
      if (rows.length===1) no=rows[0].intent_no
    }
    if (customIntentNumber(no)) return await customPaymentWebhook(req,res,'paypal',no,event)
    const service = req.scope.resolve(Modules.PAYMENT)
    const result = await service.getWebhookActionAndData({provider:'paypal_paypal',
      payload:{data:event,rawData:req.rawBody ?? '',headers:req.headers}})
    const sessionId = result.data?.session_id
    if (result.action==='authorized' && sessionId) {
      const {rows:[attempt]} = await db.query(`SELECT cart_id FROM d4u_storefront_checkout_attempt
        WHERE payment_session_id=$1 AND deleted_at IS NULL`,[sessionId])
      if (attempt) await recoverPayPalAttempt(checkoutNative(req.scope),attempt.cart_id,sessionId,orderId)
      else {
        const invoice = await invoiceForSession(req.scope,sessionId)
        if (invoice) await completeInvoicePayment(req.scope,invoice,{paypalSession:sessionId,orderId})
      }
    }
    return res.type('text/plain').send('OK')
  } catch {
    // Retry unavailable verification/workflows without logging a payload or token.
    console.warn(JSON.stringify({event:'paypal_approval_unconfirmed'}))
    return res.status(503).json({code:'CONFIRMATION_UNAVAILABLE'})
  }
}

import { defineMiddlewares, authenticate, type MedusaRequest, type MedusaResponse } from "@medusajs/framework/http"
import { customIntentNumber, customPaymentWebhook } from '../lib/custom-payment-webhooks'
import express from "express"
import { requireFeishuAccess } from '../lib/feishu-middleware'
import { crmIntegrationAccess, adminIntegrationAccess } from '../lib/crm-integration-auth'
import { limitPaymentReturns } from '../lib/payment-return-limit'

const privateStoreHeaders: express.RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Referrer-Policy','no-referrer')
  next()
}
const protectCustomOrderFields: express.RequestHandler = (req, res, next) => {
  const fields = req.query.fields
  if (fields !== undefined && (typeof fields !== 'string' || /d4u_(?:custom|crm)_|custom_orders?\b|crm_(?:contact_id|conversation_id|agent_id|channel)\b/i.test(fields))) {
    res.status(400).json({ code: 'INVALID_FIELDS', message: 'Unsupported Store fields' })
    return
  }
  next()
}

export default defineMiddlewares({ routes: [
  { matcher: '/', middlewares: [crmIntegrationAccess] },
  { matcher: '/wp-json/cus365d/v1/*', bodyParser: {sizeLimit:'256kb'}, middlewares: [express.urlencoded({extended:false,limit:'256kb'})] },
  { matcher: '/admin/store-management/*', bodyParser: {sizeLimit:'10mb'} },
  { matcher: '/store/review-media', bodyParser: false, middlewares: [express.raw({type:'application/octet-stream',limit:'10mb'})] },
  { matcher: '/store/review-video-upload', method: 'POST', bodyParser: {sizeLimit:'4kb'} },
  { matcher: '/admin/r2-video-upload', method: 'POST', bodyParser: {sizeLimit:'4kb'} },
  { matcher: '/store/staff/*', middlewares: [authenticate('invoice_staff',['bearer']),requireFeishuAccess] },
  { matcher: '/admin/*', middlewares: [adminIntegrationAccess] },
  { matcher: /^\/store\/(?!(?:custom-orders|payment-cards)(?:\/|$)).*$/i, middlewares: [protectCustomOrderFields] },
  { matcher: /^\/store\/(?:custom-orders|payment-cards)(?:\/|$)/, middlewares: [privateStoreHeaders] },
  { matcher: '/store/payment-cards/returns/confirm', method: 'POST', bodyParser: { sizeLimit: '2kb' }, middlewares: [privateStoreHeaders, limitPaymentReturns] },
  { matcher: '/store/custom-orders/payment-intents/:id/capture', method: 'POST', middlewares: [authenticate('customer',['bearer'])] },
  { matcher: /^\/store\/custom-orders(?:\/[^/]+(?:\/(?:payments|payment-intents|artifacts\/[^/]+\/review))?)?\/?$/, middlewares: [authenticate('customer',['bearer'])] },
  { matcher: '/hooks/payment/paypal_paypal', method: 'POST', middlewares: [async (req: MedusaRequest, res: MedusaResponse, next) => {
    const event = req.body as any
    const no = event?.resource?.custom_id
    if (event?.event_type !== 'PAYMENT.CAPTURE.COMPLETED' || !customIntentNumber(no)) return next()
    await customPaymentWebhook(req, res, 'paypal', no, event)
  }] },
  { matcher: "/webhooks/oceanpayment", bodyParser: false, middlewares: [express.raw({ type: "*/*", limit: "128kb" })] },
  { matcher: "/store/customers/me/legacy-orders", middlewares: [authenticate("customer",["session","bearer"])] },
  { matcher: "/store/customers/me/wishlist", middlewares: [authenticate("customer",["session","bearer"])] },
] })

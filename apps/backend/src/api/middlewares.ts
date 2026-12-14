import { authorize } from '@medusajs/framework/http'
import { PolicyOperation } from '@medusajs/framework/utils'
import { nativeOrderPaths, protectNativeOrders } from '../lib/native-order-boundary'
import { consumeNativeNotice } from '../lib/native-payment-webhooks'
import { requireCartAccess, verifyCartCreationChannel, validateCartBearer, protectCartMetadata, protectSessionProjection } from '../lib/storefront-cart-access'
import { defineMiddlewares, authenticate, type MedusaRequest, type MedusaResponse } from "@medusajs/framework/http"
import { customIntentNumber, customPaymentWebhook } from '../lib/custom-payment-webhooks'
import { limitNativePasswordByEmail, validateAccountAccess, rejectWordpressLogin } from '../lib/account-http'
import express from "express"
import { requireFeishuAccess } from '../lib/feishu-middleware'
import { crmIntegrationAccess, adminIntegrationAccess } from '../lib/crm-integration-auth'
import { authenticateStaffIam, guardPassword, legacyFeishu, logoutOnNativeSessionDelete } from '../modules/staff-iam/http'
import { limitPaymentReturns } from '../lib/payment-return-limit'

const privateAccountHeaders: express.RequestHandler = (_req,res,next) => {
  res.setHeader('Cache-Control','private, no-store, max-age=0')
  res.setHeader('Pragma','no-cache')
  next()
}
const privateStoreHeaders: express.RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Referrer-Policy','no-referrer')
  next()
}
const protectCustomOrderFields: express.RequestHandler = (req, res, next) => {
  const fields = req.query.fields
  if (fields !== undefined && (typeof fields !== 'string' || /d4u_(?:custom|crm|customer)_|custom_orders?\b|crm_(?:contact_id|conversation_id|agent_id|channel)\b/i.test(fields))) {
    res.status(400).json({ code: 'INVALID_FIELDS', message: 'Unsupported Store fields' })
    return
  }
  next()
}

// Parse Woo writes only after checking the feature flag. Keep shared order GETs
// available to existing Woo service consumers even when mobile is disabled.
const mobileEnabled: express.RequestHandler = (_req, res, next) => {
  if (process.env.WOO_MOBILE_ENABLED === 'true') return next()
  res.setHeader('Cache-Control', 'private, no-store')
  res.status(404).json({ code: 'rest_no_route', message: 'No route was found.', data: { status: 404 } })
}
const mobileForms = [
  mobileEnabled,
  express.urlencoded({ extended: false, limit: '8kb', inflate: false }),
  express.json({ limit: '8kb', inflate: false }),
]

export default defineMiddlewares({ routes: [
  { matcher: '/', middlewares: [crmIntegrationAccess] },
  { matcher: '/store/carts', middlewares: [validateCartBearer] },
  { matcher: '/store/carts/:id', middlewares: [requireCartAccess('path')] },
  { matcher: '/store/carts', method:'POST', middlewares: [verifyCartCreationChannel] },
  { matcher: '/store/shipping-options', method:'GET', middlewares: [validateCartBearer,requireCartAccess('query')] },
  { matcher: '/store/shipping-options/:id/calculate', method:'POST', middlewares: [validateCartBearer,requireCartAccess('body')] },
  { matcher: '/store/payment-collections', method:'POST', middlewares: [validateCartBearer,requireCartAccess('body')] },
  { matcher: '/store/checkout/attempts', method: 'POST', middlewares: [validateCartBearer] },
  { matcher: /^\/store\/carts(?:\/[^/]+)?\/?$/i, method: 'POST', middlewares: [protectCartMetadata] },
  { matcher: '/auth/customer/customer-emailpass', method: ['GET','POST'], middlewares: [limitNativePasswordByEmail] },
  { matcher: '/auth/customer/wordpress', method: ['GET','POST'], middlewares: [limitNativePasswordByEmail,rejectWordpressLogin] },
  // Only the server-side history importer can establish WordPress provenance.
  { matcher: /^\/store\/customers(?:\/me)?\/?$/i, method: 'POST', middlewares: [
    (req,res,next) => {
      const metadata = (req.body as { metadata?: Record<string,unknown> } | undefined)?.metadata
      if (metadata && (Object.hasOwn(metadata,'legacy_id') || metadata.source === 'wordpress')) {
        res.status(400).json({ code:'INVALID_INPUT' })
        return
      }
      next()
    },
  ] },
  { matcher: '/auth/token/refresh', method: 'POST', middlewares: [
    authenticate('*',['session','bearer'],{ allowUnregistered: true, requireMfa: false }),validateAccountAccess(true),
  ] },
  { matcher: '/auth/session', method: 'POST', middlewares: [
    validateAccountAccess(),
    (req, res, next) => {
      const claims = 'auth_context' in req ? req.auth_context : undefined
      if (claims && typeof claims === 'object' && 'd4u_account_access' in claims && claims.d4u_account_access === true) {
        res.status(403).json({ code: 'ACCOUNT_REFRESH_REQUIRED' })
        return
      }
      next()
    },
  ] },
  // Regex matcher runs before Medusa's core DELETE /auth/session session guard so cookie-only IAM sessions can log out cleanly.
  { matcher: /^\/auth\/session\/?$/i, method: 'DELETE', middlewares: [logoutOnNativeSessionDelete] },
  { matcher: '/xmlrpc.php', method: 'POST', bodyParser: false, middlewares: [
    mobileEnabled, express.text({ type: ['text/xml','application/xml'], limit: '8kb', inflate: false }),
  ] },
  { matcher: '/wp-login.php', method: 'POST', bodyParser: false, middlewares: mobileForms },
  { matcher: '/wp-admin', method: 'POST', bodyParser: false, middlewares: mobileForms },
  { matcher: '/wp-admin/authorize-application.php', method: 'POST', bodyParser: false, middlewares: mobileForms },
  { matcher: '/wp-json/wp/v2/users/me/application-passwords', method: 'POST', bodyParser: false, middlewares: mobileForms },
  { matcher: /^\/wp-json\/wc\/v3\/orders(?:\/[^/]+)?\/?$/i, method: ['POST','PUT'], bodyParser: false,
    middlewares: [mobileEnabled, express.json({ limit: '96kb', inflate: false })] },
  { matcher: '/wp-json/cus365d/v1/*', bodyParser: {sizeLimit:'256kb'}, middlewares: [express.urlencoded({extended:false,limit:'256kb'})] },
  { matcher: '/admin/store-management/*', bodyParser: {sizeLimit:'10mb'} },
  { matcher: '/store/review-media', bodyParser: false, middlewares: [express.raw({type:'application/octet-stream',limit:'10mb'})] },
  { matcher: '/store/review-video-upload', method: 'POST', bodyParser: {sizeLimit:'4kb'} },
  { matcher: '/admin/r2-video-upload', method: 'POST', bodyParser: {sizeLimit:'4kb'} },
  { matcher: '/store/staff/*', middlewares: [authenticate('invoice_staff',['bearer']),requireFeishuAccess] },
  { matcher: '/admin/*', middlewares: [authenticateStaffIam, adminIntegrationAccess] },
  { matcher: '/auth/user/emailpass', method: ['GET','POST'], middlewares: [guardPassword] },
  { matcher: '/api/staff/feishu/*', middlewares: [legacyFeishu] },
  { matcher: '/auth/user/feishu', middlewares: [legacyFeishu] },
  { matcher: '/auth/invoice_staff/feishu', middlewares: [legacyFeishu] },
  { matcher: '/api/internal/iam/session-revoked', method: 'POST', bodyParser: false,
    middlewares: [express.raw({ type: 'application/json', limit: '8kb', inflate: false })] },
  { matcher: /^\/store\/order-center(?:\/.*)?$/i, middlewares: [
    privateAccountHeaders, privateStoreHeaders, authenticate('customer',['bearer']), validateAccountAccess(),
  ] },
  { matcher: /^\/store\/(?!(?:custom-orders|payment-cards|account)(?:\/|$)).*$/i, middlewares: [protectCustomOrderFields] },
  { matcher: /^\/store\/(?:custom-orders|payment-cards)(?:\/|$)/, middlewares: [privateStoreHeaders] },
  { matcher: /^\/store\/(?:carts|payment-collections|orders)(?:\/.*)?$/i, middlewares:[protectSessionProjection] },
  { matcher: '/store/payment-collections/:id/payment-sessions', method:'POST', middlewares:[validateCartBearer,requireCartAccess('collection')] },
  { matcher: '/store/payment-collections/:id/payment-sessions/:session_id', method:'POST', middlewares:[validateCartBearer,requireCartAccess('collection')] },
  { matcher: '/store/payment-cards/returns/confirm', method: 'POST', bodyParser: { sizeLimit: '2kb' }, middlewares: [privateStoreHeaders, limitPaymentReturns] },
  { matcher: /^\/store\/account(?:\/.*)?$/i, bodyParser: { sizeLimit: '24kb' }, middlewares: [privateAccountHeaders] },
  // Prefix middleware runs before the native /customers/me authentication
  // guard, so even an unauthenticated response stays private.
  { matcher: '/store/customers/me/active-cart', middlewares: [
    privateAccountHeaders,authenticate('customer',['bearer']),protectSessionProjection,
  ] },
  { matcher: /^\/store\/customers\/me(?:\/.*)?$/i, middlewares: [validateAccountAccess()] },
  { matcher: /^\/store\/orders(?:\/.*)?$/i, middlewares: [validateAccountAccess()] },
  { matcher: /^\/store\/account\/(?:profile|password|addresses|orders)(?:\/.*)?$/i, middlewares: [authenticate('customer',['bearer']),validateAccountAccess()] },
  // Delegated refunds must retain the native route's RBAC policies.
  { matcher: /^\/admin\/payments\/[^/]+\/refund\/?$/i, method:'POST', middlewares: [
    authorize([{resource:'refund',operation:PolicyOperation.create},{resource:'order',operation:PolicyOperation.update}]),
  ] },
  { matcher: nativeOrderPaths, middlewares: [protectNativeOrders] },
  { matcher: '/store/account/auth/logout', method: 'POST', middlewares: [
    (req, res, next) => {
      const input = req.body as { all_devices?: boolean; current_device?: boolean } | undefined
      return input?.all_devices === true || input?.current_device === true ? authenticate('customer',['bearer'])(req,res,next) : next()
    },
    validateAccountAccess(),
  ] },
  { matcher: '/store/custom-orders/payment-intents/:id/capture', method: 'POST', middlewares: [authenticate('customer',['bearer']),validateAccountAccess()] },
  { matcher: /^\/store\/custom-orders(?:\/[^/]+(?:\/(?:payments|payment-intents|artifacts\/[^/]+\/review))?)?\/?$/, middlewares: [authenticate('customer',['bearer']),validateAccountAccess()] },
  { matcher: '/hooks/payment/paypal_paypal', method: 'POST', middlewares: [async (req: MedusaRequest, res: MedusaResponse, next) => {
    const event = req.body as any
    const no = event?.resource?.custom_id
    if (event?.event_type !== 'PAYMENT.CAPTURE.COMPLETED') return next()
    if (customIntentNumber(no)) {
      await customPaymentWebhook(req, res, 'paypal', no, event)
      return
    }
    if (typeof no!=='string' || !no.startsWith('payses_')) return next()
    try {
      await consumeNativeNotice(req,'paypal_paypal',event,req.rawBody ?? '')
      res.type('text/plain').send('OK')
    } catch {
      res.status(503).json({code:'CONFIRMATION_UNAVAILABLE'})
    }
  }] },
  { matcher: "/webhooks/oceanpayment", bodyParser: false, middlewares: [express.raw({ type: "*/*", limit: "128kb" })] },
  { matcher: "/store/customers/me/legacy-orders", middlewares: [authenticate("customer",["session","bearer"])] },
  { matcher: "/store/customers/me/wishlist", middlewares: [authenticate("customer",["session","bearer"])] },
] })

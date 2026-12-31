import { randomUUID } from 'node:crypto'
import { hubPath, requireMarketingHubAuth } from '../lib/marketing-hub/auth'
import { errorHandler } from '@medusajs/framework/http'
import { withGatewayBudget } from '../modules/payment-shared/gateway-budget'
import { paymentFailure } from '../lib/payment-alerts'
import { staffAudit } from '../lib/staff-audit'
import { paypalException, paypalEventCapture } from '../modules/paypal/events'
import { database as paymentDatabase } from '../modules/payment-shared/security'
import { paypalReference, unifiedWebhook } from '../modules/unified-payment/webhooks'
import { approvedPayPalWebhook } from '../lib/paypal-approval'
import { wooMobileMiddlewares } from '../compat/woo-mobile/middlewares'
import { authorize } from '@medusajs/framework/http'
import { PolicyOperation } from '@medusajs/framework/utils'
import { nativeOrderPaths, protectNativeOrders } from '../lib/native-order-boundary'
import { consumeNativeNotice } from '../lib/native-payment-webhooks'
import { requireCartAccess, verifyCartCreationChannel, validateCartBearer, protectCartMetadata, protectSessionProjection } from '../lib/storefront-cart-access'
import { defineMiddlewares, authenticate, type MedusaRequest, type MedusaResponse } from "@medusajs/framework/http"
import { customIntentNumber, customPaymentWebhook } from '../lib/custom-payment-webhooks'
import { limitNativePasswordByEmail, limitSelfServeDeposits, validateAccountAccess, rejectWordpressLogin } from '../lib/account-http'
import express from "express"
import { requireFeishuAccess } from '../lib/feishu-middleware'
import { crmIntegrationAccess, adminIntegrationAccess } from '../lib/crm-integration-auth'
import { authenticateStaffIam, guardPassword, legacyFeishu, logoutOnNativeSessionDelete } from '../modules/staff-iam/http'
import { limitPaymentReturns } from '../lib/payment-return-limit'
import { limitProgress } from '../lib/order-progress-http'
import { limitTrackingIp } from '../lib/tracking/store-http'
import { readSmsConsent } from '../lib/sms-consent-http'
import { allowReviewMediaRelay } from '../lib/media-storage'
import { storeReviewScope } from '../lib/feedback-access'
import { protectGenericProduct } from '../lib/generic-custom-product'
import { validateNativeProductVideos } from '../lib/admin-product-video'
import { guardNativeProductStatus } from '../lib/admin-product-status'
import { catalogAccess, requireCliStaffAuth } from '../lib/catalog-cli/auth'
import { requirePdsOrderMedia } from '../lib/pds-order-media-http'
import { guardLanding, guardCategory } from '../lib/landing-preview'
import { guardPreview } from '../lib/storefront-preview'

const reviewMediaBytes = express.raw({ type:'application/octet-stream', limit:'10mb', inflate:false })
const imageUploadJson = express.json({ limit:'4kb', inflate:false })
const progressJson = express.json({ limit:'2kb', inflate:false })
const readProgress: express.RequestHandler = (req,res,next) => {
  res.setHeader('Cache-Control','private, no-store')
  res.setHeader('Referrer-Policy','no-referrer')
  progressJson(req,res,error => {
    // Parser errors may contain raw bearer credentials.
    if (!error) return next()
    res.status(error.status === 413 ? 413 : 400).json({code:'INVALID_BODY'})
  })
}

const customerBearer = authenticate('customer',['bearer'])
function reviewAuth(methods: ('bearer'|'session')[], allowGuest: (body:unknown)=>boolean): express.RequestHandler {
  const required = authenticate('customer',methods)
  const optional = authenticate('customer',methods,{ allowUnauthenticated:true, requireMfa:true })
  return (req,res,next) => {
    // Explicit credentials must trigger a 401 on failure, even alongside a valid cookie.
    if (req.headers?.authorization !== undefined) return customerBearer(req,res,next)
    // Store-wide auth may already have populated a session identity. Recheck it against this route's methods.
    if (('auth_context' in req && req.auth_context) || !allowGuest(req.body)) return required(req,res,next)
    return optional(req,res,next)
  }
}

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
const rejectNativeCustomerRegistration: express.RequestHandler = (_req,res) => {
  res.status(410).json({
    code: 'NATIVE_CUSTOMER_REGISTRATION_DISABLED',
    message: 'Use /store/account/auth/otp/request or /store/account/auth/google/challenge to sign up.',
  })
}
const protectCustomOrderFields: express.RequestHandler = (req, res, next) => {
  const fields = req.query.fields
  if (fields !== undefined && (typeof fields !== 'string' || /d4u_(?:custom|crm|customer)_|custom_orders?\b|crm_(?:contact_id|conversation_id|agent_id|channel)\b/i.test(fields))) {
    res.status(400).json({ code: 'INVALID_FIELDS', message: 'Unsupported Store fields' })
    return
  }
  next()
}

const defaultError = errorHandler()
export default defineMiddlewares({
  errorHandler(error,req,res,next) {
    // JSON parser errors can include fragments of the unsigned request.
    if (/^\/webhooks\/tracking\/crm-inquiry\/?$/i.test(req.originalUrl.split('?')[0])) {
      res.status(!process.env.MEDUSA_TRACKING_WEBHOOK_SECRET?.trim() ? 401 : error.status===413 ? 413 : 400).json({ok:false})
      return
    }
    if (/^\/(?:store\/tracking\/behavior|admin\/(?:catalog-cli\/)?tracking\/inquiry-summary)\/?(?:\?|$)/i.test(req.originalUrl)) {
      const status = error.status>=400 && error.status<500 ? error.status : 500
      res.status(status).json({code:status===403 ? 'FORBIDDEN' : status===401 ? 'AUTH_REQUIRED' :
        status===500 ? 'TRACKING_UNAVAILABLE' : req.method==='GET' ? 'UNSUPPORTED_FILTER' : 'INVALID_BEHAVIOR'})
      return
    }
    if (/^\/admin\/catalog-cli\/pay(?:\/|$)/i.test(req.originalUrl.split('?')[0])) {
      staffAudit(req,res,()=>{})
      const status = error.status===413 ? 413 : error.status>=400 && error.status<500 ? 400 : 500
      res.status(status).json({
        ok:false, request_id:randomUUID(),
        code:status===413 ? 'PAYLOAD_TOO_LARGE' : status===500 ? 'INTERNAL_ERROR' : 'INVALID_BODY',
        message:status===413 ? 'Request payload exceeds 64kb limit.' : status===500 ? 'Pay CLI request failed.' : 'Invalid JSON request body.',
        retryable:status===500,
        next_action:status===500 ? 'Retry or verify state with d4u pay get.' : 'Fix the request payload and retry.',
      })
      return
    }
    if (!hubPath.test(req.originalUrl.split('?')[0])) return void defaultError(error,req,res,next)
    // Parser errors precede route middleware and may carry the entire original body.
    staffAudit(req,res,()=>{})
    if (process.env.MARKETING_HUB_S2S_ENABLED!=='true') {
      res.status(503).json({code:'MARKETING_HUB_DISABLED'})
      return
    }
    const status = error.status===413 ? 413 : error.status>=400 && error.status<500 ? 400 : 500
    res.status(status).json({code:status===500 ? 'MARKETING_HUB_ERROR' : 'INVALID_BODY'})
  },
  routes: [
  { matcher: '/webhooks/comms/telnyx', method:'POST', bodyParser:{preserveRawBody:true,sizeLimit:'128kb'} },
  { matcher: '/webhooks/comms/crm-status', method:'POST', bodyParser:{preserveRawBody:true,sizeLimit:'128kb'} },
  { matcher: '/webhooks/tracking/crm-inquiry', method:'POST', bodyParser:{preserveRawBody:true,sizeLimit:'128kb'} },
  { matcher: hubPath, method:['POST','PUT','DELETE','GET'], bodyParser:{preserveRawBody:true,sizeLimit:'1mb'} },
  { matcher: hubPath, middlewares:[requireMarketingHubAuth] },
  { matcher: /^\/(?:store\/(?:payment-cards|custom-orders|invoices|checkout|payment-collections)|hooks\/payment|webhooks)(?:\/|$)/i,
    middlewares: [(req:MedusaRequest,res:MedusaResponse,next)=>{
      if (/^\/(?:hooks\/payment|webhooks\/(?:oceanpayment|woo-legacy))/.test(req.originalUrl)) {
        const channel=req.originalUrl.split('?')[0].includes('paypal')?'paypal':'ocean'
        res.once('finish',()=>{ if (res.statusCode>=500) paymentFailure('webhook_5xx',channel) })
      }
      return withGatewayBudget(()=>next())
    }] },
  { matcher: /^\/store\/internal\/landing-preview.*$/i, bodyParser: false, middlewares: [guardLanding] },
  { matcher: '/store/internal/landing-preview/exchange', method: 'POST',
    middlewares: [express.json({ limit: '2kb', inflate: false })] },
  { matcher: /^\/store\/internal\/category-preview.*$/i, bodyParser: false, middlewares: [guardCategory] },
  { matcher: '/store/internal/category-preview/exchange', method: 'POST',
    middlewares: [express.json({ limit: '2kb', inflate: false })] },
  { matcher: '/internal/order-progress-links', method:'POST', bodyParser:{sizeLimit:'16kb'} },
  { matcher: '/internal/order-progress-links/:id/revoke', method:'POST', bodyParser:{sizeLimit:'2kb'} },
  { matcher: '/admin/order-progress', method:'POST', bodyParser:{sizeLimit:'16kb'} },
  { matcher: '/admin/order-progress-links', method:'POST', bodyParser:{sizeLimit:'16kb'} },
  { matcher: '/store/track/confirm', method:'POST', bodyParser:false, middlewares:[readProgress,limitProgress] },
  { matcher: '/store/track/resolve', method:'POST', bodyParser:false, middlewares:[
    readProgress, limitProgress,
  ] },
  { matcher: '/internal/croper/stage-media/sync', method: 'POST', bodyParser: { sizeLimit:'512kb' } },
  { matcher: /^\/api\/internal\/storefront-preview.*$/i, bodyParser: false, middlewares: [guardPreview] },
  { matcher: '/api/internal/storefront-preview/exchange', method: 'POST',
    middlewares: [express.json({ limit: '2kb', inflate: false })] },
  { matcher: '/', middlewares: [staffAudit, crmIntegrationAccess] },
  { matcher: '/store/guest-deposits', method: 'POST', bodyParser: false,
    middlewares: [privateStoreHeaders, express.json({ limit: '8kb', inflate: false })] },
  { matcher: '/store/sms-consent', method: 'POST', bodyParser: false, middlewares: [privateStoreHeaders, readSmsConsent] },
  { matcher: '/admin/sms-consent-submissions', method: 'GET', middlewares: [privateStoreHeaders] },
  { matcher: /^\/admin\/(?:catalog-cli\/)?tracking\/inquiry-summary\/?$/i, method:'GET', middlewares:[privateStoreHeaders] },
  { matcher: '/store/tracking/*', method:'POST', bodyParser:{sizeLimit:'32kb'}, middlewares:[privateStoreHeaders,limitTrackingIp,validateCartBearer] },
  { matcher: '/store/carts', middlewares: [validateCartBearer] },
  { matcher: '/store/carts/:id', middlewares: [requireCartAccess('path')] },
  { matcher: '/store/carts', method:'POST', middlewares: [verifyCartCreationChannel] },
  { matcher: '/store/shipping-options', method:'GET', middlewares: [validateCartBearer,requireCartAccess('query')] },
  { matcher: '/store/shipping-options/:id/calculate', method:'POST', middlewares: [validateCartBearer,requireCartAccess('body')] },
  { matcher: '/store/payment-collections', method:'POST', middlewares: [validateCartBearer,requireCartAccess('body')] },
  { matcher: '/store/checkout/attempts/return-confirm', method: 'POST', bodyParser: { sizeLimit: '2kb' }, middlewares: [privateStoreHeaders, limitPaymentReturns] },
  { matcher: '/store/checkout/attempts', method: 'POST', middlewares: [validateCartBearer] },
  { matcher: /^\/store\/carts(?:\/[^/]+)?\/?$/i, method: 'POST', middlewares: [protectCartMetadata] },
  { matcher: '/auth/customer/customer-emailpass', method: ['GET','POST'], middlewares: [limitNativePasswordByEmail] },
  { matcher: '/auth/customer/wordpress', method: ['GET','POST'], middlewares: [limitNativePasswordByEmail,rejectWordpressLogin] },
  // Regex routes run before Medusa's native validators. Match the decoded auth
  // parameters just as Medusa does and leave all other actors/providers alone.
  { matcher: /^\/auth\/(?<actor_type>[^/]+)\/(?<auth_provider>[^/]+)\/register\/?$/i, method: 'POST', middlewares: [
    (req,res,next) => {
      if (req.params.actor_type.toLowerCase() === 'customer' && /^(?:customer-)?emailpass$/i.test(req.params.auth_provider))
        return rejectNativeCustomerRegistration(req,res,next)
      next()
    },
  ] },
  { matcher: /^\/store\/customers\/?$/i, method: 'POST', middlewares: [rejectNativeCustomerRegistration] },
  // Only the server-side history importer can establish WordPress provenance.
  { matcher: /^\/store\/customers\/me\/?$/i, method: 'POST', middlewares: [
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
  ...wooMobileMiddlewares,
  { matcher: '/wp-json/cus365d/v1/*', bodyParser: {sizeLimit:'256kb'}, middlewares: [express.urlencoded({extended:false,limit:'256kb'})] },
  { matcher: '/admin/store-management/*', bodyParser: {sizeLimit:'10mb'} },
  { matcher: '/store/feedback', method: 'POST', middlewares: [
    // The handler permits guests only for newsletters and store reviews.
    reviewAuth(['bearer','session'],()=>true), validateAccountAccess(),
  ] },
  { matcher: '/store/review-media', method: 'POST', bodyParser: false, middlewares: [
    authenticate('customer',['bearer','session']), privateStoreHeaders, validateAccountAccess(),
    // Leave the stream untouched in direct-upload mode. The route returns 410.
    (req,res,next) => allowReviewMediaRelay() ? reviewMediaBytes(req,res,next) : next(),
  ] },
  { matcher: '/store/review-media-upload/*', method: 'POST', bodyParser: false, middlewares: [
    privateStoreHeaders, imageUploadJson, reviewAuth(['bearer'],storeReviewScope), validateAccountAccess(),
  ] },
  { matcher: '/store/review-video-upload', method: 'POST', bodyParser: {sizeLimit:'4kb'}, middlewares: [
    reviewAuth(['bearer','session'],storeReviewScope), validateAccountAccess(),
  ] },
  { matcher: '/admin/r2-video-upload', method: 'POST', bodyParser: {sizeLimit:'4kb'} },
  { matcher: '/admin/r2-media-upload/*', method: 'POST', bodyParser: false, middlewares: [
    privateAccountHeaders, imageUploadJson,
  ] },
  { matcher: '/store/staff/*', middlewares: [authenticate('invoice_staff',['bearer']),requireFeishuAccess] },
  { matcher: '/admin/catalog-cli/*', middlewares: [requireCliStaffAuth, catalogAccess] },
  { matcher: '/admin/catalog-cli/pay/*', method: ['POST'], bodyParser: { sizeLimit: '64kb' } },
  { matcher: /^\/admin\/(?:catalog-cli\/)?tracking\/rules(?:\/(?:validate|preview|publish|rollback))?\/?$/,
    method: ['PUT','POST'], bodyParser: { sizeLimit: '256kb' } },
  { matcher: '/admin/catalog-cli/high-custom-pins/*', method: ['POST','PUT'], bodyParser: { sizeLimit: '1mb' } },
  { matcher: '/admin/catalog-cli/stories/*', method: ['POST','PUT'], bodyParser: { sizeLimit: '2mb' } },
  { matcher: '/admin/catalog-cli/categories/*', method: 'POST', bodyParser: { sizeLimit: '256kb' } },
  { matcher: '/admin/category-preview/handoff', method: 'POST', bodyParser: { sizeLimit: '2kb' } },
  { matcher: '/admin/catalog-cli/landing/*', method: 'POST', bodyParser: { sizeLimit: '128kb' } },
  { matcher: '/admin/landing-preview/handoff', method: 'POST', bodyParser: { sizeLimit: '2kb' } },
  { matcher: '/admin/catalog-cli/media/*', method: 'POST', bodyParser: { sizeLimit: '4kb' } },
  { matcher: '/admin/catalog-cli/banners/media/*', method: 'POST', bodyParser: { sizeLimit: '4kb' } },
  { matcher: '/admin/catalog-cli/reviews/media/*', method: 'POST', bodyParser: { sizeLimit: '4kb' } },
  { matcher: '/admin/catalog-cli/daily/media/*', method: 'POST', bodyParser: { sizeLimit: '4kb' } },
  { matcher: /^\/admin\/unified-orders(?:\/|$)/i, middlewares: [privateAccountHeaders] },
  { matcher: /^\/admin\/customer-profiles(?:\/|$)/i, middlewares: [privateAccountHeaders] },
  { matcher: '/admin/internal/flow-sync/apply-batch', method:'POST', bodyParser:{sizeLimit:'2mb'} },
  // Keep logs under the standard admin IAM + staff grant chain below.
  { matcher: '/admin/order-media/pds-logs', method:'GET', middlewares:[privateAccountHeaders] },
  { matcher: '/admin/order-media/pds-import/*', method:'POST', bodyParser:{sizeLimit:'2mb'},
    middlewares:[authenticateStaffIam,requirePdsOrderMedia] },
  { matcher: /^\/admin(?!\/marketing-hub(?:\/|$)|\/catalog-cli(?:\/|$)|\/order-media\/pds-import\/(?:plan|presign|commit)\/?$|\/internal\/flow-sync\/(?:state|apply-batch|media-transferred)\/?$)(?=\/|$)/i, middlewares: [authenticateStaffIam, adminIntegrationAccess] },
  { matcher: '/admin/products/:id/status', method: 'POST', bodyParser: { sizeLimit: '2kb' } },
  { matcher: '/admin/products/:id/options/:optionId/sync', method: 'POST', bodyParser: { sizeLimit: '64kb' } },
  { matcher: '/admin/products/option-governance/library', method: 'PUT', bodyParser: { sizeLimit: '256kb' } },
  { matcher: '/admin/products/option-governance/merge/preview', method: 'POST', bodyParser: { sizeLimit: '32kb' } },
  { matcher: '/admin/products/option-governance/merge/apply', method: 'POST', bodyParser: { sizeLimit: '32kb' } },
  { matcher: /^\/admin\/products(?:\/[^/]+)?\/?$/i, method: 'POST', middlewares: [protectGenericProduct, validateNativeProductVideos, guardNativeProductStatus] },
  { matcher: '/auth/staff/iam/cli/*', method: 'POST', bodyParser: { sizeLimit: '4kb' } },
  { matcher: '/auth/staff/iam/console/exchange', method: 'POST', bodyParser: { sizeLimit: '4kb' } },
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
  { matcher: /^\/store\/(?:custom-orders|payment-cards)(?:\/.*)?$/i, middlewares: [privateStoreHeaders] },
  { matcher: /^\/store\/(?:carts|payment-collections|orders)(?:\/.*)?$/i, middlewares:[protectSessionProjection] },
  { matcher: '/store/payment-collections/:id/payment-sessions', method:'POST', middlewares:[validateCartBearer,requireCartAccess('collection')] },
  { matcher: '/store/payment-collections/:id/payment-sessions/:session_id', method:'POST', middlewares:[validateCartBearer,requireCartAccess('collection')] },
  { matcher: '/store/payment-cards/:token/payment-intents/:intentId/status', method: 'POST', bodyParser: { sizeLimit: '2kb' }, middlewares: [privateStoreHeaders, limitPaymentReturns] },
  { matcher: '/store/payment-cards/:token/payment-intents/:intentId/dispatch', method: 'POST', bodyParser: { sizeLimit: '2kb' }, middlewares: [privateStoreHeaders, limitPaymentReturns] },
  { matcher: /^\/store\/payments(?:\/.*)?$/i, bodyParser:{sizeLimit:'24kb'}, middlewares:[privateStoreHeaders,validateCartBearer] },
  { matcher: '/store/payments/intents/:ref/verify', method:'POST', middlewares:[limitPaymentReturns] },
  { matcher: '/store/payments/intents/:ref/cancel', method:'POST', middlewares:[limitPaymentReturns] },
  { matcher: '/store/payments/returns/confirm', method:'POST', middlewares:[limitPaymentReturns] },
  { matcher: '/store/payments/intents', method:'POST', middlewares:[limitPaymentReturns] },
  { matcher: '/store/payment-cards/returns/confirm', method: 'POST', bodyParser: { sizeLimit: '2kb' }, middlewares: [privateStoreHeaders, limitPaymentReturns] },
  { matcher: /^\/store\/account(?:\/.*)?$/i, bodyParser: { sizeLimit: '24kb' }, middlewares: [privateAccountHeaders] },
  { matcher: /^\/store\/guest-favorites(?:\/.*)?$/i, bodyParser: { sizeLimit: '2kb' }, middlewares: [privateAccountHeaders] },
  { matcher: '/store/customers/me/wishlist/merge-guest', method: 'POST', bodyParser: { sizeLimit: '2kb' },
    middlewares: [privateAccountHeaders,authenticate('customer',['session','bearer'])] },
  // Prefix middleware runs before the native /customers/me authentication
  // guard, so even an unauthenticated response stays private.
  { matcher: '/store/customers/me/active-cart', middlewares: [
    privateAccountHeaders,authenticate('customer',['bearer']),protectSessionProjection,
  ] },
  { matcher: /^\/store\/customers\/me(?:\/.*)?$/i, middlewares: [validateAccountAccess()] },
  { matcher: /^\/store\/orders(?:\/.*)?$/i, middlewares: [validateAccountAccess()] },
  { matcher: /^\/store\/account\/(?:profile|password|addresses|orders|products|chat-history|chat-session)(?:\/.*)?$/i, middlewares: [authenticate('customer',['bearer']),validateAccountAccess()] },
  { matcher: '/store/account/chat-notice/:token/guest-session', method:'POST', middlewares: [
    authenticate('customer',['bearer'],{allowUnauthenticated:true}),validateAccountAccess(),
  ] },
  { matcher: '/store/account/chat-notice/:token', method:'GET', middlewares: [
    authenticate('customer',['bearer'],{allowUnauthenticated:true}),validateAccountAccess(),
  ] },
  { matcher: '/store/account/studio-orders/:orderNo', method: 'GET', middlewares: [authenticate('customer',['bearer']),validateAccountAccess()] },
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
  { matcher: /^\/store\/custom-orders(?:\/[^/]+(?:\/(?:payments|payment-intents|artifacts\/[^/]+\/review))?)?\/?$/i, middlewares: [authenticate('customer',['bearer']),validateAccountAccess()] },
  // The custom-orders matcher above authenticates the customer and checks session revocation first.
  { matcher: '/store/custom-orders/self-serve-deposit', method: 'POST', bodyParser: { sizeLimit: '8kb' },
    middlewares: [limitSelfServeDeposits] },
  { matcher: '/hooks/payment/paypal_paypal', method: 'POST', bodyParser:{preserveRawBody:true,sizeLimit:'256kb'}, middlewares: [async (req: MedusaRequest, res: MedusaResponse, next) => {
    const event = req.body as any
    try {
      const unified=await paypalReference(event)
      if (unified) {
        await unifiedWebhook(req,res,'paypal',unified,event)
        return
      }
    } catch { res.status(503).json({code:'CONFIRMATION_UNAVAILABLE'});return }
    if (event?.event_type === 'CHECKOUT.ORDER.APPROVED') {
      await approvedPayPalWebhook(req,res,event)
      return
    }
    if (!paypalException(event?.event_type) && !/^PAYMENT\.CAPTURE\.(COMPLETED|PENDING|DENIED|DECLINED)$/.test(event?.event_type)) return next()
    try {
      let no = event.resource?.custom_id
      const related = event.resource?.supplementary_data?.related_ids
      const capture = paypalEventCapture(event)
      if (!no && (related?.order_id || capture)) {
        const {rows} = await paymentDatabase(process.env.DATABASE_URL!).query(`SELECT intent_no FROM d4u_custom_payment_intent
          WHERE (provider_session_id=$1 OR provider_payment_id=$2) AND payment_provider LIKE 'paypal_%'
          AND deleted_at IS NULL LIMIT 2`,[related?.order_id ?? null,capture ?? null])
        if (rows.length===1) no=rows[0].intent_no
      }
      if (customIntentNumber(no)) {
        await customPaymentWebhook(req,res,'paypal',no,event)
        return
      }
      await consumeNativeNotice(req,'paypal_paypal',event,req.rawBody ?? '')
      res.type('text/plain').send('OK')
    } catch {
      res.status(503).json({code:'CONFIRMATION_UNAVAILABLE'})
    }
  }] },
  { matcher: "/webhooks/oceanpayment", bodyParser: false, middlewares: [express.raw({ type: "*/*", limit: "128kb" })] },
  { matcher: "/webhooks/woo-legacy/*", bodyParser: false, middlewares: [express.raw({ type: "*/*", limit: "256kb" })] },
  { matcher: "/store/customers/me/legacy-orders", middlewares: [authenticate("customer",["session","bearer"])] },
  { matcher: "/store/customers/me/wishlist", middlewares: [authenticate("customer",["session","bearer"])] },
] })

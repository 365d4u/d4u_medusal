import { defineMiddlewares, authenticate } from "@medusajs/framework/http"
import express from "express"
import { requireFeishuAccess } from '../lib/feishu-middleware'
import { requireStaffAccess } from '../lib/staff-access'
import { recordStaffInvoiceAction } from '../lib/invoice-staff-activity'
const protectCustomOrderFields: express.RequestHandler = (req, res, next) => {
  const fields = req.query.fields
  if (fields !== undefined && (typeof fields !== 'string' || /d4u_custom_|custom_orders?\b/i.test(fields))) {
    res.status(400).json({ code: 'INVALID_FIELDS', message: 'Unsupported Store fields' })
    return
  }
  next()
}

export default defineMiddlewares({ routes: [
  { matcher: '/wp-json/cus365d/v1/*', bodyParser: {sizeLimit:'256kb'}, middlewares: [express.urlencoded({extended:false,limit:'256kb'})] },
  { matcher: '/admin/store-management/*', bodyParser: {sizeLimit:'10mb'} },
  { matcher: '/store/review-media', bodyParser: false, middlewares: [express.raw({type:'application/octet-stream',limit:'10mb'})] },
  { matcher: '/store/review-video-upload', method: 'POST', bodyParser: {sizeLimit:'4kb'} },
  { matcher: '/admin/r2-video-upload', method: 'POST', bodyParser: {sizeLimit:'4kb'} },
  { matcher: '/store/staff/*', middlewares: [authenticate('invoice_staff',['bearer']),requireFeishuAccess] },
  { matcher: '/admin/*', middlewares: [requireFeishuAccess,requireStaffAccess,recordStaffInvoiceAction] },
  { matcher: /^\/store\/(?:orders|customers)(?:\/.*)?$/i, middlewares: [protectCustomOrderFields] },
  { matcher: /^\/store\/custom-orders(?:\/(?!payment-cards(?:\/|$))[^/]+(?:\/payments)?)?\/?$/, middlewares: [authenticate('customer',['bearer'])] },
  { matcher: "/webhooks/oceanpayment", bodyParser: false, middlewares: [express.raw({ type: "*/*", limit: "128kb" })] },
  { matcher: "/store/customers/me/legacy-orders", middlewares: [authenticate("customer",["session","bearer"])] },
  { matcher: "/store/customers/me/wishlist", middlewares: [authenticate("customer",["session","bearer"])] },
] })

import { defineMiddlewares, authenticate } from "@medusajs/framework/http"
import express from "express"
import { requireFeishuAccess } from '../lib/feishu-middleware'
import { requireStaffAccess } from '../lib/staff-access'
import { recordStaffInvoiceAction } from '../lib/invoice-staff-activity'
export default defineMiddlewares({ routes: [
  { matcher: '/xmlrpc.php', method: 'POST', bodyParser: false, middlewares: [express.text({type:['text/xml','application/xml'],limit:'8kb'})] },
  { matcher: '/wp-login.php', method: 'POST', bodyParser: {sizeLimit:'8kb'}, middlewares: [express.urlencoded({extended:false,limit:'8kb'})] },
  { matcher: '/wp-admin/authorize-application.php', method: 'POST', bodyParser: {sizeLimit:'8kb'}, middlewares: [express.urlencoded({extended:false,limit:'8kb'})] },
  { matcher: '/wp-admin', method: 'POST', bodyParser: {sizeLimit:'8kb'}, middlewares: [express.urlencoded({extended:false,limit:'8kb'})] },
  { matcher: '/wp-json/wp/v2/users/me/application-passwords', method: 'POST', bodyParser: {sizeLimit:'8kb'}, middlewares: [express.urlencoded({extended:false,limit:'8kb'})] },
  { matcher: '/wp-json/wc/v3/orders*', methods: ['POST','PUT'], bodyParser: {sizeLimit:'96kb'} },
  { matcher: '/wp-json/cus365d/v1/*', bodyParser: {sizeLimit:'256kb'}, middlewares: [express.urlencoded({extended:false,limit:'256kb'})] },
  { matcher: '/admin/store-management/*', bodyParser: {sizeLimit:'10mb'} },
  { matcher: '/store/review-media', bodyParser: false, middlewares: [express.raw({type:'application/octet-stream',limit:'10mb'})] },
  { matcher: '/store/review-video-upload', method: 'POST', bodyParser: {sizeLimit:'4kb'} },
  { matcher: '/admin/r2-video-upload', method: 'POST', bodyParser: {sizeLimit:'4kb'} },
  { matcher: '/store/staff/*', middlewares: [authenticate('invoice_staff',['bearer']),requireFeishuAccess] },
  { matcher: '/admin/*', middlewares: [requireFeishuAccess,requireStaffAccess,recordStaffInvoiceAction] },
  { matcher: "/webhooks/oceanpayment", bodyParser: false, middlewares: [express.raw({ type: "*/*", limit: "128kb" })] },
  { matcher: "/store/customers/me/legacy-orders", middlewares: [authenticate("customer",["session","bearer"])] },
  { matcher: "/store/customers/me/wishlist", middlewares: [authenticate("customer",["session","bearer"])] },
] })

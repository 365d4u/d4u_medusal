import { subscribe } from 'node:diagnostics_channel'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { redactPaymentUrlSecrets } from './payment-url-redaction'

const consentPath = /^(?:https?:\/\/[^/?#]+)?\/(?:store\/sms-consent|admin\/sms-consent-submissions|store\/tracking\/behavior|admin\/(?:catalog-cli\/)?tracking\/inquiry-summary)\/?(?:[?#]|$)/i
let registered = false

// Medusa's production formatter reads req.ip directly, before evaluating Morgan
// tokens. Cover early key/auth failures too, which bypass route middleware.
function protectConsentRequest(event: unknown) {
  const { request, response } = event as { request: IncomingMessage; response: ServerResponse }
  if (!consentPath.test(request.url ?? '')) return
  // The limiter and the submission both use accountIp (socket + trusted hops).
  Object.defineProperty(request, 'ip', { configurable: true, value: '-' })
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Referrer-Policy', 'no-referrer')
}

// Medusa uses Morgan for both production and development HTTP logs. Redact at
// token evaluation so auth failures and body-parser errors are covered as well.
export function redactWooUrl(value:unknown){
  if(typeof value!=='string')return '-'
  if (/\/admin\/short-links(?:[/?#]|$)/i.test(value))
    return value.split(/[?#]/,1)[0].replace(/(\/admin\/short-links)\/[^/]+\/[^/]+\/revoke\/?$/i,'$1/:namespace/:code/revoke')
  if (/\/(?:admin\/(?:staff-access|staff\/audit-logs|customer-tools|order-progress(?:-links|-queue)?|customer-profiles|unified-orders|category-preview|landing-preview|catalog-cli)|api\/internal\/storefront-preview|store\/internal\/(?:landing|category)-preview|preview\/(?:landing|category))(?:[/?]|$)/i.test(value))
    return value.split(/[?#]/,1)[0]
  if (consentPath.test(value)) return value.split(/[?#]/, 1)[0]
  if (/\/store\/account\/(?:auth|orders\/unified)(?:[/?]|$)/i.test(value)) return value.split(/[?#]/, 1)[0]
  if (/\/(?:auth\/staff\/iam|api\/staff\/feishu)(?:[/?]|$)/i.test(value)) return value.split(/[?#]/, 1)[0]
  if (/\/(?:wp-admin|wp-login\.php|xmlrpc\.php|wp-json\/wp\/v2\/users\/me)(?:[/?]|$)/i.test(value)) return value.split(/[?#]/, 1)[0]
  const path = redactPaymentUrlSecrets(value)
  return path.replace(/([?&])([^=&#\s]+)=([^&#\s]*)/g,(whole,separator,key)=>{
    let decoded:string;try{decoded=decodeURIComponent(key.replace(/\+/g,' ')).toLowerCase()}catch{return whole}
    const sensitiveSearch = decoded === 'search' && /\/wp-json\/wc\/v3\/orders(?:[/?]|$)/i.test(path)
    return sensitiveSearch || ['consumer_key','consumer_secret'].includes(decoded)?`${separator}${key}=[redacted]`:whole
  })
}
export function registerWooLogRedaction(){
  if (!registered) {
    subscribe('http.server.request.start', protectConsentRequest)
    registered = true
  }
  const morgan=require('morgan')
  morgan.token('url',(req:any)=>redactWooUrl(req.originalUrl||req.url))
  morgan.token('referrer',(req:any)=>consentPath.test(req.originalUrl||req.url) ? '-' : redactWooUrl(req.headers.referer||req.headers.referrer))
  morgan.token('user-agent',(req:any)=>consentPath.test(req.originalUrl||req.url) ? '-' : req.headers['user-agent'])
}

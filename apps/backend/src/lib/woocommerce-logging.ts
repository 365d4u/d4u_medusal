import { redactPaymentUrlSecrets } from './payment-url-redaction'

// Medusa uses Morgan for both production and development HTTP logs. Redact at
// token evaluation so auth failures and body-parser errors are covered as well.
export function redactWooUrl(value:unknown){
  if(typeof value!=='string')return '-'
  if (/\/store\/account\/auth(?:[/?]|$)/i.test(value)) return value.split(/[?#]/, 1)[0]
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
  const morgan=require('morgan')
  morgan.token('url',(req:any)=>redactWooUrl(req.originalUrl||req.url))
  morgan.token('referrer',(req:any)=>redactWooUrl(req.headers.referer||req.headers.referrer))
}

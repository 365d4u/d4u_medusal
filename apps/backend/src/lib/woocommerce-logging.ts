// Medusa uses Morgan for both production and development HTTP logs. Redact at
// token evaluation so auth failures and body-parser errors are covered as well.
export function redactWooUrl(value:unknown){
  if(typeof value!=='string')return '-'
  const path = value.replace(/(\/(?:store\/payment-cards|pay)\/)[^/?#\s]+/gi, '$1[REDACTED]')
  return path.replace(/([?&])([^=&#\s]+)=([^&#\s]*)/g,(whole,separator,key)=>{
    let decoded:string;try{decoded=decodeURIComponent(key.replace(/\+/g,' ')).toLowerCase()}catch{return whole}
    return ['consumer_key','consumer_secret','ref','return_ref','provider_token','token','payerid','payer_id'].includes(decoded)?`${separator}${key}=[redacted]`:whole
  })
}
export function registerWooLogRedaction(){
  const morgan=require('morgan')
  morgan.token('url',(req:any)=>redactWooUrl(req.originalUrl||req.url))
  morgan.token('referrer',(req:any)=>redactWooUrl(req.headers.referer||req.headers.referrer))
}

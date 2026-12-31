import {emailOverride} from './comms/email'
import {contentRecord,managementDb} from './content-record-store'
import {invoiceEmailTemplate} from './invoice-email-template'
import {mailEscape} from './mail-escape'
export {mailEscape}
const bad=(message:string)=>Object.assign(new Error(message),{type:'invalid_data',__isMedusaError:true})
export const EMAIL_DEFAULTS:any={
 invoice:{name:'Invoice / payment link',enabled:true,subject:'Invoice #{{ORDER_ID}}',html:invoiceEmailTemplate,trigger:'Explicit invoice Email field; unpaid invoice only',recipient:'Invoice Email'},
 invoice_copy:{name:'Invoice sent - internal copy',enabled:true,subject:'We sent your invoice #{{ORDER_ID}}',html:'{{CONTENT}}',trigger:'After customer invoice email is accepted',recipient:'Existing environment-specific invoice copy address'},
 paid_notification:{name:'Internal payment success',enabled:true,subject:'Order Pay Success#{{ORDER_ID}}',html:'{{CONTENT}}',trigger:'Verified full capture or verified Klarna or Afterpay invoice approval',recipient:'Existing environment-specific payment notification address'},
 customer_processing_order:{name:'Payment received - customer',enabled:true,subject:'Your 365D4U order has been received!',html:'{{CONTENT}}',trigger:'Verified full payment after customer email activation; excludes manual Paypal Direct',recipient:'Payer email saved at checkout'},
 new_order:{name:'New order',enabled:false,subject:'[365D4U]: New order #{{ORDER_ID}}',html:'<h2>New order #{{ORDER_ID}}</h2>{{CONTENT}}',trigger:'Disabled',recipient:'Store administrator'},
 failed_order:{name:'Failed order - administrator',enabled:false,subject:'[365D4U]: Order #{{ORDER_ID}} has failed',html:'<h2>Order failed: #{{ORDER_ID}}</h2>{{CONTENT}}',trigger:'Disabled',recipient:'Store administrator'},
 customer_failed_order:{name:'Failed order - customer',enabled:false,subject:'Your order at 365D4U was unsuccessful',html:'<h2>Sorry, your order was unsuccessful</h2>{{CONTENT}}',trigger:'Disabled',recipient:'Order billing email'},
 cancelled_order:{name:'Cancelled order',enabled:false,subject:'[365D4U]: Order #{{ORDER_ID}} cancelled',html:'<h2>Order cancelled</h2>{{CONTENT}}',trigger:'Disabled',recipient:'Store administrator'},
 customer_on_hold_order:{name:'On-hold order',enabled:false,subject:'Your 365D4U order #{{ORDER_ID}} is on hold',html:'<h2>Order on hold</h2>{{CONTENT}}',trigger:'Disabled',recipient:'Order billing email'},
 customer_completed_order:{name:'Completed order',enabled:false,subject:'Your 365D4U order is now complete',html:'<h2>Order complete</h2>{{CONTENT}}',trigger:'Disabled',recipient:'Order billing email'},
 customer_refunded_order:{name:'Refunded order',enabled:false,subject:'Your 365D4U order #{{ORDER_ID}} has been refunded',html:'<h2>Refund</h2>{{CONTENT}}',trigger:'Disabled',recipient:'Order billing email'}
}
export async function emailTemplates(){const saved=await contentRecord('settings:email-templates');return {revision:saved?.revision||0,templates:Object.entries(EMAIL_DEFAULTS).map(([id,value]:any)=>({id,...value,...saved?.templates?.find((t:any)=>t.id===id),enabled:value.enabled}))}}
export function validateTemplates(input:any){
 if(!Array.isArray(input.templates)||input.templates.length!==Object.keys(EMAIL_DEFAULTS).length||new Set(input.templates.map((t:any)=>t.id)).size!==input.templates.length)throw bad('Include every email template once.')
 return input.templates.map((t:any)=>{
  const base=EMAIL_DEFAULTS[t.id];if(!base)throw bad('Unknown template.')
  if(t.enabled!==base.enabled)throw bad('The original email enable/disable rules must remain unchanged.')
  if(typeof t.subject!=='string'||!t.subject.trim()||t.subject.length>200||/[\r\n]/.test(t.subject)||typeof t.html!=='string'||t.html.length>100000||/<\s*(script|iframe|object|embed|form)\b|\bon\w+\s*=|javascript\s*:/i.test(t.html))throw bad('Invalid email subject or HTML.')
  const tokens=(t.subject+t.html).matchAll(/\{\{([^}]+)\}\}/g);for(const token of tokens)if(!['ORDER_ID','PAY_URL','PRICE','PRODUCT','NOTE','SITE_URL','EMAIL','AMOUNT','CONTENT'].includes(token[1]))throw bad('Unknown placeholder: '+token[1])
  return {id:t.id,enabled:base.enabled,subject:t.subject,html:t.html}
 })
}
export function renderMailTemplate(template:any,values:any,content=''){
 const replace=(s:string,html:boolean)=>s.replace(/\{\{([A-Z_]+)\}\}/g,(_:string,k:string)=>k==='CONTENT'?(html?content:''):html?mailEscape(values[k]):String(values[k]??''))
 return {subject:replace(template.subject,false),html:replace(template.html,true)}
}
export async function customizedMail(id:string,values:any,fallback:any){
 const override=await emailOverride(id,values,fallback)
 if(override)return override
 const saved=await contentRecord('settings:email-templates'),t=saved?.templates?.find((t:any)=>t.id===id);return t?{...fallback,...renderMailTemplate(t,values,fallback.html)}:fallback}
export async function listEmailLog(query:any){
 const limit=Math.min(100,Math.max(1,Number(query.limit)||25)),offset=Math.max(0,Number(query.offset)||0),q=String(query.q||'').slice(0,200),state=String(query.state||'')
 const cte=`WITH emails AS(SELECT id,key,created_at,updated_at,CASE WHEN key LIKE 'invoice-mail:%' THEN 'Invoice' WHEN payload->>'channel'='afterpay_approved_email' THEN 'Afterpay approved - internal'
    WHEN payload->>'channel'='afterpay_failed_email' THEN 'Afterpay failed - internal' WHEN payload->>'channel'='klarna_approved_email' THEN 'Klarna approved - internal'
    WHEN payload->>'channel'='klarna_failed_email' THEN 'Klarna failed - internal'
    WHEN payload->>'channel'='customer_installment_failed' THEN 'Installment retry - customer'
    WHEN payload->>'channel'='on_hold_email' THEN 'Payment on hold - internal' WHEN payload->>'channel'='customer_email' THEN 'Payment received - customer' ELSE 'Payment success - internal' END AS type,COALESCE(payload->>'recipient',payload->>'email') AS recipient,COALESCE(payload->>'invoice_number',payload->>'order_no') AS order_number,payload->>'order_id' AS order_id,payload->>'channel' AS channel,
    CASE payload#>>'{recovery,state}' WHEN 'delivered' THEN 'delivered' WHEN 'sent' THEN 'sent'
      WHEN 'rejected' THEN 'failed' WHEN 'sending' THEN 'uncertain' WHEN 'uncertain' THEN 'uncertain'
      ELSE payload->>'state' END AS state,
    payload->>'attempts' AS attempts,coalesce(payload#>>'{recovery,sent_at}',payload->>'sent_at') AS sent_at,
    CASE WHEN payload ? 'recovery' THEN payload#>>'{recovery,last_error}' ELSE payload->>'last_error' END AS last_error,
    payload->>'message_id' AS message_id,payload->'smtp_error' AS smtp_error,
    payload#>>'{recovery,message_id}' AS recovery_id,payload#>>'{recovery,delivered_at}' AS delivered_at,
    payload#>>'{recovery,state}' AS recovery_state,payload#>'{recovery,smtp_error}' AS recovery_error,
    (COALESCE(payload->'mail',payload->'email_body') - 'attachments') AS mail FROM d4u_content_record WHERE deleted_at IS NULL AND (key LIKE 'invoice-mail:%' OR key LIKE 'paid-notification:%' AND payload->>'channel' IN ('email','on_hold_email','customer_email','customer_installment_failed','klarna_approved_email','klarna_failed_email','afterpay_approved_email','afterpay_failed_email')))`
 const where=`($1='' OR recipient ILIKE '%'||$1||'%' OR order_number=$1 OR message_id=$3 OR recovery_id=$3 OR mail->>'subject' ILIKE '%'||$1||'%') AND ($2='' OR state=$2)`
 const id=q.trim().match(/^<?([0-9a-f]{64})(?:@[-a-z0-9.]+)?>?$/i)?.[1]?.toLowerCase()??null
 const [rows,count]=await Promise.all([managementDb().query(cte+` SELECT * FROM emails WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT $4 OFFSET $5`,[q,state,id,limit,offset]),managementDb().query(cte+` SELECT count(*) FROM emails WHERE ${where}`,[q,state,id])])
 return {emails:rows.rows,count:Number(count.rows[0].count),limit,offset}
}

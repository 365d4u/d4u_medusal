import { oceanFinality } from '../modules/payment-shared/ocean-finality'
import { isCustomNativeOrder, legacyNativeOrderSql } from './custom-native-order'
import {customizedMail} from './email-management'
import { createHash, randomUUID } from "node:crypto"
import { database, decimal } from "../modules/payment-shared/security"
import { verifyNotification } from "../modules/oceanpayment/protocol"
import { configuredPaymentOptions } from "./payment-connections"
import { invoiceOrder } from "./invoices"
import { orderSource } from './woocommerce-contract'
import { CUSTOMER_EMAIL_PROVIDERS, customerEmailCutoff, customerPaidEmailEligible, customerPaidRecipient, customerPaidEmail, customerPaidAttachment } from './customer-paid-email'
import { validInvoiceEmail } from './invoice-note'

const db = () => database(process.env.DATABASE_URL!)
export function notificationTargets(env: NodeJS.ProcessEnv = process.env) {
  const environment = env.BUSINESS_ENVIRONMENT
  if (!['test','production'].includes(environment || '')) throw new Error('BUSINESS_ENVIRONMENT must be test or production')
  const hostname = new URL(env.STOREFRONT_URL!).hostname
  if (environment === 'production' && !['medusa.365d4u.com','www.365d4u.com','365d4u.com'].includes(hostname)) throw new Error('Production notifications require the production storefront')
  return { environment, email: environment === 'production' ? 'salted_fish@qq.com' : 'zsc@365d4u.com', queue: environment === 'production' ? 'order_paid' : 'order_paid_test' }
}
export const chinaTime = (value: string | Date) => new Date(new Date(value).getTime()+8*3600000).toISOString().slice(0,19).replace('T',' ')
export function paidPayload(order: any, payment: any) {
  const paypal = payment.provider_id === 'pp_paypal_paypal'
  const method = paypal ? 'ppcp-gateway' : payment.provider_id === 'pp_oceanpayment-applepay_oceanpayment' ? 'oceanapplepay' : payment.provider_id === 'pp_oceanpayment_oceanpayment' ? 'oceancreditcardonepage' : null
  if (!method) return null // The old manual "Paypal Direct" method never sent these notifications.
  const transaction = paypal ? payment.data?.capture_id : payment.data?.ocean_payment_id
  if (!transaction) throw new Error('Verified provider transaction ID is missing')
  const address = (a: any = {}) => ({firstName:a.first_name||'',lastName:a.last_name||'',address1:a.address_1||'',address2:a.address_2||'',company:a.company||'',city:a.city||'',country:String(a.country_code||'').toUpperCase(),state:a.province||'',postCode:a.postal_code||'',phone:order.billing_address?.phone||''})
  return {email:order.email||'',transaction_id:transaction,paypal_transaction_id:paypal?transaction:'',ocean_transaction_id:paypal?'':transaction,order_no:String(order.display_id),pay_time:chinaTime(payment.captured_at),shipping:address(order.shipping_address),billing:address(order.billing_address),amount:Number(order.total),method,source_type:orderSource(order.metadata,'unknown'),order_date:chinaTime(order.created_at)}
}
const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
export function paidEmail(payload: any, currency: string, website: string) {
  const rows = {...payload,amount:`${payload.amount.toFixed(2)} ${currency.toUpperCase()}`,website}
  return {subject:`Order Pay Success#${payload.order_no}`,html:'<h2>Order payment received</h2><table>'+Object.entries(rows).map(([k,v])=>`<tr><th align="left">${escapeHtml(k)}</th><td>${escapeHtml(typeof v==='object'?JSON.stringify(v):v)}</td></tr>`).join('')+'</table>'}
}
export function notificationKey(environment: string, orderId: string, channel: string) { return `paid-notification:${environment}:${orderId}:${channel}` }

export async function enqueuePaidOrder(scope: any, orderId: string) {
  if(process.env.PAID_NOTIFICATIONS_ENABLED!=='true')return
  const cutoff=Date.parse(process.env.PAID_NOTIFICATIONS_START_AT||'')
  if(!Number.isFinite(cutoff))throw new Error('A notification start time is required; historical orders are not backfilled')
  const order=await invoiceOrder(scope,{order_id:orderId})
  if (isCustomNativeOrder(order.metadata)) return
  const collections=order.payment_collections||[]
  if(Number(order.total)<=0||collections.reduce((n:number,c:any)=>n+Number(c.captured_amount||0),0)<Number(order.total))return
  const payments=collections.flatMap((c:any)=>c.payments||[]).filter((p:any)=>p.captured_at&&Date.parse(p.captured_at)>=cutoff).sort((a:any,b:any)=>Date.parse(a.captured_at)-Date.parse(b.captured_at))
  if(!payments.length)return
  const payment=payments[0]
  // Medusa can record an already-captured authorization without invoking capturePayment.
  // Recover old records only from the gateway's verified durable receipt.
  if(payment.provider_id.startsWith('pp_oceanpayment')&&!payment.data?.ocean_payment_id){
    const sessionId=payment.data?.binding?.session_id
    const receipt=(await db().query("SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL",['ocean-receipt:'+sessionId])).rows[0]?.payload
    if(!receipt)throw new Error('Paid notification receipt is missing')
    const apple=payment.provider_id==='pp_oceanpayment-applepay_oceanpayment'
    const envBase={
      account:process.env.OCEAN_ACCOUNT||'',
      terminal:process.env.OCEAN_TERMINAL||'',
      secure_code:process.env.OCEAN_SECURE_CODE||'',
      applepay_terminal:process.env.OCEAN_APPLEPAY_TERMINAL||process.env.OCEAN_TERMINAL||'',
      applepay_secure_code:process.env.OCEAN_APPLEPAY_SECURE_CODE||process.env.OCEAN_SECURE_CODE||'',
      database_url:process.env.DATABASE_URL!,
      session_secret:process.env.COOKIE_SECRET||'',
      runtime_config:Boolean(process.env.COOKIE_SECRET),
    }
    const resolved=await configuredPaymentOptions(apple?'applepay':'ocean',envBase,payment.data)
    const account=resolved.account||envBase.account
    const terminal=apple?(resolved.applepay_terminal||resolved.terminal||envBase.applepay_terminal):(resolved.terminal||envBase.terminal)
    const secureCode=apple?(resolved.applepay_secure_code||resolved.secure_code||envBase.applepay_secure_code):(resolved.secure_code||envBase.secure_code)
    verifyNotification(receipt,account,terminal,secureCode)
    if(oceanFinality('notification',receipt)!=='captured'||receipt.order_number!==sessionId||decimal(receipt.order_amount)!==decimal(payment.amount)||receipt.order_currency.toLowerCase()!==order.currency_code)throw new Error('Paid notification receipt mismatch')
    payment.data={...payment.data,ocean_payment_id:receipt.payment_id}
  }
  const payload=paidPayload(order,payment)
  if(!payload)return
  const targets=notificationTargets(),email=await customizedMail('paid_notification',{ORDER_ID:payload.order_no,EMAIL:payload.email,AMOUNT:order.currency_code.toUpperCase()+' '+Number(payload.amount).toFixed(2)},paidEmail(payload,order.currency_code,process.env.STOREFRONT_URL!))
  for(const channel of ['email','queue']){
    const key=notificationKey(targets.environment!,order.id,channel)
    const envelope={...targets,channel,order_id:order.id,order_no:payload.order_no,state:'pending',attempts:0,next_at:new Date().toISOString(),payload,email_body:email,message_id:createHash('sha256').update(key).digest('hex')}
    await db().query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING`,['paid_'+randomUUID(),key,JSON.stringify(envelope)])
  }
  const finalPayment=payments[payments.length-1]
  if(customerPaidEmailEligible(order,finalPayment)){
    const recipient=customerPaidRecipient(order),channel='customer_email',key=notificationKey(targets.environment!,order.id,channel)
    if((await db().query('SELECT id FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL',[key])).rows.length)return
    const mail=await customizedMail('customer_processing_order',{ORDER_ID:payload.order_no,EMAIL:recipient||'',AMOUNT:order.currency_code.toUpperCase()+' '+Number(payload.amount).toFixed(2)},customerPaidEmail(order,payload.method))
    if(recipient)mail.attachments=[await customerPaidAttachment(order)]
    const envelope={...targets,channel,recipient:recipient||'',order_id:order.id,order_no:payload.order_no,state:recipient?'pending':'skipped',attempts:0,next_at:new Date().toISOString(),last_error:recipient?null:'MISSING_OR_INVALID_PAYER_EMAIL',email_body:mail,message_id:createHash('sha256').update(key).digest('hex')}
    await db().query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING`,['paid_'+randomUUID(),key,JSON.stringify(envelope)])
  }
}

export async function deliverNotification(envelope: any) {
  const targets=notificationTargets()
  if(envelope.environment!==targets.environment||envelope.email!==targets.email||envelope.queue!==targets.queue)throw new Error('Notification environment mismatch')
  if(envelope.channel==='email'||envelope.channel==='customer_email'){
    const recipient=envelope.channel==='customer_email'?envelope.recipient:targets.email
    if(typeof recipient!=='string'||!validInvoiceEmail(recipient))throw new Error('Invalid payment email recipient')
    const nodemailer=require('nodemailer')
    if(!process.env.PAID_SMTP_HOST||!process.env.PAID_SMTP_USER||!process.env.PAID_SMTP_PASSWORD||!process.env.PAID_SMTP_FROM)throw new Error('SMTP is not configured')
    const transport=nodemailer.createTransport({host:process.env.PAID_SMTP_HOST,port:Number(process.env.PAID_SMTP_PORT||465),secure:process.env.PAID_SMTP_SECURE!=='false',requireTLS:true,auth:{user:process.env.PAID_SMTP_USER,pass:process.env.PAID_SMTP_PASSWORD},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000})
    try{
      const result=await transport.sendMail({...envelope.email_body,from:{name:'365D4U',address:process.env.PAID_SMTP_FROM},to:recipient,messageId:`<${envelope.message_id}@${new URL(process.env.STOREFRONT_URL!).hostname}>`})
      if(!result.accepted?.some((address:string)=>address.toLowerCase()===recipient.toLowerCase()))throw new Error('SMTP did not accept the notification recipient')
      return {accepted:true,message_id:result.messageId}
    }finally{transport.close()}
  }
  if(envelope.channel!=='queue')throw new Error('Unknown notification channel')
  const endpoint=process.env.PAID_RABBIT_PUBLISH_URL
  if(!endpoint||new URL(endpoint).protocol!=='https:'||!process.env.PAID_RABBIT_USER||!process.env.PAID_RABBIT_PASSWORD)throw new Error('RabbitMQ HTTPS publishing is not configured')
  const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Basic '+Buffer.from(process.env.PAID_RABBIT_USER+':'+process.env.PAID_RABBIT_PASSWORD).toString('base64')},body:JSON.stringify({properties:{delivery_mode:2,content_type:'application/json',message_id:envelope.message_id},routing_key:targets.queue,payload:JSON.stringify(envelope.payload),payload_encoding:'string'}),signal:AbortSignal.timeout(20000)})
  if(!response.ok)throw new Error(`RabbitMQ HTTP ${response.status}`)
  if((await response.json() as any).routed!==true)throw new Error('RabbitMQ did not route the paid-order notification')
  return {routed:true,message_id:envelope.message_id}
}

export async function drainPaidNotifications(scope: any) {
  if(process.env.PAID_NOTIFICATIONS_ENABLED!=='true')return
  const environment=notificationTargets().environment
  for(let i=0;i<20;i++){
    const lease=randomUUID()
    const {rows}=await db().query(`WITH candidate AS (
      SELECT id FROM d4u_content_record WHERE key LIKE 'paid-notification:%' AND deleted_at IS NULL
      AND payload->>'environment'=$1 AND payload->>'state' IN ('pending','retry','sending')
      AND (payload->>'next_at')::timestamptz<=now() ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED
    ) UPDATE d4u_content_record r SET payload=r.payload||jsonb_build_object('state','sending','lease',$2::text,'next_at',now()+interval '2 minutes','attempts',COALESCE((r.payload->>'attempts')::int,0)+1),updated_at=now()
      FROM candidate WHERE r.id=candidate.id RETURNING r.id,r.payload`,[environment,lease])
    if(!rows.length)break
    const {id,payload}=rows[0]
    let patch:any
    try{patch={state:'sent',sent_at:new Date().toISOString(),receipt:await deliverNotification(payload),last_error:null}}
    catch(error:any){
      // Do not log customer addresses, credentials, or provider response bodies.
      const safeCode=String(error.code||error.message||'Delivery failed').replace(/[^a-zA-Z0-9 ._-]/g,'').slice(0,160)
      patch={state:'retry',last_error:safeCode,next_at:new Date(Date.now()+Math.min(3600000,30000*2**Math.min(payload.attempts,7))).toISOString()}
      scope.resolve('logger').warn(`Paid notification ${payload.order_no}/${payload.channel} delivery failed (${safeCode})`)
    }
    await db().query(`UPDATE d4u_content_record SET payload=payload||$2::jsonb,updated_at=now() WHERE id=$1 AND payload->>'lease'=$3`,[id,JSON.stringify(patch),lease])
  }
}

export async function reconcilePaidNotifications(scope: any) {
  if(process.env.PAID_NOTIFICATIONS_ENABLED!=='true')return
  const cutoff=process.env.PAID_NOTIFICATIONS_START_AT
  if(!cutoff||!Number.isFinite(Date.parse(cutoff)))throw new Error('Notification start time is required')
  const environment=notificationTargets().environment
  const {rows}=await db().query(`SELECT DISTINCT l.order_id FROM order_payment_collection l JOIN payment p ON p.payment_collection_id=l.payment_collection_id
    JOIN "order" o ON o.id=l.order_id AND o.deleted_at IS NULL
    WHERE ${legacyNativeOrderSql} AND l.deleted_at IS NULL AND p.deleted_at IS NULL AND p.captured_at >= $1::timestamptz
    AND (NOT EXISTS(SELECT 1 FROM d4u_content_record r WHERE r.key='paid-notification:'||$2::text||':'||l.order_id||':email' AND r.deleted_at IS NULL)
    OR NOT EXISTS(SELECT 1 FROM d4u_content_record r WHERE r.key='paid-notification:'||$2::text||':'||l.order_id||':queue' AND r.deleted_at IS NULL)
    OR ($3::timestamptz IS NOT NULL AND p.captured_at >= $3::timestamptz AND p.provider_id=ANY($4::text[])
      AND o.status<>'canceled'
      AND NOT EXISTS(SELECT 1 FROM d4u_content_record r WHERE r.key='paid-notification:'||$2::text||':'||l.order_id||':customer_email' AND r.deleted_at IS NULL))) LIMIT 100`,[cutoff,environment,customerEmailCutoff()===null?null:new Date(customerEmailCutoff()!).toISOString(),CUSTOMER_EMAIL_PROVIDERS])
  for(const row of rows){try{await enqueuePaidOrder(scope,row.order_id)}catch{scope.resolve('logger').warn(`Paid notification reconciliation failed for ${row.order_id}`)}}
  await drainPaidNotifications(scope)
}

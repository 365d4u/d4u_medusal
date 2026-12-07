import {customizedMail} from './email-management'
import { randomUUID,createHash } from 'node:crypto'
import { database } from '../modules/payment-shared/security'
import { invoiceEmailTemplate } from './invoice-email-template'
import { validInvoiceEmail } from './invoice-note'
const db=()=>database(process.env.DATABASE_URL!)
const esc=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
export function invoiceEmailSettings(env:NodeJS.ProcessEnv=process.env){
 const origin=new URL(env.STOREFRONT_URL||'http://invalid'),environment=env.BUSINESS_ENVIRONMENT
 if(environment==='test'&&origin.hostname!=='testmedusa.365d4u.com'||environment==='production'&&!['medusa.365d4u.com','www.365d4u.com','365d4u.com'].includes(origin.hostname)||!['test','production'].includes(environment||''))throw Error('Invalid invoice email environment')
 return {environment,origin:origin.origin,copy_to:environment==='production'?'salted_fish@foxmail.com':'zsc@365d4u.com'}
}
export function invoiceMailKey(environment:string,number:string|number,recipient:string,channel='customer'){
 return `invoice-mail:${environment}:${number}:${channel}:${createHash('sha256').update(recipient.toLowerCase()).digest('hex')}`
}
export function renderInvoiceEmail(invoice:any,origin:string){
 const link=new URL(invoice.payment_url)
 if(link.origin!==origin||!/^\/payit\/\d+\/mo_[a-z0-9]{7}$/.test(link.pathname))throw Error('Invalid invoice email payment URL')
 const amount=Number(invoice.amount).toFixed(2),products=invoice.items.map((i:any)=>`${i.title} × ${i.quantity}`).join(', ')
 const values:any={ORDER_ID:esc(invoice.display_id),PAY_URL:esc(link.href),PRICE:'$'+amount,PRODUCT:esc(products),NOTE:esc(invoice.customer_note||'').replace(/\n/g,'<br>'),SITE_URL:esc(origin)}
 return {subject:`Invoice #${invoice.display_id}`,html:invoiceEmailTemplate.replace(/\{\{([A-Z_]+)\}\}/g,(_,key)=>values[key]??''),text:`Invoice #${invoice.display_id}\nComplete your purchase\n${products}\nTotal: $${amount} USD\n${invoice.customer_note||''}\n${link.href}`}
}
export async function enqueueInvoiceEmail(record:any,invoice:any){
 if(process.env.INVOICE_EMAIL_ENABLED!=='true'||!record.invoice_email_enabled||!record.invoice_email_recipient)return
 const settings=invoiceEmailSettings(),recipient=String(record.invoice_email_recipient).toLowerCase()
 if(!validInvoiceEmail(recipient))throw Error('Invalid invoice recipient')
 const customerKey=invoiceMailKey(settings.environment!,record.display_id,recipient),mail=await customizedMail('invoice',{ORDER_ID:invoice.display_id,PAY_URL:invoice.payment_url,PRICE:'$'+Number(invoice.amount).toFixed(2),AMOUNT:'USD '+Number(invoice.amount).toFixed(2),PRODUCT:invoice.items.map((i:any)=>`${i.title} × ${i.quantity}`).join(', '),NOTE:invoice.customer_note||'',SITE_URL:settings.origin,EMAIL:recipient},renderInvoiceEmail(invoice,settings.origin))
 for(const channel of ['customer','admin_copy']){
  const target=channel==='customer'?recipient:settings.copy_to,key=invoiceMailKey(settings.environment!,record.display_id,recipient,channel)
  const payload={environment:settings.environment,order_id:record.order_id,invoice_number:String(record.display_id),channel,recipient:target,customer_recipient:recipient,depends_on:channel==='admin_copy'?customerKey:null,state:'pending',attempts:0,next_at:new Date().toISOString(),message_id:createHash('sha256').update(key).digest('hex'),mail:channel==='customer'?mail:{subject:`We sent your invoice #${record.display_id} for $${Number(invoice.amount).toFixed(2)} USD`,html:`<p>We sent invoice #${esc(record.display_id)} to ${esc(recipient)} for $${Number(invoice.amount).toFixed(2)} USD.</p><hr>${mail.html}`,text:`Invoice sent to ${recipient}\n${mail.text}`}}
  if(channel==='admin_copy')payload.mail=await customizedMail('invoice_copy',{ORDER_ID:record.display_id,EMAIL:recipient,AMOUNT:'USD '+Number(invoice.amount).toFixed(2)},payload.mail)
  await db().query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO UPDATE SET payload=CASE WHEN d4u_content_record.payload->>'state'='canceled' THEN EXCLUDED.payload WHEN d4u_content_record.payload->>'state' IN ('pending','retry') THEN d4u_content_record.payload||jsonb_build_object('mail',EXCLUDED.payload->'mail') ELSE d4u_content_record.payload END`,['invmail_'+randomUUID(),key,JSON.stringify(payload)])
 }
}
export async function deliverInvoiceEmail(envelope:any){
 const settings=invoiceEmailSettings()
 if(envelope.environment!==settings.environment||!validInvoiceEmail(envelope.recipient)||!['customer','admin_copy'].includes(envelope.channel)||envelope.channel==='admin_copy'&&envelope.recipient!==settings.copy_to)throw Error('Invoice email target mismatch')
 if(!process.env.PAID_SMTP_HOST||!process.env.PAID_SMTP_USER||!process.env.PAID_SMTP_PASSWORD||!process.env.PAID_SMTP_FROM)throw Error('Invoice SMTP is not configured')
 const nodemailer=require('nodemailer'),transport=nodemailer.createTransport({host:process.env.PAID_SMTP_HOST,port:Number(process.env.PAID_SMTP_PORT||465),secure:process.env.PAID_SMTP_SECURE!=='false',requireTLS:true,auth:{user:process.env.PAID_SMTP_USER,pass:process.env.PAID_SMTP_PASSWORD},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000})
 try{
  const sent=await transport.sendMail({from:{name:'365D4U',address:process.env.PAID_SMTP_FROM},to:envelope.recipient,messageId:`<${envelope.message_id}@${new URL(settings.origin).hostname}>`,...envelope.mail})
  if(!sent.accepted?.some((v:string)=>v.toLowerCase()===envelope.recipient.toLowerCase()))throw Error('SMTP did not accept the invoice recipient')
 }finally{transport.close()}
}
export async function drainInvoiceEmails(deliver=deliverInvoiceEmail,onlyInvoice?:string){
 if(process.env.INVOICE_EMAIL_ENABLED!=='true')return
 const environment=invoiceEmailSettings().environment
 for(let i=0;i<20;i++){
  const lease=randomUUID(),{rows}=await db().query(`WITH candidate AS (
   SELECT r.id FROM d4u_content_record r WHERE r.key LIKE 'invoice-mail:%' AND r.deleted_at IS NULL
   AND r.payload->>'environment'=$1 AND r.payload->>'state' IN ('pending','retry','sending') AND (r.payload->>'next_at')::timestamptz<=now()
   AND ($3::text IS NULL OR r.payload->>'invoice_number'=$3)
   AND (r.payload->>'depends_on' IS NULL OR EXISTS(SELECT 1 FROM d4u_content_record parent WHERE parent.key=r.payload->>'depends_on' AND parent.payload->>'state'='sent' AND parent.deleted_at IS NULL))
   ORDER BY r.created_at FOR UPDATE SKIP LOCKED LIMIT 1
  ) UPDATE d4u_content_record r SET payload=r.payload||jsonb_build_object('state','sending','lease',$2::text,'next_at',now()+interval '2 minutes','attempts',COALESCE((r.payload->>'attempts')::int,0)+1),updated_at=now()
  FROM candidate WHERE r.id=candidate.id RETURNING r.id,r.payload`,[environment,lease,onlyInvoice||null])
  if(!rows.length)break
  const {id,payload}=rows[0];let patch:any
  try{
   if(payload.channel==='customer'){
    const current=await db().query(`SELECT r.payload,o.status,pc.captured_amount FROM d4u_content_record r JOIN "order" o ON o.id=r.payload->>'order_id' JOIN payment_collection pc ON pc.id=r.payload->>'payment_collection_id' WHERE r.key=$1 AND r.deleted_at IS NULL`,['invoice:'+payload.invoice_number])
    const r=current.rows[0]
    if(!r||r.status==='canceled'||Number(r.captured_amount)>=Number(r.payload.amount)||r.payload.invoice_email_recipient!==payload.recipient)patch={state:'canceled',last_error:null}
   }
   if(!patch){await deliver(payload);patch={state:'sent',sent_at:new Date().toISOString(),last_error:null}}
  }
  catch(error:any){patch={state:payload.attempts>=6?'failed':'retry',last_error:String(error.code||'SMTP_DELIVERY_FAILED').replace(/[^A-Z0-9_-]/gi,'').slice(0,80),next_at:new Date(Date.now()+Math.min(3600000,30000*2**Math.min(payload.attempts,7))).toISOString()}}
  await db().query(`UPDATE d4u_content_record SET payload=payload||$2::jsonb,updated_at=now() WHERE id=$1 AND payload->>'lease'=$3`,[id,JSON.stringify(patch),lease])
 }
}
export async function reconcileInvoiceEmails(scope:any){
 if(process.env.INVOICE_EMAIL_ENABLED!=='true')return
 // Imports stay lazy to avoid a createInvoice -> mailer -> invoices cycle.
 const {invoiceOrder,invoiceView}=require('./invoices'),{rows}=await db().query(`SELECT r.payload FROM d4u_content_record r WHERE r.key LIKE 'invoice:%' AND r.deleted_at IS NULL AND r.payload->>'invoice_email_enabled'='true' AND COALESCE(r.payload->>'invoice_email_recipient','')<>''
 AND (NOT EXISTS(SELECT 1 FROM d4u_content_record m WHERE m.key LIKE 'invoice-mail:%' AND m.payload->>'order_id'=r.payload->>'order_id' AND m.payload->>'customer_recipient'=r.payload->>'invoice_email_recipient' AND m.payload->>'channel'='customer' AND m.deleted_at IS NULL)
 OR NOT EXISTS(SELECT 1 FROM d4u_content_record m WHERE m.key LIKE 'invoice-mail:%' AND m.payload->>'order_id'=r.payload->>'order_id' AND m.payload->>'customer_recipient'=r.payload->>'invoice_email_recipient' AND m.payload->>'channel'='admin_copy' AND m.deleted_at IS NULL)) ORDER BY r.created_at LIMIT 100`)
 for(const {payload} of rows){try{await enqueueInvoiceEmail(payload,invoiceView(payload,await invoiceOrder(scope,payload),true))}catch{scope.resolve('logger').warn('Invoice email queue reconciliation failed')}}
 await drainInvoiceEmails()
}

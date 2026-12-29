import { createHash, randomUUID } from 'node:crypto'
import type { Connection, Row } from '../modules/customization/store'
import { installmentProvider } from '../modules/oceanpayment/installments'
import { amountCard, brandEmailLayout, brandFooterText, emailButton, emailIntro, emailMoney,
  emailNote, secureEmailUrl } from './brand-email-layout'
import { formatCustomerOrderLabel } from './customer-order-ref'
import { validInvoiceEmail } from './invoice-note'
import { savePaidRecord } from './paid-notifications-queue'
import { notificationKey, notificationTargets } from './payment-notification-outbox'

// Activation is independent from the optional store-wide customer receipt
// switch. Keep the first worker's start across restarts and missed scans.
const loadedAt = new Date().toISOString()
export async function installmentMailStart(db:Connection, environment:string) {
  const key='installment-customer-mail-start:'+environment
  const read=async()=> (await db.query(
    "SELECT payload->>'start_at' AS start_at FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL",[key])).rows[0]
  let row=await read()
  if (!row) {
    await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
      VALUES ($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING`,
      ['mail_start_'+randomUUID(),key,JSON.stringify({start_at:loadedAt})])
    row=await read()
  }
  const start=Date.parse(row?.start_at)
  if(!Number.isFinite(start)) throw new Error('Invalid installment customer email activation')
  return start
}

export const retryChannel='customer_installment_failed'
export const retryKey=(environment:string,target:string,session:string)=>
  notificationKey(environment,target,retryChannel+':'+session)

export function retryLink(row:Row) {
  const origin=secureEmailUrl(process.env.STOREFRONT_URL)
  if(!origin || origin.port) throw new Error('A secure storefront URL is required')
  if(row.target_type==='cart') return origin.origin+'/checkout'
  if(row.target_type==='payment_card' && /^[\w-]{43}$/.test(row.token)) return origin.origin+'/pay/'+row.token
  // This is the existing public payment page. No raw invoice token, gateway
  // session, user-provided return URL or auto-charge action goes in the mail.
  const {invoiceSharePath}:typeof import('./invoices')=require('./invoices')
  return origin.origin+invoiceSharePath({display_id:row.order_no,token:row.token})
}

export function retryMessage(row:Row, link?:string) {
  const method=installmentProvider(row.provider_id)!.method
  const cart=row.target_type==='cart'
  const orderLabel=cart?null:formatCustomerOrderLabel(row.order_no)
  const fallbackReference=row.target_type==='custom_order'?'your custom order':'your order'
  const reference=cart?'your checkout':(orderLabel??fallbackReference)
  const subject=orderLabel?'Please retry payment for 365D4U '+orderLabel:'Please retry your 365D4U payment'
  const title='Your payment didn’t go through'
  const intro=`Your ${method} payment for ${reference} was canceled or could not be completed. You can try again or choose another payment method.`
  const note=(cart?'Open checkout in the same browser you used to place your order. Review your bag before paying. ':'')+
    'If you have already paid, please do not pay again. Contact us if you need help.'
  const amount=emailMoney(row.amount,row.currency)
  const action=cart?'Return to checkout':'Retry payment'
  return {subject,html:brandEmailLayout({
    heading:title,preheader:intro,badge:'PAYMENT UPDATE',
    bodyHtml:emailIntro(title,intro)+amountCard('Amount',amount)+emailNote(note)+(link?emailButton(action,link):''),
  }),text:[title,intro,amount,note,...(link?[action,link]:[]),brandFooterText].join('\n\n')}
}

export async function saveCustomerRetry(db:Connection,row:Row) {
  const targets=notificationTargets()
  const key=retryKey(targets.environment,row.target_id,row.session_id)
  const recipient=String(row.payer??'').trim().toLowerCase()
  const valid=validInvoiceEmail(recipient)
  // Save a link-free preview. Resolve the link only after the payment and
  // payer have been checked again at delivery, including on SMTP retries.
  const job={...targets,channel:retryChannel,order_id:row.target_id,order_no:row.order_no,
    session_id:row.session_id,payment_version:row.payment_version,provider_id:row.provider_id,
    recipient:valid?recipient:'',state:valid?'pending':'skipped',attempts:0,next_at:new Date().toISOString(),
    last_error:valid?null:'MISSING_OR_INVALID_PAYER_EMAIL',email_body:retryMessage(row),
    message_id:createHash('sha256').update(key).digest('hex')}
  await savePaidRecord(db,key,job)
}

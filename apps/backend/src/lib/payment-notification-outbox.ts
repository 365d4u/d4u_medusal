import { createHash, randomUUID } from 'node:crypto'
import type { Connection, Row } from '../modules/customization/store'
import type { OrderPaidAddressV1, OrderPaidQueueEventV10 } from '../shared/contracts/events'
import { secureEmailUrl } from './brand-email-layout'
import { mailEscape } from './mail-escape'

export function notificationTargets(env: NodeJS.ProcessEnv = process.env) {
  const environment = env.BUSINESS_ENVIRONMENT
  if (environment!=='test' && environment!=='production') throw new Error('BUSINESS_ENVIRONMENT must be test or production')
  const hostname = new URL(env.STOREFRONT_URL!).hostname
  if (environment === 'production' && !['medusa.365d4u.com','www.365d4u.com','365d4u.com'].includes(hostname)) throw new Error('Production notifications require the production storefront')
  return { environment, email: environment === 'production' ? 'salted_fish@qq.com' : 'zsc@365d4u.com', queue: environment === 'production' ? 'order_paid' : 'order_paid_test' }
}

export const chinaTime = (value: string | Date) => new Date(new Date(value).getTime()+8*3600000).toISOString().slice(0,19).replace('T',' ')

export function internalHoldEmail(payload: Row, currency: string, website: string) {
  const rows = {...payload,amount:`${payload.amount.toFixed(2)} ${currency.toUpperCase()}`,website}
  const html = Object.entries(rows).map(([key,value]) =>
    `<tr><th align="left">${mailEscape(key)}</th><td>${mailEscape(typeof value==='object'?JSON.stringify(value):value)}</td></tr>`).join('')
  return {
    subject: `Order On Hold#${payload.order_no}`,
    html: `<h2>Order on hold. Awaiting payment confirmation.</h2><table>${html}</table>`,
  }
}

function nonemptyParts(...parts: (string | undefined)[]) {
  return parts.map(part => String(part ?? '').trim()).filter(Boolean)
}

function addressName(address: OrderPaidAddressV1 | undefined) {
  return nonemptyParts(address?.firstName, address?.lastName).join(' ')
}

function paidAddressHtml(address: OrderPaidAddressV1 | undefined) {
  const locality = nonemptyParts(address?.city, address?.state, address?.country).join(',')
  return nonemptyParts(addressName(address), address?.address1, address?.address2, locality, address?.postCode)
    .map(mailEscape).join('<br>')
}

// Rendering an approval must not require a captured payment or a paid queue event.
export type PaymentEmailDetails = Pick<OrderPaidQueueEventV10,
  'order_no' | 'email' | 'amount' | 'method' | 'shipping' | 'billing' | 'source_type'>
export type PaymentEmailStatus = 'processing' | 'completed' | 'klarna_approved' | 'afterpay_approved' | null

export function paidEmail(payload: PaymentEmailDetails, currency: string, website: string,
  orderStatus: PaymentEmailStatus = 'processing') {
  const order = `Your Order ${mailEscape(payload.order_no)}`
  const approved = orderStatus === 'klarna_approved' ? 'Klarna' : orderStatus === 'afterpay_approved' ? 'Afterpay' : null
  const title = approved
    ? `${order} · ${approved} payment approved. Capture is pending.`
    : `${order} had been paid${orderStatus ? ', and changed to ' + mailEscape(orderStatus) : ''}`
  const amount = new Intl.NumberFormat('en-US', {
    style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(payload.amount)
  const method = payload.method === 'ppcp-gateway' ? 'paypal' : payload.method
  const site = secureEmailUrl(website)
  const websiteHtml = mailEscape(website)
  const rows = [
    ['Email Address', nonemptyParts(payload.email, addressName(payload.shipping)).map(mailEscape).join('<br>')],
    ['Order Amount', mailEscape(amount)],
    ['Payment Method', mailEscape(method)],
    ['Shipping Address', paidAddressHtml(payload.shipping)],
    ['Shipping Phone', mailEscape(payload.shipping?.phone)],
    ['Billing Address', paidAddressHtml(payload.billing)],
    ['Billing Phone', mailEscape(payload.billing?.phone)],
    ['Source', mailEscape(payload.source_type)],
    ['Website', site ? `<a href="${mailEscape(site.href)}">${websiteHtml}</a>` : websiteHtml],
  ].map(([label, value]) => `  <tr>
    <th scope="row" style="width:33%;border:1px solid #000;text-align:left;font-weight:normal;">${label}:</th>
    <td style="border:1px solid #000;overflow-wrap:anywhere;word-break:break-word;">${value}</td>
  </tr>`).join('\n')
  return {
    subject: `Order Pay Success#${payload.order_no}`,
    html: `<h1 style="font-family:Arial,sans-serif;font-size:30px;margin:0 0 36px;">${title}</h1>
<table cellpadding="2" style="width:100%;max-width:456px;table-layout:fixed;border-collapse:collapse;font:14px Arial,sans-serif;">
${rows}
</table>`,
  }
}

export function notificationKey(environment: string, orderId: string, channel: string) {
  return `paid-notification:${environment}:${orderId}:${channel}`
}

export type InstallmentMail = `${'klarna' | 'afterpay'}_${'approved' | 'failed'}_email`

export async function saveInternalNotification(db: Connection, targets: ReturnType<typeof notificationTargets>,
  orderId: string, notice: {channel:'email'|'queue'|'on_hold_email'|InstallmentMail; order_no:string; session_id?:string; self_serve_tranche_id?:string; payload?:Row; email_body?:Row}) {
  const perAttempt=['klarna_approved_email','klarna_failed_email','afterpay_approved_email','afterpay_failed_email'].includes(notice.channel)
  if (perAttempt && !notice.session_id) throw new Error('Installment notification requires a payment session')
  const suffix = perAttempt ? notice.session_id : notice.self_serve_tranche_id
  const key=notificationKey(targets.environment,orderId,suffix ? notice.channel+':'+suffix : notice.channel)
  const envelope={...targets,...notice,order_id:orderId,state:'pending',attempts:0,next_at:new Date().toISOString(),
    message_id:createHash('sha256').update(key).digest('hex')}
  await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now())
    ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING`,['paid_'+randomUUID(),key,JSON.stringify(envelope)])
}

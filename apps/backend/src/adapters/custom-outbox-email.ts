import {liveEmail,logMail} from '../lib/comms/email'
import { formatCentsToMajorString, formatCentsUsd } from '../shared/contracts'
import {
  amountCard, brandEmailLayout, brandFooterText, detailCard, emailButton, emailIntro,
  emailMoney, emailNote, paymentBadge, paymentConfirmed, secureEmailUrl,
} from '../lib/brand-email-layout'
import { SmtpUnknown } from '../lib/mail-outbox'
import {
  formatCustomerOrderLabel,
  formatCustomerShippingBillNo,
  formatCustomerTemplateOrderId,
  sanitizeCustomerItemLabel,
} from '../lib/customer-order-ref'
import { validInvoiceEmail } from '../lib/invoice-note'
import { paidSmtpSettings } from '../lib/paid-smtp'
import { resolveCustomStorefrontUrl } from '../modules/customization/payment-urls'

export interface ReceiptItem {
  item_type?: 'custom_order'
  order_id: string
  order_no: string
  label: string
  amount_cents: number
  total_paid_cents: number
  grand_total_cents: number
  stage: number
}
export interface ReceiptEmail {
  self_serve_deposit?: boolean
  paid_at?: string | null
  recipient: string
  currency_code: string
  items: (ReceiptItem | { item_type:'flow_order_milestone'; order_id:string; order_no:string; label:string; amount_cents:number } | { item_type: 'shipping_fee_bill'; order_id: string; order_no: string; label: string; source_order_no: string; amount_cents: number })[]
}

const stages = [
  'Awaiting Stage 1', 'Stage 1 · Concept Sketch', 'Stage 2 · 3D Design',
  'Stage 3 · Production', 'Stage 4 · Final Delivery',
]

function receiptDate(paidAt: ReceiptEmail['paid_at']) {
  // Older durable snapshots predate paid_at. Never substitute the delivery time.
  if (!paidAt) return ''
  const date = new Date(paidAt)
  if (!Number.isFinite(date.getTime())) return ''
  const day = date.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' })
  return `${day} · ${date.toISOString().slice(11, 16)} UTC`
}

export function receiptMail(receipt: ReceiptEmail, origin: string) {
  const currency = receipt.currency_code.toUpperCase()
  const money = (cents: number) => emailMoney(formatCentsToMajorString(cents), currency)
  const progressMoney = currency === 'USD' ? formatCentsUsd : money
  const total = money(receipt.items.reduce((sum, item) => sum + item.amount_cents, 0))
  const ordersUrl = origin + '/account/custom-orders'
  if (receipt.self_serve_deposit) {
    const item = receipt.items[0]
    const title = formatCustomerOrderLabel(item.order_no) ?? 'Custom Design Deposit'
    const safeLabel = sanitizeCustomerItemLabel(item.label)
    const design = safeLabel ? 'Reference design: ' + safeLabel : ''
    const heading = 'Your custom jewelry deposit is confirmed'
    const note = 'Thank you for your deposit. Your designer will contact you to review your ideas and confirm the next steps for your piece.'
    const received = receiptDate(receipt.paid_at)
    const url = ordersUrl+'/'+encodeURIComponent(item.order_id)
    const action = 'View your order'
    const html = brandEmailLayout({
      heading,badge:'CUSTOM STUDIO',preheader:'We received your deposit of '+total+'.',
      bodyHtml:[paymentBadge(),emailIntro(heading,received),amountCard('Deposit received',total),
        detailCard({title,details:design}),emailNote(note),emailButton(action,url)].join('\n'),
    })
    const text = [heading,received,title,...(design ? [design] : []),'Deposit received  '+total,note,action,url,brandFooterText].join('\n')
    return {subject:'365D4U deposit received · '+title,html,text}
  }
  const orders = receipt.items.map(item => {
    const safeLabel = sanitizeCustomerItemLabel(item.label)
    if (item.item_type==='flow_order_milestone') {
      const orderLabel = formatCustomerOrderLabel(item.order_no)
      const title = orderLabel ?? safeLabel ?? 'Custom Order'
      const details = orderLabel ? (safeLabel ?? '') : ''
      const amount = money(item.amount_cents)
      return {
        html: detailCard({ title, details, amount }),
        text: [title, ...(details ? [details] : []), amount].join('\n'),
      }
    }
    if (item.item_type === 'shipping_fee_bill') {
      const billNo = formatCustomerShippingBillNo(item.order_no)
      const sourceOrderLabel = formatCustomerOrderLabel(item.source_order_no)
      const title = billNo ? 'Shipping fee ' + billNo : 'Shipping Fee'
      const details = [safeLabel, sourceOrderLabel].filter(Boolean).join('\n')
      const amount = money(item.amount_cents)
      return {
        html: detailCard({ title, details, amount }),
        text: [title, ...(details ? [details] : []), amount].join('\n'),
      }
    }
    const progressUrl = ordersUrl + '/' + encodeURIComponent(item.order_id)
    const stage = stages[item.stage] ?? stages[0]
    const progress = `Paid ${progressMoney(item.total_paid_cents)} / ${progressMoney(item.grand_total_cents)}`
    const amount = money(item.amount_cents)
    const orderLabel = formatCustomerOrderLabel(item.order_no)
    const title = orderLabel ?? safeLabel ?? 'Custom Order'
    const itemLabelLines = orderLabel && safeLabel ? [safeLabel] : []
    const details = [...itemLabelLines, stage, progress].join('\n')
    return {
      progressUrl,
      html: detailCard({ title, amount, details, progressUrl }),
      text: [title, ...itemLabelLines, `This payment  ${amount}`, stage, progress, 'View Order Progress', progressUrl].join('\n'),
    }
  })
  const shippingOnly = receipt.items.every(i => i.item_type === 'shipping_fee_bill')
  const showOrderLink = !shippingOnly && !receipt.items.some(i=>i.item_type==='flow_order_milestone')
  const heading = shippingOnly ? 'Shipping payment received' : 'Custom payment received'
  const received = receiptDate(receipt.paid_at)
  const action = 'Track 4-Stage Progress'
  const url = orders.length === 1 ? orders[0].progressUrl ?? ordersUrl : ordersUrl
  const note = 'Your payment goes toward your physical jewelry. Concept sketches and 3D design previews are included at no extra cost.'
  const html = brandEmailLayout({
    heading, badge: 'CUSTOM STUDIO',
    preheader: shippingOnly ? `We received ${total} for shipping.` : `We received ${total} toward your custom jewelry. Follow the progress of your order.`,
    bodyHtml: [
      paymentBadge(), emailIntro(heading, received), amountCard('Amount Settled', total),
      ...orders.map(order => order.html), ...(showOrderLink ? [emailButton(action, url), emailNote(note)] : []),
    ].join('\n'),
  })
  const text = [
    paymentConfirmed, heading, ...(received ? [received] : []), `Amount Settled  ${total}`, '',
    orders.map(order => order.text).join('\n\n'), ...(showOrderLink ? ['', action, url, '', note] : []), '', brandFooterText,
  ].join('\n')
  return { subject: shippingOnly ? '365D4U shipping payment received' : '365D4U custom order payment received', html, text }
}

export function customEmailSender(env: NodeJS.ProcessEnv = process.env, createTransport = require('nodemailer').createTransport) {
  if (!['1', 'true'].includes(env.CUSTOM_ORDER_EMAIL_ENABLED ?? '')) return null
  const settings = paidSmtpSettings(env)
  const depositOrigin = secureEmailUrl(env.STOREFRONT_ORIGIN?.trim() || 'https://www.365d4u.com')?.origin
  const customOrigin = resolveCustomStorefrontUrl(env.CUSTOM_STOREFRONT_URL?.trim() || env.STOREFRONT_URL)
  if (!settings) return null
  return async (id: string, email: ReceiptEmail) => {
    if (!validInvoiceEmail(email.recipient)) throw new Error('SMTP_INVALID_RECIPIENT')
    const origin = email.self_serve_deposit ? depositOrigin : customOrigin ?? depositOrigin
    if (!origin) throw new Error('Invalid storefront address')
    const template='custom_order_milestone',order=email.items[0]?.order_no
    const templateOrderId=email.items.map(item=>formatCustomerTemplateOrderId(item.order_no)).find(Boolean) ?? ''
    const original=receiptMail(email,origin)
    const message=await liveEmail(template,email.recipient,original,{ORDER_ID:templateOrderId,EMAIL:email.recipient,
      AMOUNT:formatCentsToMajorString(email.items.reduce((n,item)=>n+item.amount_cents,0))},order)
    if(!message)return 'SUPPRESS_TEMPLATE_DISABLED' as const
    const transport = createTransport(settings.options)
    try {
      const result = await transport.sendMail({ ...message, from: settings.from, replyTo: settings.from.address,
        to: { address: email.recipient }, messageId: '<' + id + '@' + new URL(origin).hostname + '>' })
      if (!result.accepted?.some((value: string) => value.toLowerCase() === email.recipient.toLowerCase()))
        throw new Error('SMTP_RECIPIENT_REJECTED')
      logMail(template,email.recipient,'sent',order)
    } catch (error:any) {
      logMail(template,email.recipient,'failed',order)
      if (error.message==='SMTP_RECIPIENT_REJECTED' || (error.responseCode>=400 && error.responseCode<600) ||
          ['ECONNREFUSED','ENOTFOUND','EAI_AGAIN'].includes(error.code) || error.command==='CONN') throw error
      throw new SmtpUnknown('SMTP_UNCONFIRMED')
    } finally { transport.close() }
  }
}

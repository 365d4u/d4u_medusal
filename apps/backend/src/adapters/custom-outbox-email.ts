import { formatCentsToMajorString, formatCentsUsd } from '../shared/contracts'
import {
  amountCard, brandEmailLayout, brandFooterText, detailCard, emailButton, emailIntro,
  emailMoney, emailNote, paymentBadge, paymentConfirmed,
} from '../lib/brand-email-layout'
import { SmtpUnknown } from '../lib/mail-outbox'
import { validInvoiceEmail } from '../lib/invoice-note'
import { paidSmtpSettings } from '../lib/paid-smtp'
import { resolveCustomStorefrontUrl } from '../modules/customization/payment-urls'

export interface ReceiptItem {
  order_id: string
  order_no: string
  label: string
  amount_cents: number
  total_paid_cents: number
  grand_total_cents: number
  stage: number
}
export interface ReceiptEmail {
  paid_at?: string | null
  recipient: string
  currency_code: string
  items: ReceiptItem[]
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
  const orders = receipt.items.map(item => {
    const progressUrl = ordersUrl + '/' + encodeURIComponent(item.order_id)
    const stage = stages[item.stage] ?? stages[0]
    const progress = `Paid ${progressMoney(item.total_paid_cents)} / ${progressMoney(item.grand_total_cents)}`
    const amount = money(item.amount_cents)
    const title = `Order #${item.order_no}`
    const details = [item.label, stage, progress].join('\n')
    return {
      progressUrl,
      html: detailCard({ title, amount, details, progressUrl }),
      text: [title, item.label, `This payment  ${amount}`, stage, progress, 'View Order Progress', progressUrl].join('\n'),
    }
  })
  const heading = 'Custom payment received'
  const received = receiptDate(receipt.paid_at)
  const action = 'Track 4-Stage Progress'
  const url = orders.length === 1 ? orders[0].progressUrl : ordersUrl
  const note = 'Your payment goes toward your physical jewelry. Concept sketches and 3D design previews are included at no extra cost.'
  const html = brandEmailLayout({
    heading, badge: 'CUSTOM STUDIO',
    preheader: `We received ${total} toward your custom jewelry. Follow the progress of your order.`,
    bodyHtml: [
      paymentBadge(), emailIntro(heading, received), amountCard('Amount Settled', total),
      ...orders.map(order => order.html), emailButton(action, url), emailNote(note),
    ].join('\n'),
  })
  const text = [
    paymentConfirmed, heading, ...(received ? [received] : []), `Amount Settled  ${total}`, '',
    orders.map(order => order.text).join('\n\n'), '', action, url, '', note, '', brandFooterText,
  ].join('\n')
  return { subject: '365D4U custom order payment received', html, text }
}

export function customEmailSender(env: NodeJS.ProcessEnv = process.env, createTransport = require('nodemailer').createTransport) {
  if (!['1', 'true'].includes(env.CUSTOM_ORDER_EMAIL_ENABLED ?? '')) return null
  const settings = paidSmtpSettings(env)
  const origin = resolveCustomStorefrontUrl(env.CUSTOM_STOREFRONT_URL?.trim() || env.STOREFRONT_URL)
  if (!settings || !origin) return null
  return async (id: string, email: ReceiptEmail) => {
    if (!validInvoiceEmail(email.recipient)) throw new Error('SMTP_INVALID_RECIPIENT')
    const transport = createTransport(settings.options)
    try {
      const result = await transport.sendMail({ ...receiptMail(email, origin), from: settings.from,
        to: { address: email.recipient }, messageId: '<' + id + '@' + new URL(origin).hostname + '>' })
      if (!result.accepted?.some((value: string) => value.toLowerCase() === email.recipient.toLowerCase()))
        throw new Error('SMTP_RECIPIENT_REJECTED')
    } catch (error:any) {
      if (error.message==='SMTP_RECIPIENT_REJECTED' || (error.responseCode>=400 && error.responseCode<600)) throw error
      throw new SmtpUnknown('SMTP_UNCONFIRMED')
    } finally { transport.close() }
  }
}

import { formatCentsToMajorString } from '../shared/contracts'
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
  paid_at: string
  recipient: string
  currency_code: string
  items: ReceiptItem[]
}

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

export function receiptMail(receipt: ReceiptEmail, origin: string) {
  const amount = (cents: number) => receipt.currency_code.toUpperCase() + ' ' + formatCentsToMajorString(cents)
  const lines = receipt.items.map(item => {
    const url = origin + '/account/custom-orders/' + encodeURIComponent(item.order_id)
    const stage = item.stage ? 'Stage ' + item.stage : 'Awaiting stage 1'
    const details = [item.order_no, item.label, 'Payment received: ' + amount(item.amount_cents),
      'Paid as of this payment: ' + amount(item.total_paid_cents) + ' / ' + amount(item.grand_total_cents), stage]
    return { text: [...details, url].join('\n'), html: '<p>' + details.map(escapeHtml).join('<br>') +
      '<br><a href="' + escapeHtml(url) + '">View your custom order</a></p>' }
  })
  const total = amount(receipt.items.reduce((sum, item) => sum + item.amount_cents, 0))
  // Older durable snapshots predate paid_at. Never substitute the delivery time.
  const received = receipt.paid_at ? 'Payment received at ' + receipt.paid_at : 'Payment received'
  return { subject: '365D4U custom order payment received',
    text: '365D4U — ' + received + ' · ' + total + '\n\n' + lines.map(item => item.text).join('\n\n'),
    html: '<h1>365D4U</h1><h2>' + escapeHtml(received) + ' · ' + escapeHtml(total) + '</h2>' + lines.map(item => item.html).join('') }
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
    } finally { transport.close() }
  }
}

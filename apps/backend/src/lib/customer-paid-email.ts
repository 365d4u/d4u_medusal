import { formatVariantTitleDisplay } from '../shared/contracts'
import {
  amountCard, brandEmailLayout, brandFooterText, detailCard, emailButton, emailIntro,
  emailMoney, emailNote, paymentBadge, paymentConfirmed, secureEmailUrl,
} from './brand-email-layout'
import { validInvoiceEmail } from './invoice-note'
import { orderPdf } from './order-pdf'

// WooCommerce's processing-order email excludes manual PayPal / Paypal Direct.
// The current PayPal gateway maps to ppcp-gateway and is eligible.
import { installmentProvider, plans } from '../modules/oceanpayment/installments'
export const CUSTOMER_EMAIL_PROVIDERS = ['pp_paypal_paypal','pp_oceanpayment_oceanpayment','pp_oceanpayment-applepay_oceanpayment',...plans.map(p=>p.id)]
export function customerEmailCutoff(env:NodeJS.ProcessEnv=process.env) {
  const cutoff=Date.parse(env.CUSTOMER_PAID_EMAIL_START_AT||'')
  return Number.isFinite(cutoff)?cutoff:null
}
export function customerPaidRecipient(order:any) {
  const email=String(order.email||'').trim().toLowerCase()
  return validInvoiceEmail(email)?email:null
}
export function customerPaidEmailEligible(order:any,payment:any,env:NodeJS.ProcessEnv=process.env,installmentStart?:number) {
  const general=customerEmailCutoff(env)
  const cutoff=installmentProvider(payment.provider_id) && installmentStart!=null
    ? Math.min(general??Infinity,installmentStart) : general
  return cutoff!==null && Date.parse(payment.captured_at)>=cutoff && CUSTOMER_EMAIL_PROVIDERS.includes(payment.provider_id)
    && !['canceled','cancelled'].includes(order.status) && Number(order.total)>0
    && (order.payment_collections||[]).reduce((sum:number,c:any)=>sum+Number(c.captured_amount||0),0)>=Number(order.total)
}

const paymentNames: Record<string, string> = {
  'ppcp-gateway': 'PayPal',
  oceancreditcardonepage: 'Credit or Debit Card',
  oceanapplepay: 'Apple Pay',
  oceanpayment_klarana: 'Klarna',
  oceanpayment_afterpay: 'Cash App Afterpay',
}

function formatAddress(address: any) {
  if (!address) return ''
  return [
    [address.first_name, address.last_name].filter(Boolean).join(' '),
    address.company, address.address_1, address.address_2,
    [address.city, address.province, address.postal_code].filter(Boolean).join(', '),
    String(address.country_code || '').toUpperCase(),
  ].filter(Boolean).join('\n').trim()
}

export function customerPaidEmail(order: any, method: string) {
  const currency = String(order.currency_code).toUpperCase()
  const money = (value: number) => emailMoney(Number(value || 0).toFixed(2), currency)
  const products = (order.items || []).map((item: any) => ({
    title: formatVariantTitleDisplay(String(item.title || item.product_title || 'Item')),
    quantity: Number(item.quantity),
    amount: money(item.total ?? Number(item.unit_price) * Number(item.quantity)),
  }))
  const shipping = formatAddress(order.shipping_address)
  const billing = formatAddress(order.billing_address)
  const addresses = [
    { title: 'Shipping address', details: shipping },
    { title: 'Billing address', details: billing ? [billing, order.email].filter(Boolean).join('\n') : '' },
  ].filter(address => address.details)
  const firstName = String(order.billing_address?.first_name || '').trim()
  const greeting = firstName ? `Hi ${firstName},` : 'Hi,'
  const payment = paymentNames[method] || method
  const total = money(order.total)
  const heading = 'Thank you for your order'
  const intro = `${greeting}\nWe received your payment for Order #${order.display_id} via ${payment}. We’re now processing your order.`
  const receipt = 'Your official PDF receipt is attached for your records.'
  const origin = secureEmailUrl(process.env.STOREFRONT_URL)?.origin
  const account = origin && origin + '/account'
  const action = 'View Order in My Account'
  const html = brandEmailLayout({
    heading, badge: 'ORDER RECEIPT',
    preheader: `Payment confirmed for Order #${order.display_id}. Your PDF receipt is attached.`,
    bodyHtml: [
      paymentBadge(), emailIntro(heading, intro), amountCard('Total Paid', total),
      ...products.map(item => detailCard({ title: item.title, details: `Qty ${item.quantity}`, amount: item.amount })),
      ...addresses.map(detailCard), emailNote(receipt),
      account ? emailButton(action, account) : '',
    ].join('\n'),
  })
  const text = [
    paymentConfirmed, heading, '', intro, '', `Total Paid  ${total}`, '',
    ...products.map(item => `${item.title} × ${item.quantity}  ${item.amount}`),
    ...addresses.map(address => `\n${address.title}\n${address.details}`),
    '', receipt, ...(account ? ['', action, account] : []), '', brandFooterText,
  ].join('\n')
  return { subject: 'Your 365D4U order has been received!', html, text }
}

export async function customerPaidAttachment(order:any) {
  // Customer-facing snapshot only; never pass staff notes or internal metadata.
  const {display_id,created_at,email,currency_code,total,items,billing_address,shipping_address}=order
  const pdf=await orderPdf([{order:{display_id,created_at,email,currency_code,total,items,billing_address,shipping_address},invoice:{status:'paid'}}])
  return {filename:`invoice-${String(display_id).replace(/[^0-9]/g,'')}.pdf`,content:pdf.toString('base64'),encoding:'base64',contentType:'application/pdf'}
}

import { stageEmail } from './stage-email'
import { analyzeSmsText, DEFAULT_SMS_HOSTS, type CommsTemplate } from '../../shared/contracts/comms'
import { renderAccountEmail } from '../account-email-template'
import { invoiceCopyEmail, invoiceEmailText, buildInvoiceEmailTemplate } from '../invoice-email-template'
import { failureEmail } from '../klarna-notifications'
import { retryMessage } from '../installment-customer-mail'
import { internalHoldEmail, paidEmail } from '../payment-notification-outbox'
import { customerPaidEmail } from '../customer-paid-email'
import { receiptMail } from '../../adapters/custom-outbox-email'
import { mailEscape } from '../mail-escape'
import { renderTemplate, type EmailContent } from './registry'

const site = 'https://www.365d4u.com'
const example: Record<string, string> = {
  ORDER_ID: '200001',
  EMAIL: 'customer@example.test',
  PRICE: '$100.00',
  AMOUNT: 'USD 100.00',
  PRODUCT: 'Custom ring',
  NOTE: 'Example invoice note',
  PAY_URL: site + '/pay/example',
  SITE_URL: site,
  CODE: '000000',
  PURPOSE: 'login',
  TRACKING_URL: site + '/track',
  MESSAGE: 'We have received your request.',
}
function content(key: string): EmailContent {
  const { ORDER_ID: order_no, EMAIL: email, PRODUCT: title } = example
  const address = {
    firstName: 'Example',
    lastName: 'Buyer',
    address1: '',
    address2: '',
    company: '',
    city: '',
    country: 'US',
    state: '',
    postCode: '',
    phone: '',
  }
  const payment = {
    email,
    order_no,
    amount: 100,
    shipping: address,
    billing: address,
    method: 'ppcp-gateway',
    source_type: 'website',
  }
  const invoice = {
    html: buildInvoiceEmailTemplate().replace(/\{\{([A-Z_]+)\}\}/g, (_, k) => mailEscape(example[k])),
    text: invoiceEmailText(order_no, example.PRICE, title, example.NOTE, example.PAY_URL, site),
    subject: 'Invoice #' + order_no,
  }
  switch (key) {
    case 'invoice':
      return invoice
    case 'invoice_copy':
      return invoiceCopyEmail(order_no, email, '100.00', invoice)
    case 'paid_notification':
      return paidEmail(payment, 'USD', site)
    case 'invoice_hold_internal':
      return internalHoldEmail(payment, 'USD', site)
    case 'customer_processing_order':
      return customerPaidEmail(
        {
          display_id: order_no,
          email,
          total: 100,
          currency_code: 'usd',
          items: [{ title, quantity: 1, unit_price: 100 }],
        },
        payment.method,
      )
    case 'account_auth_code':
      return renderAccountEmail('login', example.CODE)
    case 'order_progress_notice':
      return stageEmail(['sketch','finished'].map((stage_bucket,i)=>({order_no:String(200001+i),stage_bucket,
        version_no:2-i,message_text:'Your order is ready for review.',media_snapshot_json:[]})),
        (process.env.STOREFRONT_PUBLIC_ORIGIN || site)+'/account/messages/notice/'+'x'.repeat(43))
    case 'custom_order_milestone':
      return receiptMail(
        {
          recipient: email,
          currency_code: 'usd',
          items: [
            {
              item_type: 'flow_order_milestone',
              order_id: 'example',
              order_no,
              label: title,
              amount_cents: 10000,
            },
          ],
        },
        site,
      )
    case 'installment_payment_failed':
      return retryMessage(
        { provider_id: 'pp_oceanpayment-klarna_oceanpayment', order_no, amount: '100.00', currency: 'USD' },
        example.PAY_URL,
      )
    case 'klarna_internal_alert':
      return failureEmail({
        provider_id: 'pp_oceanpayment-klarna_oceanpayment',
        order_no,
        amount: '100.00',
        currency: 'USD',
        payer: email,
        trade: 'example',
      })
    default:
      throw new Error('Unknown email template')
  }
}
export function preview(t: CommsTemplate, variables: Record<string, string>, hosts = DEFAULT_SMS_HOSTS) {
  if (t.template_key === 'sms_order_shipped') hosts = hosts.filter((h) => DEFAULT_SMS_HOSTS.includes(h))
  const values = Object.fromEntries(Object.entries(example).filter(([name]) => t.allowed_variables.includes(name)))
  const message = renderTemplate(
    t,
    { ...values, ...variables },
    t.channel === 'email' ? content(t.template_key) : undefined,
  )
  return t.channel === 'email'
    ? message
    : { text: message.text, analysis: analyzeSmsText(message.text, { allowed_link_hosts: hosts }) }
}

import { CommsTemplate, analyzeSmsText, type CommsChannel } from '../../shared/contracts/comms'
import { brandEmailLayout, secureEmailUrl } from '../brand-email-layout'
import { buildInvoiceEmailTemplate } from '../invoice-email-template'
import { mailEscape } from '../mail-escape'

export class CommsError extends Error {
  constructor(
    public code: string,
    public status = 400,
  ) {
    super(code)
  }
}
const common = { version: 0, updated_at: null, updated_by: null, is_customized: false }
function email(
  template_key: string,
  name: string,
  category: CommsTemplate['category'],
  variables: string[],
  subject = '{{SUBJECT}}',
) {
  return CommsTemplate.parse({
    ...common,
    template_key,
    name,
    category,
    channel: 'email',
    enabled: true,
    subject,
    body_html: template_key === 'invoice' ? buildInvoiceEmailTemplate() : '{{CONTENT}}',
    body_text: '{{TEXT}}',
    allowed_variables: ['SUBJECT', 'CONTENT', 'TEXT', ...variables],
    use_brand_layout: [
      'invoice',
      'invoice_copy',
      'account_auth_code',
      'customer_processing_order',
      'custom_order_milestone',
      'order_progress_notice',
      'installment_payment_failed',
    ].includes(template_key),
    compliance_scope:
      category === 'internal_alert'
        ? 'internal'
        : category === 'auth_security'
          ? 'auth_otp'
          : 'account_notification',
  })
}
function sms(
  template_key: string,
  name: string,
  category: CommsTemplate['category'],
  body: string,
  allowed_variables: string[],
) {
  return CommsTemplate.parse({
    ...common,
    template_key,
    name,
    category,
    channel: 'sms',
    enabled: false,
    subject: null,
    body_html: null,
    body_text: body + ' Reply STOP to opt out.',
    allowed_variables,
    use_brand_layout: false,
    compliance_scope: category === 'delivery' ? 'delivery_notification' : 'customer_care',
  })
}
const legacy = ['ORDER_ID', 'PAY_URL', 'PRICE', 'PRODUCT', 'NOTE', 'SITE_URL', 'EMAIL', 'AMOUNT']
export const registry = [
  email('invoice', 'Invoice / payment link', 'order_payment', legacy, 'Invoice #{{ORDER_ID}}'),
  email('invoice_copy', 'Invoice sent – internal copy', 'internal_alert', legacy),
  email('paid_notification', 'Payment received – internal', 'internal_alert', legacy),
  email('customer_processing_order', 'Order payment receipt', 'order_payment', legacy),
  email('account_auth_code', 'Account verification code', 'auth_security', ['CODE', 'PURPOSE']),
  email('order_progress_notice','Order progress notice','custom_fulfillment',['ORDER_ID','SITE_URL']),
  email('custom_order_milestone', 'Custom order receipt', 'custom_fulfillment', ['ORDER_ID', 'EMAIL', 'AMOUNT']),
  email('installment_payment_failed', 'Installment payment retry', 'order_payment', ['ORDER_ID', 'EMAIL']),
  email('klarna_internal_alert', 'Klarna / Afterpay failure', 'internal_alert', ['ORDER_ID']),
  email('invoice_hold_internal', 'Invoice on hold', 'internal_alert', ['ORDER_ID']),
  sms(
    'sms_order_shipped',
    'Order shipped',
    'delivery',
    '365D4U: Your order has shipped. Track it here: {{TRACKING_URL}}',
    ['TRACKING_URL'],
  ),
  sms(
    'sms_order_delivered',
    'Order delivered',
    'delivery',
    '365D4U: Your package has been delivered. Reply if you need help.',
    [],
  ),
  sms('sms_customer_support_reply', 'Customer support reply', 'manual_support', '365D4U Support: {{MESSAGE}}', [
    'MESSAGE',
  ]),
  sms(
    'sms_custom_update',
    'Custom order update',
    'custom_fulfillment',
    '365D4U: Your custom order has an update. Please check your account.',
    [],
  ),
]
export function defaultTemplate(channel: CommsChannel, key: string) {
  const t = registry.find((t) => t.channel === channel && t.template_key === key)
  if (!t) throw new CommsError('unknown_template', 404)
  return t
}

const token = /\{\{([A-Z][A-Z0-9_]*)\}\}/g
// Editable fragments only. Full system documents come from application code.
function validateHtml(html: string) {
  if (html === buildInvoiceEmailTemplate()) return
  const rest = html.replace(
    /<\/?(?:p|br|b|strong|em|i|u|h[1-6]|div|span|ul|ol|li|table|tbody|thead|tr|td|th|blockquote|hr|a)(?:\s+(?:class|align|width|height|colspan|style)="[^"<>]*"|\s+href="(?:https:\/\/[^\s"<>]+|\{\{(?:PAY_URL|SITE_URL)\}\})")*\s*\/?>/gi,
    (tag) => {
      if (
        tag.replace(/href="\{\{(?:PAY_URL|SITE_URL)\}\}"/g, '').includes('{{') ||
        /url\s*\(|expression\s*\(|javascript:|@import/i.test(tag)
      )
        throw new CommsError('unsafe_html')
      return ''
    },
  )
  if (rest.includes('<')) throw new CommsError('unsafe_html')
}
export function validateTemplate(t: CommsTemplate) {
  const checked = CommsTemplate.parse(t)
  for (const [field, source] of Object.entries({ subject: t.subject, html: t.body_html, text: t.body_text })) {
    if (!source) continue
    const remainder = source.replace(token, (_, key) => {
      if (!t.allowed_variables.includes(key) || (key === 'CONTENT' && field !== 'html'))
        throw new CommsError('unknown_variable')
      return ''
    })
    if (/\{\{|\}\}/.test(remainder)) throw new CommsError('invalid_variable')
  }
  if (t.template_key==='order_progress_notice' && (t.body_html?.split('{{CONTENT}}').length!==2 ||
    t.subject?.includes('{{TEXT}}') || t.body_html?.includes('{{TEXT}}') || t.body_text?.split('{{TEXT}}').length!==2)) throw new CommsError('notice_content_required')
  if (t.body_html) validateHtml(t.body_html)
  if (t.template_key === 'sms_order_shipped') {
    const text = t.body_text ?? ''
    if (
      !text.includes('{{TRACKING_URL}}') ||
      analyzeSmsText(text, { allowed_link_hosts: [] }).unapproved_hosts.length
    )
      throw new CommsError('tracking_url_required')
  }
  return checked
}

export type EmailContent = { subject: string; html: string; text?: string }
export function renderTemplate(t: CommsTemplate, values: Record<string, string>, original?: EmailContent) {
  for (const key of Object.keys(values)) {
    if (!t.allowed_variables.includes(key) || ['CONTENT', 'SUBJECT', 'TEXT'].includes(key))
      throw new CommsError('unknown_variable')
  }
  const data: Record<string, string> = { ...values, SUBJECT: original?.subject ?? '', TEXT: original?.text ?? '' }
  function replace(source: string | null, html = false) {
    return (source ?? '').replace(token, (_, key) => {
      if (!t.allowed_variables.includes(key)) throw new CommsError('unknown_variable')
      if (key === 'CONTENT') {
        if (!html || !original) throw new CommsError('unsafe_content')
        return original.html
      }
      const value = String(data[key] ?? '')
      if (t.channel === 'sms' && !value.trim()) throw new CommsError('missing_variable')
      if (value && ['SITE_URL', 'PAY_URL', 'TRACKING_URL'].includes(key) && !secureEmailUrl(value))
        throw new CommsError('invalid_url')
      return html ? mailEscape(value) : value
    })
  }
  const subject = replace(t.subject).replace(/[\r\n]+/g, ' ')
  const body = replace(t.body_html, true)
  const html =
    t.use_brand_layout && !/^\s*<!doctype html/i.test(body)
      ? brandEmailLayout({ heading: subject, preheader: subject, badge: 'PRIVATE CLIENT', bodyHtml: body })
      : body
  return { subject, html, text: t.body_text === null ? (original?.text ?? '') : replace(t.body_text) }
}

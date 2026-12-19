import {
  amountCard, brandEmailLayout, brandFooterText, detailCard, emailButton, emailIntro, emailLink, emailNote, paymentBadge,
} from './brand-email-layout'

const heading = 'Complete your payment'
const intro = 'Your advisor has prepared this invoice for you. Please review the details below before paying.'
const action = 'Complete Payment Securely'
const store = 'Visit our store'
const copySlot = '<!-- invoice-copy -->'

// Keep the editable default and the live renderer on the same placeholder-only template.
// Resolve the logo at render time as well, since settings may load after module initialization.
export function buildInvoiceEmailTemplate() {
  return brandEmailLayout({
    heading,
    preheader: 'Your invoice for Order #{{ORDER_ID}} is ready. Total due is {{PRICE}} USD.',
    badge: 'PRIVATE CLIENT',
    bodyHtml: [
      copySlot, paymentBadge('Order #{{ORDER_ID}}'), emailIntro(heading, intro),
      amountCard('Total Due', '{{PRICE}} USD'),
      '<h2 class="mail-white" style="margin:0 0 10px;color:#111111;font-size:16px;line-height:22px;">Order summary</h2>',
      detailCard({ title: '{{PRODUCT}}', details: '{{NOTE}}' }),
      emailButton(action, '{{PAY_URL}}', emailLink(store, '{{SITE_URL}}')),
    ].join('\n'),
  })
}

export const invoiceEmailTemplate = buildInvoiceEmailTemplate()

export function invoiceEmailText(order: string, price: string, products: string, note: string, url: string, origin: string) {
  return [
    `Order #${order}`, heading, intro, '', `Total Due  ${price} USD`, '', 'Order summary', products,
    ...(note ? ['Your advisor’s note', note] : []),
    '', action, url, '', store, origin, '', brandFooterText,
  ].join('\n')
}

export function invoiceCopyEmail(order: string, recipient: string, amount: string, mail: { html: string; text: string }) {
  const notice = `We sent invoice #${order} to ${recipient} for $${amount} USD.`
  const banner = emailNote(notice)
  // Saved customer templates can be complete documents or just HTML fragments.
  let html = mail.html
  if (html.includes(copySlot)) html = html.replace(copySlot, () => banner)
  else if (/<body\b[^>]*>/i.test(html)) html = html.replace(/<body\b[^>]*>/i, tag => tag + banner)
  else html = banner + html
  return {
    subject: `We sent your invoice #${order} for $${amount} USD`,
    html, text: `${notice}\n\n${mail.text}`,
  }
}

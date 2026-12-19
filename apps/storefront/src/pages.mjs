import { readFileSync } from 'node:fs'
import { escape, money } from './views.mjs'

const template = name => readFileSync(new URL(`../templates/${name}`, import.meta.url), 'utf8')
const header = template('header.html')
const footer = template('footer.html')
const contactTools = template('contact-tools.html')
const invoiceHeader = template('invoice-header.html')
const invoice = template('invoice.html')
const payment = template('payment.html')

const pages = new Map(Object.entries(JSON.parse(template('pages.json'))).map(([name, page]) => [
  name === 'home' ? '/' : `/${name}/`,
  { ...page, content: template(`pages/${name}.html`) },
]))

const style = name => `<link rel="stylesheet" href="/assets/${name}.css?v=standalone">`
const script = name => `<script defer src="/assets/${name}.js?v=${name === 'invoice-payment' ? 'payment-states-1' : 'standalone'}"></script>`

function document({ title, styles, scripts, content, bodyClass = '' }) {
  return `<!doctype html>
<html lang="en-US">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(title)}</title>
  <link rel="icon" href="https://img.3654u.top/c365/2025/09/cropped-20241018-115813-32x32.png" type="image/png">
  ${styles.map(style).join('\n  ')}
  ${scripts.map(script).join('\n  ')}
</head>
<body${bodyClass ? ` class="${bodyClass}"` : ''}>
  <a class="skip-link screen-reader-text" href="#main-content">Skip to content</a>
  ${content}
</body>
</html>`
}

export function renderStorefront(content, title = '365D4U', page = {}) {
  const styles = ['fonts', 'layout', 'navigation', 'footer', 'activity', 'storefront']
  const scripts = ['navigation', 'footer', 'contact', 'live-shopping']
  if (page.activity !== false) scripts.push('activity')
  if (page.style) styles.push(`pages/${page.style}`)
  styles.push('storefront-parity')
  if (page.masonry) scripts.push('vendor/masonry.pkgd.min', 'vendor/imagesloaded.pkgd.min')
  if (page.script) scripts.push(`pages/${page.script}`)
  scripts.push('storefront')

  return document({ title, styles, scripts, content: `
    <div class="site-layout">
      ${header}
      ${content}
      ${footer}
    </div>
    ${page.activity === false ? '' : contactTools}` })
}

export function renderContentPage(route, insertions = {}) {
  const page = pages.get(route.endsWith('/') ? route : `${route}/`)
  if (!page) return null
  let content = page.content
  for (const [name, value] of Object.entries(insertions)) {
    content = content.replace(`__D4U_${name}__`, () => value)
  }
  return renderStorefront(content, page.title, page)
}

function renderInvoice({ number, rows, total }, title, content, scripts, data = '') {
  const main = invoice.replace('__INVOICE_NUMBER__', () => escape(number))
    .replace('__INVOICE_TOTAL__', () => total)
    .replace('__INVOICE_CONTENT__', () => content)
    .replace('__INVOICE_ROWS__', () => rows)
  return document({
    title,
    bodyClass: 'invoice-page',
    styles: ['fonts', 'layout', 'invoice-layout', 'invoice-payment'],
    scripts: ['invoice-navigation', ...scripts],
    content: `<div class="site-layout">${invoiceHeader}${main}</div>${data}`,
  })
}

export const invoiceDeclined = 'Your payment was declined. Please try again or choose another payment method.'

export function renderInvoicePayment({ data, failed, ...summary }) {
  return renderInvoice(summary, `Pay - Order: ${summary.number}`, payment.replace('__INVOICE_PAYMENT_STATUS__', failed ? invoiceDeclined : ''),
    ['address-states', 'invoice-payment', 'address-select'],
    `<script type="application/json" id="invoice-data">${data}</script>`)
}

const receiptProviders = new Map([
  ['pp_paypal_paypal', 'PayPal'],
  ['pp_oceanpayment_oceanpayment', 'Debit or Credit Card Payment'],
  ['pp_oceanpayment-applepay_oceanpayment', 'ApplePay Payment'],
])
const receiptDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Shanghai' })
const countryNames = new Intl.DisplayNames(['en-US'], { type: 'region' })

function receiptAddress(address, heading) {
  if (!address?.address_1) return ''
  const code = String(address.country_code ?? '').toUpperCase()
  const country = /^[A-Z]{2}$/.test(code) ? countryNames.of(code) : ''
  const lines = [
    [address.first_name, address.last_name].filter(Boolean).join(' '),
    address.company, address.address_1, address.address_2,
    [address.city, address.province, address.postal_code].filter(Boolean).join(', '),
    country, address.phone,
  ].filter(Boolean)
  return `<section class="receipt-address"><h2>${heading}</h2><address>${lines.map(escape).join('<br>')}</address></section>`
}

export function renderInvoiceThankYou(invoice) {
  const number = escape(invoice.display_id)
  const total = money(invoice.amount, invoice.currency_code)
  const paidAt = Date.parse(invoice.receipt_payment?.paid_at)
  const method = receiptProviders.get(invoice.receipt_payment?.provider_id)
  const rows = invoice.items.map((item, index) => `<tr>
    <td>${escape(item.title)}${item.quantity > 1 ? ` <span class="receipt-quantity">× ${escape(item.quantity)}</span>` : ''}${index === 0 && invoice.customer_note ? `<div class="receipt-note">${escape(invoice.customer_note)}</div>` : ''}</td>
    <td>${money(Number(item.unit_price) * Number(item.quantity), invoice.currency_code)}</td>
  </tr>`).join('')

  return renderStorefront(`<main id="main-content" class="invoice-receipt">
    <h1>Order received</h1>
    <section id="invoice-paid" aria-label="Order summary">
      <p class="receipt-thanks">Thank you. Your order has been received.</p>
      <dl class="receipt-summary">
        <div class="receipt-highlight receipt-number"><dt>Order #:</dt><dd>${number}</dd></div>
        ${Number.isFinite(paidAt) ? `<div><dt>Paid Date:</dt><dd>${receiptDate.format(paidAt)}</dd></div>` : ''}
        <div><dt>Total:</dt><dd>${total}</dd></div>
        ${invoice.email ? `<div class="receipt-highlight"><dt>Email:</dt><dd>${escape(invoice.email)}</dd></div>` : ''}
        ${method ? `<div><dt>Payment:</dt><dd>${method}</dd></div>` : ''}
      </dl>
    </section>
    <section aria-labelledby="receipt-details"><h2 id="receipt-details">Order details</h2>
      <table class="receipt-items">
        <thead><tr><th scope="col">Product</th><th scope="col">Total</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><th scope="row">Total:</th><td>${total}</td></tr></tfoot>
      </table>
    </section>
    ${receiptAddress(invoice.billing_address, 'Billing address')}
  </main>`, `Order received – ${number}`, { style: 'invoice-receipt', activity: false })
}

const invoiceNotices = {
  paid: `<p><span class="invoice-paid-check" aria-hidden="true">✓</span> Your payment was successful, and the order status is now <strong>Paid</strong>.</p>
    <p>This link can no longer be used to make another payment.</p>
    <p>If you need any assistance, please feel free to <a href="/contact/">contact us</a>.</p>`,
  on_hold: `<p>Your payment is on hold while PayPal confirms it. We’ll start processing your order once the payment is completed.</p>
    <p>Please wait for confirmation before making another payment. <a href="/contact/">Contact us</a> if you need assistance.</p>`,
  echeck: `<p>Thanks! Your payment was sent as an <strong>eCheck</strong>. PayPal eChecks usually take <strong>5–7 business days</strong> to clear and may fail to clear.</p>
    <p>We’ll start processing your order once the payment status changes to <strong>Completed</strong>.</p>
    <p>If you’d like to avoid the wait, contact your bank about canceling the pending eCheck. Once it’s canceled, <a href="/contact/">contact us</a> for a new invoice to pay by debit or credit card or with your PayPal balance.</p>`,
  refunded: `<p>This order’s status is <strong>Refunded</strong> and it can no longer be paid using this link. Please <a href="/contact/">contact us</a> if you need assistance.</p>`,
  canceled: `<p>This order’s status is <strong>Cancelled</strong> and it can no longer be paid using this link. Please <a href="/contact/">contact us</a> if you need assistance.</p>`,
}

export function renderInvoiceStatus({ display_id: displayId, status, payment_reason: reason }, data) {
  const number = escape(displayId)
  const notice = reason === 'echeck' ? invoiceNotices.echeck : invoiceNotices[status]
  return document({
    title: `Pay - Order: ${displayId}`,
    bodyClass: 'invoice-page',
    styles: ['fonts', 'layout', 'invoice-layout', 'pages/invoice-receipt'],
    scripts: ['invoice-navigation', ...(data ? ['invoice-payment'] : [])],
    content: `<div class="site-layout">${invoiceHeader}
      <main id="main-content" class="invoice-paid-link">
        <section id="invoice-${status === 'paid' ? 'paid' : 'notice'}" class="invoice-paid-notice" aria-labelledby="invoice-status-heading">
          <span class="invoice-paid-icon" aria-hidden="true">!</span>
          <div>
            <h1 id="invoice-status-heading">Order #${number}</h1>
            ${notice}
          </div>
        </section>
      </main>
    </div>${data ? `<script type="application/json" id="invoice-data">${data}</script>` : ''}`,
  })
}

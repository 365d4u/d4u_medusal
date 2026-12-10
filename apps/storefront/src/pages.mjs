import { readFileSync } from 'node:fs'
import { escape } from './views.mjs'

const template = name => readFileSync(new URL(`../templates/${name}`, import.meta.url), 'utf8')
const header = template('header.html')
const footer = template('footer.html')
const contactTools = template('contact-tools.html')
const invoiceHeader = template('invoice-header.html')
const payment = template('payment.html')

const pages = new Map(Object.entries(JSON.parse(template('pages.json'))).map(([name, page]) => [
  name === 'home' ? '/' : `/${name}/`,
  { ...page, content: template(`pages/${name}.html`) },
]))

const style = name => `<link rel="stylesheet" href="/assets/${name}.css?v=standalone">`
const script = name => `<script defer src="/assets/${name}.js?v=standalone"></script>`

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

export function renderInvoicePayment({ number, rows, total, data }) {
  const content = payment.replaceAll('__INVOICE_NUMBER__', () => escape(number))
    .replace('__INVOICE_ROWS__', () => rows)
    .replaceAll('__INVOICE_TOTAL__', () => total)

  return document({
    title: `Pay - Order: ${number}`,
    bodyClass: 'invoice-page',
    styles: ['fonts', 'layout', 'invoice-layout', 'invoice-payment'],
    scripts: ['invoice-navigation', 'address-states', 'invoice-payment', 'address-select'],
    content: `<div class="site-layout">${invoiceHeader}${content}</div>
      <script type="application/json" id="invoice-data">${data}</script>`,
  })
}

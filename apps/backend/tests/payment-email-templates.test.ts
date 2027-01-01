import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import nodemailer from 'nodemailer'
import { customEmailSender, receiptMail } from '../src/adapters/custom-outbox-email'
import { renderAccountEmail } from '../src/lib/account-email-template'
import { customerPaidAttachment, customerPaidEmail } from '../src/lib/customer-paid-email'
import { EMAIL_DEFAULTS, renderMailTemplate, validateTemplates } from '../src/lib/email-management'
import { enqueueInvoiceEmail, renderInvoiceEmail } from '../src/lib/invoice-email'
import { invoicePayPath } from '../src/lib/invoices'
import { database } from '../src/modules/payment-shared/security'

const origin = 'https://testmedusa.365d4u.com'
const recipient = 'buyer@example.test'
const order = {
  display_id: 200001, email: recipient, currency_code: 'usd', total: 450, created_at: '2026-12-13T21:35:00Z',
  items: [{ title: 'Signet ring', quantity: 2, unit_price: 225 }],
  shipping_address: { first_name: 'Ada', address_1: '1 Maple Street', city: 'New York', country_code: 'us' },
  billing_address: { first_name: 'Ada', address_1: '12 Oak Avenue' },
}
const invoice = {
  ...order, amount: order.total, customer_note: 'Size 6\nBrushed finish',
  payment_url: origin + invoicePayPath({ display_id: order.display_id, token: 'd'.repeat(64) }),
}
const item = {
  order_id: 'co_a', order_no: 'C123', label: 'Custom ring', stage: 2,
  amount_cents: 45000, total_paid_cents: 65000, grand_total_cents: 90000,
}
const receipt = { paid_at: '2026-12-14T05:35:00+08:00', recipient, currency_code: 'usd', items: [item] }

function setEnv(t: TestContext, key: string, value?: string) {
  const previous = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
  t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
}

function messages() {
  return [
    { badge: 'PRIVATE CLIENT', width: 520, mail: renderAccountEmail('login', '008705') },
    { badge: 'PRIVATE CLIENT', width: 560, mail: renderInvoiceEmail(invoice, origin) },
    { badge: 'ORDER RECEIPT', width: 560, mail: customerPaidEmail(order, 'ppcp-gateway') },
    { badge: 'CUSTOM STUDIO', width: 560, mail: receiptMail(receipt, origin) },
  ]
}

test('The former support address is confined to the historical chat account label', () => {
  const src = join(__dirname, '../src')
  for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (/\.(?:[cm]?[jt]sx?|json|html|txt|md)$/i.test(file)) {
      const source = readFileSync(join(src, file), 'utf8')
      const matches = source.match(/support@custom365d\.com/gi) ?? []
      if (file === join('shared','contracts','customer-tools.ts')) {
        // This inbound account identifies historical threads. It is never an outbound contact.
        assert.match(source, /email: \{ custom: 'support@custom365d\.com', support: 'support@365d4u\.com'/)
        assert.equal(matches.length, 1)
      } else assert.equal(matches.length, 0, file)
    }
  }
})

test('All four mail types share the official image, padded preview, accessible colors and brand footer', t => {
  setEnv(t, 'EMAIL_BRAND_LOGO_LIGHT_URL')
  const logo = 'https://img.3654u.top/c365/brand/logo-365d4u-light.png'
  const defaults = messages()
  for (const { badge, width, mail: { html, text } } of defaults) {
    assert.equal(html.match(/<img\b/g)?.length, 1)
    for (const part of [
      `<img src="${logo}" alt="365D4U" width="36" height="33"`, 'color:#ffffff', 'bgcolor="#0B0B0D"',
      `>${badge}</span>`, `max-width:${width}px`, `<!--[if mso]><table role="presentation" width="${width}"`,
      '<meta name="color-scheme" content="light dark">', '<meta name="supported-color-schemes" content="light dark">',
      'color-scheme: light dark', '@media (prefers-color-scheme: dark)', '[data-ogsc]', 'u + .body', 'linear-gradient(',
      'class="gmail-screen"', 'class="gmail-difference"', 'font-variant-numeric:tabular-nums',
    ]) assert.ok(html.includes(part), part)
    assert.match(html, /<body[^>]*>\s*<div[^>]*display:none[^>]*>[^<]+(?:\u200C\u00A0){90}<\/div>/)
    assert.doesNotMatch(html, /cid:|#1990c6|#7f54b3|border="1"|<script|instagram/i)
    assert.match(html, /href="mailto:support@365d4u\.com"/)
    for (const footer of ['365D4U | Custom365D · Masterpiece Innovation Design Co., Limited.',
      'Need help? support@365d4u.com']) {
      assert.ok(html.replace(/<[^>]*>/g, '').includes(footer))
      assert.ok(text.includes(footer))
    }
  }
  process.env.EMAIL_BRAND_LOGO_LIGHT_URL = 'https://cdn.example.test/logo.png?x=1&y=2'
  for (const { mail } of messages()) assert.ok(mail.html.includes('src="https://cdn.example.test/logo.png?x=1&amp;y=2"'))
  for (const value of ['http://bad.test/x', 'https://user:pass@bad.test/x', 'https://@bad.test/x',
    'https://bad.test/x" onerror="x', 'https://bad.test/x\n', 'https://bad.test:invalid', 'https://bad.test/{{NOTE}}']) {
    process.env.EMAIL_BRAND_LOGO_LIGHT_URL = value
    assert.deepEqual(messages(), defaults, value)
  }
})

test('Editable invoice defaults pass validation and optional notes have no orphan heading', () => {
  const templates = Object.entries(EMAIL_DEFAULTS).map(([id, entry]: any) => ({ id, ...entry }))
  const validated = validateTemplates({ templates })
  assert.equal(validated.length, templates.length)
  const template = validated.find(t => t.id === 'invoice')!
  assert.ok(Buffer.byteLength(template.html) < 20000)
  const values = { ORDER_ID: order.display_id, PRICE: '$450.00', PRODUCT: 'Signet ring × 2',
    PAY_URL: invoice.payment_url, SITE_URL: origin, NOTE: '' }
  const preview = renderMailTemplate(template, values)
  const mail = renderInvoiceEmail({ ...invoice, customer_note: '   ' }, origin)
  for (const html of [preview.html, mail.html]) {
    for (const part of ['Order #200001', 'Complete your payment', 'Total Due', '$450.00 USD', 'Signet ring × 2',
      'Complete Payment Securely', `href="${invoice.payment_url}"`, 'Visit our store', `href="${origin}"`])
      assert.ok(html.includes(part), part)
    assert.match(html, /href="mailto:support@365d4u\.com"/)
    assert.doesNotMatch(html, /\{\{|Shipping|Taxes|\$0\.00|SUPPORT@365D4U\.COM|advisor’s note/)
  }
  assert.doesNotMatch(mail.text, /advisor’s note/)
  assert.ok(renderInvoiceEmail(invoice, origin).text.includes(invoice.customer_note))
})

test('Admin copy keeps one escaped notice inside the document and supports saved templates', async t => {
  setEnv(t, 'DATABASE_URL', 'postgres://invoice-mail-fixture')
  setEnv(t, 'BUSINESS_ENVIRONMENT', 'test')
  setEnv(t, 'STOREFRONT_URL', origin)
  setEnv(t, 'INVOICE_EMAIL_ENABLED', 'true')
  const pool = database(process.env.DATABASE_URL!)
  t.after(() => pool.end())
  const queued: any[] = []
  const templates: any[] = []
  t.mock.method(pool, 'query', async (sql: string, args: any[]) => {
    if (sql.startsWith('SELECT payload')) return { rows: [{ payload: { templates } }] }
    assert.match(sql, /^INSERT INTO d4u_content_record/)
    queued.push(JSON.parse(args[2]))
  })
  const record = { display_id: order.display_id, order_id: 'order_1', invoice_email_enabled: true,
    invoice_email_recipient: "o'hara@example.test" }
  await enqueueInvoiceEmail(record, invoice)
  const [customer, copy] = queued
  assert.equal(copy.channel, 'admin_copy')
  assert.equal(copy.recipient, 'zsc@365d4u.top')
  assert.doesNotMatch(customer.mail.html, /We sent invoice|o&#39;hara/)
  assert.match(copy.mail.html, /<body[\s\S]*class="mail-note mail-copy"[^>]*>We sent invoice #200001 to o&#39;hara@example\.test for \$450\.00 USD\.[\s\S]*<h1/)
  assert.equal(copy.mail.html.match(/We sent invoice/g)?.length, 1)
  assert.ok(copy.mail.text.includes(record.invoice_email_recipient))
  templates.push({ id: 'invoice', subject: 'Link', html: '<p>Pay {{PRICE}}</p>' },
    { id: 'invoice_copy', subject: 'Copy #{{ORDER_ID}}', html: '<div>{{EMAIL}} {{AMOUNT}}</div>{{CONTENT}}' })
  await enqueueInvoiceEmail(record, invoice)
  assert.equal(queued[3].mail.subject, 'Copy #200001')
  assert.match(queued[3].mail.html, /^<div>o&#39;hara@example.test USD 450.00<\/div>[\s\S]*<p>Pay \$450\.00<\/p>$/)
})

test('Order receipts show the actual payment method and only link to a credential-free HTTPS origin', t => {
  setEnv(t, 'STOREFRONT_URL', origin + '/')
  for (const [method, label] of [['ppcp-gateway', 'PayPal'], ['oceancreditcardonepage', 'Credit or Debit Card'], ['oceanapplepay', 'Apple Pay']]) {
    const { html, text } = customerPaidEmail(order, method)
    for (const part of ['✓ Payment Confirmed', 'Thank you for your order', 'Hi Ada,', 'Order #200001', label, 'Total Paid',
      '$450.00 USD', 'Shipping address', '1 Maple Street', 'Billing address', '12 Oak Avenue', recipient,
      'official PDF receipt', 'View Order in My Account', origin + '/account']) {
      assert.ok(html.includes(part) && text.includes(part), part)
    }
    assert.ok(html.includes('Qty 2'))
  }
  for (const site of ['', 'http://example.test', 'https://user@host.test', 'https:///other.test', 'https://bad.test:bad', 'javascript:alert(1)']) {
    process.env.STOREFRONT_URL = site
    const { html, text } = customerPaidEmail({ ...order, billing_address: {}, shipping_address: null }, 'ppcp-gateway')
    for (const part of [html, text]) {
      assert.match(part, /Hi,/)
      assert.doesNotMatch(part, /Billing address|Shipping address|View Order in My Account|\/account/)
    }
  }
})

test('Custom receipts distinguish each allocation from cumulative progress and select the right account destination', () => {
  const base = origin + '/account/custom-orders'
  const single = receiptMail(receipt, origin)
  for (const part of ['✓ Payment Confirmed', 'Custom payment received', 'Dec 13, 2026 · 21:35 UTC', 'Amount Settled',
    '$450.00 USD', 'C123', 'Custom ring', 'Paid $650.00 / $900.00', 'Stage 2 · 3D Design', 'View Order Progress',
    'Track 4-Stage Progress', 'physical jewelry', 'no extra cost']) {
    assert.ok(single.html.includes(part) && single.text.includes(part), part)
  }
  assert.ok(single.html.includes(`class="mail-button" href="${base}/co_a"`))
  const stages = ['Awaiting Stage 1', 'Stage 1 · Concept Sketch', 'Stage 2 · 3D Design', 'Stage 3 · Production', 'Stage 4 · Final Delivery']
  const items = stages.map((_, stage) => ({
    ...item, stage, order_id: 'id/' + stage, order_no: 'Number-' + stage, label: 'Piece-' + stage, amount_cents: 100 + stage,
  }))
  const multi = receiptMail({ ...receipt, items }, origin)
  assert.ok(multi.html.includes(`class="mail-button" href="${base}"`))
  assert.equal(multi.html.match(/View Order Progress/g)?.length, items.length)
  for (const body of [multi.html, multi.text]) {
    assert.ok(body.includes('$5.10 USD'))
    for (const { order_no, label, stage } of items) {
      for (const part of [order_no, label, stages[stage], `$1.0${stage} USD`, `${base}/id%2F${stage}`])
        assert.ok(body.includes(part), part)
    }
  }
  for (const paid_at of [null, undefined, '', 'invalid']) {
    const { html, text } = receiptMail({ ...receipt, paid_at }, origin)
    assert.doesNotMatch(html + text, /UTC|Invalid Date|NaN|undefined|\d{4}-\d{2}-\d{2}/)
  }
})

test('Customer-supplied names, addresses, products, notes and order numbers stay literal in text and escaped in HTML', () => {
  const unsafe = `<script>"'&`
  const escaped = '&lt;script&gt;&quot;&#39;&amp;'
  const cases = [
    { mail: renderInvoiceEmail({ ...invoice, items: [{ title: 'item' + unsafe, quantity: 1 }], customer_note: 'note' + unsafe }, origin),
      fields: ['item', 'note'] },
    { mail: customerPaidEmail({ ...order, display_id: 'number' + unsafe, billing_address: { first_name: 'name' + unsafe, address_1: 'bill' + unsafe },
      shipping_address: { address_1: 'ship' + unsafe }, items: [{ title: 'product' + unsafe, quantity: 1, total: 450 }] }, 'ppcp-gateway'),
      fields: ['number', 'name', 'bill', 'ship', 'product'] },
    { mail: receiptMail({ ...receipt, items: [{ ...item, order_no: 'custom' + unsafe, label: 'piece' + unsafe }] }, origin),
      fields: ['custom', 'piece'] },
  ]
  for (const { mail, fields } of cases) {
    assert.doesNotMatch(mail.html, /<script>/i)
    for (const field of fields) {
      assert.ok(mail.html.includes(field + escaped), field)
      assert.ok(mail.text.includes(field + unsafe), field)
    }
  }
  assert.throws(() => renderInvoiceEmail({ ...invoice, display_id: unsafe }, origin), /Invalid invoice email payment URL/)
})

test('Nodemailer stream round-trips all four UTF-8 alternatives and only the paid order carries its PDF', async t => {
  const stream = nodemailer.createTransport({ streamTransport: true, buffer: true })
  t.after(() => stream.close())
  const pdf = await customerPaidAttachment(order)
  for (const { badge, mail } of messages()) {
    const hasPdf = badge === 'ORDER RECEIPT'
    const result = await stream.sendMail({
      ...mail, to: recipient, from: 'sender@example.test', textEncoding: 'base64', attachments: hasPdf ? [pdf] : [],
    })
    const raw = result.message.toString()
    assert.doesNotMatch(raw, /^Content-ID:|cid:|multipart\/related/im)
    const types = [...raw.matchAll(/^Content-Type: ([^;\r\n]+)/gim)].map(match => match[1])
    const alternatives = ['multipart/alternative', 'text/plain', 'text/html']
    assert.deepEqual(types, hasPdf ? ['multipart/mixed', ...alternatives, 'application/pdf'] : alternatives)
    const boundary = raw.match(/multipart\/alternative;\s*boundary="([^"]+)"/i)?.[1]
    assert.ok(boundary)
    const parts = raw.split('--' + boundary)
    assert.equal(parts.length, 4)
    for (const [index, expected] of [mail.text, mail.html].entries()) {
      const [headers, encoded] = parts[index + 1].trim().split(/\r?\n\r?\n/)
      assert.match(headers, /charset=utf-8/i)
      assert.match(headers, /Content-Transfer-Encoding: base64/i)
      assert.equal(Buffer.from(encoded, 'base64').toString('utf8'), expected)
    }
    if (hasPdf) {
      assert.match(raw, /Content-Disposition: attachment; filename=invoice-200001\.pdf/i)
      const encoded = raw.split('Content-Type: application/pdf')[1].split(/\r?\n\r?\n/)[1].split(/\r?\n--/)[0]
      assert.equal(Buffer.from(encoded, 'base64').toString('base64'), pdf.content)
    } else assert.doesNotMatch(raw, /^Content-Disposition:/im)
  }
})

test('Custom mail validates the recipient before opening a transport and closes it on rejection', async t => {
  const env = {
    CUSTOM_ORDER_EMAIL_ENABLED: 'true', CUSTOM_STOREFRONT_URL: origin,
    PAID_SMTP_HOST: 'smtp.invalid', PAID_SMTP_USER: 'test', PAID_SMTP_PASSWORD: 'test', PAID_SMTP_FROM: recipient,
  }
  const close = t.mock.fn()
  const create = t.mock.fn(() => ({ close, async sendMail() { return { accepted: ['other@example.test'] } } }))
  assert.equal(customEmailSender({ ...env, CUSTOM_ORDER_EMAIL_ENABLED: 'false' }, create), null)
  assert.equal(customEmailSender({ ...env, PAID_SMTP_FROM: '' }, create), null)
  const send = customEmailSender(env, create)!
  await assert.rejects(send('example', { ...receipt, recipient: 'bad\ncc:bad@example.test' }), /SMTP_INVALID_RECIPIENT/)
  assert.equal(create.mock.callCount(), 0)
  await assert.rejects(send('example', receipt), /SMTP did not accept the notification recipient/)
  assert.equal(close.mock.callCount(), 1)
})

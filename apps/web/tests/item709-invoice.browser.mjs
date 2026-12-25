// Run after next build with node --test tests/item709-invoice.browser.mjs.
// Real production Next server, local Store API doubles and no external traffic.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { chromium } from 'playwright'

const token = 'inv_4abp.dlltXvAz9fcGwy6rU7fxZTE-'
const key = 'wc_order_1234567890123'
const path = '/pay/' + token
const address = { first_name: 'Test', last_name: 'Buyer', city: 'Seattle', address_1: '1 Main St',
  country_code: 'us', province: 'WA', postal_code: '98101', phone: '2065550100' }
const channels = ['paypal', 'ocean_card', 'applepay_hosted', 'klarna', 'afterpay']
const amount = { amount_cents: 135000, currency_code: 'usd' }
const listen = async server => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}

test('invoice SSR, payit rewrite, five methods, safe retries, sticky errors and rollback return', { timeout: 90000 }, async t => {
  const calls = [], errors = []
  let enabled = true, current = null, fail = false, clear = false, seq = 0, settled = false
  const api = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw && JSON.parse(raw)
    const url = req.url
    const reply = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    if (url === '/store/payments/capabilities') return reply({ version: 1, invoice: enabled })
    if (url.startsWith('/store/invoices/')) {
      calls.push('legacy')
      return reply({ invoice: { payment_path: path } }, 404)
    }
    if (!url.startsWith('/store/payments/')) return reply({}, 404)
    calls.push({ url, body })
    if (url.endsWith('/resolve')) {
      if (body.target.kind === 'legacy_invoice' && (body.target.number !== '200005' || body.target.key !== key))
        return reply({ code: 'PAYMENT_NOT_FOUND' }, 404)
      return reply({ version: 1, target_type: 'invoice', display_ref: '200005', target_revision: 'a'.repeat(64),
        ...amount, channels: current && !current.safe_to_retry ? [] : channels, current, invoice: {
          id: 'order_709', email: 'a@example.test', shipping_address: address, billing_address: address,
          status: settled ? 'paid' : 'unpaid', created_at: new Date().toISOString(), payment_path: path,
          items: [{ title: 'Test Ring', unit_price: 1350, quantity: 1 }], ocean_sandbox: false } })
    }
    if (url.endsWith('/intents')) {
      if (fail) return reply({ code: 'PAYMENT_FAILED', message: 'sensitive internal diagnostic' }, 409)
      const ref = 'upi_browser_' + ++seq
      current = { version: 1, ...amount, status: 'awaiting_customer', channel: body.channel, ref,
        target_type: 'invoice', safe_to_retry: true, platform: 'web', receipt: null, error: null,
        clearing_kind: null, expires_at: new Date(Date.now() + 3600000).toISOString(), next_action: { type: 'none' } }
      const fields = { methods: 'ApplePay', backUrl: '/pay/callback', order_number: 'd4u_pi_test', signValue: 'fake' }
      const next_action = body.channel === 'ocean_card'
        ? { type: 'ocean_embedded', environment: 'live', fields: { ...fields, methods: 'Credit Card' } }
        : body.channel === 'applepay_hosted' ? { type: 'ocean_hosted_post', fields,
          url: 'https://secure.oceanpayment.com/gateway/service/pay' }
        : { type: 'redirect_url', provider_order_id: 'ORDER',
          url: body.channel === 'paypal' ? 'https://www.paypal.com/checkoutnow' : 'https://secure.oceanpayment.com/' + body.channel }
      return reply({ ...current, next_action, return_token: 'urt_' + 'r'.repeat(43), capability_token: 'upc_' + 'c'.repeat(43) })
    }
    if (url.endsWith('/returns/confirm') || url.endsWith('/cancel')) {
      const result = { ...current, status: settled ? 'settled' : clear ? 'awaiting_clearing' : 'cancelled',
        clearing_kind: clear ? 'ocean_80000' : null, safe_to_retry: !settled && !clear,
        receipt: settled ? { paid_at: new Date().toISOString(), display_ref: '200005' } : null }
      current = clear || settled ? result : null
      return reply(result)
    }
    return reply(current)
  })
  const apiPort = await listen(api)
  t.after(() => api.close())
  const probe = createServer()
  const port = await listen(probe)
  probe.close()
  const origin = 'http://127.0.0.1:' + port
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)],
    { env: { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', MEDUSA_PUBLISHABLE_KEY: 'pk_fake',
      STOREFRONT_COOKIE_SECRET: 'test-only-web-checkout-cookie-709-123456789',
      MEDUSA_BACKEND_URL: 'http://127.0.0.1:' + apiPort, APP_ORIGIN: origin, NEXT_PUBLIC_SITE_URL: origin,
      UNIFIED_PAYMENT_INVOICE_ENABLED: 'true', ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1' } })
  server.stderr.on('data', data => errors.push(String(data).slice(0, 260)))
  t.after(() => server.kill())
  await new Promise((resolve, reject) => {
    server.stdout.on('data', data => { if (String(data).includes('Ready')) resolve() })
    server.once('exit', () => reject(new Error('Next startup failed')))
  })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(6500)
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => { window.ApplePaySession = { canMakePayments: () => true } })
  const outside = []
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) {
      if (route.request().isNavigationRequest()) outside.push([url.pathname, route.request().method()])
      return route.fulfill({ status: 204 })
    }
    if (url.pathname.startsWith('/vendor/oceanpayment-')) return route.fulfill({
      contentType: 'text/javascript', body: `window.Oceanpayment={
        init(){const frame=document.createElement('iframe');frame.id='oceanpayment-iframe-card';
        document.getElementById('oceanpayment-element').appendChild(frame);setTimeout(()=>frame.dispatchEvent(new Event('load')),30)},
        checkout(fields){window.testCard=fields.order_number;setTimeout(()=>window.oceanpaymentCallBack({msg:'declined'}),30)}
      }`,
    })
    return route.continue()
  })
  const pay = page.getByTestId('invoice-pay-button')
  const method = id => page.getByTestId('invoice-method-pp_' + id)
  const back = async () => {
    await page.goto(origin + '/pay/callback?target=unified&intent_id=' + current.ref)
    await pay.waitFor()
  }
  try {
    assert.equal((await page.goto(origin + '/payit/200005/wc_order_invalid000000')).status(), 404)
    await page.goto(origin + '/payit/200005/' + key)
    await pay.waitFor()
    assert.equal(await page.getByRole('radio').count(), 5)
    assert.equal(await pay.innerText(), 'Proceed to PayPal')
    assert.equal(await pay.evaluate(el => getComputedStyle(el).height), '56px')
    assert.doesNotMatch(await page.locator('main').innerText(), /pay in 4|\b(?:BFF|intent|provider|session)\b/i)
    await page.locator('#invoice-email').fill('changed@example.test')
    await Promise.all([page.waitForResponse('https://www.paypal.com/checkoutnow'), pay.click()])
    assert.deepEqual(outside.at(-1), ['/checkoutnow', 'GET'])
    assert.equal(calls.find(c => c.url?.endsWith('/intents')).body.contact.email, 'changed@example.test')
    assert.equal(await page.evaluate(() => document.cookie.includes('upc_')), false)
    await back()
    assert.equal(await page.locator('#invoice-email').inputValue(), 'changed@example.test')
    await method('oceanpayment-klarna_oceanpayment').click()
    assert.equal(await pay.innerText(), 'Continue to Klarna')
    await Promise.all([page.waitForRequest('https://secure.oceanpayment.com/klarna'), pay.click()])
    await back()
    assert.equal(await pay.isEnabled(), true)
    await method('oceanpayment-afterpay_oceanpayment').click()
    assert.equal(await pay.innerText(), 'Continue to Afterpay')
    await Promise.all([page.waitForResponse('https://secure.oceanpayment.com/afterpay'), pay.click()])
    // Simulate browser Back without a callback or a restored BFCache page.
    await Promise.all([page.waitForResponse(r => r.url().endsWith('/returns/confirm')), page.reload()])
    await pay.waitFor()
    assert.equal(current, null)
    await method('oceanpayment-applepay_oceanpayment').click()
    assert.equal(await pay.innerText(), 'Continue with Apple Pay')
    await Promise.all([page.waitForResponse('https://secure.oceanpayment.com/gateway/service/pay'), pay.click()])
    assert.deepEqual(outside.at(-1), ['/gateway/service/pay', 'POST'])
    await back()
    await method('oceanpayment_oceanpayment').click()
    await page.locator('#oceanpayment-iframe-card').waitFor()
    await page.getByText('Loading secure card form…').waitFor({ state: 'hidden' })
    assert.equal(await pay.innerText(), 'Pay Securely')
    await pay.click()
    await page.waitForFunction(() => window.testCard === 'd4u_pi_test')
    const failed = page.getByText(/Your payment was unsuccessful/).first()
    await failed.waitFor()
    await method('paypal_paypal').click()
    assert.equal(await failed.isVisible(), true)
    fail = true
    await Promise.all([page.waitForResponse(r => r.url().endsWith('/intents')), pay.click()])
    await method('oceanpayment-klarna_oceanpayment').click()
    assert.equal(await failed.isVisible(), true)
    fail = false
    await Promise.all([page.waitForRequest('https://secure.oceanpayment.com/klarna'), pay.click()])
    clear = true
    enabled = false
    await page.goto(origin + '/pay/callback?target=unified&ref=' + current.ref + '&rt=urt_' + 'r'.repeat(43))
    await page.getByTestId('payment-progress').waitFor()
    assert.match(await page.locator('main').innerText(), /Payment Approved/)
    assert.equal(await pay.count(), 0)
    assert.equal(calls.includes('legacy'), false)
    await Promise.all([page.waitForResponse(r => r.url().includes('/pay/api/invoices/')), page.goto(origin + path)])
    assert.ok(calls.includes('legacy'))
    enabled = true
    clear = false
    settled = true
    await page.goto(origin + '/pay/return?intent_id=' + current.ref)
    await page.getByTestId('invoice-paid-receipt').waitFor()
    assert.equal(errors.length, 0, errors.join('\n'))
  } catch (error) {
    console.error(page.url().split('?')[0], (await page.locator('body').innerText()).slice(0, 650),
      calls.map(c => c.url || c).slice(-10), outside, errors.slice(-3))
    throw error
  }
})

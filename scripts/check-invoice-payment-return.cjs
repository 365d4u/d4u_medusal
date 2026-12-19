const assert = require('node:assert/strict')
const path = require('node:path')
const { chromium } = require('playwright')
const express = require('../apps/storefront/node_modules/express')

async function main() {
  const { mountInvoiceRoutes } = await import('../apps/storefront/src/invoice-routes.mjs')
  const app = express()
  const root = path.resolve(__dirname, '../apps/storefront')
  const paymentPath = '/payit/200028/mo_test123'
  const thankYouPath = `${paymentPath}/thank-you`
  const storeEndpoint = '/store/invoices/200028'
  let provider = 'pp_oceanpayment_oceanpayment'
  let captured = false
  let paymentState = { status: 'unpaid' }
  let completionRequests = 0
  let statusRequests = 0
  const streams = []

  app.use(express.json())
  app.use('/assets', express.static(path.join(root, 'public/assets')))
  mountInvoiceRoutes(app, {
    root,
    medusaResponse: async (route, { headers }) => {
      assert.equal(route, `${storeEndpoint}/events`)
      if (headers['x-invoice-key'] !== 'mo_test123') return new Response(null, { status: 404 })
      const encode = new TextEncoder()
      const stream = new ReadableStream({
        start(controller) {
          streams.push({
            push: () => controller.enqueue(encode.encode(`event: payment-status\ndata: ${JSON.stringify(captured ? { status: 'paid' } : paymentState)}\n\n`)),
            close: () => controller.close(),
          })
          controller.enqueue(encode.encode('retry: 50\n\n'))
          streams.at(-1).push()
        },
      })
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    },
    medusa: async (route, options) => {
      const key = options.headers['x-invoice-key']
      if (!['mo_test123', 'a'.repeat(64)].includes(key)) {
        throw Object.assign(new Error('Invalid payment link'), { status: 404 })
      }
      if (route === `${storeEndpoint}/complete`) {
        completionRequests++
        assert.equal(options.method, 'POST')
        return { invoice: paymentState }
      }
      assert.equal(route, storeEndpoint)
      return { invoice: {
        ...(captured ? { status: 'paid' } : paymentState),
        display_id: 200028,
        payment_path: paymentPath,
        payment_choice: { provider_id: provider, version: 0 },
        payment_methods: [{ id: provider, enabled: true }],
        amount: 0.01,
        currency_code: 'usd',
        items: [{ title: 'Custom Piece', quantity: 1, unit_price: 0.01 }],
        email: 'private@example.invalid',
        billing_address: { first_name: 'Example', last_name: 'Buyer', address_1: '1 Example Street', country_code: 'us' },
        receipt_payment: { paid_at: '2026-12-08T16:50:06Z', provider_id: provider },
      } }
    },
  })
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }))
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  let browser
  try {
    const unpaid = await fetch(origin + thankYouPath, { redirect: 'manual' })
    assert.equal(unpaid.status, 302)
    assert.equal(unpaid.headers.get('location'), paymentPath)

    browser = await chromium.launch()
    for (const scenario of ['card', 'reconnect', 'paypal']) {
      captured = false
      provider = scenario === 'paypal' ? 'pp_paypal_paypal' : 'pp_oceanpayment_oceanpayment'
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/invoices/200028') statusRequests++
      })
      await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
      const connected = page.waitForResponse(response => new URL(response.url()).pathname === '/api/invoices/200028/events')
      const completed = scenario === 'paypal' && page.waitForResponse(response => new URL(response.url()).pathname === '/api/invoices/200028/complete')
      await page.goto(`${origin}${paymentPath}?payment_return=1`, { waitUntil: 'domcontentloaded' })
      assert.match((await connected).headers()['content-type'], /text\/event-stream/)
      assert.equal(await page.locator('#place_order').isDisabled(), true)
      assert.match(await page.locator('#invoice-payment-status').textContent(), /Checking your payment/)
      if (completed) await completed
      captured = true
      if (scenario === 'reconnect') streams.at(-1).close()
      else streams.at(-1).push()
      await page.waitForURL(origin + thankYouPath)
      assert.equal(completionRequests, scenario === 'paypal' ? 1 : 0)
      assert.equal(statusRequests, 0)
      assert.equal(await page.locator('h1').innerText(), 'Order received')
      const summary = await page.locator('#invoice-paid').innerText()
      assert.match(summary, /Thank you\. Your order has been received\./)
      assert.match(summary, /Order #:\s*200028.*Paid Date:\s*Dec 9, 2026/s)
      assert.match(summary, /Email:\s*private@example\.invalid/)
      assert.ok(summary.includes(scenario === 'paypal' ? 'PayPal' : 'Debit or Credit Card Payment'))
      assert.match(await page.locator('.receipt-items').textContent(), /Custom Piece.*\$0\.01/s)
      assert.match(await page.locator('.receipt-address').textContent(), /1 Example Street/)
      assert.equal(await page.locator('#order_review, #invoice-data, #oceanpayment-iframe-card').count(), 0)
      assert.deepEqual(errors, [])

      const reopened = await page.goto(origin + paymentPath, { waitUntil: 'domcontentloaded' })
      assert.equal(reopened.status(), 200)
      assert.equal(page.url(), origin + paymentPath)
      assert.equal(await page.locator('h1').innerText(), 'Order #200028')
      assert.match(await page.locator('#invoice-paid').innerText(), /payment was successful.*status is now Paid/s)
      assert.equal(await page.locator('#order_review, #invoice-data, .receipt-items').count(), 0)
      assert.doesNotMatch(await page.content(), /private@example\.invalid|1 Example Street/)
      await page.close()
    }

    const legacy = await fetch(`${origin}/checkout/order-pay/200028/?key=${'a'.repeat(64)}`, { redirect: 'manual' })
    assert.equal(legacy.headers.get('location'), paymentPath)
    const alreadyConfirmedReturn = await fetch(`${origin}${paymentPath}?payment_return=1`, { redirect: 'manual' })
    assert.equal(alreadyConfirmedReturn.headers.get('location'), thankYouPath)
    const wrongKey = await fetch(`${origin}/payit/200028/mo_wrong00/thank-you`)
    assert.equal(wrongKey.status, 404)
    const wrongStreamKey = await fetch(`${origin}/api/invoices/200028/events?key=mo_wrong00`)
    assert.equal(wrongStreamKey.status, 404)
    const paid = await fetch(origin + thankYouPath)
    assert.match(paid.headers.get('cache-control'), /no-store/)
    assert.equal(paid.headers.get('referrer-policy'), 'no-referrer')

    captured = false
    provider = 'pp_paypal_paypal'
    const page = await browser.newPage({ viewport: { width: 393, height: 852 } })
    await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
    await page.goto(origin + paymentPath + '?payment_return=1')
    await page.waitForFunction(() => document.querySelector('#invoice-payment-status')?.textContent.includes('Checking'))
    paymentState = { status: 'failed' }
    streams.at(-1).push()
    await page.waitForURL(origin + paymentPath)
    await page.getByText('Your payment was declined.', { exact: false }).waitFor()
    assert.equal(await page.locator('#place_order').isEnabled(), true)
    await page.reload()
    assert.equal(await page.locator('#place_order').isEnabled(), true)
    assert.match(await page.locator('#invoice-payment-status').innerText(), /Please try again/)

    paymentState = { status: 'on_hold', payment_reason: 'echeck' }
    const waiting = page.waitForResponse(response => new URL(response.url()).pathname === '/api/invoices/200028/events')
    await page.goto(origin + paymentPath + '?payment_return=1')
    await waiting
    assert.equal(page.url(), origin + paymentPath)
    assert.match(await page.locator('#invoice-notice').innerText(), /eCheck.*5–7 business days/s)
    assert.equal(await page.locator('#order_review').count(), 0)
    paymentState = { status: 'failed' }
    streams.at(-1).push()
    await page.locator('#order_review').waitFor()
    assert.equal(await page.locator('#place_order').isEnabled(), true)

    paymentState = { status: 'on_hold', payment_reason: 'echeck' }
    const clearing = page.waitForResponse(response => new URL(response.url()).pathname === '/api/invoices/200028/events')
    await page.goto(origin + paymentPath)
    await clearing
    captured = true
    streams.at(-1).push()
    await page.waitForURL(origin + thankYouPath)
    assert.equal(await page.locator('h1').innerText(), 'Order received')

    captured = false
    for (const [status, label] of [['refunded', 'Refunded'], ['canceled', 'Cancelled']]) {
      paymentState = { status }
      await page.goto(origin + thankYouPath)
      assert.equal(page.url(), origin + paymentPath)
      assert.match(await page.locator('#invoice-notice').innerText(), new RegExp(label))
      assert.equal(await page.locator('#order_review, #invoice-paid').count(), 0)
    }
    console.log('Verified receipt return, key protection, retry after decline, eCheck settlement or failure, and closed refund/cancellation links.')
  } finally {
    await browser?.close()
    await new Promise(resolve => server.close(resolve))
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})

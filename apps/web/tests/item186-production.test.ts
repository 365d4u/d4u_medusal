import { inspectDraft } from './checkout-draft-assertions.ts'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, request, type Server } from 'node:http'
import { join, resolve } from 'node:path'
import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import { chromium, type Browser, type Locator, type Page, type Route } from 'playwright'

const web = resolve(import.meta.dirname, '..')
const token = 'inv_4abp.dlltXvAz9fcGwy6rU7fxZTE-'
const link = `/pay/${token}`
const legacyKey = 'mo_1a2b3c4'
const host = '127.0.0.1'
const shop = 'shop.example.test'

async function listen(server: Server) {
  server.listen(0, host)
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return address.port
}

type Reply = { body: unknown; status?: number; wait?: Promise<void> }
const calls: { path: string; body: Record<string, unknown> }[] = []
const replies: Reply[] = []
let notifyStatus: ((status: string) => void) | undefined
const medusa = createServer(async (req, res) => {
  if (req.url === '/store/invoices/200005/events' && req.method === 'GET' &&
      req.headers['x-invoice-key'] === token && req.headers['x-publishable-api-key'] === 'pk_invoice_test' &&
      !req.headers.cookie && !req.headers.authorization) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('retry: 3000\n\n')
    const notify = (status: string) => { res.write('event: payment-status\ndata: ' + JSON.stringify({status}) + '\n\n') }
    notifyStatus = notify
    res.on('close', () => { if (notifyStatus === notify) notifyStatus = undefined })
    return
  }
  res.setHeader('Content-Type', 'application/json')
  if (req.url === '/store/invoices/200005' && req.method === 'GET' &&
      [legacyKey, 'wc_order_' + 'F2ab7'.repeat(2)+'1Zz', 'wc_order_'+ 'a'.repeat(32)].includes(String(req.headers['x-invoice-key'])) &&
      req.headers['x-publishable-api-key'] === 'pk_invoice_test' &&
      !req.headers.cookie && !req.headers.authorization) {
    res.end(JSON.stringify({ invoice: { payment_path: link } }))
    return
  }
  const base = '/store/invoices/by-token/' + token
  if (req.url?.startsWith(base)) {
    const reply = replies.shift()
    let raw = ''
    for await (const chunk of req) raw += chunk
    calls.push({ path: req.url.slice(base.length) || 'GET', body: raw ? JSON.parse(raw) : {} })
    if (reply) {
      await reply.wait
      res.writeHead(reply.status ?? 200).end(JSON.stringify(reply.body))
      return
    }
  }
  res.writeHead(404).end('{}')
})

let next: ChildProcess | undefined
let workspace: string | undefined
let port: number
let origin: string

before(async () => {
  const backend = `http://${host}:${await listen(medusa)}`
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    TRUST_CF_CONNECTING_IP: 'false',
    APP_ORIGIN: 'https://' + shop,
    NEXT_PUBLIC_SITE_URL: 'https://' + shop,
    MEDUSA_BACKEND_URL: backend,
    NEXT_PUBLIC_MEDUSA_BACKEND_URL: backend,
    MEDUSA_PUBLISHABLE_KEY: 'pk_invoice_test',
    NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_invoice_test',
  }
  const cli = join(web, 'node_modules/next/dist/bin/next')
  // npm test must work on a clean checkout without replacing a developer's .next.
  let cwd = web
  if (process.env.ITEM186_USE_BUILD !== '1') {
    workspace = await mkdtemp(join(web, '.item186-'))
    cwd = join(workspace, 'apps/web')
    await mkdir(cwd, { recursive: true })
    await symlink(resolve(web, '../../packages'), join(workspace, 'packages'), 'dir')
    for (const file of ['src', 'public', 'package.json', 'next.config.ts', 'postcss.config.mjs', 'tsconfig.json']) {
      await cp(join(web, file), join(cwd, file), { recursive: true })
    }
    const build = spawn(process.execPath, [cli, 'build'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    for (const stream of [build.stdout, build.stderr]) stream.on('data', chunk => { output += chunk })
    assert.equal((await once(build, 'close'))[0], 0, output.slice(-4000))
  }
  const probe = createServer()
  port = await listen(probe)
  origin = `http://${host}:${port}`
  await new Promise<void>(resolve => probe.close(() => resolve()))
  env.APP_ORIGIN = origin
  env.ALLOW_LOCAL_HTTP_AUTH_COOKIES = '1'
  env.STOREFRONT_COOKIE_SECRET = 'item464-local-test-cookie-secret-only'
  const server = spawn(process.execPath, [cli, 'start', '-H', host, '-p', String(port)], { cwd, env })
  next = server
  await new Promise<void>((resolve, reject) => {
    let output = ''
    const timeout = setTimeout(() => reject(new Error(output)), 20000)
    server.once('exit', () => { clearTimeout(timeout); reject(new Error(output)) })
    server.once('error', reject)
    server.stderr!.on('data', data => { output += data })
    server.stdout!.on('data', data => {
      output += data
      if (output.includes('Ready in')) {
        clearTimeout(timeout)
        resolve()
      }
    })
  })
})

after(async () => {
  if (next?.pid && next.exitCode == null && next.signalCode == null) {
    const stopped = once(next, 'exit')
    next.kill('SIGTERM')
    const force = setTimeout(() => next?.kill('SIGKILL'), 5000)
    await stopped
    clearTimeout(force)
  }
  medusa.closeAllConnections()
  medusa.close()
  if (workspace) await rm(workspace, { recursive: true, force: true })
})

async function proxied(method: string, path: string) {
  const req = request({
    host, port, method, path,
    headers: {
      Host: shop,
      'X-Forwarded-Host': shop,
      'X-Forwarded-Proto': 'https',
      Cookie: 'customer=test',
      Authorization: 'Bearer example',
    },
  })
  req.end()
  const [res] = await once(req, 'response')
  res.resume()
  return res
}

describe('Production Next behind the shop reverse proxy', () => {
  it('serves the cart directly after the proxy adds a trailing slash', async () => {
    for (const path of ['/cart', '/cart/', '/cart/?ref=bag']) {
      const res = await proxied('GET', path)
      assert.equal(res.statusCode, 200, path)
      assert.equal(res.headers.location, undefined)
      assert.match(res.headers['content-type'], /text\/html/)
      assert.match(res.headers['cache-control'], /no-store/)
      assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow')
    }
  })

  it('temporarily redirects bare /pay to custom orders without forwarding query parameters', async () => {
    for (const path of ['/pay', '/pay?ref=unused']) {
      const res = await proxied('GET', path)
      assert.equal(res.statusCode, 307)
      assert.equal(res.headers.location, '/account/custom-orders')
    }
  })

  it('keeps direct payment links and gateway returns separate from the bare /pay redirect', async () => {
    for (const path of [link, '/pay/AbCdEfGhIjKlMnOpQrStUvWxYz012345', '/pay/return']) {
      const res = await proxied('GET', path)
      assert.equal(res.statusCode, 200, path)
    }
    for (const method of ['GET', 'POST']) {
      const res = await proxied(method, '/pay/callback?target=card')
      assert.equal(res.statusCode, 303)
      assert.equal(res.headers.location, '/pay/return?target=card')
    }
  })

  it('redirects legacy shipping URLs directly to the canonical page before slash removal', async () => {
    for (const slug of ['/shipping-policy2', '/shipping-policy-page']) {
      for (const suffix of ['', '/', '/?ref=legacy']) {
        const res = await proxied('GET', slug + suffix)
        assert.equal(res.statusCode, 308)
        assert.equal(res.headers.location, '/shipping-policy' + suffix.replace(/^\//, ''))
      }
    }
    const page = await fetch(origin + '/shipping-policy', { redirect: 'manual' })
    assert.equal(page.status, 200)
    assert.ok((await page.text()).includes('rel="canonical" href="https://www.365d4u.com/shipping-policy"'))
  })

  for (const path of [
    '/shop/?q=a%20b&x=2&x=3', '/product/example/', '/vendor/oceanpayment-0e7a4e5cebd8.js/',
    '/cart/items/', '/account/api/cart/', '/checkout/',
    '/account/profile/', '/account/login/', '/_next/static/test.js/', '/_next/image/', '/favicon.ico/',
  ]) {
    it(`GET ${path} keeps the native relative 308`, async () => {
      const res = await proxied('GET', path)
      assert.equal(res.statusCode, 308)
      assert.equal(res.headers.location, path.replace(/\/(?=\?|$)/, ''))
    })
  }
  it('serves payit privately without a document redirect, with or without its final slash', async () => {
    for (const key of [legacyKey, 'wc_order_' + 'F2ab7'.repeat(2)+'1Zz', 'wc_order_'+ 'a'.repeat(32)]) {
      for (const slash of ['', '/']) {
        const response = await proxied('GET', '/payit/200005/' + key + slash)
        assert.equal(response.statusCode, 200)
        assert.equal(response.headers.location, undefined)
        assert.match(response.headers['content-type'], /text\/html/)
        assert.match(response.headers['cache-control'], /no-store/)
        assert.equal(response.headers['referrer-policy'], 'no-referrer')
        assert.equal(response.headers['x-robots-tag'], 'noindex, nofollow')
      }
    }
    const invalid = await proxied('GET', '/payit/200005/wc_order_' + 'x'.repeat(13))
    assert.equal(invalid.statusCode, 404)
    assert.equal(invalid.headers.location, undefined)
  })
  it('preserves privacy and the query on a canonical invoice GET redirect', async () => {
    const canonical = await proxied('GET', link + '/?payment_return=1')
    assert.equal(canonical.statusCode, 308)
    assert.equal(canonical.headers.location, link + '?payment_return=1')
    assert.equal(canonical.headers['referrer-policy'], 'no-referrer')
    assert.equal(canonical.headers['cache-control'], 'private, no-store')
  })

  it('rejects a production payment without an IP even if Next supplies loopback', async () => {
    const result = await fetch(origin + '/pay/api/invoices/' + token + '/payment', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7' },
      body: '{}',
    })
    assert.equal(result.status, 503)
    assert.equal((await result.json()).code, 'CLIENT_IP_UNAVAILABLE')
    assert.deepEqual(calls, [])
  })

  for (const [method, path] of [
    ['POST', link + '?junk=1'],
    ['POST', link + '/?junk=1'],
    ...['GET', 'HEAD', 'POST'].flatMap(method => ['', '/'].flatMap(slash => [
      [method, `/payit/200005/${legacyKey}${slash}?junk=1`],
      ...(method === 'HEAD' ? [] : [[method, `/checkout/order-pay/200005${slash}?key=${legacyKey}&junk=1`]]),
    ])),
  ]) {
    it(`${method} ${path.split('/')[1]} returns a private, key-free first hop (slash=${path.split('?')[0].endsWith('/')})`, async () => {
      const res = await proxied(method, path)
      const isPost = method === 'POST'
      if (path.startsWith('/payit/') && !isPost) {
        assert.equal(res.statusCode, 200)
        assert.equal(res.headers.location, undefined)
      } else {
        assert.equal(res.statusCode, isPost ? 303 : 302)
        assert.equal(res.headers.location, link + (isPost ? '?payment_return=1' : ''))
      }
      assert.equal(res.headers['cache-control'], 'private, no-store')
      assert.equal(res.headers['referrer-policy'], 'no-referrer')
      assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow')
      assert.equal(res.headers['x-content-type-options'], 'nosniff')
    })
  }
})

const card = 'pp_oceanpayment_oceanpayment'
const paypal = 'pp_paypal_paypal'
const apple = 'pp_oceanpayment-applepay_oceanpayment'
const address = {
  first_name: 'Jane', last_name: 'Buyer', address_1: '10 Main St', address_2: '',
  city: 'Boston', province: 'MA', country_code: 'us', postal_code: '02108', phone: '5550100',
}
const methods = [
  { id: card, enabled: true, label: 'Credit Card' },
  { id: paypal, enabled: true, label: 'PayPal' },
]
const invoice = {
  display_id: 200005, id: 'order_test', status: 'unpaid', payment_path: link,
  amount: 59.97, currency_code: 'usd', email: 'buyer@example.test',
  shipping_address: address, billing_address: { ...address, address_1: '20 Billing St' },
  items: [{ title: 'Ring', quantity: 3, unit_price: 19.99 }],
  payment_choice: { provider_id: card, version: 1 },
  ocean_allowed: true, payment_methods: methods,
}
const unpaid = { body: { invoice } }
const paid = { body: { invoice: { ...invoice, status: 'paid' } } }
const canceled = { body: { invoice: { ...invoice, status: 'canceled' } } }
const switched = { body: { invoice: { ...invoice, payment_choice: { provider_id: paypal, version: 2 } } } }
const session = { body: { session: {
  id: 'card_session', provider_id: card, data: { sandbox: true, fields: { order_number: 'test' } },
} } }
const failure = { status: 500, body: { message: 'Internal x-publishable-api-key error' } }
const apiPaths = () => calls.map(c => c.path)

function gate() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

describe('Production checkout in Chromium with local Medusa and Ocean stubs', () => {
  let browser: Browser
  let page: Page
  let pay: Locator, mobilePay: Locator, recheck: Locator, refresh: Locator, choosePaypal: Locator, receipt: Locator
  let secure: Locator, processing: Locator, terms: Locator, email: Locator, street: Locator
  const errors: string[] = []

  before(async () => { browser = await chromium.launch() })
  after(async () => { await browser?.close() })
  async function setupPage(scale = 1) {
    notifyStatus = undefined
    calls.length = replies.length = errors.length = 0
    page = await browser.newPage({
      baseURL: origin,
      ...(scale > 1 && { isMobile: true, hasTouch: true, deviceScaleFactor: scale, viewport: {width: 375, height: 667} }),
      extraHTTPHeaders: { 'X-Real-IP': '203.0.113.45', 'CF-Connecting-IP': '192.0.2.99' },
    })
    page.setDefaultTimeout(5000)
    page.on('pageerror', err => errors.push(err.message))
    page.on('request', req => {
      if (new URL(req.url()).pathname === '/account/api/auth/session') errors.push('Unexpected session lookup')
    })
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === 'https://frame.example.test') return route.fulfill({
        contentType:'text/html',
        body:'<!doctype html><style>body{margin:0}input{height:44px;box-sizing:border-box;width:50%}input:first-child{width:100%;margin-bottom:18px}</style><body><input id="first"><input id="second"><input id="third"></body>',
      })
      if (url.origin !== origin) return route.abort()
      if (url.pathname.startsWith('/vendor/oceanpayment-')) {
        return route.fulfill({ contentType: 'application/javascript', body:
          `window.onePageApplePay = window.Oceanpayment = { init(sandbox, cssUrl) {
             const node=document.getElementById('oceanpayment-element')
             if (node) node.dataset.cardStyle = cssUrl || ''
             if (node) node.innerHTML='<iframe id="oceanpayment-iframe-card" width="100%" height="125" ${scale > 1 ? 'src="https://frame.example.test/"' : 'srcdoc="test"'}></iframe>'
          }, checkout(fields) { window.submitted = fields.order_number; window.submissionCount = (window.submissionCount || 0) + 1 } }` })
      }
      return route.continue()
    })
    pay = page.getByTestId('invoice-pay-button')
    mobilePay = page.getByTestId('invoice-mobile-pay-button')
    recheck = page.getByTestId('invoice-recheck-payment')
    refresh = page.getByRole('button', { name: 'Refresh Status' })
    choosePaypal = page.getByTestId('invoice-method-' + paypal)
    receipt = page.getByTestId('invoice-paid-receipt')
    secure = page.locator('#oceanpayment-iframe-card')
    terms = page.locator('#invoice-terms')
    processing = page.getByRole('button', { name: 'Processing Secure Payment…' })
    email = page.getByTestId('invoice-email')
    street = page.getByTestId('invoice-shipping-address-1')
  }
  beforeEach(async () => { await setupPage() })
  afterEach(async () => {
    await page?.close()
    assert.deepEqual(errors, [])
  })

  async function blocked(...buttons: Locator[]) {
    for (const btn of buttons) {
      assert.ok(await btn.isDisabled())
      await btn.evaluate(element => (element as HTMLElement).click())
    }
  }
  async function waitForSubmission() {
    await page.waitForFunction('window.submitted === "test"')
    assert.equal(await page.evaluate('window.submissionCount'), 1)
  }
  async function openCard() {
    replies.push(unpaid, session)
    await page.goto(link)
    await pay.click()
    await processing.waitFor()
    assert.equal(await page.evaluate('window.submitted'), 'test')
    assert.equal(calls[1].body.ip_address, '203.0.113.45')
  }
  async function releaseCard() {
    await page.evaluate('window.oceanpaymentCallBack({msg:"Try again"})')
    await page.getByText(/We could not complete the payment/).waitFor()
    assert.ok(await pay.isEnabled())
  }
  const returning = link + '?payment_return=1'

  const thankYou = link + '/thank-you'

  for (const original of ['/payit/200005/wc_order_F2ab7F2ab71Zz',
    '/checkout/order-pay/200005/?pay_for_order=true&key=wc_order_F2ab7F2ab71Zz']) {
    it('shows a held order notice on ' + original.split('/')[1] + ' and lets a failed attempt continue', async () => {
      await page.setViewportSize({ width: 393, height: 852 })
      const klarna = 'pp_oceanpayment-klarna_oceanpayment'
      const order = { ...invoice, payment_choice: { provider_id: klarna, version: 1 },
        payment_methods: [...methods, { id: klarna, enabled: true, label: 'Klarna' }] }
      replies.push({ body: { invoice: { ...order, status: 'on_hold' } } },
        { body: { invoice: { ...order, status: 'failed' } } }, switched)
      await page.goto(original)
      const notice = page.getByTestId('invoice-payment-status')
      await notice.getByRole('heading', { name: 'Order #200005', exact: true }).waitFor()
      assert.ok(await notice.getByRole('heading', { name: 'On Hold', exact: true }).isVisible())
      assert.match(await notice.innerText(), /Klarna.*Please do not pay again/)
      assert.doesNotMatch(await page.locator('main').innerText(), /successful|now Paid|View receipt|buyer@example\.test|20 Billing St/)
      assert.equal(await notice.getByRole('link', { name: 'contact us' }).getAttribute('href'), '/contact')
      assert.equal(await pay.count(), 0)
      assert.equal(await choosePaypal.count(), 0)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await refresh.click()
      await page.getByText('Payment Failed', { exact: true }).waitFor()
      assert.ok(await mobilePay.isVisible())
      assert.ok(await mobilePay.isEnabled())
      assert.equal(await pay.isVisible(), false)
      await choosePaypal.click()
      await page.waitForFunction(() => document.querySelector('[data-testid="invoice-mobile-pay-button"]')?.textContent?.trim() === 'Pay with PayPal')
      assert.deepEqual(apiPaths(), ['GET', 'GET', '/method'])
    })
  }

  it('keeps a returned Klarna invoice locked on mobile through refresh and reload until a confirmed failure', async () => {
    await page.close()
    await setupPage(2)
    const klarna = 'pp_oceanpayment-klarna_oceanpayment'
    const order = { ...invoice, payment_choice: { provider_id: klarna, version: 1 },
      payment_methods: [...methods, { id: klarna, enabled: true, label: 'Klarna' }] }
    const held = { body: { invoice: { ...order, status: 'on_hold' } } }
    replies.push(held, failure, { body: { invoice: order } }, held, { body: { invoice: { ...order, status: 'failed' } } })
    await page.goto(returning)
    const hold = page.getByRole('heading', { name: 'On Hold', exact: true })
    await hold.waitFor()
    assert.match(await page.getByTestId('invoice-payment-status').innerText(), /Klarna.*Please do not pay again/)
    assert.equal(page.url(), origin + link)
    await refresh.click()
    const warning = page.getByText(/couldn't refresh the payment status/)
    await warning.waitFor()
    assert.ok(await hold.isVisible())
    assert.equal(await pay.count(), 0)
    await refresh.click()
    await warning.waitFor({ state: 'hidden' })
    for (const reload of [false, true]) {
      if (reload) await page.reload()
      await hold.waitFor()
      assert.equal(await pay.count(), 0)
      assert.equal(await choosePaypal.count(), 0)
      assert.equal(await page.getByText('Change payment method').count(), 0)
      assert.equal(await recheck.count(), 0)
    }
    await refresh.click()
    await page.getByText('Payment Failed', { exact: true }).waitFor()
    assert.ok(await mobilePay.isVisible())
    assert.equal(await pay.isVisible(), false)
    assert.ok(await choosePaypal.isVisible())
    assert.deepEqual(apiPaths(), ['/complete', 'GET', 'GET', 'GET', 'GET'])
  })

  for (const outcome of ['failed','paid']) it('keeps Klarna approval locked until '+outcome, async () => {
    await page.setViewportSize({width:393,height:852})
    const klarna='pp_oceanpayment-klarna_oceanpayment'
    const order={...invoice,payment_choice:{provider_id:klarna,version:1},
      payment_methods:[...methods,{id:klarna,enabled:true,label:'Klarna'}]}
    const approved={body:{invoice:{...order,status:'approved'}}}
    replies.push({body:{invoice:{...order,status:'on_hold'}}},approved,unpaid,failure,approved,
      {body:{invoice:{...order,status:outcome}}},paid)
    await page.goto(returning)
    await page.getByRole('heading',{name:'On Hold',exact:true}).waitFor()
    await refresh.click()
    const success=page.getByRole('heading',{name:'Payment Approved',exact:true})
    await success.waitFor()
    assert.match(await page.getByTestId('invoice-payment-status').innerText(), /No further payment is needed/)
    assert.equal(await page.getByRole('link',{name:'View receipt'}).count(),0)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await refresh.click()
    await refresh.click()
    await page.getByText(/couldn't refresh the payment status/).waitFor()
    assert.ok(await success.isVisible())
    await page.reload()
    await success.waitFor()
    assert.equal(await pay.count(),0)
    assert.equal(await choosePaypal.count(),0)
    await refresh.click()
    if (outcome==='failed') {
      await page.getByText('Payment Failed',{exact:true}).waitFor()
      assert.ok(await mobilePay.isVisible())
      assert.ok(await mobilePay.isEnabled())
      assert.equal(await pay.isVisible(),false)
      assert.ok(await choosePaypal.isVisible())
    } else {
      await receipt.waitFor()
      assert.equal(page.url(),origin+thankYou)
    }
    assert.ok(apiPaths().every((path,i)=>i===0?path==='/complete':path==='GET'))
  })

  it('shows On Hold without a Klarna approval and opens the receipt only after a paid read', async () => {
    const klarna = 'pp_oceanpayment-klarna_oceanpayment'
    const order = { ...invoice, payment_choice: { provider_id: klarna, version: 1 } }
    const held = { body: { invoice: { ...order, status: 'on_hold' } } }
    const confirmed = { body: { invoice: {
      ...order, status: 'paid', receipt_payment: { provider_id: klarna, time_basis: 'receipt_received_at',
        held_at: '2026-12-20T05:00:59.951Z', paid_at: '2026-12-20T06:00:17.200Z' },
    } } }
    replies.push(held, held, confirmed, confirmed)
    const connection = page.waitForResponse(r => r.url().endsWith('/events') && r.ok())
    await page.goto(returning)
    const status = page.getByTestId('invoice-payment-status')
    const heading = status.getByRole('heading', { name: 'On Hold', exact: true })
    await heading.waitFor()
    assert.match(await status.innerText(), /Please do not pay again/)
    assert.equal(await pay.count(), 0)
    assert.equal(await choosePaypal.count(), 0)
    await connection
    assert.ok(notifyStatus)
    const recheck = page.waitForResponse(r => r.url().endsWith('/pay/api/invoices/' + token))
    notifyStatus('paid')
    await recheck
    assert.ok(await heading.isVisible())
    assert.equal(await receipt.count(), 0)
    notifyStatus('paid')
    await receipt.waitFor()
    assert.equal(page.url(), origin + thankYou)
    const timeline = await receipt.locator('dl').innerText()
    assert.match(timeline, /On Hold:\s*Dec 20, 2026 13:00:59 \(UTC\+8\)/)
    assert.match(timeline, /Payment successful:\s*Dec 20, 2026 14:00:17 \(UTC\+8\)/)
    assert.deepEqual(apiPaths(), ['/complete', 'GET', 'GET', 'GET'])
  })

  it('recovers an early return by verifying an event with GET, then locks the original link', async () => {
    replies.push({ ...failure, status: 400 }, unpaid, paid, { body: { invoice: {
      ...paid.body.invoice, receipt_payment: { provider_id: card, paid_at: '2026-12-01T15:15:25Z' },
    } } }, paid)
    await page.goto(returning)
    await page.getByText('Payment Confirmation Pending').waitFor()
    for (let i = 0; !notifyStatus && i < 40; i++) await page.waitForTimeout(20)
    assert.ok(notifyStatus)
    const read = page.waitForResponse(r => r.url().endsWith('/pay/api/invoices/' + token))
    notifyStatus('paid')
    await read
    assert.equal(await receipt.count(), 0)
    notifyStatus('paid')
    await receipt.waitFor()
    assert.equal(page.url(), origin + thankYou)
    await receipt.getByText('Debit or Credit Card Payment', {exact:true}).waitFor()
    await page.goto(link)
    await page.getByTestId('invoice-already-paid').waitFor()
    assert.equal(await pay.count(), 0)
    assert.deepEqual(apiPaths(), ['/complete','GET','GET','GET','GET'])
  })

  it('rechecks a delayed return without replaying capture when events are offline', async () => {
    await page.addInitScript('window.EventSource = undefined')
    replies.push(unpaid, paid, paid)
    await page.goto(returning)
    await receipt.waitFor()
    assert.equal(page.url(), origin + thankYou)
    assert.deepEqual(apiPaths(), ['/complete','GET','GET'])
  })

  it('never accepts a thank-you path or a return parameter as proof of payment', async () => {
    replies.push(unpaid)
    await page.goto(thankYou + '?payment_return=1')
    await page.getByText('Payment not confirmed').waitFor()
    assert.equal(await receipt.count(), 0)
    assert.deepEqual(apiPaths(), ['GET'])
  })

  it('shows only MM/YY when the hosted expiry field is empty', async () => {
    replies.push(unpaid)
    await page.goto(link)
    await secure.waitFor()
    const css = await page.locator('#oceanpayment-element').getAttribute('data-card-style')
    assert.equal(css, origin + '/vendor/card-expiry-v1.css')
    // Exercise the provider's expiry markup in the local SDK stub only.
    await secure.evaluate((frame, url) => {
      (frame as HTMLIFrameElement).srcdoc = `<!doctype html><link rel="stylesheet" href="${url}">
        <div class="expiration_date"><div class="field__input-wrapper" style="width:110px">
          <label for="checkout_expiration_date" hidden>Expiration Date</label>
          <input id="checkout_expiration_date" style="width:100px" placeholder="Expiration Date(MM/YY)">
        </div></div>`
    }, css)
    const expiry = page.frameLocator('#oceanpayment-iframe-card').locator('#checkout_expiration_date')
    await expiry.waitFor()
    const hint = () => expiry.evaluate(input => getComputedStyle(input.parentElement!, '::before').content)
    assert.equal(await hint(), '"MM/YY"')
    assert.equal(await expiry.evaluate(input => getComputedStyle(input, '::placeholder').opacity), '0')
    await expiry.fill('1')
    assert.equal(await hint(), 'none')
    await expiry.clear()
    assert.equal(await hint(), '"MM/YY"')
    assert.deepEqual(apiPaths(), ['GET'])
  })

  for (const scale of [2, 3]) it('keeps all three card fields visible and tappable at mobile scale ' + scale, async () => {
    await page.close()
    await setupPage(scale)
    replies.push(unpaid)
    await page.goto(link)
    const host = page.locator('#oceanpayment-element')
    const fields = page.frameLocator('#oceanpayment-iframe-card').locator('input')
    await fields.nth(2).waitFor()
    await page.locator('iframe[title="Layout measurement"]').waitFor({ state: 'detached' })
    for (const [width, height] of [[375,667], [667,375], [320,568]]) {
      await page.setViewportSize({width,height})
      // Start with the form in the middle of the screen. A real buyer has
      // not focused the card frame before tapping the first field.
      const firstView = width === 375
      // Keep taps below the sticky header after rotation. Only the scaled
      // frame workaround needs to align the fields with the viewport top.
      await host.evaluate((el, first) => el.scrollIntoView({
        block: first || !el.style.clipPath ? 'center' : 'start', behavior: 'instant',
      }), firstView)
      if (!firstView) await secure.focus()
      await page.waitForFunction(() => {
        const container = document.getElementById('oceanpayment-element')!
        return !container.style.clipPath ||
          Math.abs(container.getBoundingClientRect().top - (window.visualViewport?.offsetTop ?? 0)) < 2
      })
      const box = await host.boundingBox()
      assert.ok(box && box.width >= 240 && box.height >= 120 && box.height <= 135)
      const viewport = await fields.first().evaluate(el => [el.ownerDocument.documentElement.clientWidth,el.ownerDocument.documentElement.clientHeight])
      assert.ok(Math.abs(viewport[0] - box.width) <= 1 && viewport[1] >= 122)
      for (const [index,x,y] of [[0,.5,22],[1,.25,84],[2,.75,84]]) {
        const point = { x: box.x + x*box.width, y: box.y + y }
        // The card frame can align with the viewport top. The nav must not intercept taps.
        assert.ok(await secure.evaluate((frame, { x, y }) => document.elementFromPoint(x, y) === frame, point))
        await page.touchscreen.tap(point.x, point.y)
        assert.ok(await fields.nth(index).evaluate(el => el.ownerDocument.activeElement === el))
        assert.equal(page.url(), origin + link)
      }
      // Chrome can preserve a slight pinch zoom across orientation changes.
      const visible = await page.evaluate(() => ({
        scroll: window.scrollX, width: visualViewport!.width, scale: visualViewport!.scale,
      }))
      assert.equal(visible.scroll, 0)
      assert.ok(box.x >= 0 && box.x + box.width <= visible.width + 1)
      assert.ok(Math.abs(width - visible.width * visible.scale) < 1)
      assert.equal(await pay.isVisible(), false)
      assert.ok(await mobilePay.isVisible())
    }
    await secure.evaluate(el => el.setAttribute('height','195'))
    await page.waitForFunction(() => document.getElementById('oceanpayment-element')?.clientHeight === 195)
    assert.deepEqual(apiPaths(), ['GET'])
  })

  it('retains the shared address while showing the verified payment form', async () => {
    replies.push(unpaid)
    const alias = '/payit/200005/wc_order_F2ab7F2ab71Zz'
    const doc = await page.goto(alias)
    assert.equal(doc?.status(), 200)
    assert.equal(doc?.request().redirectedFrom(), null)
    await secure.waitFor()
    assert.equal(page.url(), origin + alias)
    assert.equal(await page.locator('header').count(), 1)
    const headerPosition = () => page.locator('header').evaluate(el => getComputedStyle(el).position)
    assert.equal(await headerPosition(), 'sticky')
    await page.setViewportSize({ width: 390, height: 844 })
    assert.equal(await headerPosition(), 'relative')
    assert.equal(await pay.count(), 1)
    assert.equal(await pay.isVisible(), false)
    assert.equal(await mobilePay.isVisible(), true)
    assert.deepEqual(apiPaths(), ['GET'])
  })

  it('restores the mobile sticky header when switching away from credit card', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    replies.push(unpaid, switched)
    await page.goto(link)
    await secure.waitFor()
    const headerPosition = () => page.locator('header').evaluate(el => getComputedStyle(el).position)
    assert.equal(await headerPosition(), 'relative')
    await choosePaypal.click()
    await page.waitForFunction(() => document.querySelector('[data-testid="invoice-mobile-pay-button"]')?.textContent?.trim() === 'Pay with PayPal')
    await secure.waitFor({ state: 'detached' })
    assert.equal(await headerPosition(), 'sticky')
    assert.deepEqual(apiPaths(), ['GET','/method'])
  })

  it('pre-mounts the empty card frame, keeps Pay clickable to reveal errors, and focuses missing fields on Pay click / Enter', async () => {
    await page.setViewportSize({ width: 375, height: 667 })
    replies.push({body:{invoice:{...invoice,email:''}}}, session)
    await page.goto(link)
    await secure.waitFor()
    assert.equal(await pay.isVisible(), false)
    assert.ok(await mobilePay.isVisible())
    assert.ok(await mobilePay.isEnabled())
    const checkout = page.getByTestId('invoice-unpaid-checkout')
    assert.doesNotMatch(await checkout.innerText(), /oceanpayment|go to card details|pay securely/i)
    assert.deepEqual(apiPaths(), ['GET'])
    await mobilePay.click()
    await page.waitForFunction('document.activeElement.id === "invoice-email"')
    assert.ok(await page.locator('#invoice-email-error').isVisible())
    assert.ok(await page.getByTestId('invoice-validation-summary').isVisible())
    assert.equal(await secure.count(), 1, 'Card frame must remain mounted after local validation error')
    assert.deepEqual(apiPaths(), ['GET'])
    await email.fill(invoice.email)
    assert.equal(await page.locator('#invoice-email-error').count(), 0)
    assert.equal(await checkout.locator('button[type=submit]').count(), 1)
    assert.deepEqual(apiPaths(), ['GET'])
    await mobilePay.click()
    await waitForSubmission()
    assert.deepEqual(apiPaths(), ['GET','/payment'])
  })

  it('gates Pay and focuses each missing delivery or separate billing field on direct Pay click', async () => {
    replies.push(switched)
    await page.goto(link)
    await pay.waitFor()
    for (const kind of ['shipping','billing']) {
      for (const name of ['country','first-name','last-name','address-1','city','province','postal-code','phone']) {
        const id = 'invoice-' + kind + '-' + name
        const field = page.locator('#' + id)
        const value = await field.inputValue()
        const select = name === 'country' || name === 'province'
        assert.ok(await pay.isEnabled(), id)
        if (select) await field.selectOption('')
        else await field.fill('   ')
        assert.ok(await pay.isEnabled(), 'Pay CTA must remain clickable to surface validation for ' + id)
        await pay.click()
        await page.waitForFunction(id => document.activeElement?.id === id, id)
        assert.equal(await field.getAttribute('aria-invalid'), 'true')
        assert.ok(await page.locator('#' + id + '-error').isVisible())
        if (select) await field.selectOption(value)
        else await field.fill(value)
        if (name === 'country') await page.locator('#invoice-' + kind + '-province').selectOption(address.province)
      }
    }
    assert.ok(await pay.isEnabled())
    assert.deepEqual(apiPaths(), ['GET'])
  })

  for (const [label, provider, mode] of [
    ['PayPal', paypal, 'redirect'], ['Credit Card', card, 'embedded'],
    ['Apple Pay', apple, 'embedded'], ['Apple Pay', apple, 'hosted'],
    ['Klarna', 'pp_oceanpayment-klarna_oceanpayment', 'installment'],
    ['Afterpay', 'pp_oceanpayment-afterpay_oceanpayment', 'installment'],
  ]) it('gates a blank /payit invoice through ' + label + ' (' + mode + ') until valid', async () => {
    if (provider === apple && mode === 'embedded') {
      await page.addInitScript('window.ApplePaySession = { canMakePayments: () => true }')
    }
    const preview = {
      ...invoice, id:'woo_100005', email:'', shipping_address:null, billing_address:null,
      payment_choice:{provider_id:paypal,version:0},
      payment_config:{applepay_enabled:true, applepay_hosted:mode === 'hosted', ocean_sandbox:true},
      payment_methods:provider === paypal ? methods : [{id:paypal,enabled:true,label:'PayPal'}, {id:provider,enabled:true,label}],
    }
    replies.push({body:{invoice:preview}})
    const alias = '/payit/200005/wc_order_F2ab7F2ab71Zz'
    await page.goto(alias)
    await page.getByTestId('invoice-method-' + provider).check()
    if (provider === card) await secure.waitFor()
    assert.ok(await pay.isEnabled())
    await pay.click()
    await page.waitForFunction('document.activeElement.id === "invoice-email"')
    assert.ok(await page.locator('#invoice-shipping-first-name-error').isVisible())
    assert.equal(await page.getByTestId('ocean-embedded-panel').count(), provider === card ? 1 : 0)
    assert.equal(await page.evaluate('window.submissionCount'), undefined)
    await terms.uncheck()
    await email.fill(invoice.email)
    for (const [name, value] of Object.entries(address)) {
      if (!value || name === 'country_code') continue
      const input = page.locator('#invoice-shipping-' + name.replaceAll('_', '-'))
      if (name === 'province') await input.selectOption(value)
      else await input.fill(value)
    }
    await pay.click()
    await page.waitForFunction('document.activeElement.id === "invoice-terms"')
    assert.equal(await page.getByTestId('ocean-embedded-panel').count(), provider === card ? 1 : 0)
    await terms.check()
    const same = page.getByRole('checkbox', {name:/Use same address for billing/})
    await same.uncheck()
    await pay.click()
    await page.waitForFunction('document.activeElement.id === "invoice-billing-first-name"')
    assert.equal(await page.getByTestId('ocean-embedded-panel').count(), provider === card ? 1 : 0)
    assert.equal(await page.evaluate('window.submissionCount'), undefined)
    assert.deepEqual(apiPaths(), ['GET'])
    await same.check()
    await page.locator('[data-testid="invoice-pay-button"]:enabled').waitFor()

    const choice = {provider_id:provider,version:provider === paypal ? 0 : 1}
    const current = {...preview, id:invoice.id, payment_choice:choice}
    if (provider !== paypal) replies.push({body:{invoice:current}})
    const destination = provider === paypal ? 'https://www.sandbox.paypal.com/test'
      : 'https://test-secure.oceanpayment.com/' + (mode === 'hosted' ? 'gateway/service/pay' : 'test')
    const data = {
      sandbox:true, mode, method:provider === apple ? 'ApplePay' : label, approval_url:destination,
      fields:{order_number:'test', methods:'ApplePay', signValue:'fixture', backUrl:link},
      shipping_address:address,
    }
    replies.push({body:{session:{id:'test',provider_id:provider,data}}}, {body:{invoice:current}})
    await page.route(destination, route => route.fulfill({contentType:'text/html',body:'Local payment stub'}))
    await pay.click()
    if (mode === 'embedded') {
      if (provider === apple) {
        await page.waitForFunction('typeof window.opApplepay === "function"')
        await page.evaluate('window.oceanpaymentApplePayCallBack({code:2})')
      }
      await waitForSubmission()
    } else {
      await page.waitForURL(destination)
    }
    assert.deepEqual(apiPaths(), ['GET', ...(provider === paypal ? [] : ['/method']), '/payment', 'GET'])
    const payment = calls.find(call => call.path === '/payment')!.body
    assert.equal(payment.provider_id, provider)
    assert.equal(payment.terms_accepted, true)
    assert.equal(payment.email, invoice.email)
    assert.deepEqual(payment.shipping_address, address)
  })

  it('mounts the frame during a method switch and requires confirmation before payment', async () => {
    const pending = gate()
    replies.push(switched, { ...unpaid, wait: pending.wait }, session)
    await page.goto(link)
    await page.getByTestId('invoice-method-' + card).click()
    let frame
    try {
      await secure.waitFor()
      frame = await secure.elementHandle()
      assert.ok(frame)
      await blocked(pay)
    } finally { pending.release() }
    await pay.click()
    await waitForSubmission()
    assert.ok(await frame.evaluate(el => el.isConnected))
    assert.deepEqual(apiPaths(), ['GET','/method','/payment'])
  })

  for (const [device, viewport] of [
    ['desktop', { width: 1440, height: 900 }],
    ['mobile', { width: 393, height: 852 }],
  ] as const) {
    it(`opens the order receipt on ${device} and shows the paid notice when reopening the original link`, async () => {
      const originalLink = `/payit/200005/${legacyKey}`
      const completed = { body: { invoice: {
        ...paid.body.invoice, receipt_payment: { provider_id: apple, paid_at: '2026-12-08T16:50:06Z' },
      } } }
      const connection = page.waitForResponse(response => response.url().endsWith('/events') && response.ok())
      const heading = page.getByRole('heading', { level: 1 })
      await page.setViewportSize(viewport)
      replies.push(unpaid, completed, completed, completed)
      await page.goto(originalLink)
      await (device === 'mobile' ? mobilePay : pay).waitFor()
      assert.equal(await pay.isVisible(), device === 'desktop')
      assert.equal(await mobilePay.isVisible(), device === 'mobile')
      await connection
      assert.ok(notifyStatus)
      notifyStatus('paid')
      await receipt.waitFor()
      assert.equal(page.url(), origin + link + '/thank-you')
      assert.equal(await page.locator('header').evaluate(el => getComputedStyle(el).position), 'sticky')
      assert.equal(await heading.innerText(), 'Order received')
      assert.match(await receipt.locator('dl').innerText(), /Order #:\s*200005\s*Paid Date:\s*Dec 9, 2026\s*Total:\s*\$59\.97\s*Email:\s*buyer@example\.test\s*Payment:\s*ApplePay Payment/)
      assert.match(await receipt.getByRole('table', { name: 'Order details' }).innerText(), /Product\s+Total[\s\S]*Ring\s+× 3\s+\$59\.97/)
      assert.match(await receipt.locator('address').innerText(), /20 Billing St/)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

      await page.goto(originalLink)
      const notice = page.getByTestId('invoice-already-paid')
      await notice.waitFor()
      assert.equal(page.url(), origin + originalLink)
      assert.equal(await heading.innerText(), 'Order #200005')
      assert.match(await notice.innerText(), /status is now Paid\.\s*This link can no longer be used to make another payment\./)
      assert.equal(await notice.getByRole('link', { name: 'contact us' }).getAttribute('href'), '/contact')
      assert.equal(await pay.count(), 0)
      assert.doesNotMatch(await page.locator('main').innerText(), /buyer@example\.test|20 Billing St/)
      assert.deepEqual(apiPaths(), ['GET', 'GET', 'GET', 'GET'])
    })
  }

  it('checks a pending eCheck by GET and permits a retry after a confirmed failure', async () => {
    replies.push(
      { body: { invoice: { ...invoice, status: 'on_hold', payment_reason: 'echeck' } } },
      { body: { invoice: { ...invoice, status: 'failed' } } },
      session
    )
    await page.goto(returning)
    await page.getByText(/PayPal eCheck is still clearing/).waitFor()
    assert.equal(await pay.count(), 0)
    assert.equal(await choosePaypal.count(), 0)
    assert.equal(page.url(), origin + link)
    await refresh.click()
    await page.getByText('Payment Failed', { exact: true }).waitFor()
    assert.ok(await choosePaypal.isEnabled())
    await pay.click()
    await processing.waitFor()
    assert.deepEqual(apiPaths(), ['/complete', 'GET', '/payment'])
  })

  it('uses the frozen shipping address when a new attempt replaces a failed payment', async () => {
    const failed = { ...invoice, status: 'failed', shipping_address: null }
    replies.push({ body: { invoice: failed } }, { body: { session: {
      ...session.body.session, data: { ...session.body.session.data, shipping_address: address },
    } } }, { body: { invoice: { ...failed, status: 'unpaid' } } })
    await page.goto(link)
    await page.getByText('Payment Failed', { exact: true }).waitFor()
    for (const [name,value] of Object.entries(address)) {
      if (!value || name === 'country_code') continue
      const input = page.locator('#invoice-shipping-' + name.replaceAll('_', '-'))
      if (name === 'province') await input.selectOption(value)
      else await input.fill(value)
    }
    await pay.click()
    await processing.waitFor()
    assert.deepEqual(apiPaths(), ['GET', '/payment', 'GET'])
  })

  it('closes the payment form on a full refund, including a concurrent refund during payment', async () => {
    replies.push(unpaid, { status: 400, body: { message: 'This invoice has been refunded.' } },
      { body: { invoice: { ...invoice, status: 'refunded' } } })
    await page.goto(link)
    await pay.click()
    await page.getByText('Payment Refunded').waitFor()
    assert.equal(await pay.count(), 0)
    assert.equal(await choosePaypal.count(), 0)
    assert.equal(await receipt.count(), 0)
    assert.deepEqual(apiPaths(), ['GET', '/payment', 'GET'])
  })

  it('prevents payment and switching during a delayed recheck, then shows the receipt', async () => {
    const pending = gate()
    replies.push(unpaid, { ...paid, wait: pending.wait }, paid)
    await page.goto(returning)
    await recheck.click()
    try { await blocked(pay, choosePaypal, refresh) } finally { pending.release() }
    await receipt.waitFor()
    assert.deepEqual(apiPaths(), ['/complete', '/complete', 'GET'])
    assert.equal(page.url(), origin + link + '/thank-you')
    assert.equal(await pay.count(), 0)
  })

  it('discards an earlier unpaid GET arriving after a new return has verified paid', async () => {
    const late = gate()
    replies.push(unpaid, { ...unpaid, wait: late.wait }, unpaid, paid, paid)
    await page.goto(link)
    const outstanding = page.waitForRequest(req =>
      req.method() === 'GET' && req.url().endsWith('/pay/api/invoices/' + token))
    await refresh.click()
    try {
      // A client-side return supersedes the previous request without reloading
      // the document. Keep that request alive until the receipt is visible.
      await page.evaluate(`window.next.router.push(${JSON.stringify(returning)})`)
      await recheck.click()
      await receipt.waitFor()
    } finally {
      late.release()
    }
    // The thank-you document may have already cancelled the old GET.
    await outstanding
    await page.waitForLoadState('networkidle')
    assert.deepEqual(apiPaths(), ['GET', 'GET', '/complete', '/complete', 'GET'])
    assert.ok(await receipt.isVisible())
    assert.equal(await pay.count(), 0)
  })

  it('blocks recheck during a method switch and restores every control after both actions', async () => {
    const pending = gate()
    replies.push(unpaid, { ...switched, wait: pending.wait }, switched)
    await page.goto(returning)
    await choosePaypal.click()
    try { await blocked(recheck, refresh, pay) } finally { pending.release() }
    await page.getByRole('button', { name: 'Pay with PayPal' }).waitFor()
    assert.equal(await recheck.count(), 0)
    assert.equal(page.url(), origin + link)
    const refreshed = page.waitForResponse(res =>
      res.request().method() === 'GET' && res.url().endsWith('/pay/api/invoices/' + token))
    await refresh.click()
    await refreshed
    await page.locator('button:enabled', { hasText: 'Refresh Status' }).waitFor()
    for (const control of [pay, refresh, choosePaypal]) assert.ok(await control.isEnabled())
    assert.deepEqual(apiPaths(), ['/complete', '/method', 'GET'])
  })

  for (const draft of [true, false]) it('Item 463 restores the server choice after a failed ' +
    (draft ? 'draft submission' : 'direct switch') + ' and refreshes beside the alert without replay', async () => {
    await page.setViewportSize({ width: 375, height: 568 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const klarna = 'pp_oceanpayment-klarna_oceanpayment'
    const order = { ...switched.body.invoice, payment_methods: [...methods, { id: klarna, enabled: true, label: 'Klarna' }] }
    const pending = gate()
    replies.push({ body: { invoice: { ...order, email: draft ? '' : order.email } } },
      { status: 400, body: { message: 'Cancellation has not been confirmed. Check the payment status before paying again.' } },
      { body: { invoice: order }, wait: pending.wait },
      { body: { invoice: { ...order, status: 'on_hold' } } })
    await page.goto(link)
    const chooseKlarna = page.getByTestId('invoice-method-' + klarna)
    await choosePaypal.waitFor()
    const reading = page.waitForRequest(req => req.method() === 'GET' && req.url().endsWith('/pay/api/invoices/' + token))
    await chooseKlarna.click()
    if (draft) {
      assert.ok(await chooseKlarna.isChecked())
      assert.deepEqual(apiPaths(), ['GET'])
      await email.fill('edited@example.test')
      await mobilePay.click()
    }
    try {
      await reading
      await blocked(mobilePay, pay, chooseKlarna)
      await page.locator('form:has(#invoice-terms)').evaluate(form => (form as HTMLFormElement).requestSubmit())
    } finally { pending.release() }
    const alert = page.locator('#invoice-error-message [role="alert"]')
    const check = alert.getByRole('button', { name: 'Refresh Status' })
    await check.waitFor()
    assert.match(await alert.innerText(), /Cancellation has not been confirmed/)
    assert.equal(await refresh.count(), 1)
    assert.ok(await choosePaypal.isChecked())
    assert.equal(await chooseKlarna.isChecked(), false)
    assert.equal(await email.inputValue(), draft ? 'edited@example.test' : order.email)
    assert.equal(await pay.isVisible(), false)
    assert.equal(await mobilePay.innerText(), 'Pay with PayPal')
    // Wait for the automatic focus/scroll effect, without Playwright scrolling
    // the button into view on our behalf.
    await page.waitForFunction(() => {
      const button = document.querySelector('#invoice-error-message button')
      const bar = document.querySelector('[data-testid="invoice-mobile-sticky-bar"]')
      if (!button || !bar) return false
      const rect = button.getBoundingClientRect()
      return rect.top >= 0 && rect.bottom <= bar.getBoundingClientRect().top &&
        button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
    })
    assert.deepEqual(apiPaths(), ['GET', '/method', 'GET'])
    await check.click()
    await page.getByTestId('invoice-payment-status').waitFor()
    assert.equal(await mobilePay.count(), 0)
    assert.deepEqual(apiPaths(), ['GET', '/method', 'GET', 'GET'])
  })

  it('Item 463 keeps a failed recovery read locked until Refresh Status returns a new choice', async () => {
    replies.push(unpaid, failure, failure, switched)
    await page.goto(link)
    await choosePaypal.click()
    const check = page.locator('#invoice-error-message').getByRole('button', { name: 'Refresh Status' })
    await check.waitFor()
    assert.equal(await pay.count(), 0)
    assert.equal(await mobilePay.count(), 0)
    await check.click()
    await page.getByRole('button', { name: 'Pay with PayPal' }).waitFor()
    assert.ok(await choosePaypal.isChecked())
    assert.deepEqual(apiPaths(), ['GET', '/method', 'GET', 'GET'])
  })

  it('Item 463 never highlights the rejected alternative when the current provider has become unavailable', async () => {
    replies.push(switched, failure, { body: { invoice: { ...switched.body.invoice, payment_methods: [methods[0]] } } })
    await page.goto(link)
    const chooseCard = page.getByTestId('invoice-method-' + card)
    await chooseCard.click()
    await page.locator('#invoice-error-message').waitFor()
    assert.equal(await chooseCard.isChecked(), false)
    assert.ok(await chooseCard.isEnabled())
    assert.ok(await pay.isDisabled())
    assert.deepEqual(apiPaths(), ['GET', '/method', 'GET'])
  })

  const rotateAccount = () => page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('d4u-session-changed', {
      detail: { senderId: 'other-tab', eventId: 'new-session' },
    }))
  })

  it('keeps a card choice local while the target method rejects PayPal contact details', async () => {
    replies.push(switched)
    await page.goto(link)
    await email.fill("o'neil@example.test")
    await page.getByTestId('invoice-method-' + card).check()
    await secure.waitFor()
    await street.press('Enter')
    await page.locator('#invoice-email-error').waitFor()
    assert.deepEqual(apiPaths(), ['GET'])
    assert.equal(await page.evaluate('window.submissionCount'), undefined)
  })

  it('retires a delayed method response on account rotation before requesting a payment session', async () => {
    const pending = gate()
    replies.push(switched, { ...unpaid, wait: pending.wait })
    await page.goto(link)
    await email.fill('')
    await page.getByTestId('invoice-method-' + card).check()
    await secure.waitFor()
    await email.fill(invoice.email)
    const methodRequest = page.waitForRequest('**/pay/api/invoices/*/method')
    await pay.click()
    await methodRequest
    try {
      await rotateAccount()
      await blocked(pay, choosePaypal, refresh)
      assert.equal(await email.inputValue(), '')
    } finally { pending.release() }
    await page.locator('#invoice-email:enabled').waitFor()
    assert.deepEqual(apiPaths(), ['GET', '/method'])
    assert.equal(await page.evaluate('window.submissionCount'), undefined)
    assert.equal(await email.inputValue(), '')
  })

  it('verifies a dispatched card on account rotation without replay or an unlocked Pay button', async () => {
    const pending = gate()
    await openCard()
    const oldFrame = await secure.elementHandle()
    replies.push({ ...paid, wait: pending.wait }, paid)
    const verifying = page.waitForRequest('**/pay/api/invoices/*/complete')
    await rotateAccount()
    try {
      await verifying
      await blocked(pay, choosePaypal, refresh)
      assert.equal(await email.inputValue(), '')
      assert.equal(await oldFrame?.evaluate(el => el.isConnected), false)
      assert.equal(await page.evaluate('window.submissionCount'), 1)
    } finally { pending.release() }
    await receipt.waitFor()
    assert.deepEqual(apiPaths(), ['GET', '/payment', '/complete', 'GET'])
  })

  it('blocks verification while opening a session and locks the saved addresses', async () => {
    const pending = gate()
    replies.push(unpaid, { ...session, wait: pending.wait })
    await page.goto(returning)
    await pay.click()
    try { await blocked(recheck, refresh, choosePaypal) } finally { pending.release() }
    await processing.waitFor()
    assert.ok(await street.isDisabled())
    assert.ok(await email.isDisabled())
    assert.ok(await page.locator('#invoice-billing-address-1').isDisabled())
    await blocked(pay)
    assert.deepEqual(apiPaths(), ['/complete', '/payment'])
  })

  for (const [label, choice] of [
    ['provider and version', { provider_id: paypal, version: 2 }],
    ['version only', { provider_id: card, version: 2 }],
  ] as const) {
    it('discards an Ocean panel when refresh changes ' + label, async () => {
      await openCard()
      await releaseCard()
      const oldFrame = await page.locator('#oceanpayment-iframe-card').elementHandle()
      assert.ok(oldFrame)
      replies.push({ body: { invoice: { ...invoice, payment_choice: choice } } })
      await refresh.click()
      await page.locator('#invoice-email:enabled').waitFor()
      assert.equal(await oldFrame.evaluate(frame => frame.isConnected), false)
      assert.equal(await page.getByTestId('ocean-embedded-panel').count(), choice.provider_id === card ? 1 : 0)
      assert.equal(await page.getByTestId('invoice-method-' + choice.provider_id).getAttribute('aria-checked'), 'true')
    })
  }

  it('releases a declined card and its saved fields even when the method and version stay the same', async () => {
    await openCard()
    await releaseCard()
    replies.push({ body: { invoice: { ...invoice, status: 'failed' } } })
    await refresh.click()
    await page.getByText('Payment Failed', { exact: true }).waitFor()
    assert.ok(await email.isEnabled())
    assert.ok(await street.isEnabled())
    assert.ok(await pay.isEnabled())
    assert.equal(await processing.count(), 0)
  })

  it('removing consent discards the session without unlocking saved addresses', async () => {
    await openCard()
    await releaseCard()
    await page.evaluate('window.submitted = null')
    await terms.uncheck()
    assert.ok(await pay.isEnabled())
    await pay.click()
    await page.waitForFunction(() => document.activeElement?.id === 'invoice-terms')
    assert.equal(await processing.count(), 0)
    assert.ok(await email.isDisabled())
    await page.locator('#invoice-terms-error').waitFor()
    assert.equal(await page.evaluate('window.submitted'), null)
    await terms.check()
    assert.equal(await processing.count(), 0)
    replies.push(session)
    await pay.click()
    await processing.waitFor()
    assert.deepEqual(apiPaths(), ['GET', '/payment', '/payment'])
  })

  it('locks controls during SDK processing, then hands off directly to verification', async () => {
    await openCard()
    replies.push(paid, paid)
    await blocked(refresh, choosePaypal, pay, terms)
    assert.ok(await street.isDisabled())
    assert.ok(await page.getByTestId('ocean-embedded-panel').isVisible())
    await page.evaluate('window.oceanpaymentCallBack({})')
    await receipt.waitFor()
    assert.deepEqual(apiPaths(), ['GET', '/payment', '/complete', 'GET'])
  })

  it('sends only the public origin on wallet init and preserves the signed callback on checkout', async () => {
    await page.addInitScript('window.ApplePaySession = { canMakePayments: () => true }')
    await page.route('**/vendor/oceanpayment-applepay-*.js', route => route.continue())
    await page.route('https://test-secure.oceanpayment.com/**', route => route.fulfill({
      contentType: 'text/html',
      body: '<body><script>addEventListener("message", e => { const out = document.createElement("p"); out.textContent = JSON.stringify(e.data); document.body.appendChild(out) })</script>',
    }))
    const fields = { order_number: 'test', backUrl: origin + '/pay/callback?ref=signed', terminal: 'test-wallet' }
    replies.push({ body: { invoice: {
      ...invoice, payment_choice: { provider_id: apple, version: 1 },
      payment_methods: [...methods, { id: apple, enabled: true, label: 'Apple Pay' }],
      payment_config: { applepay_enabled: true, ocean_sandbox: true },
    } } }, { body: { session: { id: 'wallet', provider_id: apple, data: { sandbox: true, fields } } } })
    await page.goto('/payit/200005/wc_order_F2ab7F2ab71Zz')
    await pay.click()
    const messages = page.frameLocator('#oceanpayment-iframe-applepay').locator('p')
    const setup = JSON.parse(await messages.first().innerText())
    assert.equal(setup.methodType, 'init')
    assert.equal(setup.backUrl, origin + '/')
    assert.equal(setup.transactionInfo.orderNumber, fields.order_number)
    assert.equal(setup.terminal, fields.terminal)
    await page.evaluate('window.oceanpaymentApplePayCallBack({code:2})')
    assert.deepEqual(JSON.parse(await messages.nth(1).innerText()), fields)
    assert.deepEqual(apiPaths(), ['GET', '/payment'])
  })

  it('keeps the same submission lock until Apple Pay closes', async () => {
    await page.addInitScript('window.ApplePaySession = { canMakePayments: () => true }')
    replies.push({ body: { invoice: {
      ...invoice, payment_choice: { provider_id: apple, version: 1 },
      payment_methods: [...methods, { id: apple, enabled: true, label: 'Apple Pay' }],
      payment_config: { applepay_enabled: true },
    } } }, { body: { session: { ...session.body.session, provider_id: apple } } })
    await page.goto(link)
    await pay.click()
    await page.waitForFunction('typeof window.opApplepay === "function"')
    await page.evaluate('window.oceanpaymentApplePayCallBack({ code: 2 })')
    await blocked(pay, choosePaypal, refresh, terms)
    assert.ok(await page.evaluate('window.submitted'))
    await page.evaluate('window.oceanpaymentApplePayCallBack({ code: 3 })')
    await page.locator('[data-testid="invoice-pay-button"]:enabled').waitFor()
    assert.ok(await choosePaypal.isEnabled())
    assert.ok(await refresh.isEnabled())
    assert.deepEqual(apiPaths(), ['GET', '/payment'])
  })

  it('keeps the mobile pay bar disabled during verification and preserves a draft on refresh', async () => {
    const pending = gate()
    replies.push(unpaid, unpaid, { ...paid, wait: pending.wait }, paid)
    // This case exercises manual checks. Keep the 1.2s automatic status poll
    // from consuming the reply reserved for the second verification.
    const now = Date.now()
    await page.clock.install({ time: now })
    await page.clock.pauseAt(now + 1000)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(returning)
    await street.fill('Draft St')
    await refresh.click()
    await page.locator('#invoice-shipping-address-1:enabled').waitFor()
    assert.equal(await street.inputValue(), 'Draft St')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await recheck.click()
    try { await blocked(pay, mobilePay) }
    finally { pending.release() }
    await receipt.waitFor()
    assert.deepEqual(apiPaths(), ['/complete', 'GET', '/complete', 'GET'])
  })

  it('recovers payment controls after an SDK error', async () => {
    await openCard()
    await releaseCard()
    assert.ok(await refresh.isEnabled())
    assert.ok(await choosePaypal.isEnabled())
    await pay.click()
    await processing.waitFor()
    assert.deepEqual(apiPaths(), ['GET', '/payment'])
  })

  it('locks a stale tab on a verified Klarna approval conflict without replaying payment', async () => {
    replies.push(unpaid,{status:400,body:{message:'Klarna approved this payment. Please do not pay again.'}},
      {body:{invoice:{...invoice,status:'approved',payment_choice:{provider_id:'pp_oceanpayment-klarna_oceanpayment',version:2}}}})
    await page.goto(link)
    await pay.click()
    await page.getByRole('heading',{name:'Payment Approved',exact:true}).waitFor()
    assert.equal(await pay.count(),0)
    assert.equal(await choosePaypal.count(),0)
    assert.deepEqual(apiPaths(),['GET','/payment','GET'])
  })

  it('freezes after a paid error through GET failure and stale unpaid until authoritative paid', async () => {
    replies.push(unpaid, { status: 400, body: { message: 'This invoice has already been paid.' } },
      failure, unpaid, paid, paid)
    await page.goto(link)
    await pay.click()
    const retry = page.getByRole('button', { name: 'Retry Status Check' })
    await retry.waitFor()
    assert.equal(await pay.count(), 0)
    await retry.click()
    await page.locator('[data-testid="invoice-error-card"] button:enabled').waitFor()
    assert.equal(await pay.count(), 0)
    await retry.click()
    await receipt.waitFor()
    assert.deepEqual(apiPaths(), ['GET', '/payment', 'GET', 'GET', 'GET', 'GET'])
  })

  it('resolves cancellation during method selection via a read with no more payment controls', async () => {
    replies.push(unpaid, { status: 400, body: { message: 'This invoice is canceled.' } }, canceled)
    await page.goto(link)
    await choosePaypal.click()
    await page.getByTestId('invoice-canceled-card').waitFor()
    assert.equal(await pay.count(), 0)
    assert.deepEqual(apiPaths(), ['GET', '/method', 'GET'])
  })

  const blankInvoice = { body: { invoice: { ...invoice, email: '', shipping_address: null, billing_address: null,
    payment_choice: { provider_id: paypal, version: 1 } } } }
  async function enterPayer() {
    await email.fill('payer464@example.test')
    for (const [name, value] of Object.entries(address)) {
      if (!value || name === 'country_code') continue
      const input = page.locator('#invoice-shipping-' + name.replaceAll('_', '-'))
      if (name === 'province') await input.selectOption(value)
      else await input.fill(value)
    }
  }

  it('Item 464 preserves edits across empty snapshots and locks unverified open sessions without claiming restoration', async () => {
    replies.push(blankInvoice, blankInvoice, { status: 400, body: {
      message: 'A payment is already open. Refresh this page to continue with its saved billing details.',
    } }, blankInvoice, blankInvoice)
    await page.goto(link)
    await enterPayer()
    await refresh.click()
    await page.locator('#invoice-email:enabled').waitFor()
    assert.equal(await street.inputValue(), address.address_1)
    await pay.click()
    await page.getByText(/could not verify its contact details/).waitFor()
    assert.equal(await page.getByText(/We restored the saved email/).count(), 0)
    assert.equal(await email.inputValue(), 'payer464@example.test')
    assert.ok(await pay.isDisabled())
    assert.ok(await page.getByTestId('invoice-method-' + card).isEnabled())
    await refresh.click()
    await page.getByText(/could not verify its contact details/).waitFor()
    assert.equal(await street.inputValue(), address.address_1)
    assert.equal(await email.inputValue(), 'payer464@example.test')
    assert.deepEqual(apiPaths(), ['GET', 'GET', '/payment', 'GET', 'GET'])
  })

  for (const original of [link, '/payit/200005/wc_order_F2ab7F2ab71Zz']) {
    it('Item 464 restores private invoice contact once after PayPal via ' + original.split('/')[1], async () => {
      const provider = 'https://www.sandbox.paypal.com/checkoutnow?token=item464'
      await page.route(provider, route => route.fulfill({ contentType: 'text/html', body: 'External payment' }))
      replies.push(blankInvoice, { body: { session: {
        provider_id: paypal, id: 's464', data: { approval_url: provider, shipping_address: address },
      } } }, blankInvoice, blankInvoice, blankInvoice, blankInvoice)
      await page.goto(original)
      await enterPayer()
      const response = page.waitForResponse(r => r.url().endsWith('/pay/api/checkout-draft'))
      await pay.click()
      await page.waitForURL(provider)
      assert.equal((await response).status(), 200)
      const cookie = (await page.context().cookies()).find(c => c.name.includes('checkout_draft'))
      assert.ok(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Lax')
      assert.equal(cookie.path, '/pay/api/checkout-draft')
      assert.doesNotMatch(cookie.value, /payer464|Boston|Jane|5550100/)
      await inspectDraft(page, origin, /payer464@|Boston|Jane|5550100|10 Main St|4111111111111111|cvv/i)
      await page.goto(original === link ? '/payit/200005/wc_order_F2ab7F2ab71Zz' : link)
      assert.equal(await email.inputValue(), 'payer464@example.test')
      assert.equal(await street.inputValue(), address.address_1)
      assert.equal(await page.inputValue('#invoice-shipping-phone'), address.phone)
      assert.equal(await page.inputValue('#invoice-shipping-first-name'), address.first_name)
      assert.equal((await page.context().cookies()).some(c => c.name.includes('checkout_draft')), false)
      assert.equal(await page.evaluate(() => sessionStorage.getItem('d4u_checkout_draft_v1')), null)
      await page.reload()
      assert.equal(await email.inputValue(), '')
      assert.equal(await street.inputValue(), '')
      assert.deepEqual(apiPaths(), ['GET', '/payment', 'GET', 'GET', 'GET', 'GET'])
    })
  }

  for (const scenario of ['missing cookie', 'wrong nonce', 'wrong target', 'expired', 'receipt', 'approved', 'logout', 'account switch']) {
    it('Item 464 keeps invoice private on ' + scenario, async () => {
      await page.route(origin + '/test-draft-464', route => route.fulfill({ contentType: 'text/html', body: 'Merchant' }))
      await page.goto('/test-draft-464')
      const seedTarget = scenario === 'wrong target' ? 'inv_4abq.dlltXvAz9fcGwy6rU7fxZTE-' : token
      await page.evaluate(async ({ seedTarget, address, scenario }) => {
        const headers = { 'Content-Type': 'application/json' }
        const response = await fetch('/pay/api/checkout-draft', { method: 'POST', headers, body: JSON.stringify({
          kind: 'invoice', target: seedTarget, action: 'save',
          contact: { email: 'private464@example.test', shipping: address, sameAddress: true },
        }) })
        const index = await response.json()
        if (scenario === 'wrong nonce') index.nonce = 'z'.repeat(43)
        if (scenario === 'expired') index.exp = Date.now() - 1
        sessionStorage.setItem('d4u_checkout_draft_v1', JSON.stringify(index))
        if (scenario === 'logout') {
          const res = await fetch('/account/api/auth/logout', { method: 'POST', headers, body: '{}' })
          if (!res.ok) throw Error('Logout failed')
        }
      }, { seedTarget, address, scenario })
      const hasCookie = async () => (await page.context().cookies()).some(c => c.name.includes('checkout_draft'))
      assert.equal(await hasCookie(), scenario !== 'logout')
      if (scenario === 'missing cookie') await page.context().clearCookies()
      const draftCalls: string[] = []
      const pending = gate()
      const requested = gate()
      await page.route('**/pay/api/checkout-draft', async route => {
        draftCalls.push(route.request().postDataJSON().action)
        if (scenario === 'account switch') {
          const response = await route.fetch()
          requested.release()
          await pending.wait
          await route.fulfill({ response })
        } else await route.continue()
      })
      const locked = scenario === 'receipt' || scenario === 'approved'
      replies.push(scenario === 'receipt' ? paid : scenario === 'approved'
        ? { body: { invoice: { ...invoice, status: 'approved' } } } : blankInvoice)
      if (scenario === 'account switch') replies.push(blankInvoice)
      await page.goto(scenario === 'receipt' ? thankYou : link)
      if (scenario === 'account switch') {
        await requested.wait
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('d4u-session-changed', {
          detail: { senderId: 'another-tab', eventId: 'new-user-464' },
        })))
        pending.release()
      }
      if (locked) {
        await (scenario === 'receipt' ? receipt : page.getByTestId('invoice-payment-status')).waitFor()
        assert.equal(await email.count(), 0)
        assert.deepEqual(draftCalls, ['discard'])
      } else {
        assert.equal(await email.inputValue(), '')
        assert.equal(await street.inputValue(), '')
      }
      assert.equal(await page.evaluate(() => sessionStorage.getItem('d4u_checkout_draft_v1')), null)
      assert.ok(apiPaths().every(p => p === 'GET'))
    })
  }

  it('restores all saved contact fields on an open session error and retries with those values', async () => {
    replies.push(unpaid, { status: 400, body: {
      message: 'A payment is already open. Refresh this page to continue with its saved billing details.',
    } }, unpaid, session)
    await page.goto(link)
    await email.fill('new@example.test')
    await street.fill('Changed St')
    const billing = page.locator('#invoice-billing-address-1')
    await billing.fill('Changed Billing')
    await pay.click()
    await page.getByText(/We restored the saved email/).waitFor()
    assert.equal(await email.inputValue(), invoice.email)
    assert.equal(await street.inputValue(), address.address_1)
    assert.equal(await billing.inputValue(), invoice.billing_address.address_1)
    assert.ok(await email.isDisabled())
    await pay.click()
    await processing.waitFor()
    assert.equal(calls[3].body.email, invoice.email)
    assert.deepEqual(apiPaths(), ['GET', '/payment', 'GET', '/payment'])
  })

  it('detects a reused payment that did not save a changed shipping street', async () => {
    replies.push(unpaid, session, unpaid)
    await page.goto(link)
    await street.fill('Changed St')
    await pay.click()
    await page.getByText(/review the saved addresses/).waitFor()
    assert.equal(await street.inputValue(), address.address_1)
    assert.ok(await street.isDisabled())
    assert.equal(await processing.count(), 0)
    assert.equal(await page.evaluate('window.submitted'), undefined)
    assert.deepEqual(apiPaths(), ['GET', '/payment', 'GET'])
  })

  it('requires a saved-address read after a post-session refresh fails', async () => {
    replies.push(unpaid, session, failure, unpaid)
    await page.goto(link)
    await street.fill('Changed St')
    await pay.click()
    await page.getByText(/could not verify your saved delivery/).waitFor()
    assert.equal(await pay.count(), 0)
    await page.getByRole('button', { name: 'Try Again' }).click()
    assert.equal(await street.inputValue(), address.address_1)
    assert.ok(await street.isDisabled())
    assert.deepEqual(apiPaths(), ['GET', '/payment', 'GET', 'GET'])
  })

  it('retries a failed return with complete only, keeping the return query until confirmed', async () => {
    replies.push(failure, paid, paid)
    await page.goto(returning)
    await page.getByText('Payment Confirmation Pending').waitFor()
    assert.equal(page.url(), origin + returning)
    assert.doesNotMatch(await page.locator('body').innerText(), /publishable|api-key/i)
    await page.getByRole('button', { name: 'Try Again' }).click()
    await receipt.waitFor()
    assert.deepEqual(apiPaths(), ['/complete', '/complete', 'GET'])
    assert.equal(page.url(), origin + link + '/thank-you')
  })

  it('blocks malformed email and replaces configuration errors with customer guidance', async () => {
    replies.push(unpaid, { ...failure, status: 400 })
    await page.goto(link)
    await email.fill('a@b@c.test')
    assert.ok(await pay.isEnabled())
    await street.press('Enter')
    await page.locator('#invoice-email-error').waitFor()
    assert.deepEqual(apiPaths(), ['GET'])
    await email.fill(invoice.email)
    await pay.click()
    await page.getByText(/We could not complete your request/).waitFor()
    assert.doesNotMatch(await page.locator('body').innerText(), /publishable|api-key/i)
  })

  it('preserves a billing-only address in its own form', async () => {
    replies.push({ body: { invoice: { ...invoice, shipping_address: null } } })
    await page.goto(link)
    assert.equal(await street.inputValue(), '')
    assert.equal(await page.locator('#invoice-billing-address-1').inputValue(), '20 Billing St')
    assert.equal(await page.getByRole('checkbox', { name: /Use same address for billing/ }).isChecked(), false)
  })

  for (const [name, policy] of [
    ['empty configuration', { payment_methods: [] }],
    ['all methods disabled', { payment_methods: methods.map(m => ({ ...m, enabled: false })) }],
    ['missing methods', { payment_methods: undefined }],
    ['missing Ocean permission', { ocean_allowed: undefined }],
    ['disallowed Ocean with no eligible alternative', { payment_methods: [methods[0]], ocean_allowed: false }],
  ] as const) {
    it('disables payment for ' + name, async () => {
      replies.push({ body: { invoice: { ...invoice, ...policy } } })
      await page.goto(link)
      await page.getByText('Payment Methods Unavailable').waitFor()
      await blocked(pay)
      assert.deepEqual(apiPaths(), ['GET'])
    })
  }

  it('restores controls after a version conflict and submits the refreshed version', async () => {
    const version = (n: number) => ({ body: { invoice: {
      ...invoice, payment_choice: { provider_id: n === 4 ? paypal : card, version: n },
    } } })
    replies.push(unpaid, { status: 400, body: {
      message: 'The payment method changed in another page. Refresh this page before switching.',
    } }, version(4), version(5), session)
    await page.goto(link)
    await choosePaypal.click()
    await page.getByText(/payment method changed in another tab/i).waitFor()
    assert.ok(await email.isEnabled())
    await page.getByTestId('invoice-method-' + card).click()
    await pay.click()
    await processing.waitFor()
    assert.deepEqual(apiPaths(), ['GET', '/method', 'GET', '/method', '/payment'])
    assert.deepEqual(calls.filter(c => c.path !== 'GET').map(c => c.body.payment_version), [1, 4, 5])
  })

  it('shows the Klarna approval on checkout return and only reads status',async()=>{
    const requests:string[]=[]
    await page.route('**/account/api/**',route=>{
      const path=new URL(route.request().url()).pathname
      if (!path.includes('/checkout/')) return route.fulfill({status:404,json:{}})
      requests.push(route.request().method()+' '+path)
      return route.fulfill({json:{state:'verifying',klarna_approved:true,safe_to_retry:false,
        attempt_ref:'chk_browser_test',provider_id:'pp_oceanpayment-klarna_oceanpayment',
        amount:'59.97',currency_code:'usd',retry_after_seconds:10}})
    })
    await page.goto('/checkout/return')
    const card=page.getByTestId('checkout-klarna-approved')
    await card.waitFor()
    assert.match(await card.innerText(),/Payment Approved[\s\S]*59\.97[\s\S]*No further payment/)
    assert.equal(await card.getByRole('button').count(),1)
    assert.deepEqual(requests,['GET /account/api/checkout/status'])
  })

  it('blocks every checkout submit while a delayed status read restores a Klarna approval', async () => {
    const pending = gate()
    const plan = 'pp_oceanpayment-klarna_oceanpayment'
    const cart = {
      id: 'cart_approved', cart_revision: 'rev1', currency_code: 'usd', email: invoice.email,
      shipping_address: address, billing_address: address, item_count: 1, promotions: [],
      items: [{ id: 'line', product_title: 'Ring', quantity: 1, line_total: '59.97' }],
      shipping_methods: [{ shipping_option_id: 'standard' }], item_subtotal: '59.97', total: '59.97',
      shipping_total: '0.00', discount_total: '0.00', tax_total: '0.00',
    }
    const writes: string[] = []
    await page.route('**/account/api/**', async route => {
      const action = new URL(route.request().url()).pathname.split('/').at(-1)!
      if (action === 'cart') return route.fulfill({ json: { cart } })
      if (action === 'payment-methods') return route.fulfill({ json: {
        methods: [...methods, { id: plan, enabled: true, label: 'Klarna' }],
        ocean_sandbox: true,
      } })
      if (action === 'status') {
        await pending.wait
        return route.fulfill({ json: {
          cart_id: cart.id, cart_revision: cart.cart_revision, provider_id: plan,
          attempt_ref: 'chk_approved', safe_to_retry: false, state: 'verifying', klarna_approved: true,
        } })
      }
      if (route.request().method() === 'POST') writes.push(action)
      return route.fulfill({ status: 404, json: {} })
    })
    await page.setViewportSize({ width: 375, height: 667 })
    const reading = page.waitForRequest('**/account/api/checkout/status')
    await page.goto('/checkout')
    await reading
    const form = page.locator('#checkout-form')
    const express = page.locator('#express-paypal')
    const primary = page.getByTestId('checkout-pay-button')
    const sticky = page.getByTestId('checkout-mobile-pay-button')
    try {
      await express.waitFor()
      assert.equal(await primary.isVisible(), false)
      assert.equal(await sticky.isVisible(), true)
      await blocked(primary, sticky, express)
      await form.evaluate(el => (el as HTMLFormElement).requestSubmit())
    } finally { pending.release() }
    await page.getByText('Payment Approved', { exact: true }).waitFor()
    await blocked(express)
    assert.equal(await primary.count() + await sticky.count(), 0)
    await form.evaluate(el => (el as HTMLFormElement).requestSubmit())
    assert.deepEqual(writes, [])
  })

  const klarna = 'pp_oceanpayment-klarna_oceanpayment'
  const afterpay = 'pp_oceanpayment-afterpay_oceanpayment'
  const handoffKey = 'd4u_checkout_klarna_return_v1'
  const gateway = 'https://test-secure.oceanpayment.com/hosted?token=private-fixture'
  const resetting = 'Cancelling previous Klarna session…'
  const resetDone = 'Previous Klarna checkout cancelled. You can retry Klarna or choose another payment method.'
  const restoredPage = () => page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })

  // Start through the actual storefront submit path. A 204 keeps the document
  // alive for a persisted pageshow in Chromium, which disables BFCache under automation.
  async function leaveForKlarna(persisted = false) {
    const cart = {
      id: 'cart_448', cart_revision: 'rev1', currency_code: 'usd', email: invoice.email,
      shipping_address: address, billing_address: address, item_count: 1, promotions: [],
      items: [{ id: 'line', product_title: 'Ring', quantity: 1, line_total: '59.97', unit_price: '59.97' }],
      shipping_methods: [{ shipping_option_id: 'standard' }], item_subtotal: '59.97', total: '59.97',
      shipping_total: '0.00', discount_total: '0.00', tax_total: '0.00',
    }
    const bound = {
      cart_id: cart.id, cart_revision: cart.cart_revision, provider_id: klarna, attempt_ref: 'chk_448',
      safe_to_retry: false, amount: '59.97', currency_code: 'usd',
    }
    const pending = { ...bound, state: 'awaiting_provider',
      action: { kind: 'ocean_redirect', method: 'Klarna', sandbox: true, approval_url: gateway } }
    const closed = { ...bound, state: 'cancelled', safe_to_retry: true }
    const flow = {
      bound, pending, closed, status: null as Record<string, unknown> | null,
      cancellation: { json: closed } as { json: Record<string, unknown>; status?: number } | 'offline',
      cancels: [] as unknown[], payments: [] as string[], wait: Promise.resolve(), dialogs: 0, mockCheckout,
    }
    page.on('dialog', async dialog => { flow.dialogs++; await dialog.dismiss() })
    await page.route(gateway, route => route.fulfill(persisted
      ? { status: 204 }
      : { contentType: 'text/html', body: 'Local hosted Klarna' }))
    async function mockCheckout(route: Route) {
      const request = route.request()
      const action = new URL(request.url()).pathname.split('/').at(-1)
      if (action === 'cart' || action === 'bind') return route.fulfill({ json: { cart } })
      if (action === 'payment-methods') return route.fulfill({ json: {
        methods: [...methods, { id: apple, label: 'Apple Pay', enabled: true },
          { id: klarna, label: 'Klarna', enabled: true }, { id: afterpay, label: 'Afterpay', enabled: true }],
        applepay_enabled: true, applepay_hosted: true, ocean_sandbox: true,
      } })
      if (action === 'address') return route.fulfill({ json: { cart, shipping_options: [
        { id: 'standard', name: 'Free shipping', amount: '0.00', is_free: true },
      ] } })
      if (action === 'prepare') return route.fulfill({ json: { prepared: true } })
      if (action === 'payment') {
        flow.payments.push(request.postDataJSON().provider_id)
        flow.status = pending
        return route.fulfill({ json: pending })
      }
      if (action === 'status' && flow.status) return route.fulfill({ json: flow.status })
      if (action === 'cancel') {
        flow.cancels.push([request.method(), request.postDataJSON()])
        await flow.wait
        if (flow.cancellation === 'offline') return route.abort()
        if (flow.cancellation.json.safe_to_retry) flow.status = null
        return route.fulfill(flow.cancellation)
      }
      return route.fulfill({ status: 404, json: {} })
    }
    await page.route('**/account/api/**', mockCheckout)
    await page.goto('/checkout')
    await page.getByTestId('payment-method-' + klarna).click()
    const opened = page.waitForResponse(gateway)
    await page.getByTestId('checkout-pay-button').click()
    await opened
    if (!persisted) await page.waitForURL(gateway)
    assert.deepEqual(flow.payments, [klarna])
    assert.deepEqual(flow.cancels, [])
    return flow
  }

  async function assertPaymentLocked() {
    await blocked(page.locator('#express-paypal'))
    for (const id of [card, paypal, apple, afterpay, klarna]) {
      assert.ok(await page.getByTestId('payment-method-' + id).isDisabled())
    }
    assert.equal(await page.getByTestId('checkout-pay-button').count(), 0)
    assert.equal(await page.getByTestId('checkout-mobile-pay-button').count(), 0)
    await page.locator('#checkout-form').evaluate(el => (el as HTMLFormElement).requestSubmit())
  }

  for (const mode of ['fresh Back', 'persisted Back', 'storage denied'] as const) {
    it('Item 448 unlocks only after verified closure on ' + mode + ' and permits another payment', async () => {
      if (mode === 'storage denied') {
        await page.addInitScript(key => {
          const set = Storage.prototype.setItem
          Storage.prototype.setItem = function (name, value) {
            if (name === key) throw new Error('Storage unavailable')
            return set.call(this, name, value)
          }
        }, handoffKey)
      }
      const preserved = mode !== 'fresh Back'
      const flow = await leaveForKlarna(preserved)
      const pending = gate()
      flow.wait = pending.wait
      const request = page.waitForRequest('**/account/api/checkout/cancel')
      try {
        if (preserved) {
          const raw = await page.evaluate(key => sessionStorage.getItem(key), handoffKey)
          if (mode === 'storage denied') assert.equal(raw, null)
          else {
            const saved = JSON.parse(raw!)
            assert.deepEqual(saved, {
              attemptRef: flow.bound.attempt_ref, cartId: flow.bound.cart_id, provider: klarna, issuedAt: saved.issuedAt,
            })
            assert.ok(Number.isSafeInteger(saved.issuedAt))
          }
          flow.status = { ...flow.bound, state: 'expired' }
          await restoredPage()
        } else {
          await page.goBack()
        }
        await request
        await page.getByText(resetting).waitFor()
        assert.equal(await page.evaluate(key => sessionStorage.getItem(key), handoffKey), null)
        await restoredPage()
        await assertPaymentLocked()
        assert.deepEqual(flow.payments, [klarna])
      } finally { pending.release() }
      await page.getByText(resetDone).waitFor()
      await page.locator('[data-testid="checkout-pay-button"]:enabled').waitFor()
      for (const id of [card, paypal, apple, afterpay, klarna]) {
        assert.ok(await page.getByTestId('payment-method-' + id).isEnabled())
      }
      await page.getByTestId('payment-method-' + card).click()
      await page.getByTestId('payment-method-' + paypal).click()
      assert.ok(await page.locator('#express-paypal').isEnabled())
      await page.setViewportSize({ width: 375, height: 667 })
      const sticky = page.getByTestId('checkout-mobile-pay-button')
      await sticky.waitFor()
      assert.equal(await page.getByTestId('checkout-pay-button').isVisible(), false)
      assert.ok(await sticky.isEnabled())
      assert.deepEqual(flow.cancels, [['POST', { ref: flow.bound.attempt_ref, provider_id: klarna }]])
      assert.equal(flow.dialogs, 0)
      if (!preserved) {
        await page.getByTestId('payment-method-' + klarna).click()
        await sticky.click()
        await page.waitForURL(gateway)
        assert.deepEqual(flow.payments, [klarna, klarna])
      }
    })
  }

  for (const result of ['already approved', 'approval during cancel', 'approval after 409', 'captured_order_pending', 'completed'] as const) {
    it('Item 448 blocks another charge on ' + result, async () => {
      const flow = await leaveForKlarna()
      const approved = { ...flow.bound, state: 'verifying', klarna_approved: true }
      if (result === 'already approved') flow.status = approved
      else if (result === 'approval after 409') {
        flow.cancellation = { status: 409, json: { code: 'CANCELLATION_UNCONFIRMED' } }
        flow.wait = page.waitForRequest('**/account/api/checkout/cancel').then(() => { flow.status = approved })
      } else flow.cancellation = { json: result === 'approval during cancel' ? approved
        : { ...flow.bound, state: result, ...(result === 'completed' && { order: { id: 'order_448' } }) } }
      await page.goBack()
      if (result === 'captured_order_pending') await page.waitForURL('**/checkout/return?ref=chk_448')
      else if (result === 'completed') await page.waitForURL('**/checkout/success')
      else {
        await page.getByText('Payment Approved', { exact: true }).waitFor()
        await assertPaymentLocked()
        assert.equal(await page.getByRole('button', { name: /Cancel Klarna/ }).count(), 0)
      }
      assert.equal(await page.getByText(resetDone).count(), 0)
      assert.equal(flow.cancels.length, result === 'already approved' ? 0 : 1)
      assert.deepEqual(flow.payments, [klarna])
    })
  }

  for (const failure of ['409', 'offline'] as const) {
    it('Item 448 keeps recovery locked on ' + failure + ' and never retries automatically after reload', async () => {
      const flow = await leaveForKlarna()
      flow.cancellation = failure === 'offline' ? 'offline' : { status: 409, json: { code: 'CANCELLATION_UNCONFIRMED' } }
      await page.goBack()
      await page.getByText(/We couldn’t confirm cancellation/).waitFor()
      await assertPaymentLocked()
      const check = page.getByRole('button', { name: 'Check payment status' })
      const cancel = page.getByRole('button', { name: /Cancel Klarna and change payment method/ })
      assert.ok(await cancel.isEnabled())
      await check.click()
      await restoredPage()
      await page.reload()
      await page.getByText('Continue with Klarna', { exact: true }).waitFor()
      await assertPaymentLocked()
      assert.equal(flow.cancels.length, 1)
      assert.equal(flow.dialogs, 0)
      assert.deepEqual(flow.payments, [klarna])
    })
  }

  it('Item 448 keeps the manual recovery panel when even the first status check fails', async () => {
    const flow = await leaveForKlarna()
    await page.route('**/account/api/checkout/status*', route => route.abort())
    await page.goBack()
    await page.getByText(/We couldn’t confirm cancellation/).waitFor()
    await assertPaymentLocked()
    assert.ok(await page.getByRole('button', { name: /Cancel Klarna and change payment method/ }).isEnabled())
    assert.deepEqual(flow.cancels, [])
    assert.deepEqual(flow.payments, [klarna])
  })

  it('Item 448 never unlocks on safe_to_retry for a different attempt', async () => {
    const flow = await leaveForKlarna()
    flow.status = { ...flow.closed, attempt_ref: 'chk_another' }
    await page.goBack()
    await page.getByText(/We couldn’t confirm cancellation/).waitFor()
    await assertPaymentLocked()
    assert.deepEqual(flow.cancels, [])
    assert.deepEqual(flow.payments, [klarna])
  })

  for (const invalid of ['expired', 'future', 'wrong provider', 'another cart', 'malformed'] as const) {
    it('Item 448 discards a handoff that is ' + invalid, async () => {
      const flow = await leaveForKlarna(true)
      await page.evaluate(({ key, invalid }) => {
        const marker = JSON.parse(sessionStorage.getItem(key)!)
        if (invalid === 'expired') marker.issuedAt = Date.now() - 3600000
        if (invalid === 'future') marker.issuedAt = Date.now() + 60000
        if (invalid === 'wrong provider') marker.provider = 'pp_oceanpayment-afterpay_oceanpayment'
        if (invalid === 'another cart') marker.cartId = 'cart_other'
        sessionStorage.setItem(key, invalid === 'malformed' ? '{' : JSON.stringify(marker))
      }, { key: handoffKey, invalid })
      const status = page.waitForResponse('**/account/api/checkout/status*')
      await restoredPage()
      await status
      await page.getByText('Continue with Klarna', { exact: true }).waitFor()
      await assertPaymentLocked()
      assert.equal(await page.evaluate(key => sessionStorage.getItem(key), handoffKey), null)
      assert.deepEqual(flow.cancels, [])
    })
  }

  it('Item 448 leaves a live checkout alone in other tabs and ignores a replaced attempt on Back', async () => {
    const flow = await leaveForKlarna()
    for (const features of ['noopener', '']) {
      const opened = page.context().waitForEvent('page')
      await page.evaluate(features => { window.open('about:blank', '_blank', features) }, features)
      const other = await opened
      try {
        other.setDefaultTimeout(5000)
        await other.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
        await other.route('**/account/api/**', flow.mockCheckout)
        await other.goto(origin + '/checkout')
        await other.getByText('Pending Klarna payment').waitFor()
        assert.equal(await other.evaluate(key => sessionStorage.getItem(key), handoffKey), null)
        assert.deepEqual(flow.cancels, [])
      } finally { await other.close() }
    }
    flow.status = { ...flow.pending, attempt_ref: 'chk_replacement' }
    await page.goBack()
    await page.getByText('Continue with Klarna', { exact: true }).waitFor()
    await assertPaymentLocked()
    assert.deepEqual(flow.cancels, [])
  })

  it('restores a pending installment, rejects unconfirmed cancellation and unlocks after verified cancellation', async () => {
    const plan = 'pp_oceanpayment-klarna_oceanpayment'
    const plan2 = 'pp_oceanpayment-afterpay_oceanpayment'
    const appleMethod = {id:apple,label:'Apple Pay',enabled:true}
    const cart = {
      id:'cart_pending', cart_revision:'rev1', currency_code:'usd', email:invoice.email,
      shipping_address:address, billing_address:address,item_count:1,promotions:[],
      items:[{id:'line',product_title:'Test ring',quantity:1,line_total:'59.97'}],
      shipping_methods:[{shipping_option_id:'standard'}],item_subtotal:'59.97',total:'59.97',
      shipping_total:'0.00',discount_total:'0.00',tax_total:'0.00',
    }
    const attempt = { cart_id:cart.id,cart_revision:cart.cart_revision,provider_id:plan,
      attempt_ref:'chk_browser_test',safe_to_retry:false,state:'awaiting_provider',
      action:{kind:'ocean_redirect',method:'Klarna',sandbox:false,approval_url:'https://secure.oceanpayment.com/test'},
    }
    let closed = false, cancelCalls = 0, payments = 0
    await page.route('**/account/api/**',route=>{
      const action = new URL(route.request().url()).pathname.split('/').at(-1)
      if (action==='cart') return route.fulfill({json:{cart}})
      if (action==='payment-methods') return route.fulfill({json:{
        methods:[...methods,appleMethod,{id:plan,enabled:true,label:'Klarna'},{id:plan2,label:'Afterpay',enabled:true}],
        applepay_enabled:true,applepay_hosted:true,ocean_sandbox:false,ocean:{enabled:true,threshold:1000},
      }})
      if (action==='status' && !closed) return route.fulfill({json:cancelCalls
        ? {...attempt,state:'expired',action:undefined} : attempt})
      if (action==='cancel') {
        assert.deepEqual(route.request().postDataJSON(),{ref:attempt.attempt_ref,provider_id:plan})
        if (++cancelCalls===1) return route.fulfill({status:409,json:{code:'CANCELLATION_UNCONFIRMED'}})
        if (cancelCalls===2) return route.fulfill({status:404,json:{code:'ATTEMPT_NOT_FOUND'}})
        assert.equal(cancelCalls,3)
        closed = true
        return route.fulfill({json:{...attempt,state:'cancelled',safe_to_retry:true,action:undefined}})
      }
      if (action==='payment') payments++
      return route.fulfill({status:404,json:{}})
    })
    await page.goto('/checkout')
    await page.getByText('Continue with Klarna',{exact:true}).waitFor()
    const cancel = page.getByRole('button',{name:/Cancel Klarna/})
    assert.ok(await page.getByTestId('payment-method-'+plan2).isDisabled())
    page.on('dialog',d=>void d.accept())
    await cancel.click()
    await page.getByText(/Cancellation has not been confirmed/).waitFor()
    assert.ok(await page.getByTestId('payment-method-'+apple).isDisabled())
    await cancel.click()
    await page.getByText(/The payment window has closed/).waitFor()
    assert.ok(await page.getByTestId('payment-method-'+plan2).isDisabled())
    // A hidden empty-bag fallback can coexist briefly with the visible checkout.
    assert.doesNotMatch(await page.getByRole('main').innerText(),/could not find an active checkout session/i)
    await cancel.click()
    await page.getByTestId('payment-method-'+plan2).click()
    assert.equal(await page.getByText('Pending Klarna payment').count(),0)
    assert.equal(await page.getByText('Payment Notice').count(),0)
    assert.equal(cancelCalls,3)
    assert.equal(await page.getByTestId('payment-method-'+plan2).getAttribute('aria-checked'),'true')
    await page.getByTestId('payment-method-'+apple).click()
    assert.doesNotMatch(await page.getByRole('main').innerText(),/oceanpayment/i)
    assert.equal(payments,0)
  })

  for (const [label, provider] of [
    ['PayPal', paypal], ['Card', card], ['Apple Pay', apple], ['Express PayPal', paypal],
    ['Klarna', 'pp_oceanpayment-klarna_oceanpayment'], ['Afterpay', 'pp_oceanpayment-afterpay_oceanpayment'],
  ]) it('gates /checkout and confirms delivery before ' + label, async () => {
    if (provider === apple) await page.addInitScript('window.ApplePaySession = { canMakePayments: () => true }')
    if (provider === card) await page.setViewportSize({ width: 375, height: 667 })
    const destination = provider === paypal ? 'https://www.sandbox.paypal.com/test' : 'https://test-secure.oceanpayment.com/test'
    const embedded = provider === card || provider === apple
    const option = { id: 'free', name: 'Free shipping', amount: '0.00', is_free: true }
    const cart = {
      id: 'cart_gate', cart_revision: 'rev1', currency_code: 'usd', email: null,
      shipping_address: null, billing_address: null, item_count: 1, promotions: [],
      items: [{ id: 'line', product_title: 'Test ring', quantity: 1, line_total: '59.97', unit_price: '59.97' }],
      shipping_methods: [], item_subtotal: '59.97', total: '59.97', shipping_total: '0.00', discount_total: '0.00', tax_total: '0.00',
    }
    const shipping = gate()
    const started: string[] = []
    const requests: string[] = []
    const providerCalls: string[] = []
    page.on('request', request => {
      const url = new URL(request.url())
      // Card pre-mounts the empty static vendor frame script with zero PII;
      // never allow external gateway domains or payment-sessions before valid submit.
      if (/oceanpayment\.com|paypal\.com|payment-sessions/.test(url.href)) providerCalls.push(url.pathname)
    })
    await page.route(destination, route => route.fulfill({ contentType: 'text/html', body: 'Local payment stub' }))
    await page.route('**/account/api/**', async route => {
      const action = new URL(route.request().url()).pathname.split('/').at(-1)!
      const body = route.request().postDataJSON()
      if (action === 'cart' || action === 'bind') return route.fulfill({ json: { cart } })
      if (action === 'addresses') return route.fulfill({ json: { addresses: [] } })
      if (action === 'payment-methods') return route.fulfill({ json: {
        methods: [...methods, {id: apple, label: 'Apple Pay', enabled: true},
          {id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Klarna', enabled: true},
          {id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Afterpay', enabled: true}],
        applepay_enabled: true, applepay_hosted: false, ocean_sandbox: true,
      } })
      if (action === 'address') {
        requests.push(body.shipping_only ? 'quote' : 'address')
        if (body.shipping_only) {
          assert.deepEqual(Object.keys(body).sort(), ['shipping_address', 'shipping_only'])
          assert.deepEqual(Object.keys(body.shipping_address).sort(), ['city', 'country_code', 'postal_code', 'province'])
        }
        else {
          assert.equal(body.email, invoice.email)
          assert.equal(body.same_as_shipping, false)
          assert.equal(body.billing_address.postal_code, address.postal_code)
        }
        Object.assign(cart, { shipping_address: body.shipping_address })
        return route.fulfill({ json: { cart, shipping_options: [option] } })
      }
      if (action === 'shipping') {
        requests.push(action)
        assert.equal(body.option_id, option.id)
        await shipping.wait
        Object.assign(cart, { shipping_methods: [{ shipping_option_id: option.id }], cart_revision: 'rev2' })
        return route.fulfill({ json: { cart, shipping_options: [option] } })
      }
      if (action === 'prepare' || action === 'payment') {
        started.push(action)
        assert.deepEqual(body, { provider_id: provider, cart_revision: 'rev2' })
        return route.fulfill({ json: action === 'prepare' ? { prepared: true } : {
          attempt_ref: 'chk_gate', state: 'awaiting_provider', provider_id: provider, cart_id: cart.id, cart_revision: 'rev2',
          action: embedded ? {kind:'ocean_embedded', method:provider === card ? 'Credit Card' : 'ApplePay',
            sandbox:true, fields:{order_number:'test'}} : {kind:provider === paypal ? 'paypal_redirect' : 'ocean_redirect',
            method:label, sandbox:true, approval_url:destination},
        } })
      }
      return route.fulfill({ status: 404, json: {} })
    })
    await page.goto('/checkout')
    const button = page.getByTestId(
      provider === card ? 'checkout-mobile-pay-button' : 'checkout-pay-button'
    )
    const express = page.locator('#express-paypal')
    const method = page.getByTestId('payment-method-' + provider)
    const field = (id: string) => page.locator('#' + id)
    await button.waitFor()
    assert.equal(await page.getByTestId('checkout-pay-button').isVisible(), provider !== card)
    assert.equal(await page.getByTestId('checkout-mobile-pay-button').isVisible(), provider === card)
    async function incomplete(id: string) {
      assert.ok(await button.isEnabled())
      assert.ok(await express.isEnabled())
      assert.equal(await method.getAttribute('aria-checked'), 'true')
      assert.equal(await page.locator('#oceanpayment-element').count(), provider === card ? 1 : 0)
      await button.click()
      await page.waitForFunction(targetId => document.activeElement?.id === targetId, id)
      assert.equal(await field(id).getAttribute('aria-invalid'), 'true')
      assert.ok(await page.locator('#' + id + '-error').isVisible())
      assert.equal(await page.evaluate('window.submissionCount'), undefined)
      assert.deepEqual(started, [])
      assert.deepEqual(providerCalls, [])
    }
    await method.click()
    if (provider === card) await secure.waitFor()
    assert.match(await page.title(), /Secure Checkout/)
    assert.equal(new URL(page.url()).pathname, '/checkout')
    assert.equal(await page.locator('nextjs-portal').count(), 0)
    assert.ok(await page.getByText('Order summary', { exact: true }).isVisible())
    await incomplete('checkout-email')
    await field('checkout-email').fill('buyer@invalid')
    await incomplete('checkout-email')
    await field('checkout-email').fill(invoice.email)
    async function fillUS(kind: string) {
      await incomplete(kind + '-first-name')
      for (const [key, value] of Object.entries(address)) {
        if (['country_code', 'postal_code', 'province', 'address_2'].includes(key)) continue
        const input = field(kind + '-' + key.replaceAll('_', '-'))
        assert.match(await input.locator('..').innerText(), /\*/)
        await input.fill(value)
      }
      await incomplete(kind + '-province')
      await field(kind + '-province').selectOption('MA')
      await incomplete(kind + '-postal-code')
    }
    await fillUS('shipping')
    // Keep US billing for the US-only installment methods while testing Canadian delivery.
    await page.getByRole('checkbox', { name: /Use same address/ }).uncheck()
    await field('shipping-country').selectOption('CA')
    await incomplete('shipping-province')
    await field('shipping-province').selectOption('ON')
    await incomplete('shipping-postal-code')
    const selecting = page.waitForRequest('**/account/api/checkout/shipping')
    await field('shipping-postal-code').fill('M5V 1A1')
    await selecting
    await fillUS('billing')
    await field('billing-postal-code').fill(address.postal_code)
    await incomplete('checkout-delivery')
    assert.deepEqual(requests, ['quote', 'shipping'])
    shipping.release()
    await page.locator('#checkout-delivery-error').waitFor({ state: 'detached' })
    assert.ok(await button.isEnabled())
    assert.ok(await express.isEnabled())
    if (provider === card) {
      await secure.waitFor()
      await field('billing-phone').fill('   ')
      assert.equal(await page.locator('#oceanpayment-element').count(), 1)
      await button.click()
      await page.waitForFunction(() => document.activeElement?.id === 'billing-phone')
      assert.deepEqual(started, [])
      await field('billing-phone').fill(address.phone)
      await page.locator('#billing-phone-error').waitFor({ state: 'detached' })
      await secure.waitFor()
    }
    assert.deepEqual(started, [])
    await (label === 'Express PayPal' ? express : button).click()
    if (embedded) {
      if (provider === apple) {
        await page.waitForFunction('typeof window.opApplepay === "function"')
        const appleOption = page.getByTestId('payment-option-' + apple)
        const applePanel = appleOption.getByTestId('ocean-embedded-panel')
        assert.equal(await applePanel.count(), 1)
        assert.ok(await applePanel.isVisible())
        const panelBox = await applePanel.boundingBox()
        const noteBox = await page.getByText('Add a note to your order').boundingBox()
        const termsBox = await page.getByText(/By proceeding with your purchase/).boundingBox()
        assert.ok(panelBox && noteBox && termsBox)
        assert.ok(panelBox.y + panelBox.height < noteBox.y)
        assert.ok(panelBox.y + panelBox.height < termsBox.y)
        await page.evaluate('window.oceanpaymentApplePayCallBack({code:2})')
      }
      await waitForSubmission()
    } else await page.waitForURL(destination)
    assert.deepEqual(requests, ['quote', 'shipping', 'address'])
    assert.deepEqual(started, ['prepare', 'payment'])
  })

  it('keeps saved addresses, coupons and the summary usable while Canadian billing gates checkout', async () => {
    const saved = { ...address, id: 'home', address_name: 'Home' }
    const cart = {
      id:'cart_saved', cart_revision:'rev1', currency_code:'usd', email:invoice.email,
      shipping_address:{...address, phone:' '}, billing_address:null, item_count:1, promotions:[],
      items:[{id:'line', product_title:'Test ring', quantity:1, line_total:'59.97', unit_price:'59.97'}],
      shipping_methods:[{shipping_option_id:'standard'}], item_subtotal:'59.97', total:'59.97',
      shipping_total:'0.00', discount_total:'0.00', tax_total:'0.00',
    }
    const writes: string[] = []
    await page.route('**/account/api/**', route => {
      const action = new URL(route.request().url()).pathname.split('/').at(-1)!
      if (action === 'cart' || action === 'bind') return route.fulfill({json:{cart}})
      if (action === 'addresses') return route.fulfill({json:{addresses:[saved]}})
      if (action === 'payment-methods') return route.fulfill({json:{methods, ocean_sandbox:true}})
      if (route.request().method() === 'POST') writes.push(action)
      if (action === 'promotions') return route.fulfill({json:{cart:{
        ...cart, promotions:[{code:'SAVE'}], discount_total:'5.00', total:'54.97',
      }}})
      return route.fulfill({status:404, json:{}})
    })
    await page.goto('/checkout')
    const button = page.getByTestId('checkout-pay-button')
    // The button is visible while the initial bound-attempt check still blocks Pay.
    await page.locator('[data-testid="checkout-pay-button"]:enabled').waitFor()
    assert.ok(await button.isEnabled())
    await button.click()
    await page.waitForFunction(() => document.activeElement?.id === 'shipping-phone')
    assert.equal(await page.locator('#shipping-phone').getAttribute('aria-invalid'), 'true')
    await page.getByRole('button', {name:/Home · Boston/}).click()
    assert.ok(await button.isEnabled())
    await page.getByRole('checkbox', {name:/Use same address/}).uncheck()
    await page.getByTestId('payment-method-' + card).click()
    await secure.waitFor()
    await page.selectOption('#billing-country', 'CA')
    for (const key of ['first_name', 'last_name', 'address_1', 'city', 'phone'] as const)
      await page.fill('#billing-' + key.replaceAll('_','-'), address[key])
    for (const [key, value] of [['province', 'ON'], ['postal-code', 'M5V 1A1']]) {
      assert.ok(await button.isEnabled())
      assert.equal(await page.locator('#oceanpayment-element').count(), 1)
      await button.click()
      await page.waitForFunction(k => document.activeElement?.id === 'billing-' + k, key)
      if (key === 'postal-code') {
        await page.getByText('Add coupons').click()
        await page.getByLabel('Promo code', {exact:true}).fill('SAVE')
        await page.getByRole('button', {name:'Apply', exact:true}).click()
        await page.getByText('Promo code SAVE applied.').waitFor()
        assert.match(await page.getByTestId('checkout-total').innerText(), /54\.97/)
        await button.click()
        await page.waitForFunction(() => document.activeElement?.id === 'billing-postal-code')
      }
      if (key === 'province') await page.selectOption('#billing-' + key, value)
      else await page.fill('#billing-' + key, value)
    }
    await secure.waitFor()
    await page.locator('[data-testid="checkout-pay-button"]:enabled').waitFor()
    assert.deepEqual(writes, ['promotions'])
  })

  it('keeps standard checkout card submission and the original return reference', async () => {
    const reference = 'chk_browser_test'
    const standardCalls: string[] = []
    const cart = {
      id: 'cart_test', cart_revision: 'rev1', currency_code: 'usd', email: invoice.email,
      shipping_address: address, billing_address: address, item_count: 1, promotions: [],
      items: [{ id: 'line', product_title: 'Test ring', quantity: 1, line_total: '59.97' }],
      shipping_methods: [{ shipping_option_id: 'standard' }],
      item_subtotal: '59.97', total: '59.97', shipping_total: '0.00', discount_total: '0.00', tax_total: '0.00',
    }
    await page.route('**/account/api/**', route => {
      const path = new URL(route.request().url()).pathname
      if (path === '/account/api/cart') return route.fulfill({ json: { cart } })
      if (path === '/account/api/addresses') return route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } })
      const action = path.split('/').at(-1)!
      if (action === 'payment-methods') {
        return route.fulfill({ json: { methods: [methods[0]], ocean_sandbox: true, ocean: { enabled: true, threshold: 1000 } } })
      }
      if (action === 'address') {
        standardCalls.push(action)
        return route.fulfill({ json: {
          cart,
          shipping_options: [{ id: 'standard', name: 'Free shipping', amount: '0.00', currency_code: 'usd', is_free: true }],
        } })
      }
      if (action === 'prepare' || action === 'payment') {
        standardCalls.push(action)
        return route.fulfill({ json: action === 'prepare' ? { prepared: true } : {
          attempt_ref: reference, state: 'awaiting_provider', provider_id: card,
          cart_id: cart.id, cart_revision: cart.cart_revision,
          action: { kind: 'ocean_embedded', method: 'Credit Card', sandbox: true, fields: { order_number: 'test' } },
        } })
      }
      return route.fulfill({ status: 404, json: {} })
    })
    await page.goto('/checkout')
    await page.getByTestId('checkout-pay-button').click()
    const processing = page.getByRole('button', { name: 'Processing Secure Payment…' })
    await processing.waitFor()
    assert.ok(await processing.isDisabled())
    assert.ok(await page.evaluate('window.submitted'))
    await page.evaluate('window.oceanpaymentCallBack({})')
    await page.waitForURL(origin + '/checkout/return?ref=' + reference)
    assert.deepEqual(standardCalls, ['address', 'prepare', 'payment'])
    assert.deepEqual(apiPaths(), [])
  })

  for (const [device, viewport] of [
    ['desktop', { width: 1440, height: 900 }],
    ['mobile', { width: 390, height: 844 }],
  ] as const) {
    it(`places /checkout card iframe inside the selected card drawer above order note and hides duplicate card logos on ${device} (Item 391)`, async () => {
      const cart = {
        id: 'cart_item391', cart_revision: 'rev1', currency_code: 'usd', email: invoice.email,
        shipping_address: address, billing_address: address, item_count: 1, promotions: [],
        items: [{ id: 'line', product_title: 'Test ring', quantity: 1, line_total: '59.97', unit_price: '59.97' }],
        shipping_methods: [{ shipping_option_id: 'standard' }],
        item_subtotal: '59.97', total: '59.97', shipping_total: '0.00', discount_total: '0.00', tax_total: '0.00',
      }
      await page.setViewportSize(viewport)
      await page.route('**/account/api/**', route => {
        const path = new URL(route.request().url()).pathname
        if (path === '/account/api/cart') return route.fulfill({ json: { cart } })
        if (path === '/account/api/addresses') return route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } })
        if (path === '/account/api/checkout/payment-methods') {
          return route.fulfill({
            json: {
              methods: [
                { id: paypal, label: 'PayPal', enabled: true },
                { id: card, label: 'Debit or Credit Card Payment', enabled: true },
                { id: apple, label: 'Apple Pay', enabled: true },
                { id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Klarna', enabled: true },
                { id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Afterpay', enabled: true },
              ],
              applepay_enabled: true,
              applepay_hosted: true,
              ocean_sandbox: true,
              ocean: { enabled: true, threshold: 1000 },
            },
          })
        }
        return route.fulfill({ status: 404, json: {} })
      })

      await page.goto('/checkout')
      const cardHeader = page.getByTestId('payment-method-' + card)
      const cardOption = page.getByTestId('payment-option-' + card)
      const paypalHeader = page.getByTestId('payment-method-' + paypal)
      const payButton = page.getByTestId(
        device === 'mobile' ? 'checkout-mobile-pay-button' : 'checkout-pay-button'
      )

      await paypalHeader.waitFor()
      assert.equal(await page.getByTestId('checkout-pay-button').isVisible(), device === 'desktop')
      assert.equal(await page.getByTestId('checkout-mobile-pay-button').isVisible(), device === 'mobile')
      assert.equal(await paypalHeader.getAttribute('aria-checked'), 'true')
      assert.equal(await cardHeader.locator('img').count(), 3)
      assert.equal(await page.getByTestId('ocean-embedded-panel').count(), 0)

      await cardHeader.click()
      const panelInCardOption = cardOption.getByTestId('ocean-embedded-panel')
      await cardOption.locator('#oceanpayment-iframe-card').waitFor()
      assert.equal(await cardOption.getAttribute('data-selected'), 'true')
      assert.equal(await panelInCardOption.count(), 1)
      assert.equal(await page.getByTestId('ocean-embedded-panel').count(), 1)
      assert.equal(await page.getByText('Enter your card details below to pay securely.').count(), 0)

      // Hide right-side 3 compact logos while Card is selected; show only the 9-brand strip inside drawer.
      assert.equal(await cardHeader.locator('img').count(), 0)
      assert.equal(await cardOption.locator('img').count(), 9)

      const optionBox = await cardOption.boundingBox()
      const panelBox = await panelInCardOption.boundingBox()
      const noteBox = await page.getByText('Add a note to your order').boundingBox()
      const termsBox = await page.getByText(/By proceeding with your purchase/).boundingBox()
      assert.ok(optionBox && panelBox && noteBox && termsBox)
      assert.ok(panelBox.y + panelBox.height < noteBox.y, 'Card panel must sit strictly above Add a note')
      assert.ok(panelBox.y + panelBox.height < termsBox.y, 'Card panel must sit strictly above Terms')
      assert.ok(panelBox.x >= optionBox.x - 1, 'Card panel left edge must fit inside Card option')
      assert.ok(panelBox.x + panelBox.width <= optionBox.x + optionBox.width + 1, 'Card panel right edge must fit inside Card option')
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'No horizontal overflow')

      // Switching back to PayPal restores the compact 3-logo badge on the Card row and unmounts the card panel.
      await paypalHeader.click()
      assert.equal(await cardOption.getAttribute('data-selected'), 'false')
      assert.equal(await page.getByTestId('ocean-embedded-panel').count(), 0)
      assert.equal(await cardHeader.locator('img').count(), 3)

      // Item 430: incomplete form keeps #oceanpayment-element pre-mounted and Pay clickable to surface validation.
      await cardHeader.click()
      await cardOption.locator('#oceanpayment-iframe-card').waitFor()
      await page.locator('#checkout-email').fill('')
      assert.equal(await page.locator('#oceanpayment-element').count(), 1)
      assert.equal(await page.getByTestId('ocean-embedded-panel').count(), 1)
      assert.ok(await payButton.isEnabled())
      await payButton.click()
      await page.waitForFunction(() => document.activeElement?.id === 'checkout-email')
      assert.equal(await page.locator('#checkout-email').getAttribute('aria-invalid'), 'true')
      assert.equal(await page.locator('#checkout-email-error').isVisible(), true)
      assert.equal(await cardHeader.locator('img').count(), 0)
      assert.equal(await cardOption.locator('img').count(), 9)
    })
  }
})

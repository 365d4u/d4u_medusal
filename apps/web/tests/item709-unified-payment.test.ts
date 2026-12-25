import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { unifiedInvoiceEnabled, unifiedCardEnabled, proxyUnifiedPayment } from '../src/lib/unified-payment-bff.ts'
import { unifiedReturnLocation } from '../src/lib/unified-payment-return.ts'
import { approved, dispatchPayment, paymentReturnParams, type PaymentView } from '../src/lib/unified-payment.ts'
import { resolveLegacyInvoicePath } from '../src/lib/invoice-bff.ts'

const env = { NODE_ENV: 'production', MEDUSA_BACKEND_URL: 'https://api.test',
  APP_ORIGIN: 'https://shop.test', MEDUSA_PUBLISHABLE_KEY: 'pk_fixture' }
const token = 'inv_4abp.dlltXvAz9fcGwy6rU7fxZTE-'
const target = { kind: 'invoice', token }
const ref = 'upi_123'
const cap = 'upc_' + 'a'.repeat(43)
const rt = 'urt_' + 'b'.repeat(43)
const view: PaymentView = {
  version: 1, ref, platform: 'web', target_type: 'invoice', status: 'awaiting_customer', channel: 'paypal',
  amount_cents: 15000, currency_code: 'usd', clearing_kind: null, safe_to_retry: true, error: null,
  next_action: { type: 'none' }, receipt: null, expires_at: new Date().toISOString(),
}
const request = (body?: unknown, cookie = '', origin = env.APP_ORIGIN) =>
  new Request(env.APP_ORIGIN + '/pay/api/unified', {
    method: body ? 'POST' : 'GET', headers: { origin, cookie, 'content-type': 'application/json',
      'user-agent': 'Fixture', 'x-forwarded-for': '8.8.8.8, 1.1.1.1', 'x-unified-payment-capability': 'injected',
      'idempotency-key': '0123456789abcdef', authorization: 'Bearer secret' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

test('backend flag is authoritative, a web veto or old backend always uses legacy', async () => {
  for (const invoice of [false, true]) for (const web of [undefined, 'false', 'true']) {
    let calls = 0
    const on = await unifiedInvoiceEnabled({ env: { ...env, UNIFIED_PAYMENT_INVOICE_ENABLED: web },
      fetchImpl: async (url, init) => {
        calls++
        assert.equal(String(url), env.MEDUSA_BACKEND_URL + '/store/payments/capabilities')
        assert.equal(init?.cache, 'no-store')
        return Response.json({ version: 1, invoice })
      } })
    assert.equal(on, invoice && web !== 'false')
    assert.equal(calls, web === 'false' ? 0 : 1)
  }
  assert.equal(await unifiedInvoiceEnabled({ env, fetchImpl: async () => Response.json({}, { status: 404 }) }), false)
  const disabled = await proxyUnifiedPayment(request({ version: 1, target }), ['resolve'],
    { env, fetchImpl: async () => Response.json({ version: 1, invoice: false }) })
  assert.equal(disabled.status, 409)
})

test('anonymous BFF binds HttpOnly access to the exact reference, validates origin and supports rollback', async () => {
  const seen: string[] = []
  const fetchImpl: typeof fetch = async (url, init) => {
    const headers = new Headers(init?.headers)
    const path = new URL(String(url)).pathname
    seen.push(path)
    assert.equal(headers.get('authorization'), null)
    assert.equal(headers.get('cookie'), null)
    assert.equal(headers.get('x-publishable-api-key'), 'pk_fixture')
    if (path.endsWith('/capabilities')) return Response.json({ version: 1, invoice: true })
    assert.equal(headers.get('user-agent'), 'Fixture')
    assert.equal(headers.get('x-real-ip'), '1.1.1.1')
    if (path.endsWith('/intents')) {
      assert.equal(headers.get('x-unified-payment-capability'), null)
      assert.equal(headers.get('idempotency-key'), '0123456789abcdef')
      return Response.json({ ...view, capability_token: cap, return_token: rt })
    }
    if (path.endsWith('/confirm')) {
      assert.equal(JSON.parse(String(init?.body)).return_token, rt)
      return Response.json({ ...view, status: 'cancelled' })
    }
    assert.equal(headers.get('x-unified-payment-capability'), cap)
    return Response.json(view)
  }
  const create = { version: 1, channel: 'paypal', amount_cents: 15000, currency_code: 'usd', target,
    target_revision: 'a'.repeat(64) }
  const options = { env, fetchImpl }
  const created = await proxyUnifiedPayment(request(create), ['intents'], options)
  assert.equal(created.status, 200)
  assert.doesNotMatch(await created.text(), /upc_|urt_|capability_token/)
  const cookie = created.headers.get('set-cookie')!
  assert.match(cookie, /HttpOnly; SameSite=Lax; Secure/)
  const rolledBack = { ...options, env: { ...env, UNIFIED_PAYMENT_INVOICE_ENABLED: 'false' } }
  assert.equal((await proxyUnifiedPayment(request(undefined, cookie), ['intents', ref], rolledBack)).status, 200)
  assert.equal((await proxyUnifiedPayment(request(undefined, cookie), ['intents', 'upi_other'], rolledBack)).status, 404)
  for (const op of ['verify', 'cancel']) {
    assert.equal((await proxyUnifiedPayment(request({}, cookie), ['intents', ref, op], rolledBack)).status, 200)
  }
  const result = await proxyUnifiedPayment(request({ version: 1, intent_id: ref }, cookie), ['returns', 'confirm'], rolledBack)
  assert.equal((await result.json()).resume_path, '/pay/' + token)
  assert.equal(seen.filter(p => p.endsWith('/capabilities')).length, 1)
  assert.equal((await proxyUnifiedPayment(request(create, '', 'https://bad.test'), ['intents'], options)).status, 403)
  assert.equal((await proxyUnifiedPayment(request({}), ['../admin'], options)).status, 404)
})

test('payit verifies both parts, and callback ignores browser approval and redirect hints', async () => {
  const params = { number: '200005', key: 'wc_order_1234567890123' }
  const resolved = await resolveLegacyInvoicePath(params, { env, unified: true, fetchImpl: async (url, init) => {
    assert.equal(String(url), env.MEDUSA_BACKEND_URL + '/store/payments/resolve')
    assert.deepEqual(JSON.parse(String(init?.body)).target, { kind: 'legacy_invoice', ...params })
    return Response.json({ invoice: { payment_path: '/pay/' + token } })
  } })
  assert.equal(resolved, '/pay/' + token)
  const location = unifiedReturnLocation(new URLSearchParams({ rt, ref, token: 'PAYPAL', status: 'paid',
    redirect: '//evil.example', payment_details: '80000' }))!
  assert.doesNotMatch(location, /evil|paid|80000/)
  assert.deepEqual(paymentReturnParams(new URL(location, env.APP_ORIGIN).searchParams),
    { version: 1, intent_id: ref, return_token: rt, provider_order_id: 'PAYPAL', cancelled: false })
  assert.equal(unifiedReturnLocation(new URLSearchParams('target=card&ref=ref_legacy')), null)
  assert.equal(approved(view), false)
  assert.equal(approved({ ...view, status: 'awaiting_clearing', clearing_kind: null }), false)
  for (const clearing_kind of ['ocean_80000','paypal_pending'] as const)
    assert.equal(approved({ ...view, status: 'awaiting_clearing', clearing_kind }), true)
  assert.throws(() => dispatchPayment({ ...view, next_action: { type: 'redirect_url',
    url: 'https://evil.test/', provider_order_id: 'unknown' } }))
})

test('invoice uses the common checkout, preserves Item 686 and keeps errors across payment changes', () => {
  const ui = readFileSync(new URL('../src/components/checkout/InvoiceCheckoutClient.tsx', import.meta.url), 'utf8')
  const hook = readFileSync(new URL('../src/components/checkout/unified/useUnifiedPaymentFlow.ts', import.meta.url), 'utf8')
  for (const text of ['useUnifiedPaymentFlow', 'UnifiedPaymentMethodSection', 'variant="button-radio"',
    'Proceed to PayPal', 'Pay Securely', 'Continue with Apple Pay', 'Continue to Klarna', 'Continue to Afterpay'])
    assert.ok(ui.includes(text), text)
  assert.doesNotMatch(ui + hook, /backdrop-blur|fixed bottom-0|pay in 4|setError\((?:null|'')\)/i)
})

test('the live hook ignores stale polls, prevents double submission and gates switching on server results', async () => {
  const { default: ts } = await import('typescript')
  const transport = await import('../src/lib/unified-payment.ts')
  // Exercise the real hook callbacks. Drive effects explicitly so delayed network
  // results can be delivered in a deterministic order without timers.
  const source = readFileSync(new URL('../src/components/checkout/unified/useUnifiedPaymentFlow.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  let index = 0
  const slots: { value: unknown }[] = []
  const react = {
    useState(value: unknown) {
      const slot = slots[index++] ??= { value }
      return [slot.value, (next: unknown) => { slot.value = typeof next === 'function' ? next(slot.value) : next }]
    },
    useRef(current: unknown) {
      return (slots[index++] ??= { value: { current } }).value
    },
    useCallback: (fn: unknown) => fn,
    useEffect: () => {},
  }
  const actions: string[] = []
  const dispatched: string[] = []
  let resolveQuote = async () => ({ channels: ['paypal', 'klarna'], current: null })
  let release!: () => void
  const wait = new Promise<void>(done => { release = done })
  let state: PaymentView = view
  const api = {
    ...transport,
    paymentRequest: async (path: string) => {
      actions.push(path)
      if (path === 'resolve') return resolveQuote()
      if (path === 'intents') await wait
      if (path.endsWith('/cancel')) return { ...view, status: 'cancelled' }
      return state
    },
    dispatchPayment: (response: PaymentView) => dispatched.push(response.ref),
  }
  const mod = {} as typeof import('../src/components/checkout/unified/useUnifiedPaymentFlow.ts')
  new Function('require', 'exports', outputText)((name: string) => name === 'react' ? react : api, mod)
  const run = () => {
    index = 0
    return mod.useUnifiedPaymentFlow({ version: 1, target: { kind: 'invoice', token } })
  }
  await run().refresh()
  run().setError('Keep this message')
  const original = resolveQuote
  resolveQuote = async () => { await wait; return original() }
  const poll = run().refresh()
  const first = run().submit({ channel: 'paypal' })
  const duplicate = run().submit({ channel: 'paypal' })
  await Promise.resolve()
  release()
  await Promise.all([poll, first, duplicate])
  assert.deepEqual(dispatched, [ref])
  assert.equal(actions.filter(path => path === 'intents').length, 1)
  run().switchMethod()
  state = { ...view, channel: 'klarna', status: 'awaiting_clearing', safe_to_retry: false, clearing_kind: 'ocean_80000' }
  await run().submit({ channel: 'klarna' })
  assert.deepEqual(actions.slice(-2), ['intents/' + ref + '/cancel', 'intents'])
  assert.equal(approved(run().current), true)
  assert.equal(run().error, 'Keep this message')
  const count = actions.length
  await run().submit({ channel: 'paypal' })
  assert.equal(actions.length, count)
  await run().refresh()
  const rotated = run().submit({ channel: 'paypal' }, async () => run().invalidate())
  await rotated
  assert.deepEqual(dispatched, [ref])
})

test('card authority, cart isolation and account-only direct tranches', async () => {
  for (const card of [false, true, undefined]) for (const web of ['true', 'false', undefined]) {
    const on = await unifiedCardEnabled({ env: { ...env, UNIFIED_PAYMENT_CARD_ENABLED: web },
      fetchImpl: async () => Response.json({ version: 1, invoice: true, card }) })
    assert.equal(on, card === true && web !== 'false')
  }
  assert.equal(await unifiedCardEnabled({ env, fetchImpl: async () => { throw Error('offline') } }), false)
  const options = { env, fetchImpl: async () => { throw Error('no upstream expected') } }
  for (const account of [true, false]) {
    const call = (target: unknown) => proxyUnifiedPayment(request({ version: 1, target }), ['resolve'], options, account)
    assert.equal((await call({ kind: 'cart', cart_id: 'cart_709' })).status, 404)
    assert.equal((await call({ kind: 'custom_order', custom_order_id: 'co_1' })).status, account ? 401 : 404)
  }
  const response = await proxyUnifiedPayment(request({ version: 1, target: { kind: 'custom_order', custom_order_id: 'co_1' } },
    'd4u_cust_at=fixture'), ['resolve'], {env, fetchImpl: async (url, init) => {
    if (String(url).endsWith('/capabilities')) return Response.json({version: 1, card: true})
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture')
    return Response.json({code: 'PAYMENT_NOT_FOUND'}, {status: 404})
  }}, true)
  assert.equal(response.status, 404)
})

test('card and deposit issue scoped credentials and only resume the bound card on return', async () => {
  const token = 'a'.repeat(43)
  for (const target of [{ kind: 'payment_card', token },
    { kind: 'self_serve_deposit', handle: 'ring', deposit_ref: 'b'.repeat(36) }]) {
    const create = { version: 1, channel: 'paypal', amount_cents: 15000, currency_code: 'usd', target,
      target_revision: 'a'.repeat(64) }
    const options = { env, fetchImpl: async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith('/capabilities')) return Response.json({version: 1, card: true})
      assert.equal(new Headers(init?.headers).get('authorization'), null)
      assert.equal(new Headers(init?.headers).get('cookie'), null)
      return Response.json({ ...view, target_type: 'payment_card', capability_token: cap, return_token: rt,
        ...(target.kind === 'self_serve_deposit' && { deposit_card_token: token }) })
    }}
    const created = await proxyUnifiedPayment(request(create), ['intents'], options, target.kind === 'self_serve_deposit')
    assert.equal(created.status, 200)
    assert.doesNotMatch(await created.text(), /upc_|urt_|deposit_card_token|a{43}/)
    const cookie = created.headers.get('set-cookie')!
    assert.match(cookie, /Path=\/pay\/api\/unified; Max-Age=7200; HttpOnly; SameSite=Lax; Secure/)
    const rollback = { ...options, env: { ...env, UNIFIED_PAYMENT_CARD_ENABLED: 'false' } }
    const result = await proxyUnifiedPayment(request({version: 1, intent_id: ref}, cookie), ['returns', 'confirm'], rollback)
    assert.equal((await result.json()).resume_path, '/pay/' + token)
    const noCookie = await proxyUnifiedPayment(request({version: 1, return_token: rt}), ['returns', 'confirm'], rollback)
    assert.equal((await noCookie.json()).resume_path, undefined)
    assert.equal((await proxyUnifiedPayment(request(undefined, cookie), ['intents', 'upi_other'], rollback)).status, 404)
    assert.equal((await proxyUnifiedPayment(request(create, '', 'https://other.test'), ['intents'], options)).status, 403)
  }
})

test('cart issuance, member/guest isolation, rollback guards and cookie-free sealed receipt', async () => {
  const { checkoutStatus, unifiedCartEnabled } = await import('../src/lib/unified-payment-bff.ts')
  const { CART_COOKIE_NAME, signStorefrontCookieValue, buildCookieTimestamps, RECEIPT_COOKIE_NAME } =
    await import('../src/lib/cart-checkout-bff.ts')
  const { sha256Hex } = await import('../src/lib/bff-auth.ts')
  const secret = 'fixture-cart-only-01234567890123456789'
  const cartEnv = { ...env, STOREFRONT_COOKIE_SECRET: secret }
  for (const cart of [false, true]) for (const web of [undefined, 'true', 'false']) {
    assert.equal(await unifiedCartEnabled({ env: { ...cartEnv, UNIFIED_PAYMENT_CART_ENABLED: web },
      fetchImpl: async () => Response.json({ version: 1, cart }) }), cart && web !== 'false')
  }
  const bag = (cart_id: string) => CART_COOKIE_NAME + '=' + signStorefrontCookieValue(CART_COOKIE_NAME,
    { cart_id, sales_channel_id: 'sc_1', updated_at: new Date().toISOString(), ...buildCookieTimestamps(3600) }, secret)
  const cart_id = 'cart_709'
  const target = { kind:'cart', cart_id }
  const input = { version: 1, target, channel:'paypal', platform:'web', amount_cents:15000,
    currency_code:'usd', cancel_path:'/checkout', target_revision:'b'.repeat(64) }
  const base = { ...view, target_type:'cart' }
  let status = 'awaiting_clearing'
  let enabled = true
  const seen: string[] = []
  const fetchImpl: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname
    seen.push(path)
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('authorization'), null)
    if (path.endsWith('/capabilities')) return Response.json({ version:1, cart:enabled })
    if (path.endsWith('/confirm')) {
      assert.equal(JSON.parse(String(init!.body)).return_token, rt)
      return Response.json({ ...base, status:'settled', safe_to_retry:false,
        receipt:{ paid_at:new Date().toISOString(), order_id:'order_paid', display_ref:'709', cart_hash:sha256Hex(cart_id) } })
    }
    assert.equal(headers.get('x-unified-cart-id'), cart_id)
    assert.equal(headers.get('x-unified-sales-channel'), 'sc_1')
    if (path.endsWith('/intents')) return Response.json({ ...base, capability_token:cap, return_token:rt })
    if (path.endsWith('/status')) return Response.json({ current:{ ...base, status, safe_to_retry:false,
      clearing_kind:status==='awaiting_clearing'?'ocean_80000':null } })
    assert.equal(headers.get('x-unified-payment-capability'), cap)
    return Response.json(base)
  }
  const opts = { env:cartEnv, fetchImpl }
  for (const wrong of ['', bag('cart_other'), bag(cart_id)+'x']) {
    assert.equal((await proxyUnifiedPayment(request(input, wrong), ['intents'], opts, true)).status, 404)
  }
  assert.equal((await proxyUnifiedPayment(request(input, bag(cart_id)), ['intents'], opts)).status, 404)
  assert.equal(seen.length,0)
  const member = await proxyUnifiedPayment(request(input, bag(cart_id)+'; d4u_cust_at=verified_member'), ['intents'], {
    ...opts, fetchImpl:async (url, init) => {
      if (String(url).endsWith('/capabilities')) return Response.json({version:1,cart:true})
      const headers = new Headers(init?.headers)
      assert.equal(headers.get('authorization'),'Bearer verified_member')
      assert.equal(headers.get('x-unified-cart-id'),cart_id)
      assert.equal(headers.get('x-unified-sales-channel'),'sc_1')
      assert.equal(headers.get('cookie'),null)
      return Response.json({code:'CART_OWNERSHIP_CONFLICT'},{status:403})
    },
  },true)
  assert.equal(member.status,403)
  const result = await proxyUnifiedPayment(request(input, bag(cart_id)), ['intents'], opts, true)
  assert.equal(result.status,200)
  assert.doesNotMatch(await result.text(), /upc_|urt_/)
  const [auth, nonce] = result.headers.getSetCookie()
  assert.match(auth,/Path=\/account\/api\/unified; Max-Age=7200; HttpOnly; SameSite=Lax; Secure/)
  assert.doesNotMatch(nonce,/upc_/)
  const bound = '; '+auth.split(';')[0]
  enabled = false
  assert.equal((await proxyUnifiedPayment(request(undefined, bag('cart_other')+bound), ['intents',ref], opts,true)).status,404)
  for (const op of ['verify','cancel']) {
    assert.equal((await proxyUnifiedPayment(request({}, bag(cart_id)+bound), ['intents',ref,op], opts,true)).status,200)
  }
  for (status of ['capturing','awaiting_clearing','captured_pending_fulfillment','manual_review_required']) {
    const old = await checkoutStatus(request(undefined, bag(cart_id)), opts)
    assert.equal((await old.json()).unified.status,status)
  }
  for (const [cookie, same] of [['',false],[bag('cart_other'),false],[bag(cart_id),true]] as const) {
    const res = await proxyUnifiedPayment(request({version:1,return_token:rt},cookie),['returns','confirm'],opts)
    assert.equal(res.status,200)
    const cookies = res.headers.getSetCookie()
    assert.ok(cookies.some(c => c.startsWith(RECEIPT_COOKIE_NAME+'=')))
    assert.equal(cookies.some(c => c.startsWith(CART_COOKIE_NAME+'=')),same)
  }
})

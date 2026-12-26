import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { unifiedInvoiceEnabled, unifiedCardEnabled, proxyUnifiedPayment } from '../src/lib/unified-payment-bff.ts'
import { unifiedReturnLocation } from '../src/lib/unified-payment-return.ts'
import { approved, dispatchPayment, failedPayment, paymentMessage, paymentReturnParams, PaymentRequestError, unavailable, type PaymentView } from '../src/lib/unified-payment.ts'
import { installmentMarket } from '../src/lib/installments.ts'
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

test('invoice uses the common checkout, preserves Item 686 and avoids forbidden UI tokens', () => {
  const ui = readFileSync(new URL('../src/components/checkout/InvoiceCheckoutClient.tsx', import.meta.url), 'utf8')
  const hook = readFileSync(new URL('../src/components/checkout/unified/useUnifiedPaymentFlow.ts', import.meta.url), 'utf8')
  for (const text of ['useUnifiedPaymentFlow', 'UnifiedPaymentMethodSection', 'variant="button-radio"',
    'Proceed to PayPal', 'Pay Securely', 'Continue with Apple Pay', 'Continue to Klarna', 'Continue to Afterpay'])
    assert.ok(ui.includes(text), text)
  assert.doesNotMatch(ui + hook, /backdrop-blur|fixed bottom-0|pay in 4/i)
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
  let state: PaymentView = { ...view, next_action: { type: 'redirect_url', url: 'https://www.paypal.com/checkoutnow', provider_order_id: 'PP_LIVE' } }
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
  // Background refresh must preserve existing error without clearing it.
  await run().refresh()
  assert.equal(run().error, 'Keep this message')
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
  // OD-11: switching method clears stale error immediately.
  run().setError('Previous method failed')
  run().switchMethod()
  assert.equal(run().error, '')
  state = { ...view, channel: 'klarna', status: 'awaiting_clearing', safe_to_retry: false, clearing_kind: 'ocean_80000' }
  await run().submit({ channel: 'klarna' })
  assert.deepEqual(actions.slice(-2), ['intents/' + ref + '/cancel', 'intents'])
  assert.equal(approved(run().current), true)
  assert.equal(run().error, '')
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


async function createLiveHookHarness(options: {
  paymentRequest: (path: string, body?: unknown, key?: string, cart?: boolean) => Promise<unknown>
  confirmPayment?: (body: unknown) => Promise<PaymentView>
  dispatchPayment?: (view: PaymentView, card?: unknown, sandbox?: boolean) => void
}) {
  const { default: ts } = await import('typescript')
  const transport = await import('../src/lib/unified-payment.ts')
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
  const api = {
    ...transport,
    paymentRequest: options.paymentRequest,
    ...(options.confirmPayment && { confirmPayment: options.confirmPayment }),
    ...(options.dispatchPayment && { dispatchPayment: options.dispatchPayment }),
  }
  const mod = {} as typeof import('../src/components/checkout/unified/useUnifiedPaymentFlow.ts')
  new Function('require', 'exports', outputText)((name: string) => name === 'react' ? react : api, mod)
  return (input: Parameters<typeof mod.useUnifiedPaymentFlow>[0] = { version: 1, target: { kind: 'invoice', token } }) => {
    index = 0
    return mod.useUnifiedPaymentFlow(input)
  }
}

test('OD-06: dispatchPayment allows test-secure.oceanpayment.com only in sandbox and strictly pins secure.oceanpayment.com in production', () => {
  const assigned: string[] = []
  const storage = new Map<string, string>()
  const prevWindow = globalThis.window
  const prevSessionStorage = globalThis.sessionStorage
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { assign: (href: string) => assigned.push(href) } },
  })
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, v) },
      removeItem: (k: string) => { storage.delete(k) },
    },
  })
  try {
    for (const channel of ['klarna', 'afterpay'] as const) {
      const sandboxView: PaymentView = {
        ...view,
        channel,
        next_action: { type: 'redirect_url', url: 'https://test-secure.oceanpayment.com/pay?k=1', provider_order_id: 'ORD1' },
      }
      const prodView: PaymentView = {
        ...view,
        channel,
        next_action: { type: 'redirect_url', url: 'https://secure.oceanpayment.com/pay?k=1', provider_order_id: 'ORD2' },
      }
      // Production (default & explicit false) rejects sandbox host and allows prod host.
      assert.throws(() => dispatchPayment(sandboxView))
      assert.throws(() => dispatchPayment(sandboxView, null, false))
      dispatchPayment(prodView, null, false)
      assert.equal(assigned.at(-1), 'https://secure.oceanpayment.com/pay?k=1')

      // Sandbox allows test-secure host, rejects prod host and arbitrary evil hosts.
      dispatchPayment(sandboxView, null, true)
      assert.equal(assigned.at(-1), 'https://test-secure.oceanpayment.com/pay?k=1')
      assert.throws(() => dispatchPayment(prodView, null, true))
      assert.throws(() => dispatchPayment({
        ...sandboxView,
        next_action: { type: 'redirect_url', url: 'https://test-secure.oceanpayment.com.evil.test/pay', provider_order_id: 'ORD3' },
      }, null, true))
      assert.throws(() => dispatchPayment({
        ...sandboxView,
        next_action: { type: 'redirect_url', url: 'https://user@test-secure.oceanpayment.com/pay', provider_order_id: 'ORD4' },
      }, null, true))
    }
  } finally {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow })
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: prevSessionStorage })
  }
})

test('OD-06 hook: submit forwards real sandbox flag to dispatchPayment and strips it from strict create payload', async () => {
  const dispatched: Array<{ ref: string; sandbox?: boolean }> = []
  let createBody: Record<string, unknown> | undefined
  const run = await createLiveHookHarness({
    paymentRequest: async (path, body) => {
      if (path === 'resolve') {
        return {
          channels: ['klarna'],
          target_revision: 'a'.repeat(64),
          currency_code: 'usd',
          amount_cents: 15000,
          current: null,
          invoice: { ocean_sandbox: true },
        }
      }
      if (path === 'intents') {
        createBody = body as Record<string, unknown>
        return {
          ...view,
          channel: 'klarna',
          next_action: { type: 'redirect_url', url: 'https://test-secure.oceanpayment.com/pay', provider_order_id: 'K1' },
        }
      }
      return view
    },
    dispatchPayment: (response, _card, sandbox) => dispatched.push({ ref: response.ref, sandbox }),
  })
  await run().refresh()
  await run().submit({ channel: 'klarna', sandbox: true })
  assert.deepEqual(dispatched, [{ ref, sandbox: true }])
  assert.equal('sandbox' in (createBody ?? {}), false, 'sandbox flag must not leak into strict UnifiedCreate payload')
})

test('OD-07: paymentMessage returns calm, non-scary copy for local/rejected/unavailable/rate-limited errors', () => {
  for (const code of ['SESSION_LOCAL_FAILED', 'PAYMENT_START_REJECTED', 'CHANNEL_UNAVAILABLE', 'RATE_LIMITED']) {
    const text = paymentMessage(code)
    assert.notEqual(text, unavailable, `${code} must not fall back to ambiguous unavailable copy`)
    assert.ok(text.length >= 20, `${code} must return helpful guidance`)
    assert.doesNotMatch(text, /\b(?:session|gateway|api|429|rate[_ -]?limit|provider)\b/i, `${code} must avoid technical jargon`)
  }
})

test('OD-09: decline(msg) sanitizes Ocean card validation errors without scaring customer with failedPayment', async () => {
  let confirmCalls = 0
  const run = await createLiveHookHarness({
    paymentRequest: async (path) => {
      if (path === 'resolve') return { channels: ['ocean_card'], target_revision: 'a'.repeat(64), currency_code: 'usd', amount_cents: 15000, current: null }
      if (path === 'intents') return { ...view, channel: 'ocean_card' }
      return view
    },
    confirmPayment: async () => {
      confirmCalls++
      return { ...view, channel: 'ocean_card', status: 'cancelled', error: null }
    },
    dispatchPayment: () => {},
  })
  await run().refresh()
  await run().submit({ channel: 'ocean_card' })
  run().decline('Please enter CVV security code')
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(confirmCalls, 1)
  assert.equal(run().error, 'Please complete your card number, expiry date, and security code.')
  assert.notEqual(run().error, failedPayment)

  run().decline('80102: Do not honor')
  await Promise.resolve()
  assert.equal(run().error, 'Your card could not be authorized. Check your card details or try another payment method.')
  assert.doesNotMatch(run().error, /80102/)

  run().decline()
  await Promise.resolve()
  assert.equal(run().error, failedPayment)
})

test('OD-04 & OD-11 & OD-12: billing-US-only installments, empty country skips market, non-disabled CTA, error clearing and auto-refresh on 409 TARGET_AMOUNT_CHANGED', async () => {
  // OD-04: CheckoutPageClient only gates Klarna/Afterpay on billingCountry + USD (never shipping_country === US).
  const checkoutSrc = readFileSync(new URL('../src/components/checkout/CheckoutPageClient.tsx', import.meta.url), 'utf8')
  assert.match(checkoutSrc, /if\s*\(installmentMethod\(method\.id\)\)\s*\{\s*return installmentMarket\(billingCountry,\s*cart\?\.currency_code\)\s*\}/)
  assert.doesNotMatch(checkoutSrc, /installmentMarket\(shipping\.country_code/)
  assert.equal(installmentMarket('US', 'usd'), true)
  assert.equal(installmentMarket('CA', 'usd'), false)
  assert.equal(installmentMarket('US', 'cad'), false)

  // OD-11: CheckoutPageClient always clears paymentError on method switch (even in unified mode).
  assert.doesNotMatch(checkoutSrc, /if\s*\(!unified\)\s*setPaymentError\(null\)/)

  // OD-12: /checkout primary button is never disabled by !inlineCard; clicking focuses and triggers reload.
  const payDisabledBlock = checkoutSrc.match(/const payButtonDisabled\s*=[\s\S]*?const showInlinePayButton/)?.[0] ?? ''
  assert.ok(payDisabledBlock.length > 0)
  assert.doesNotMatch(payDisabledBlock, /!inlineCard/)
  assert.match(checkoutSrc, /data-ocean-reload="true"/)
  const panelSrc = readFileSync(new URL('../src/components/checkout/OceanEmbeddedPanel.tsx', import.meta.url), 'utf8')
  assert.match(panelSrc, /data-ocean-reload="true"/)
  assert.match(panelSrc, /onSdkErrorChange/)

  // OD-11: buildUnifiedResolveMarket omits market when country is cleared/invalid so /resolve never gets "" (422).
  const invoiceSrc = readFileSync(new URL('../src/components/checkout/InvoiceCheckoutClient.tsx', import.meta.url), 'utf8')
  const { default: ts } = await import('typescript')
  const marketFnMatch = invoiceSrc.match(/const COUNTRY_CODE_RE[\s\S]*?export function buildUnifiedResolveMarket[\s\S]*?\n\}/)
  assert.ok(marketFnMatch, 'buildUnifiedResolveMarket helper must exist')
  const marketMod = {} as { buildUnifiedResolveMarket: (h: boolean, s: string, b: string, same: boolean) => unknown }
  new Function('exports', ts.transpileModule(marketFnMatch[0], { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(marketMod)
  assert.equal(marketMod.buildUnifiedResolveMarket(false, 'US', 'US', true), undefined)
  assert.equal(marketMod.buildUnifiedResolveMarket(true, '', '', true), undefined)
  assert.equal(marketMod.buildUnifiedResolveMarket(true, 'U', 'US', false), undefined)
  assert.equal(marketMod.buildUnifiedResolveMarket(true, 'GB', '', false), undefined)
  assert.deepEqual(marketMod.buildUnifiedResolveMarket(true, 'GB', 'US', false), { shipping_country: 'GB', billing_country: 'US' })
  assert.deepEqual(marketMod.buildUnifiedResolveMarket(true, 'US', 'CA', true), { shipping_country: 'US', billing_country: 'US' })

  // OD-11: Invoice/Card button is not disabled by !payment.ready, and clicking when !payment.ready triggers refresh().
  assert.doesNotMatch(invoiceSrc, /disabled=\{[^}]*!payment\.ready/)
  assert.match(invoiceSrc, /if\s*\(!payment\.ready\)\s*\{\s*setError\(''\)\s*await payment\.refresh\(\)/)

  // OD-11 hook: 409 TARGET_AMOUNT_CHANGED on invoice/card auto-refreshes to pull latest target_revision.
  let resolveCount = 0
  let latestRevision = 'a'.repeat(64)
  const sentRevisions: string[] = []
  const run = await createLiveHookHarness({
    paymentRequest: async (path, body) => {
      if (path === 'resolve') {
        resolveCount++
        return {
          channels: ['paypal'],
          target_revision: latestRevision,
          currency_code: 'usd',
          amount_cents: resolveCount === 1 ? 15000 : 18000,
          current: null,
        }
      }
      if (path === 'intents') {
        const rev = (body as { target_revision: string }).target_revision
        sentRevisions.push(rev)
        if (rev === 'a'.repeat(64)) {
          latestRevision = 'b'.repeat(64)
          throw new PaymentRequestError(paymentMessage('TARGET_AMOUNT_CHANGED'), { code: 'TARGET_AMOUNT_CHANGED', status: 409 })
        }
        return { ...view, next_action: { type: 'redirect_url', url: 'https://www.paypal.com/checkoutnow', provider_order_id: 'PP1' } }
      }
      return view
    },
    dispatchPayment: () => {},
  })
  await run().refresh()
  assert.equal(resolveCount, 1)
  await run().submit({ channel: 'paypal' })
  // Allow finally's void refresh() microtask to complete.
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(resolveCount, 2, '409 TARGET_AMOUNT_CHANGED must trigger automatic refresh()')
  assert.equal(run().quote?.target_revision, 'b'.repeat(64))
  assert.equal(run().error, paymentMessage('TARGET_AMOUNT_CHANGED'))
  // Next submit clears old error and uses refreshed target_revision.
  await run().submit({ channel: 'paypal' })
  assert.deepEqual(sentRevisions, ['a'.repeat(64), 'b'.repeat(64)])
  assert.equal(run().error, '')
})

test('OD-13: submit auto-rotates idempotency key and retries strictly once on expired/cancelled with no action and no error', async () => {
  // Case 1: first call returns expired (no action, error=null) -> auto-rotates key and dispatches on 2nd call in one click.
  const keys1: string[] = []
  const dispatched: string[] = []
  const run1 = await createLiveHookHarness({
    paymentRequest: async (path, _body, key) => {
      if (path === 'resolve') return { channels: ['paypal'], target_revision: 'a'.repeat(64), currency_code: 'usd', amount_cents: 15000, current: null }
      if (path === 'intents') {
        keys1.push(key ?? '')
        if (keys1.length === 1) {
          return { ...view, ref: 'upi_old', status: 'expired', safe_to_retry: true, error: null, next_action: { type: 'none' } }
        }
        return { ...view, ref: 'upi_fresh', status: 'awaiting_customer', safe_to_retry: true, error: null,
          next_action: { type: 'redirect_url', url: 'https://www.paypal.com/checkoutnow', provider_order_id: 'PP2' } }
      }
      return view
    },
    dispatchPayment: (response) => dispatched.push(response.ref),
  })
  await run1().refresh()
  await run1().submit({ channel: 'paypal' })
  assert.equal(keys1.length, 2, 'expired replay must auto-retry once')
  assert.notEqual(keys1[0], keys1[1], 'auto-retry must rotate Idempotency-Key')
  assert.deepEqual(dispatched, ['upi_fresh'])
  assert.equal(run1().error, '')

  // Case 2: both calls return cancelled (no action, error=null) -> strictly capped at 1 retry (2 total calls) + clear error.
  const keys2: string[] = []
  const run2 = await createLiveHookHarness({
    paymentRequest: async (path, _body, key) => {
      if (path === 'resolve') return { channels: ['paypal'], target_revision: 'a'.repeat(64), currency_code: 'usd', amount_cents: 15000, current: null }
      if (path === 'intents') {
        keys2.push(key ?? '')
        return { ...view, ref: 'upi_cancel_' + keys2.length, status: 'cancelled', safe_to_retry: true, error: null, next_action: { type: 'none' } }
      }
      return view
    },
    dispatchPayment: () => {},
  })
  await run2().refresh()
  await run2().submit({ channel: 'paypal' })
  assert.equal(keys2.length, 2, 'must never loop past strictly 1 automatic retry')
  assert.notEqual(keys2[0], keys2[1])
  assert.ok(run2().error.length > 0, 'exhausted retry must display a clear prompt instead of silent no-op')
})

test('OD-14: /pay/return 404 renders safe Return to Checkout or validated payment_path fallback button', async () => {
  const { default: ts } = await import('typescript')
  const React = (await import('react')).default
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { isSafeInvoicePaymentPath } = await import('../src/lib/invoice-return-redirect.ts')
  const source = readFileSync(new URL('../src/components/checkout/unified/UnifiedPaymentReturnClient.tsx', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  })
  const stateValues: unknown[] = [undefined, 'not_found', 0]
  let idx = 0
  const fakeReact = {
    ...React,
    useState: (initial: unknown) => [stateValues[idx++] ?? initial, () => {}],
    useEffect: () => {},
  }
  const mod = {} as {
    resolveReturnFallback: (paymentPath?: string | null) => { href: string; label: string }
    UnifiedPaymentReturnClient: React.FC<{ fallbackPath?: string }>
  }
  const mocks: Record<string, unknown> = {
    react: fakeReact,
    '@/components/layout/PageContainer': { PageContainer: ({ children }: { children: React.ReactNode }) => React.createElement('main', null, children) },
    '@/components/ui/Button': {
      Button: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => React.createElement('button', { onClick }, children),
      ButtonLink: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => React.createElement('a', { href, ...rest }, children),
    },
    '@/lib/unified-payment': await import('../src/lib/unified-payment.ts'),
    '@/lib/invoice-return-redirect': { isSafeInvoicePaymentPath },
    './UnifiedCheckoutLayout': {
      UnifiedCheckoutLoadingState: () => React.createElement('div', null, 'loading'),
      UnifiedCheckoutStatusCard: ({ title, body, actions, testId }: { title: string; body: string; actions?: React.ReactNode; testId?: string }) =>
        React.createElement('section', { 'data-testid': testId }, React.createElement('h1', null, title), React.createElement('p', null, body), actions),
    },
  }
  new Function('require', 'exports', 'React', outputText)((name: string) => mocks[name], mod, React)

  // Validate safe vs unsafe fallback paths.
  assert.deepEqual(mod.resolveReturnFallback(), { href: '/checkout', label: 'Return to Checkout' })
  assert.deepEqual(mod.resolveReturnFallback('/pay/' + token), { href: '/pay/' + token, label: 'Return to Payment Page' })
  assert.deepEqual(mod.resolveReturnFallback('/pay/' + 'a'.repeat(43)), { href: '/pay/' + 'a'.repeat(43), label: 'Return to Payment Page' })
  for (const unsafe of ['//evil.test', 'https://evil.test/checkout', '/pay/inv_bad?x=1', '/admin', 'javascript:alert(1)']) {
    assert.deepEqual(mod.resolveReturnFallback(unsafe), { href: '/checkout', label: 'Return to Checkout' })
  }

  // Render 404 state -> shows safe Return to Checkout link + Try Again button.
  idx = 0
  const html = renderToStaticMarkup(React.createElement(mod.UnifiedPaymentReturnClient))
  assert.match(html, /data-testid="payment-return-not-found"/)
  assert.match(html, /href="\/checkout"/)
  assert.match(html, /Return to Checkout/)
  assert.match(html, /Try Again/)

  // F5: Render transient error state -> ALSO shows safe fallback return link alongside Try Again.
  stateValues[1] = 'transient'
  idx = 0
  const transientHtml = renderToStaticMarkup(React.createElement(mod.UnifiedPaymentReturnClient, { fallbackPath: '/pay/' + token }))
  assert.match(transientHtml, /data-testid="payment-return-transient-fallback"/)
  assert.match(transientHtml, new RegExp('href="/pay/' + token + '"'))
  assert.match(transientHtml, /Return to Payment Page/)
  assert.match(transientHtml, /Try Again/)
})

test('F1-F6: silent Back confirm/cart-status, self-healing submit on stale awaiting_customer, unified error clear and consistent protectedPayment', async () => {
  // F1 & F4: CheckoutPageClient clears unified.error inside setPaymentError and matches protectedPayment on !safe_to_retry only.
  const checkoutSrc = readFileSync(new URL('../src/components/checkout/CheckoutPageClient.tsx', import.meta.url), 'utf8')
  assert.match(checkoutSrc, /const protectedPayment = payment && !payment\.safe_to_retry \? payment : null/)
  assert.match(checkoutSrc, /const clearUnifiedError = unified\?\.setError/)
  assert.match(checkoutSrc, /if \(!next\) \{\s*clearUnifiedError\?\.\(''\)\s*setReturnBanner\(null\)/)

  // F6: InvoiceCheckoutClient clears stale payment error on method select and form edits.
  const invoiceSrc = readFileSync(new URL('../src/components/checkout/InvoiceCheckoutClient.tsx', import.meta.url), 'utf8')
  assert.match(invoiceSrc, /function handleSelectMethod\(id: InvoiceProviderId\)\s*\{\s*setError\(''\)/)
  assert.match(invoiceSrc, /function editAddress\([\s\S]*?flow\.draft\.markEdited\(\)\s*setError\(''\)/)

  // F2: Back confirm(true) network error and cart-status refresh error NEVER flash unavailable Payment Notice!
  let confirmedPayload: unknown
  const cartInput = { version: 1 as const, target: { kind: 'cart' as const, cart_id: 'cart_1' } }
  const runSilent = await createLiveHookHarness({
    paymentRequest: async (path) => {
      if (path === 'cart-status') throw new Error('network hiccup')
      return view
    },
    confirmPayment: async (body) => {
      confirmedPayload = body
      throw new Error('return timeout')
    },
  })
  await runSilent(cartInput).refresh()
  assert.equal(runSilent(cartInput).error, '', 'cart-status refresh error must not pop Payment Notice')
  // Seed an active intent, then simulate Back confirm(true) throwing -> must NOT pop unavailable.
  const runBack = await createLiveHookHarness({
    paymentRequest: async (path) => {
      if (path === 'resolve') return { channels: ['klarna'], target_revision: 'a'.repeat(64), currency_code: 'usd', amount_cents: 15000, current: { ...view, channel: 'klarna', status: 'awaiting_customer', safe_to_retry: true } }
      return view
    },
    confirmPayment: async (body) => {
      confirmedPayload = body
      throw new Error('confirm failed')
    },
  })
  await runBack().refresh()
  await (runBack().confirm as (cancelled?: boolean) => Promise<void>)(true)
  assert.deepEqual(confirmedPayload, { version: 1, intent_id: ref, cancelled: true })
  assert.equal(runBack().error, '', 'cancelled Back confirm failure must never flash Payment Notice')

  // F3: submit() self-heals once when stale awaiting_customer with next_action=none or old channel is returned.
  const actions: string[] = []
  const dispatched: string[] = []
  const runHeal = await createLiveHookHarness({
    paymentRequest: async (path, _body, key) => {
      actions.push(path)
      if (path === 'resolve') return { channels: ['klarna', 'paypal'], target_revision: 'a'.repeat(64), currency_code: 'usd', amount_cents: 15000, current: null }
      if (path === 'intents' && actions.filter(p => p === 'intents').length === 1) {
        return { ...view, ref: 'upi_stale', channel: 'klarna', status: 'awaiting_customer', safe_to_retry: true, next_action: { type: 'none' } }
      }
      if (path === 'intents/upi_stale/cancel') {
        return { ...view, ref: 'upi_stale', channel: 'klarna', status: 'cancelled', safe_to_retry: true, next_action: { type: 'none' } }
      }
      assert.ok(key && key.length >= 16)
      return { ...view, ref: 'upi_new', channel: 'paypal', status: 'awaiting_customer', safe_to_retry: true,
        next_action: { type: 'redirect_url', url: 'https://www.paypal.com/checkoutnow', provider_order_id: 'PP_HEAL' } }
    },
    dispatchPayment: (v) => dispatched.push(v.ref),
  })
  await runHeal().refresh()
  await runHeal().submit({ channel: 'paypal' })
  assert.deepEqual(actions, ['resolve', 'intents', 'intents/upi_stale/cancel', 'intents'])
  assert.deepEqual(dispatched, ['upi_new'])
  assert.equal(runHeal().error, '')
})

test('FP-4 & FP-5: specific error code priority, silent switch/Back/refresh, clean /pay/return cancel redirect, and URL payment_failed cleanup', async () => {
  // FP-4a: apply() prioritizes specific error.code (SESSION_LOCAL_FAILED / PAYMENT_START_REJECTED) over generic failedPayment.
  const runErr = await createLiveHookHarness({
    paymentRequest: async (path) => {
      if (path === 'resolve') return { channels: ['paypal'], target_revision: 'a'.repeat(64), currency_code: 'usd', amount_cents: 15000, current: null }
      if (path === 'intents') {
        return { ...view, status: 'failed', safe_to_retry: true, error: { code: 'SESSION_LOCAL_FAILED' }, next_action: { type: 'none' } }
      }
      return view
    },
    dispatchPayment: () => {},
  })
  await runErr().refresh()
  await runErr().submit({ channel: 'paypal' })
  assert.equal(runErr().error, paymentMessage('SESSION_LOCAL_FAILED'))
  assert.notEqual(runErr().error, failedPayment)

  // FP-4b: switchMethod() cancel response returning status=failed MUST stay silent (never pop red banner back up!).
  const runSwitch = await createLiveHookHarness({
    paymentRequest: async (path) => {
      if (path === 'resolve') {
        return { channels: ['afterpay', 'paypal'], target_revision: 'a'.repeat(64), currency_code: 'usd', amount_cents: 15000,
          current: { ...view, channel: 'afterpay', status: 'awaiting_customer', safe_to_retry: true } }
      }
      if (path === 'intents/' + ref + '/cancel') {
        return { ...view, channel: 'afterpay', status: 'failed', safe_to_retry: true, error: { code: 'PAYMENT_FAILED' } }
      }
      return view
    },
  })
  await runSwitch().refresh()
  assert.equal(runSwitch().error, '')
  runSwitch().switchMethod()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(runSwitch().error, '', 'switchMethod cancel returning failed must never flash Payment Notice')

  // FP-4c: Back confirm(true) returning status=failed and cart-status refresh returning status=failed MUST stay silent!
  const runBackFail = await createLiveHookHarness({
    paymentRequest: async (path) => {
      if (path === 'cart-status') return { current: { ...view, channel: 'afterpay', status: 'failed', safe_to_retry: true, error: { code: 'PAYMENT_FAILED' } } }
      if (path === 'resolve') return { channels: ['afterpay'], target_revision: 'a'.repeat(64), currency_code: 'usd', amount_cents: 15000, current: { ...view, channel: 'afterpay', status: 'awaiting_customer', safe_to_retry: true } }
      return view
    },
    confirmPayment: async () => ({ ...view, channel: 'afterpay', status: 'failed', safe_to_retry: true, error: { code: 'PAYMENT_FAILED' } }),
  })
  await runBackFail({ version: 1, target: { kind: 'cart', cart_id: 'cart_1' } }).refresh()
  assert.equal(runBackFail({ version: 1, target: { kind: 'cart', cart_id: 'cart_1' } }).error, '', 'cart-status refresh must not resurrect old failure banner')
  await runBackFail().refresh()
  await (runBackFail().confirm as (cancelled?: boolean) => Promise<void>)(true)
  assert.equal(runBackFail().error, '', 'cancelled Back confirm must not flash Payment Notice even if old intent failed')

  // FP-5 & Boss Silent External Return:
  // /pay/return ONLY appends ?payment_failed=1 for ocean_card explicit PAYMENT_FAILED on non-cancelled returns;
  // Afterpay / Klarna / PayPal / Apple Pay redirect cleanly without ?payment_failed=1.
  // CheckoutPageClient & InvoiceCheckoutClient strip payment_failed from URL via history.replaceState,
  // and InvoiceCheckoutClient never renders a permanent historical invoice.status === 'failed' red banner.
  const returnSrc = readFileSync(new URL('../src/components/checkout/unified/UnifiedPaymentReturnClient.tsx', import.meta.url), 'utf8')
  assert.match(returnSrc, /const explicitFailure = result\.channel === 'ocean_card' && result\.status === 'failed' &&\s*result\.error\?\.code === 'PAYMENT_FAILED' && !body\.cancelled/)
  assert.match(returnSrc, /explicitFailure \? '\/checkout\?payment_failed=1' : '\/checkout'/)
  assert.match(returnSrc, /const suffix = !card && result\.status === 'settled' \? '\/thank-you' : explicitFailure \? '\?payment_failed=1' : ''/)
  assert.match(returnSrc, /view\.channel === 'ocean_card' && view\.status === 'failed' \? failedPayment/)

  const checkoutSrc = readFileSync(new URL('../src/components/checkout/CheckoutPageClient.tsx', import.meta.url), 'utf8')
  assert.match(checkoutSrc, /params\.delete\('payment_failed'\)/)
  assert.match(checkoutSrc, /window\.history\.replaceState\(/)

  const invoiceSrc = readFileSync(new URL('../src/components/checkout/InvoiceCheckoutClient.tsx', import.meta.url), 'utf8')
  assert.match(invoiceSrc, /params\.delete\('payment_failed'\)/)
  assert.match(invoiceSrc, /window\.history\.replaceState\(/)
  assert.doesNotMatch(invoiceSrc, /title="Payment Failed"/)
  assert.doesNotMatch(invoiceSrc, /banners=\{/)
})

test('external redirect channels stay silent on failed return/refresh/poll while ocean_card and submit start errors still surface', async () => {
  for (const channel of ['afterpay', 'klarna', 'paypal', 'applepay_hosted'] as const) {
    const failedView: PaymentView = {
      ...view,
      channel,
      status: 'failed',
      safe_to_retry: true,
      error: { code: 'PAYMENT_FAILED' },
      next_action: { type: 'none' },
    }
    const runExt = await createLiveHookHarness({
      paymentRequest: async (path) => {
        if (path === 'cart-status') return { current: failedView }
        if (path === 'resolve') {
          return {
            channels: [channel, 'ocean_card'],
            target_revision: 'a'.repeat(64),
            currency_code: 'usd',
            amount_cents: 15000,
            current: { ...view, channel, status: 'awaiting_customer', safe_to_retry: true },
          }
        }
        return failedView
      },
      confirmPayment: async () => failedView,
    })
    await runExt({ version: 1, target: { kind: 'cart', cart_id: 'cart_1' } }).refresh()
    assert.equal(runExt({ version: 1, target: { kind: 'cart', cart_id: 'cart_1' } }).error, '', `${channel} cart-status failed must stay silent`)
    await runExt().refresh()
    assert.equal(runExt().error, '', `${channel} resolve failed must stay silent`)
    await (runExt().confirm as (cancelled?: boolean) => Promise<void>)(false)
    assert.equal(runExt().error, '', `${channel} non-cancelled confirm failed must stay silent`)
    await (runExt().confirm as (cancelled?: boolean) => Promise<void>)(true)
    assert.equal(runExt().error, '', `${channel} cancelled confirm failed must stay silent`)
  }

  // On-site ocean_card failures MUST still surface failedPayment (or sanitized card decline message) without locking retry.
  const cardFailed: PaymentView = {
    ...view,
    channel: 'ocean_card',
    status: 'failed',
    safe_to_retry: true,
    error: { code: 'PAYMENT_FAILED' },
    next_action: { type: 'none' },
  }
  const runCard = await createLiveHookHarness({
    paymentRequest: async (path) => {
      if (path === 'resolve') {
        return {
          channels: ['ocean_card', 'afterpay'],
          target_revision: 'a'.repeat(64),
          currency_code: 'usd',
          amount_cents: 15000,
          current: { ...view, channel: 'ocean_card', status: 'awaiting_customer', safe_to_retry: true },
        }
      }
      return cardFailed
    },
    confirmPayment: async () => cardFailed,
  })
  await runCard().refresh()
  await (runCard().confirm as (cancelled?: boolean) => Promise<void>)(false)
  assert.equal(runCard().error, failedPayment, 'ocean_card confirm failure must still display failedPayment')
  assert.equal(runCard().current?.safe_to_retry, true, 'ocean_card failure must remain retryable')

  runCard().decline('Insufficient funds')
  assert.notEqual(runCard().error, '', 'ocean_card inline decline must still display a customer-facing message')

  // External channel submit() start error (e.g. PAYMENT_START_REJECTED) still surfaces calm copy on the active click.
  const runStartErr = await createLiveHookHarness({
    paymentRequest: async (path) => {
      if (path === 'resolve') {
        return { channels: ['afterpay'], target_revision: 'a'.repeat(64), currency_code: 'usd', amount_cents: 15000, current: null }
      }
      if (path === 'intents') {
        return { ...view, channel: 'afterpay', status: 'failed', safe_to_retry: true, error: { code: 'PAYMENT_START_REJECTED' }, next_action: { type: 'none' } }
      }
      return view
    },
    dispatchPayment: () => {},
  })
  await runStartErr().refresh()
  await runStartErr().submit({ channel: 'afterpay' })
  assert.equal(runStartErr().error, paymentMessage('PAYMENT_START_REJECTED'))
})

test('Hosted Apple Pay is enabled and submittable across /checkout, /pay, and /payit without ApplePaySession (aligned with origin/main)', async () => {
  // 1. /checkout restores paymentPolicy.applepay_hosted || applePaySupported.
  const checkoutSrc = readFileSync(new URL('../src/components/checkout/CheckoutPageClient.tsx', import.meta.url), 'utf8')
  assert.match(checkoutSrc, /return paymentPolicy\.applepay_enabled && \(paymentPolicy\.applepay_hosted \|\| applePaySupported\)/)

  // 2. Unified /pay/[token], /pay/deposit/[handle], and /payit/[id]/[token] treat resolved applepay_hosted as available: true
  // with no non-Safari disabling or "Use a compatible Apple device." grey-out reason.
  const invoiceSrc = readFileSync(new URL('../src/components/checkout/InvoiceCheckoutClient.tsx', import.meta.url), 'utf8')
  assert.match(invoiceSrc, /const availableMethods = \(quote\?\.channels \?\? \[\]\)\.map\(channel => \(\{\s*channel, id: options\[channel\]\[0\], available: true,\s*\}\)\)/)
  assert.doesNotMatch(invoiceSrc, /Use a compatible Apple device\./)

  // 3. Submitting applepay_hosted in useUnifiedPaymentFlow succeeds and dispatches without window.ApplePaySession.
  const dispatched: string[] = []
  const runApple = await createLiveHookHarness({
    paymentRequest: async (path, body) => {
      if (path === 'resolve') {
        return {
          channels: ['paypal', 'ocean_card', 'applepay_hosted'],
          target_revision: 'a'.repeat(64),
          currency_code: 'usd',
          amount_cents: 15000,
          current: null,
        }
      }
      if (path === 'intents') {
        assert.equal((body as { channel?: string }).channel, 'applepay_hosted')
        return {
          ...view,
          ref: 'upi_apple_hosted',
          channel: 'applepay_hosted',
          status: 'awaiting_customer',
          safe_to_retry: true,
          next_action: {
            type: 'ocean_hosted_post',
            url: 'https://test-secure.oceanpayment.com/gateway/service/pay',
            fields: { methods: 'ApplePay', order_number: 'AP123' },
          },
        }
      }
      return view
    },
    dispatchPayment: (v) => dispatched.push(v.ref + ':' + v.channel),
  })
  await runApple().refresh()
  await runApple().submit({ channel: 'applepay_hosted', sandbox: true })
  assert.deepEqual(dispatched, ['upi_apple_hosted:applepay_hosted'])
  assert.equal(runApple().error, '')
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { unifiedInvoiceEnabled, proxyUnifiedPayment } from '../src/lib/unified-payment-bff.ts'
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

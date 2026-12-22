import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import ts from 'typescript'
import * as contactConfig from '../src/content/pages/contact-config.ts'
import * as api from '../src/lib/cart-api.ts'
import * as checkoutValidation from '../src/lib/checkout-validation.ts'
import { createUseCheckoutValidation } from '../src/components/checkout/useCheckoutValidation.ts'
import * as store from '../src/lib/store-api.ts'
import * as format from '../src/lib/format.ts'
import * as installments from '../src/lib/installments.ts'
import { projectStorefrontCart } from '../src/lib/cart-checkout-bff.ts'
import type { CartContextValue } from '../src/components/cart/CartProvider'

const address = { first_name: 'A', last_name: 'B', address_1: 'Road', city: 'Town', province: 'NY', postal_code: '10022', country_code: 'US', phone: '2125550194' }
const bag = (id: string, selected = false) => projectStorefrontCart({
  id, email: 'buyer@example.test', currency_code: 'usd', total: 10, shipping_address: address,
  items: [{ id: 'line', variant_id: 'variant', title: 'Ring', quantity: 1, unit_price: 10, total: 10 }],
  shipping_methods: selected ? [{ id: 'method', shipping_option_id: 'ship', name: 'Post', amount: 0 }] : [],
})
const member = bag('cart_member', true)
const local = bag('cart_local', true)

// Run the actual TSX callbacks with deterministic hooks. The node test runner
// has no DOM. Preserve refs and dependency changes across explicit renders.
function component(t: TestContext, name: string, modules: Record<string, unknown>) {
  const source = readFileSync(new URL('../src/components/' + name + '.tsx', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: 'element',
    jsxFragmentFactory: 'fragment',
  } })
  let index = 0
  const slots: any[] = []
  const effects: (() => void)[] = []
  const memo = (create: () => unknown, deps: unknown[]) => {
    const i = index++
    if (!slots[i] || deps.some((value, j) => slots[i].deps[j] !== value)) {
      slots[i] = { deps, value: create() }
    }
    return slots[i].value
  }
  const hooks = {
    createContext: () => ({ Provider: 'Provider' }),
    useState(initial: unknown) {
      const i = index++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], (next: any) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }]
    },
    useRef: (current: unknown) => memo(() => ({ current }), []),
    useMemo: memo,
    useCallback: (fn: unknown, deps: unknown[]) => memo(() => fn, deps),
    useEffect(run: () => void | (() => void), deps: unknown[]) {
      const i = index
      const old = slots[i]
      memo(() => effects.push(() => { old?.cleanup?.(); slots[i].cleanup = run() }), deps)
    },
  }
  t.after(() => { for (const slot of slots) slot?.cleanup?.() })
  const imports: Record<string, unknown> = {
    '@/content/pages/contact-config': contactConfig,
    '@/lib/installments': installments,
    '@/lib/checkout-validation': checkoutValidation,
    './useCheckoutValidation': { useCheckoutValidation: createUseCheckoutValidation(hooks as any) },
    './CheckoutValidationUI': {
      CheckoutFieldErrorText: 'CheckoutFieldErrorText',
      CheckoutMobileStickyBar: 'CheckoutMobileStickyBar',
      CheckoutValidationSummaryBanner: 'CheckoutValidationSummaryBanner',
    },
    './CheckoutLayout': { checkoutUI: {} },
    react: hooks, '@/lib/store-api': store, '@/lib/format': format, '@/lib/countries': { COUNTRY_OPTIONS: [] },
    '@/lib/attribution': { isPrivateAttributionPath: () => true, readBrowserAttribution: () => null }, ...modules,
  }
  const exports: Record<string, Function> = {}
  const element = (type: string, props: any, ...children: any[]) => ({ type, props: props ?? {}, children })
  new Function('require', 'exports', 'element', 'fragment', outputText)(
    (key: string) => imports[key] ?? {}, exports, element, 'fragment'
  )
  return () => {
    index = 0
    const tree = exports[name.split('/').at(-1)!]({})
    for (const run of effects.splice(0)) run()
    return tree
  }
}

function find(tree: any, matches: (node: any) => boolean): any {
  if (!tree || typeof tree !== 'object') return
  if (!Array.isArray(tree) && matches(tree)) return tree
  for (const child of Array.isArray(tree) ? tree : tree.children ?? []) {
    const result = find(child, matches)
    if (result) return result
  }
}

function browser(t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const stored = new Map<string, string>()
  const tab = Object.assign(new EventTarget(), {
    location: { pathname: '/checkout' },
    localStorage: { setItem: (key: string, value: string) => stored.set(key, value) },
  })
  const activate = () => Object.defineProperty(globalThis, 'window', { configurable: true, value: tab })
  const replay = (key: string, value: string) => tab.dispatchEvent(Object.assign(new Event('storage'), { key, newValue: value }))
  activate()
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  return { activate, replay, stored }
}

function provider(t: TestContext, fetchCart: () => Promise<{ cart: api.StorefrontCartView | null }>, path = '/checkout') {
  const render = component(t, 'cart/CartProvider', {
    'next/navigation': { usePathname: () => path }, '@/lib/cart-api': { ...api, fetchCart },
  })
  const context = (): CartContextValue => render().props.value
  context()
  return context
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

for (const hasLocal of [false, true]) {
  test('real BroadcastChannel delivers one identity change and one final bag after ' + (hasLocal ? 'merge' : 'restoration'), { timeout: 5000 }, async t => {
    const sender = browser(t)
    const old = deferred<{ cart: typeof local | null }>()
    const current = provider(t, () => old.promise)
    const peer = browser(t)
    let reads = 0
    const synced = deferred<void>()
    const remote = provider(t, async () => {
      if (++reads === 1) return { cart: hasLocal ? local : null }
      synced.resolve()
      return { cart: member }
    })
    const received = deferred<void>()
    t.after(store.subscribeSessionChanges(() => received.resolve()))
    await tick()
    sender.activate()
    store.notifySessionChanged('login')
    const epoch = current().beginCartWrite()
    assert.equal(epoch, 1)
    const response = deferred<{ cart: typeof member; bound: boolean }>()
    const pending = api.attachLocalCartAfterLogin({
      ...current(), nextPath: '/account', bindCart: () => response.promise,
      sessionChanged: () => current().getSessionEpoch() !== epoch,
      setCartDirect: cart => current().setCartDirect(cart, epoch),
    })
    await received.promise
    const signal = sender.stored.get(store.SESSION_SYNC_STORAGE_KEY)!
    peer.replay(store.SESSION_SYNC_STORAGE_KEY, signal)
    sender.replay(store.SESSION_SYNC_STORAGE_KEY, signal)
    assert.deepEqual(Object.keys(JSON.parse(signal)).sort(), ['eventId', 'senderId'])
    assert.equal(remote().getSessionEpoch(), 1)
    assert.equal(current().getSessionEpoch(), 1)
    response.resolve({ cart: member, bound: true })
    await pending
    await synced.promise
    old.resolve({ cart: hasLocal ? local : null })
    await tick()
    for (const read of [current, remote]) {
      assert.equal(read().getSessionEpoch(), 1)
      assert.equal(read().cart?.id, member.id)
      assert.equal(read().loading, false)
    }
    assert.equal(reads, 2)
  })
}

test('storage and broadcast echoes remain deduplicated across interleaved events and a remote logout stops bind', { timeout: 5000 }, async t => {
  const peer = browser(t)
  const sender = browser(t)
  const ctx = provider(t, async () => ({ cart: null }))
  let cartSignals = 0
  t.after(store.subscribeCartSync(() => cartSignals++))
  // Independent BroadcastChannel listeners can run in either order. Watch
  // the cart's epoch directly, before replaying the same events via storage.
  const { getSessionEpoch } = ctx()
  store.notifySessionChanged('login')
  const login = sender.stored.get(store.SESSION_SYNC_STORAGE_KEY)!
  const epoch = ctx().beginCartWrite()
  const response = deferred<{ cart: typeof member; bound: boolean }>()
  const pending = api.attachLocalCartAfterLogin({
    ...ctx(), nextPath: '/account', bindCart: () => response.promise, sessionChanged: () => ctx().getSessionEpoch() !== epoch,
  })
  peer.activate()
  store.notifySessionChanged('logout')
  const deadline = Date.now() + 3000
  while (getSessionEpoch() < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(getSessionEpoch(), 2)
  sender.activate()
  sender.replay(store.SESSION_SYNC_STORAGE_KEY, peer.stored.get(store.SESSION_SYNC_STORAGE_KEY)!)
  sender.replay(store.SESSION_SYNC_STORAGE_KEY, login)
  response.resolve({ cart: member, bound: true })
  await pending
  assert.equal(ctx().getSessionEpoch(), 2)
  assert.equal(ctx().cart, null)
  assert.equal(cartSignals, 0)
})

test('an early empty GET cannot erase a direct bind result, and the newest GET wins', async t => {
  browser(t)
  const first = deferred<{ cart: typeof member | null }>()
  const second = deferred<{ cart: typeof member | null }>()
  const third = deferred<{ cart: typeof member | null }>()
  const reads = [first, second, third]
  const ctx = provider(t, () => reads.shift()!.promise)
  const epoch = ctx().getSessionEpoch()
  ctx().setCartDirect(member, epoch)
  first.resolve({ cart: null })
  await tick()
  assert.equal(ctx().cart, member)
  const prior = ctx().refreshCart()
  const latest = ctx().refreshCart()
  third.resolve({ cart: member })
  await latest
  second.resolve({ cart: local })
  await prior
  assert.equal(ctx().getSessionEpoch(), epoch)
  assert.equal(ctx().cart, member)
})

for (const interrupted of [false, true]) {
  test('checkout resume publishes the final bag and navigates only while current (interrupted ' + interrupted + ')', async t => {
    browser(t)
    const ctx = provider(t, async () => ({ cart: local }))
    const response = deferred<{ cart: typeof member }>()
    const events: string[] = []
    const router = { replace: (path: string) => events.push(path) }
    t.after(store.subscribeCartSync(() => events.push(ctx().cart!.id)))
    const render = component(t, 'checkout/CheckoutResumeClient', {
      '@/components/cart/CartProvider': { useCart: ctx },
      'next/navigation': { useRouter: () => router },
      '@/lib/cart-api': { ...api, bindCartToAccount: () => response.promise },
    })
    render()
    if (interrupted) store.notifySessionChanged('logout')
    response.resolve({ cart: member })
    await tick()
    assert.deepEqual(events, interrupted ? [] : [member.id, '/checkout'])
    assert.equal(ctx().cart, interrupted ? null : member)
    assert.equal(ctx().getSessionEpoch(), interrupted ? 1 : 0)
  })
}

test('token-only payment pages ignore cart synchronization without hydration', async t => {
  browser(t)
  let reads = 0
  const state = provider(t, async () => { reads++; return { cart: null } }, '/pay/token')
  store.notifySessionChanged()
  store.notifyCartSynced()
  state().openDrawer()
  await tick()
  assert.equal(reads, 0)
})

async function checkout(t: TestContext, overrides: Record<string, unknown> = {}, saved = true) {
  browser(t)
  const initial = saved ? local : bag('cart_local')
  const ctx = provider(t, async () => ({ cart: initial }))
  const calls: string[] = []
  const options = [{ id: 'ship', name: 'Free shipping', amount: '0.00', currency_code: 'usd', is_free: true }]
  const router = { replace: (path: string) => calls.push(path) }
  const render = component(t, 'checkout/CheckoutPageClient', {
    '@/components/cart/CartProvider': { useCart: ctx },
    'next/navigation': { useRouter: () => router, useSearchParams: () => new URLSearchParams() },
    '@/lib/account-api': {
      fetchAccountAddresses: async () => ({ addresses: [] }),
      createAccountAddress: async () => { calls.push('sync'); return { address: { id: 'new', ...address } } },
      ...overrides,
    },
    '@/lib/cart-api': {
      ...api, fetchCheckoutPaymentMethods: async () => ({ methods: [{ id: 'pp_paypal_paypal', enabled: true }], ocean: {} }),
      bindCartToAccount: async () => ({ cart: initial }),
      quoteCheckoutDelivery: async () => { calls.push('quote'); return { cart: initial, shipping_options: options } },
      saveCheckoutAddress: async () => { calls.push('address'); return { cart: ctx().cart, shipping_options: options } },
      selectCheckoutShippingOption: async (id: string) => { calls.push(id); return { cart: local, shipping_options: options } },
      prepareCheckoutPayment: async (input: any) => { calls.push('prepare-' + input.cart_revision) },
      createCheckoutPayment: async (input: any) => {
        calls.push('pay-' + input.cart_revision)
        return { state: 'completed', order: { id: 'order' } }
      },
      ...overrides,
    },
  })
  render()
  await tick()
  render()
  await tick()
  const pay = () => find(render(), n => n.props['data-testid'] === 'checkout-pay-button')
  const save = async (sync: boolean) => {
    if (sync) find(render(), n => n.props.type === 'checkbox' && !n.props.checked).props.onChange({ target: { checked: true } })
    const submitter = pay().props
    assert.equal(submitter.type, 'submit')
    assert.equal(submitter.form, 'checkout-form')
    await find(render(), n => n.props.id === submitter.form).props.onSubmit({
      preventDefault() {}, nativeEvent: { submitter },
    })
  }
  return { ctx, render, pay, save, calls }
}

test('simultaneous checkout submit events cannot start duplicate address or payment writes', async t => {
  const { render, calls } = await checkout(t, {})
  const submit = find(render(), n => n.props.id === 'checkout-form').props.onSubmit
  await Promise.all([submit({ preventDefault() {} }), submit({ preventDefault() {} })])
  assert.deepEqual(calls, ['address', 'prepare-' + local.cart_revision, 'pay-' + local.cart_revision, '/checkout/success'])
})

test('checkout keeps all eligible payment methods selectable at and above the old card limit', async t => {
  const methods = [
    'pp_paypal_paypal', 'pp_oceanpayment_oceanpayment', 'pp_oceanpayment-applepay_oceanpayment',
    ...installments.installmentIds,
  ]
  const { ctx, render } = await checkout(t, {
    fetchCheckoutPaymentMethods: async () => ({
      methods: methods.map(id => ({ id, label: id, enabled: true })),
      applepay_enabled: true,
      applepay_hosted: true,
      ocean: { enabled: true, threshold: 1000, currency: 'usd' },
    }),
  })

  for (const total of ['999.99', '1000.00', '2500.00']) {
    ctx().setCartDirect({ ...local, total }, ctx().getSessionEpoch())
    assert.equal(find(render(), n => n.props.title === 'Single-Transaction Card Limit Reached'), undefined)
    for (const id of methods) {
      const paymentOption = () => find(render(), n => n.props['data-testid'] === 'payment-method-' + id)
      assert.equal(paymentOption().props.disabled, false, `${id} at $${total}`)
      paymentOption().props.onClick()
      assert.equal(paymentOption().props['aria-checked'], true)
    }
  }
})

test('checkout mounts card OceanEmbeddedPanel inside the selected card drawer and hides compact card logos while selected', async t => {
  const card = 'pp_oceanpayment_oceanpayment'
  const paypal = 'pp_paypal_paypal'
  const { render } = await checkout(t, {
    fetchCheckoutPaymentMethods: async () => ({
      methods: [
        { id: paypal, label: 'PayPal', enabled: true },
        { id: card, label: 'Debit or Credit Card Payment', enabled: true },
      ],
      ocean_sandbox: true,
      ocean: { enabled: true, threshold: 1000, currency: 'usd' },
    }),
  })

  // PayPal is selected by default: compact card badge shows in Card header and no Ocean panel mounts.
  let tree = render()
  let cardHeader = find(tree, n => n.props['data-testid'] === 'payment-method-' + card)
  let cardOption = find(tree, n => n.props['data-testid'] === 'payment-option-' + card)
  assert.ok(find(cardHeader, n => n.props.provider === card && n.props.compact === true))
  assert.equal(find(tree, n => n.props.method === 'Credit Card'), undefined)

  // Selecting Card hides the compact badge in header and renders the 9-brand strip + Ocean panel inside cardOption.
  cardHeader.props.onClick()
  tree = render()
  cardHeader = find(tree, n => n.props['data-testid'] === 'payment-method-' + card)
  cardOption = find(tree, n => n.props['data-testid'] === 'payment-option-' + card)
  assert.equal(cardOption.props['data-selected'], true)
  assert.equal(find(cardHeader, n => n.props.provider === card && n.props.compact === true), undefined)
  assert.ok(find(cardOption, n => n.props.provider === card && !n.props.compact))
  assert.ok(find(cardOption, n => n.props.method === 'Credit Card' && n.props.sandbox === true))

  // Clearing email keeps OceanEmbeddedPanel pre-mounted (Item 430) so entered card digits are never wiped,
  // while the 9-brand strip stays visible and submit validation blocks all payment requests.
  find(tree, n => n.props.id === 'checkout-email').props.onChange({ target: { value: '' } })
  tree = render()
  cardOption = find(tree, n => n.props['data-testid'] === 'payment-option-' + card)
  assert.ok(find(cardOption, n => n.props.method === 'Credit Card' && n.props.sandbox === true))
  assert.ok(find(cardOption, n => n.props.provider === card && !n.props.compact))

  // Switching back to PayPal restores compact card badge in Card header.
  find(tree, n => n.props['data-testid'] === 'payment-method-' + paypal).props.onClick()
  tree = render()
  cardHeader = find(tree, n => n.props['data-testid'] === 'payment-method-' + card)
  assert.ok(find(cardHeader, n => n.props.provider === card && n.props.compact === true))
})

for (const sync of [false, true]) {
  test('checkout confirms free shipping before enabling payment (save to account ' + sync + ')', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { save, calls, ctx, pay } = await checkout(t, {}, false)
    // Item 430: Pay CTA is never silently disabled for incomplete delivery; submitting blocks API calls.
    assert.equal(pay().props.disabled, false)
    await save(false)
    assert.deepEqual(calls, [])
    t.mock.timers.tick(500)
    await tick()
    assert.deepEqual(calls, ['quote', 'ship'])
    assert.equal(pay().props.disabled, false)
    await save(sync)
    assert.deepEqual(calls, [
      'quote', 'ship', 'address', ...(sync ? ['sync'] : []),
      'prepare-' + local.cart_revision, 'pay-' + local.cart_revision, '/checkout/success',
    ])
    assert.equal(ctx().cart?.shipping_methods[0].shipping_option_id, 'ship')
    assert.equal(pay().props.disabled, false)
    assert.equal(ctx().getSessionEpoch(), 0)
  })
}

test('a stale delivery quote cannot select shipping or enable payment for a new destination', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const old = deferred<void>()
  const requests: string[] = []
  const { render, pay, ctx, calls, save } = await checkout(t, {
    quoteCheckoutDelivery: async (cart: api.StorefrontCartView, destination: Partial<typeof address>) => {
      requests.push(destination.city!)
      if (destination.city === address.city) await old.promise
      return {
        cart: { ...cart, shipping_address: { ...cart.shipping_address, ...destination } },
        shipping_options: [{ id: destination.city, amount: '0.00', is_free: true }],
      }
    },
    selectCheckoutShippingOption: async (id: string) => {
      requests.push('selected-' + id)
      return { cart: { ...local, shipping_address: { ...local.shipping_address, city: id },
        shipping_methods: [{ shipping_option_id: id }] } }
    },
  }, false)
  const edit = () => find(render(), n => n.props.kind === 'shipping').props
  assert.equal(pay().props.disabled, false)
  t.mock.timers.tick(500)
  await tick()
  edit().onChange({ ...edit().value, city:'New York', phone:'' })
  find(render(), n => n.props.id === 'checkout-email').props.onChange({ target: { value: '' } })
  render()
  t.mock.timers.tick(500)
  await tick()
  old.resolve()
  await tick()
  assert.deepEqual(requests, [address.city, 'New York', 'selected-New York'])
  assert.equal(ctx().cart?.shipping_address?.city, 'New York')
  assert.equal(pay().props.disabled, false)
  await save(false)
  assert.deepEqual(calls, [])
})

test('required fields are checked in display order for shipping and separate billing', () => {
  for (const kind of ['shipping', 'billing'] as const) {
    for (const [country_code, province, postal_code] of [['US', 'NY', '10022'], ['CA', 'ON', 'M5V 3L9']] as const) {
      const valid = { ...address, company:'', address_2:'', country_code, province, postal_code }
      for (const key of ['country_code','first_name','last_name','address_1','city','province','postal_code','phone']) {
        const invalid = { ...valid, [key]:'   ' }
        assert.equal(api.checkoutAddressError(kind, invalid, [])?.id,
          kind + '-' + (key === 'country_code' ? 'country' : key.replaceAll('_', '-')))
      }
      assert.equal(api.checkoutAddressError(kind, {...valid, country_code:'HK', province:'', postal_code:''}, []), undefined)
    }
    assert.equal(api.checkoutAddressError(kind, { ...address, company: '', address_2: '', country_code: 'CA', province: 'ON', postal_code: '10022' }, [])?.id, kind + '-postal-code')
    assert.equal(api.checkoutAddressError(kind, { ...address, company: '', address_2: '', phone: '123' }, [])?.id, kind + '-phone')
  }
  for (const value of [' ', 'a..b@example.test', 'buyer@example', 'test@-invalid.test']) assert.ok(api.checkoutEmailError(value))
  assert.equal(api.checkoutEmailError(' buyer@example.test '), null)
})

for (const outcome of ['success', 'error', 'logout']) {
  test('first payment click after a transient bind failure handles ' + outcome, async t => {
    let binds = 0
    const { save, render, calls, ctx } = await checkout(t, {
      bindCartToAccount: async () => {
        if (++binds === 1) throw new Error('temporarily unavailable')
        return { cart: member }
      },
      ...(outcome === 'error' && { createCheckoutPayment: async () => { throw new store.StoreApiError(409, 'PROVIDER_UNAVAILABLE', 'internal') } }),
      ...(outcome === 'logout' && { prepareCheckoutPayment: async () => store.notifySessionChanged('logout') }),
    })
    assert.equal(binds, 1)
    await save(false)
    await tick()
    assert.equal(binds, 2)
    if (outcome === 'success') {
      assert.deepEqual(calls, ['address', 'prepare-' + member.cart_revision, 'pay-' + member.cart_revision, '/checkout/success'])
    } else if (outcome === 'error') {
      assert.deepEqual(calls, ['address', 'prepare-' + member.cart_revision])
      assert.ok(find(render(), n => n.children.some((child: unknown) => child === api.describeCheckoutError(new store.StoreApiError(409, 'PROVIDER_UNAVAILABLE', '')))))
    } else {
      assert.deepEqual(calls, ['address'])
      assert.equal(ctx().cart, null)
    }
  })
}

for (const paidOnly of [true, false]) test('checkout holds payment after ' + (paidOnly ? 'paid-only delivery' : 'a total change'), async t => {
  const paid = {id:'paid',name:'Express',amount:'1.00',currency_code:'usd',is_free:false}
  const free = {id:'ship',name:'Free shipping',amount:'0.00',currency_code:'usd',is_free:true}
  let checked = false
  const {save,calls}=await checkout(t,{
    saveCheckoutAddress:async()=>{
      checked = true
      return {cart:bag('cart_local'),shipping_options:paidOnly?[paid]:[paid,free]}
    },
    selectCheckoutShippingOption:async (id:string)=>{
      assert.equal(id,'ship')
      return {cart:{...local,total:'11.00'},shipping_options:[paid,free]}
    },
  })
  await save(false)
  assert.equal(checked, true)
  assert.deepEqual(calls,[])
})

test('logout during address synchronization cancels automatic shipping', async t => {
  const { save, calls, ctx } = await checkout(t, { createAccountAddress: async () => {
    store.notifySessionChanged('logout')
    return { address }
  } })
  await save(true)
  assert.deepEqual(calls, ['address'])
  assert.equal(ctx().cart, null)
})

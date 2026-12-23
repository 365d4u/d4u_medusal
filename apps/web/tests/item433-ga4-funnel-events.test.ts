import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import type { CartContextValue } from '../src/components/cart/CartProvider'
import * as api from '../src/lib/cart-api.ts'
import { projectStorefrontCart } from '../src/lib/cart-checkout-bff.ts'
import { StoreApiError } from '../src/lib/store-api.ts'
import * as tracking from '../src/lib/tracking/index.ts'
import { browser, component, find } from './cart-component.ts'

const address = {
  first_name: 'Alice', last_name: 'Example', address_1: '123 Secret St', city: 'Brooklyn',
  province: 'NY', postal_code: '11201', country_code: 'US', phone: '2125550101',
}
const tier = 'Free Insured Express Delivery'
const option = { id: 'ship', name: tier, is_free: true, amount: '0.00', currency_code: 'usd' }
const line = { id: 'line', variant_id: 'variant', variant_sku: 'R-14K', product_title: 'Ring', unit_price: '12.34' }
const bag = (quantity = 3, method = '') => projectStorefrontCart({
  id: 'cart_433', email: 'buyer@example.test', shipping_address: address, billing_address: address,
  currency_code: 'usd', total: 123, promotions: [{ code: 'PRIVATE_PROMO' }],
  items: quantity ? [{ ...line, quantity }] : [],
  shipping_methods: method ? [{ shipping_option_id: option.id, name: method, amount: 0 }] : [],
})
const gaItem = (quantity: number) => ({
  item_id: 'variant', item_name: 'Ring', item_variant: 'R-14K', price: 12.34, quantity,
})

function observe(t: TestContext) {
  const events: tracking.DispatchedWebEvent[] = []
  tracking.setTrackingAdaptersForTests([{
    name: 'ga4', isEnabled: () => true, track(event) { events.push(event) },
  }])
  t.after(tracking.resetTrackingDispatcherForTests)
  return {
    events,
    params(name: tracking.DispatchedWebEvent['event_name']) {
      return events.filter(e => e.event_name === name).map(e =>
        tracking.mapWebEventToGa4(e, { href: name === 'add_shipping_info' ? '/checkout' : '/cart' })!.params)
    },
  }
}

async function provider(t: TestContext, initial: api.StorefrontCartView, overrides: Record<string, unknown> = {}) {
  const render = component(t, 'cart/CartProvider', {
    'next/navigation': { usePathname: () => '/cart' },
    '@/lib/cart-api': { ...api, fetchCart: async () => ({ cart: initial }), ...overrides },
    '@/lib/tracking': tracking,
  })
  const ctx = (): CartContextValue => render().props.value
  ctx()
  await tick()
  return ctx
}

test('view_cart waits for a loaded bag and tracks once per open or page mount, independently', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { events, params } = observe(t)
  const ctx = await provider(t, bag())
  const imports = {
    './CartProvider': { useCart: ctx },
    '@/components/contact/ContactChannelsProvider': { useContactChannels: () => ({ support: {} }) },
    '@/lib/tracking': tracking,
  }
  const drawer = component(t, 'cart/CartDrawer', imports)
  const page = component(t, 'cart/CartPageClient', imports)
  drawer()
  ctx().setCartDirect(bag(0))
  ctx().openDrawer()
  drawer()
  ctx().setCartDirect(bag())
  const loading = ctx().refreshCart()
  drawer()
  assert.equal(events.length, 0)
  await loading
  drawer()
  drawer()
  page()
  assert.equal(events.length, 1, 'cached cart must wait for the page refresh')
  await tick()
  page()
  assert.equal(events.length, 2)
  for (const view of params('view_cart')) {
    assert.equal(view.currency, 'USD')
    assert.equal(view.value, 37.02)
    assert.deepEqual(view.items, [gaItem(3)])
  }
  const reopen = () => {
    ctx().setDrawerOpen(false)
    drawer()
    ctx().openDrawer()
    drawer()
  }
  reopen()
  const remount = component(t, 'cart/CartPageClient', imports)
  remount()
  await tick()
  remount()
  assert.equal(events.length, 2, 'rapid reopen and StrictMode remount are suppressed')
  ctx().setCartDirect(bag(2))
  drawer()
  page()
  assert.equal(events.length, 2, 'no view on a quantity change while open')
  reopen()
  assert.equal(params('view_cart')[2].value, 24.68)
  t.mock.timers.tick(6000)
  ctx().setCartDirect(bag(2))
  drawer()
  page()
  assert.equal(events.length, 3, 'no duplicate after the cooldown while still open')
  reopen()
  assert.equal(events.length, 4)
})

test('an empty cart page emits no views after refresh', async t => {
  const { events } = observe(t)
  const ctx = await provider(t, bag(0))
  const page = component(t, 'cart/CartPageClient', {
    './CartProvider': { useCart: ctx }, '@/lib/tracking': tracking,
  })
  page()
  await tick()
  page()
  assert.equal(events.length, 0)
})

for (const action of ['delete', 'zero', 'decrement'] as const) {
  test('remove_from_cart uses the confirmed delta for ' + action, async t => {
    const { params, events } = observe(t)
    const response = Promise.withResolvers<{ cart: api.StorefrontCartView }>()
    const ctx = await provider(t, bag(), {
      updateCartItemQuantity: () => response.promise, removeCartItem: () => response.promise,
    })
    const result = action === 'delete' ? ctx().removeItem('line')
      : ctx().updateItemQuantity('line', action === 'zero' ? 0 : 1)
    assert.equal(events.length, 0, 'never optimistic')
    response.resolve({ cart: bag(action === 'decrement' ? 1 : 0) })
    assert.ok((await result).ok)
    const removed = params('remove_from_cart')
    assert.equal(removed.length, 1)
    assert.equal(removed[0].value, action === 'decrement' ? 24.68 : 37.02)
    assert.equal(removed[0].currency, 'USD')
    assert.deepEqual(removed[0].items, [gaItem(action === 'decrement' ? 2 : 3)])
  })
}

test('no removal on increment, unchanged response, failed requests, reconciliation or stale session', async t => {
  const { events } = observe(t)
  let fail = false
  let refreshed = bag()
  const ctx = await provider(t, refreshed, {
    fetchCart: async () => ({ cart: refreshed }),
    updateCartItemQuantity: async () => {
      if (fail) throw new Error('offline')
      return { cart: bag(4) }
    },
    removeCartItem: async () => {
      throw new StoreApiError(503, 'CART_REFRESH_REQUIRED', 'reload', undefined, undefined, true)
    },
  })
  await ctx().updateItemQuantity('line', 4)
  await ctx().updateItemQuantity('line', 2)
  fail = true
  assert.equal((await ctx().updateItemQuantity('line', 1)).ok, false)
  refreshed = bag(0)
  assert.ok((await ctx().removeItem('line')).ok)
  fail = false
  ctx().setCartDirect(bag(5))
  const interrupted = ctx().updateItemQuantity('line', 4)
  ctx().clearCartLocal()
  assert.equal((await interrupted).ok, false)
  assert.deepEqual(events, [])
})

test('all three events omit unreliable prices, retain free items, and exclude sensitive catalog text', t => {
  const { params } = observe(t)
  const cart = bag(2, 'Alice Example 123 Secret St Brooklyn NY 11201 US buyer@example.test')
  cart.items.push({ ...cart.items[0], id: 'other', variant_id: 'v2', unit_price: 'NaN',
    product_title: 'buyer@example.test', variant_sku: '2125550101' })
  tracking.trackViewCart('page', cart)
  tracking.trackAddShippingInfo(cart.id, cart.items, cart.shipping_methods)
  tracking.trackRemoveFromCart(cart, bag(2), 'other', 0)
  for (const name of ['view_cart', 'add_shipping_info', 'remove_from_cart'] as const) {
    const [event] = params(name)
    assert.ok(!('value' in event))
    assert.deepEqual((event.items as unknown[]).at(-1), { item_id: 'v2', quantity: 2 })
    if (name === 'add_shipping_info') assert.equal(event.shipping_tier, 'Free shipping')
  }
  cart.items[1].unit_price = '0.00'
  tracking.trackRemoveFromCart(cart, bag(2), 'other', 0)
  assert.equal(params('remove_from_cart')[1].value, 0)
})

test('shipping dedup keys use cart, safe tier and order-independent items only', t => {
  const { params } = observe(t)
  const cart = bag(1, tier)
  const send = () => tracking.trackAddShippingInfo(cart.id, cart.items, cart.shipping_methods)
  assert.equal(tracking.trackAddShippingInfo(cart.id, [], cart.shipping_methods), null)
  assert.equal(tracking.trackAddShippingInfo(cart.id, cart.items, []), null)
  const paid = { ...cart.shipping_methods[0], amount: '12.00', name: 'Express' }
  assert.equal(tracking.trackAddShippingInfo(cart.id, cart.items, [paid]), null)
  cart.shipping_methods.unshift(paid)
  cart.items[0].quantity = 0
  assert.equal(send(), null)
  assert.equal(tracking.trackViewCart('page', cart), null)
  cart.items[0].quantity = 1
  cart.items.push({ ...cart.items[0], variant_id: 'v2', product_title: 'Charm', unit_price: '1.01' })
  send()
  cart.items.reverse()
  send()
  cart.shipping_methods[1].name = 'Standard Delivery'
  send()
  cart.shipping_methods[1].name = tier
  send()
  cart.items[0].quantity++
  send()
  cart.id = 'cart_other'
  send()
  const shipping = params('add_shipping_info')
  assert.deepEqual(shipping.map(e => e.shipping_tier), [tier, 'Standard Delivery', tier, tier])
  assert.deepEqual(shipping.map(e => e.value), [13.35, 13.35, 14.36, 14.36])
  assert.deepEqual(shipping[0].items, [gaItem(1), { ...gaItem(1), item_id: 'v2', item_name: 'Charm', price: 1.01 }])
})

for (const mode of ['auto', 'select', 'saved', 'failed', 'retry bind'] as const) {
  test('checkout confirms shipping before payment without form data for ' + mode, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { events, params } = observe(t)
    const confirmed = bag(3, tier)
    const initial = mode === 'saved' || mode === 'retry bind' ? confirmed : bag()
    const ctx = await provider(t, initial)
    let binds = 0
    let selections = 0
    const router = { replace() {} }
    const render = component(t, 'checkout/CheckoutPageClient', {
      '@/components/cart/CartProvider': { useCart: ctx },
      'next/navigation': { useRouter: () => router, useSearchParams: () => new URLSearchParams() },
      '@/lib/tracking': { ...tracking, syncAttributionToBackend() {} },
      '@/lib/account-api': {
        async fetchAccountSession() { return { authenticated: false } },
        async fetchAccountAddresses() {
          if (mode === 'retry bind') return { addresses: [] }
          throw new StoreApiError(401, 'UNAUTHORIZED', 'Guest')
        },
      },
      '@/lib/cart-api': {
        ...api,
        fetchCheckoutStatus: async () => { throw new Error('No saved checkout attempt') },
        fetchCheckoutPaymentMethods: async () => ({ methods: [{ id: 'pp_paypal_paypal', enabled: true }], ocean: {} }),
        bindCartToAccount: async () => {
          if (++binds === 1) throw new Error('transient bind failure')
          return { cart: { ...confirmed, id: 'cart_bound' } }
        },
        quoteCheckoutDelivery: async () => ({
          cart: mode === 'auto' ? confirmed : initial, shipping_options: [option],
        }),
        selectCheckoutShippingOption: async () => {
          selections++
          if (mode === 'failed') throw new Error('unavailable')
          return { cart: confirmed }
        },
        saveCheckoutAddress: async () => ({ cart: confirmed, shipping_options: [option] }),
        prepareCheckoutPayment: async () => ({}),
        createCheckoutPayment: async () => ({ state: 'completed', order: { id: 'order' } }),
      },
    })
    // Register window cleanup after the checkout's pageshow listener cleanup.
    browser(t)
    render()
    await tick()
    render()
    await tick()
    render()
    const shipping = () => params('add_shipping_info')
    if (mode !== 'saved') assert.equal(shipping().length, 0)
    t.mock.timers.tick(500)
    await tick()
    render()
    assert.equal(selections, mode === 'select' || mode === 'failed' ? 1 : 0)
    if (mode === 'failed') {
      assert.equal(shipping().length, 0)
      return
    }
    assert.equal(shipping().length, mode === 'retry bind' ? 0 : 1)
    const editor = find(render(), n => n.props.kind === 'shipping').props
    editor.onChange({ ...editor.value, first_name: 'Alicia', address_1: '456 Another Street' })
    render()
    await tick() // Resolve the saved-bag status read before submitting.
    await find(render(), n => n.props.id === 'checkout-form').props.onSubmit({ preventDefault() {} })
    render()
    assert.deepEqual(events.map(event => event.event_name), ['begin_checkout', 'add_shipping_info', 'add_payment_info'])
    const [sent] = shipping()
    assert.equal(sent.shipping_tier, tier)
    assert.equal(sent.currency, 'USD')
    assert.equal(sent.value, 37.02)
    assert.deepEqual(sent.items, [gaItem(3)])
    assert.doesNotMatch(JSON.stringify([events[1], sent]),
      /Alice|Alicia|Example|Secret St|Another Street|Brooklyn|NY|11201|"US"|2125550101|@|PRIVATE_PROMO|cart_433/)
  })
}

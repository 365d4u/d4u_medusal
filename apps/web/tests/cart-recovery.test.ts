import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ACCESS_COOKIE_NAME, DEVICE_ID_COOKIE_NAME, REFRESH_COOKIE_NAME, resetBffRefreshStateForTests,
} from '../src/lib/bff-auth.ts'
import {
  CART_COOKIE_NAME, CHECKOUT_COOKIE_NAME, buildCookieTimestamps, handleCartAddItem,
  handleCartBind, handleCartGet, handleCartUpdateItem, readSignedCartCookie, signStorefrontCookieValue,
} from '../src/lib/cart-checkout-bff.ts'

const now = Date.parse('2026-12-13T08:00:00Z')
const secret = 'test-cart-recovery-signing-key-local-only'
const origin = 'https://shop.example.test'
const env = {
  NODE_ENV: 'production', APP_ORIGIN: origin, STOREFRONT_COOKIE_SECRET: secret,
  MEDUSA_BACKEND_URL: 'http://localhost:9000', MEDUSA_PUBLISHABLE_KEY: 'pk_fake',
}
const local = CART_COOKIE_NAME + '=' + signStorefrontCookieValue(CART_COOKIE_NAME, {
  cart_id: 'cart_old', sales_channel_id: 'sc_main', updated_at: new Date(now).toISOString(),
  ...buildCookieTimestamps(3600, now),
}, secret)
const device = 'dev_1234567890abcdef123456'
const auth = REFRESH_COOKIE_NAME + '=parent; ' + DEVICE_ID_COOKIE_NAME + '=' + device
function request(body?: unknown, signedIn = true) {
  return new Request(origin + '/account/api/cart', {
    method: body ? 'POST' : 'GET',
    headers: { Origin: origin, Cookie: signedIn ? auth + '; ' + local : local, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}
const cart = (id: string) => ({
  id, sales_channel_id: 'sc_main', currency_code: 'usd', total: 60,
  items: [{ id: 'item_1', variant_id: 'var_1', unit_price: 10, quantity: 6 }],
})
const member = cart('cart_member')
const binding = { cart_id: member.id, cart: member, merged: false }
const item = { variant_id: 'var_1', quantity: 1 }
const json = (body: unknown, status = 200) => Response.json(body, { status })
const retired = () => json({ code: 'CART_RETIRED' }, 404)
const missing = () => json({ code: 'CART_NOT_FOUND' }, 404)
const root = '/store/carts/cart_old'
const target = '/store/carts/cart_member'
const active = '/store/customers/me/active-cart'

type Step = [string, (init?: RequestInit) => Response | Promise<Response>]

function upstream(steps: Step[], signedIn = true) {
  resetBffRefreshStateForTests()
  const calls: string[] = []
  let refreshes = 0
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname
    if (path === '/store/account/auth/refresh') {
      refreshes++
      return json({
        access_token: 'access_new', refresh_token: 'refresh_new', expires_in: 900,
        refresh_expires_at: '2027-01-11T12:00:00.000Z', customer: { id: 'customer', email: 'buyer@example.test' },
      })
    }
    const bearer = new Headers(init?.headers).get('authorization')
    const expected = signedIn && !path.startsWith('/store/catalog') ? 'Bearer access_new' : null
    calls.push((bearer === expected ? '' : 'wrong auth ') + init?.method + ' ' + path)
    return steps[calls.length - 1]?.[1](init) ?? json({}, 500)
  }
  return {
    options: { env, fetchImpl, nowMs: () => now },
    verify(res: Response, expectedStatus = 200, expectedId?: string, revoked = false) {
      assert.deepEqual(calls, steps.map(([call]) => call))
      assert.equal(refreshes, signedIn ? 1 : 0)
      assert.equal(res.status, expectedStatus)
      const cookies = res.headers.getSetCookie()
      assert.equal(new Set(cookies.map(c => c.split('=')[0])).size, cookies.length)
      if (signedIn) {
        for (const [name, value] of [[ACCESS_COOKIE_NAME, 'access_new'], [REFRESH_COOKIE_NAME, 'refresh_new'], [DEVICE_ID_COOKIE_NAME, device]]) {
          const cookie = cookies.find(c => c.startsWith(name + '='))
          assert.ok(cookie)
          assert.ok(cookie.startsWith(name + '=' + (revoked ? '' : value) + ';'), name)
          assert.equal(cookie.includes('Max-Age=0'), revoked)
        }
      }
      const signed = cookies.find(c => c.startsWith(CART_COOKIE_NAME + '='))
      const checkout = cookies.find(c => c.startsWith(CHECKOUT_COOKIE_NAME + '='))
      if (expectedId === 'clear') assert.ok(signed?.includes('Max-Age=0'))
      else if (expectedId) {
        assert.ok(signed)
        const saved = readSignedCartCookie(new Request(origin, { headers: { Cookie: signed.split(';')[0] } }), secret, now)
        assert.equal(saved.payload?.cart_id, expectedId)
        assert.equal(saved.payload?.attempt_epoch, 0)
      } else assert.equal(signed, undefined)
      assert.equal(Boolean(checkout?.includes('Max-Age=0')), Boolean(expectedId))
    },
  }
}

test('a lost merge response recovers the validated member bag before adding exactly once', async () => {
  const mock = upstream([
    ['GET ' + root, retired], ['POST ' + root + '/customer', () => json(binding)],
    ['POST ' + target + '/line-items', () => json({})], ['POST ' + target + '/refresh', () => json({})],
    ['GET ' + target, () => json({ cart: member })],
  ])
  const res = await handleCartAddItem(request(item), mock.options)
  mock.verify(res, 200, member.id)
  assert.equal((await res.json()).cart.item_count, 6)
})

test('a merge between probe and write retries only an explicitly rejected add', async () => {
  const mock = upstream([
    ['GET ' + root, () => json({ cart: cart('cart_old') })],
    ['POST ' + root + '/line-items', retired], ['POST ' + root + '/customer', () => json(binding)],
    ['POST ' + target + '/line-items', () => json({})], ['POST ' + target + '/refresh', () => json({})],
    ['GET ' + target, () => json(binding)],
  ])
  mock.verify(await handleCartAddItem(request(item), mock.options), 200, member.id)
})

test('failed recovery after a committed add stays marked as committed and emits no retired cookie', async () => {
  const mock = upstream([
    ['GET ' + root, () => json({ cart: cart('cart_old') })],
    ['POST ' + root + '/line-items', () => json({})], ['POST ' + root + '/refresh', retired],
    ['POST ' + root + '/customer', () => json({}, 503)],
  ])
  const res = await handleCartAddItem(request(item), mock.options)
  mock.verify(res, 503)
  assert.equal((await res.json()).cart_mutated, true)
})

for (const phase of ['refresh', 'readback', 'unchanged'] as const) {
  test('committed add does not repeat or reissue a source cookie during ' + phase, async () => {
    const steps: Step[] = [
      ['GET ' + root, () => json({ cart: cart('cart_old') })],
      ['POST ' + root + '/line-items', () => json({})],
      ['POST ' + root + '/refresh', phase === 'refresh' ? retired : () => json({})],
    ]
    if (phase === 'readback') steps.push(['GET ' + root, retired])
    if (phase !== 'unchanged') steps.push(['POST ' + root + '/customer', () => json(binding)])
    if (phase !== 'readback') steps.push(['GET ' + (phase === 'refresh' ? target : root),
      () => json({ cart: phase === 'refresh' ? member : cart('cart_old') })])
    const mock = upstream(steps)
    const res = await handleCartAddItem(request(item), mock.options)
    mock.verify(res, 200, phase === 'unchanged' ? undefined : member.id)
    assert.equal((await res.json()).cart.id, phase === 'unchanged' ? 'cart_old' : member.id)
  })
}

test('pending totals recover once on the same cart without resetting the payment epoch', async () => {
  const mock = upstream([
    ['GET ' + root, () => json({ code: 'CART_REFRESH_REQUIRED' }, 409)],
    ['POST ' + root + '/customer', () => json({ cart_id: 'cart_old', cart: cart('cart_old') })],
  ])
  const res = await handleCartGet(request(), mock.options)
  mock.verify(res)
  assert.equal((await res.json()).cart.id, 'cart_old')
})

test('retired GET and line probes both return the owner-checked target', async () => {
  for (const update of [false, true]) {
    const steps: Step[] = [
      ['GET ' + root, retired], ['POST ' + root + '/customer', () => json(binding)],
    ]
    if (update) steps.push(['POST ' + target + '/line-items/item_1', () => json({})],
      ['POST ' + target + '/refresh', () => json({})], ['GET ' + target, () => json(binding)])
    const mock = upstream(steps)
    const res = update ? await handleCartUpdateItem(request({ quantity: 6 }), { lineId: 'item_1' }, mock.options)
      : await handleCartGet(request(), mock.options)
    mock.verify(res, 200, member.id)
    assert.equal((await res.json()).cart.id, member.id)
  }
})

test('no third cart on guest retirement, failed recovery, malformed binding or repeated retirement', async () => {
  const guest = upstream([['GET ' + root, retired]], false)
  guest.verify(await handleCartAddItem(request(item, false), guest.options), 404)
  for (const [status, reply] of [
    [404, missing], [409, () => json({ code: 'CART_OWNERSHIP_CONFLICT' }, 409)],
    [502, () => json({ cart_id: 'cart_old', cart: cart('cart_old') })],
  ] as const) {
    const mock = upstream([['GET ' + root, retired], ['POST ' + root + '/customer', reply]])
    mock.verify(await handleCartAddItem(request(item), mock.options), status)
  }
  const repeated = upstream([
    ['GET ' + root, retired], ['POST ' + root + '/customer', () => json(binding)],
    ['POST ' + target + '/line-items', retired],
  ])
  repeated.verify(await handleCartAddItem(request(item), repeated.options), 404)
})

test('rotated credentials survive anonymous catalog errors and channel validation after a missing cart', async () => {
  for (const [status, reply] of [
    [503, () => json({}, 503)],
    [503, () => new Response('{')], [503, () => json({ region: null })],
    [409, () => json({ region: { id: 'region', currency_code: 'usd' }, sales_channel_ids: ['sc_main'], default_sales_channel_id: 'sc_main' })],
  ] as const) {
    const mock = upstream([['GET ' + root, missing], ['GET /store/catalog/context', reply]])
    const res = await handleCartAddItem(request({ ...item, sales_channel_id: 'sc_other' }), mock.options)
    mock.verify(res, status)
  }
})

test('a genuine missing cart can create a fresh bag while retaining the single rotation', async () => {
  const fresh = cart('cart_new')
  const mock = upstream([
    ['GET ' + root, missing],
    ['GET /store/catalog/context', () => json({
      region: { id: 'region', currency_code: 'usd' }, sales_channel_ids: ['sc_main'], default_sales_channel_id: 'sc_main',
    })],
    ['POST /store/carts', () => json({ cart: fresh })],
    ['POST /store/carts/cart_new/line-items', () => json({})],
    ['POST /store/carts/cart_new/refresh', () => json({})],
    ['GET /store/carts/cart_new', () => json({ cart: fresh })],
  ])
  mock.verify(await handleCartAddItem(request(item), mock.options), 200, fresh.id)
})

test('a real catalog fetch deadline preserves all three rotated cookies', async () => {
  const mock = upstream([
    ['GET ' + root, missing],
    ['GET /store/catalog/context', init => new Promise<Response>((resolve, reject) => {
      const fallback = setTimeout(() => resolve(json({}, 500)), 1000)
      init?.signal?.addEventListener('abort', () => {
        clearTimeout(fallback)
        reject(new Error('aborted'))
      }, { once: true })
    })],
  ])
  mock.verify(await handleCartAddItem(request(item), { ...mock.options, timeoutMs: 25 }), 504)
})

test('completed cart bind falls back once to member active cart or clears a confirmed empty bag', async () => {
  for (const empty of [false, true]) {
    const mock = upstream([
      ['POST ' + root + '/customer', missing],
      ['GET ' + active, () => json(empty ? { cart_id: null, cart: null } : binding)],
    ])
    const res = await handleCartBind(request({}), mock.options)
    mock.verify(res, 200, empty ? 'clear' : member.id)
    assert.equal((await res.json()).cart_id, empty ? null : member.id)
  }
})

test('bind preserves conflicts, unknown 404s and outages, and explicit revocation beats rotation', async () => {
  for (const [status, code] of [[409, 'CART_OWNERSHIP_CONFLICT'], [503, 'DOWN'], [404, 'UNKNOWN'], [401, 'SESSION_REVOKED']] as const) {
    const mock = upstream([['POST ' + root + '/customer', () => json({ code }, status)]])
    mock.verify(await handleCartBind(request({}), mock.options), status, status === 401 ? 'clear' : undefined, status === 401)
  }
  const failed = upstream([['POST ' + root + '/customer', missing], ['GET ' + active, () => json({}, 503)]])
  failed.verify(await handleCartBind(request({}), failed.options), 503)
})

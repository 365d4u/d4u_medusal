import assert from 'node:assert/strict'
import { test } from 'node:test'
import { POST as create } from '../src/api/store/checkout/attempts/route'
import { POST as collection } from '../src/api/store/payment-collections/route'
import { POST as session } from '../src/api/store/payment-collections/[id]/payment-sessions/route'
import { POST as update } from '../src/api/store/payment-collections/[id]/payment-sessions/[session_id]/route'
import { POST as complete } from '../src/api/store/carts/[id]/complete/route'
import { database } from '../src/modules/payment-shared/security'
import { requirePaymentDetails } from '../src/modules/storefront-checkout/payment-details'
import { saleCart } from './storefront-fixture'

test('cart payment requires trimmed contact and both addresses with US/CA state and postal code', () => {
  const cart = saleCart()
  requirePaymentDetails(cart)
  const invalid = (changes: object) => assert.throws(() => requirePaymentDetails({ ...cart, ...changes }),
    { status: 400, code: 'CART_INCOMPLETE' })
  for (const email of [null, ' ', 'a..b@example.test', 'buyer@-bad.test', 'buyer@test', ['buyer@example.test']]) invalid({ email })
  for (const shipping_methods of [[], null, [{}], [{ shipping_option_id: '  ' }]]) invalid({ shipping_methods })
  for (const key of ['shipping_address', 'billing_address'] as const) {
    invalid({ [key]: null })
    for (const country_code of ['us', 'CA']) {
      for (const field of ['first_name', 'last_name', 'country_code', 'address_1', 'city', 'phone', 'province', 'postal_code']) {
        for (const value of [null, '  ', 123]) invalid({ [key]: { ...cart[key], country_code, [field]: value } })
      }
    }
    requirePaymentDetails({ ...cart, [key]: { ...cart[key], country_code: 'hk', postal_code: '', province: '' } })
  }
})

test('managed and native cart payment routes return 400 before any attempt, workflow or gateway call', async t => {
  const previous = process.env
  const url = 'postgres://checkout-validation-fixture'
  process.env = { ...previous, DATABASE_URL: url, COOKIE_SECRET: 'fixture' }
  t.after(() => { process.env = previous })
  const lock = new URL(url)
  lock.searchParams.set('application_name', 'd4u_storefront_locks')
  const cart = saleCart()
  const sql = async (query: string) => {
    if (query.includes('FROM cart_payment_collection')) return { rows: [{ cart_id: cart.id }] }
    if (query.includes('WHERE c.id=$1')) return { rows: [cart] }
    if (query.includes('to_regclass')) return {rows:[]}
    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(query)) return { rows: [], command:query }
    if (/lock|unlock/i.test(query)) return { rows: [] }
    throw new Error('Unexpected checkout SQL ' + query)
  }
  t.mock.method(database(url), 'query', sql)
  t.mock.method(database(lock.href), 'connect', async () => ({ query: sql, release() {} }))
  let unexpected = 0
  const scope = { resolve: (name: string) => {
    if (name !== 'query') unexpected++
    return { graph: async ({ entity }) => {
      if (entity !== 'cart') unexpected++
      return { data: [cart] }
    } }
  } }
  for (const provider_id of ['pp_paypal_paypal', 'pp_oceanpayment_oceanpayment', 'pp_oceanpayment-applepay_oceanpayment',
    'pp_oceanpayment-klarna_oceanpayment', 'pp_oceanpayment-afterpay_oceanpayment']) {
    const req: any = { scope, headers: {}, publishable_key_context: { sales_channel_ids: ['channel'] },
      get: key => key === 'idempotency-key' ? 'fixture' : undefined,
      body: { cart_id: cart.id, cart_revision: 'revision', provider_id } }
    for (const route of [create, collection, session, update, complete]) {
      req.params = { id: route === complete ? cart.id : 'pc', session_id: 'session' }
      const res: any = { setHeader() {}, status(n) { this.code = n; return this }, json(body) { this.body = body } }
      cart.billing_address.postal_code = ' '
      await route(req, res)
      assert.equal(res.code, 400)
      assert.deepEqual(res.body, { code: 'CART_INCOMPLETE' })
    }
  }
  assert.equal(unexpected, 0)
})

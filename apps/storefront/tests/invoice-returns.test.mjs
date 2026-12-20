import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import express from 'express'
import { mountInvoiceRoutes } from '../src/invoice-routes.mjs'

const legacy = '/payit/200028/mo_test123'
const unified = '/pay/inv_4acc.abcdefghijklmnopqrstuvwx'

async function paidInvoice(t, paymentPath) {
  const app = express()
  mountInvoiceRoutes(app, {
    medusa: async route => {
      assert.equal(route, '/store/invoices/200028')
      return { invoice: {
        display_id: 200028, status: 'paid', payment_path: paymentPath,
        amount: 10, currency_code: 'usd', items: [{ title: 'Ring', quantity: 1, unit_price: 10 }],
      } }
    },
  })
  const server = app.listen(0, '127.0.0.1')
  t.after(() => new Promise(resolve => server.close(resolve)))
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return path => fetch(origin + path, { redirect: 'manual' })
}

test('Paid legacy returns redirect directly to the unified web receipt', async t => {
  const get = await paidInvoice(t, unified)
  for (const path of [
    legacy + '?payment_return=1',
    legacy + '/thank-you',
    '/checkout/order-pay/200028/?key=' + 'a'.repeat(64) + '&payment_return=1',
  ]) {
    const response = await get(path)
    assert.equal(response.status, 302)
    assert.equal(response.headers.get('location'), unified)
    assert.match(response.headers.get('cache-control'), /no-store/)
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  }
})

test('A paid invoice with a payit path still redirects to and renders its thank-you page', async t => {
  const get = await paidInvoice(t, legacy)
  const response = await get(legacy + '?payment_return=1')
  assert.equal(response.status, 302)
  assert.equal(response.headers.get('location'), legacy + '/thank-you')
  const receipt = await get(legacy + '/thank-you')
  assert.equal(receipt.status, 200)
  assert.match(await receipt.text(), /<h1>Order received<\/h1>/)
})

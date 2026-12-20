import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { PGlite } from '@electric-sql/pglite'
import { subscribeToInvoicePayment } from '../src/lib/invoice-payment-events'

test('Invoice payment notifications reach only matching streams after commit and stop on unsubscribe', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  // Bridge the listener to an in-memory database. No native table triggers are needed.
  t.mock.method(Client.prototype, 'connect', async () => {})
  t.mock.method(Client.prototype, 'end', async () => {})
  let listener!: Client
  t.mock.method(Client.prototype, 'query', async function (this: Client, sql: string) {
    assert.equal(sql, 'LISTEN d4u_invoice_payment')
    listener = this
    await db.listen('d4u_invoice_payment', payload => {
      this.emit('notification', { channel: 'd4u_invoice_payment', payload })
    })
  })
  const received: string[] = []
  const subscribe = (id: string) => subscribeToInvoicePayment('postgres://invoice-fixture', id, {
    changed: () => received.push(id),
    disconnected: () => received.push('closed:' + id),
  })
  const unsubscribe = await subscribe('invoice-a')
  await subscribe('invoice-b')
  const notify = "SELECT pg_notify('d4u_invoice_payment','invoice-a')"
  await db.exec('BEGIN; ' + notify)
  assert.deepEqual(received, [])
  await db.exec('ROLLBACK')
  assert.deepEqual(received, [])
  await db.exec('BEGIN; ' + notify)
  assert.deepEqual(received, [])
  await db.exec('COMMIT')
  assert.deepEqual(received, ['invoice-a'])
  unsubscribe()
  await db.exec(notify)
  listener.emit('end')
  assert.deepEqual(received, ['invoice-a','closed:invoice-b'])
})

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('Capture, refund and invoice attempt updates notify only after commit', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      CREATE TABLE payment_collection (id text PRIMARY KEY, captured_amount numeric, refunded_amount numeric);
      INSERT INTO payment_collection VALUES ('invoice-a', NULL, NULL), ('invoice-b', NULL, NULL);
      CREATE TABLE d4u_content_record (key text PRIMARY KEY, payload jsonb);
      CREATE TABLE payment_session (id text PRIMARY KEY, payment_collection_id text, data jsonb, deleted_at timestamptz);
      INSERT INTO payment_session VALUES ('session-a','invoice-a','{"invoice_number":200028}',NULL), ('cart-a','cart','{}',NULL);
    `)
    const sql = readFileSync(resolve(__dirname, '../../../scripts/sql/invoice-payment-events.sql'), 'utf8')
    await db.exec(sql)
    await db.exec(sql)

    const received: string[] = []
    await db.listen('d4u_invoice_payment', id => received.push(id))
    await db.exec(`BEGIN; UPDATE payment_collection SET captured_amount = 0.01 WHERE id = 'invoice-a';`)
    assert.deepEqual(received, [])
    await db.exec('ROLLBACK;')

    await db.exec(`BEGIN; UPDATE payment_collection SET captured_amount = 0.01 WHERE id = 'invoice-a';`)
    assert.deepEqual(received, [])
    await db.exec('COMMIT;')
    await db.exec(`UPDATE payment_collection SET captured_amount = 0.01 WHERE id = 'invoice-a';`)
    assert.deepEqual(received, ['invoice-a'])
    await db.exec(`UPDATE payment_collection SET refunded_amount = 0.01 WHERE id = 'invoice-a';`)
    await db.exec(`INSERT INTO d4u_content_record VALUES ('paypal-receipt:session-a','{"status":"pending","reason":"ECHECK"}'),
      ('ocean-receipt:cart-a','{"payment_status":"0"}');`)
    await db.exec(`UPDATE d4u_content_record SET payload='{"status":"failed"}' WHERE key='paypal-receipt:session-a';`)
    await db.exec(`UPDATE d4u_content_record SET payload=payload WHERE key='paypal-receipt:session-a';`)
    assert.deepEqual(received, ['invoice-a','invoice-a','invoice-a','invoice-a'])
  } finally {
    await db.close()
  }
})

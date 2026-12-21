import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { paymentRequests } from '../src/modules/customer-account/payment-requests'

test('only the owner sees staff requests, live links and actual settled amounts', async t => {
  const pg = new PGlite()
  t.after(() => pg.close())
  await pg.exec(`CREATE TABLE d4u_custom_payment_card (
    id text PRIMARY KEY, customer_id text, source text, status text, card_no text, access_token text,
    created_at timestamptz DEFAULT now(), deleted_at timestamptz, expires_at timestamptz,
    items_json jsonb DEFAULT '[{"custom_order_no":"CO-1"},{"bill_no":"SHIP-2"}]', receipt_json jsonb,
    currency_code text DEFAULT 'usd', total_amount_cents numeric DEFAULT 12000);
    INSERT INTO d4u_custom_payment_card (id, customer_id, source, status, card_no, access_token) VALUES
    ('1','me','admin_workbench','open','A','live'),
    ('2','me','crm_inbox','paid','B','captured'),
    ('3','me','crm_inbox','open','C','stale'),
    ('4','other','admin_workbench','open','D','private'),
    ('5','me','storefront_self_serve','open','E','deposit'),
    ('6','me','admin_workbench','cancelled','F','closed'),
    ('7','me','admin_workbench','open','G','removed');
    UPDATE d4u_custom_payment_card SET deleted_at=now() WHERE id='7';
    UPDATE d4u_custom_payment_card SET expires_at=now()-interval '1 hour' WHERE id='3';
    UPDATE d4u_custom_payment_card SET receipt_json='{"card":{"settled_total_cents":9000,
      "settled_items":[{"custom_order_no":"CO-1"}]}}' WHERE id='2';`)
  const first = await paymentRequests(pg,'me',2,0)
  assert.equal(first.count,4)
  assert.deepEqual(first.requests.map(r=>r.card_no),['A','B'])
  assert.equal(first.requests[0].payment_path,'/pay/live')
  assert.deepEqual(first.requests[0].references,['CO-1','SHIP-2'])
  assert.equal(first.requests[1].amount_cents,9000)
  assert.deepEqual(first.requests[1].references,['CO-1'])
  const last = await paymentRequests(pg,'me',2,2)
  assert.deepEqual(last.requests.map(r=>r.status),['expired','cancelled'])
  assert.doesNotMatch(JSON.stringify([first,last]), /captured|stale|private|deposit|closed|removed/)
  assert.deepEqual((await paymentRequests(pg,'unknown')).requests,[])
})

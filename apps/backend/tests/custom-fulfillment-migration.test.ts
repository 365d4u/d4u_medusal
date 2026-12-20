import { Migration20261220090000 } from '../src/modules/customization/migrations/Migration20261220090000'
import { Migration20261217093605 } from '../src/modules/customization/migrations/Migration20261217093605'
import assert from 'node:assert/strict'
import { Migration20261209000000 } from '../src/modules/customization/migrations/Migration20261209000000'
import { Migration20261209000001 } from '../src/modules/customization/migrations/Migration20261209000001'
import { Migration20261209082011 } from '../src/modules/customization/migrations/Migration20261209082011'
import { Migration20261209093345 } from '../src/modules/customization/migrations/Migration20261209093345'
import { Migration20261210091500 } from '../src/modules/customization/migrations/Migration20261210091500'
import { Migration20261210153000 } from '../src/modules/customization/migrations/Migration20261210153000'
import { Migration20261213030000 } from '../src/modules/customization/migrations/Migration20261213030000'
import { Migration20261214030000 } from '../src/modules/customization/migrations/Migration20261214030000'
import { Migration20261215081443 } from '../src/modules/customization/migrations/Migration20261215081443'
import { customizationCatalog, verifyCheckoutCatalog } from './checkout-catalog'
import { PGlite } from '@electric-sql/pglite'
import { Client } from 'pg'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Connection } from '../src/modules/customization/store'

async function verifyMigrations(db: Connection) {
  const apply = async (Migration: typeof Migration20261210091500, direction: 'up' | 'down') => {
    const migration = new Migration(null!, null!)
    await migration[direction]()
    await db.query('BEGIN')
    try {
      for (const query of migration.getQueries()) await db.query(String(query))
      await db.query('COMMIT')
    } catch (error) { await db.query('ROLLBACK'); throw error }
  }
  for (const migration of [Migration20261209000000, Migration20261209000001, Migration20261209082011, Migration20261209093345])
    await apply(migration, 'up')
  const v4 = await customizationCatalog(db)
  await db.query(`INSERT INTO d4u_custom_order
    (id,order_no,status,current_stage,stage_started,customer_id,customer_email,title,product_id,variant_id,sku,product_classification,
      product_total_cents,threshold_policy_code,threshold_policy_snapshot_json,spec_json,staff_id)
    VALUES ('co_1','CO_1','active',4,true,'c','c@example.test','Item','p','v','sku','physical_custom_jewelry',100,'b','{}','{"note":"old"}','s')`)
  await db.query(`INSERT INTO d4u_custom_artifact (id,custom_order_id,stage,kind,url,title,media_urls,uploaded_by_staff_id,review_json)
    VALUES ('a','co_1',1,'other','https://example.test','Artifact','[]','s','{"decision":"revision_requested","acted_by_staff_id":"s","evidence_note":"Resize"}')`)
  await db.query(`INSERT INTO d4u_custom_outbox_event (id,event_key,aggregate_type,aggregate_id,event_type,payload_json,next_retry_at,status,attempts)
    VALUES ('e','k','custom_order','co_1','custom_order.promoted','{}',now(),'delivered',1)`)
  await apply(Migration20261210091500, 'up')
  assert.deepEqual((await db.query('SELECT review_status,review_channel,reviewed_by,review_note FROM d4u_custom_artifact')).rows,
    [{ review_status: 'revision_requested', review_channel: 'staff_proxy', reviewed_by: 's', review_note: 'Resize' }])
  assert.deepEqual((await db.query('SELECT delivery_channel,status,attempts FROM d4u_custom_outbox_event')).rows,
    [{ delivery_channel: 'webhook', status: 'delivered', attempts: 1 }])
  await db.query(`UPDATE d4u_custom_order SET shipping_carrier='Courier',tracking_number='123',shipped_at=now(),shipped_by='s',status='shipped'`)
  await db.query(`INSERT INTO d4u_custom_outbox_event (id,event_key,aggregate_type,aggregate_id,event_type,payload_json,next_retry_at,status,attempts,delivery_channel)
    VALUES ('mq','k','custom_order','co_1','custom_order.promoted','{}',now(),'pending',2,'amqp'),
           ('mail','k','custom_order','co_1','custom_order.payment_recorded','{}',now(),'delivered',1,'customer_email')`)
  const deliveries = async () => (await db.query('SELECT * FROM d4u_custom_outbox_event ORDER BY id')).rows
  const before = await deliveries()
  const shipped = (await db.query('SELECT * FROM d4u_custom_order')).rows
  const v5 = await customizationCatalog(db)
  await apply(Migration20261210091500, 'down')
  assert.deepEqual(await customizationCatalog(db), v4)
  assert.deepEqual((await db.query('SELECT id FROM d4u_custom_outbox_event WHERE deleted_at IS NULL')).rows, [{ id: 'e' }])
  assert.equal((await db.query('SELECT status FROM d4u_custom_order')).rows[0].status, 'completed')
  await apply(Migration20261210091500, 'up')
  assert.deepEqual(await customizationCatalog(db), v5)
  assert.deepEqual(await deliveries(), before)
  // PostgreSQL drivers expose timestamptz as millisecond-precision Date objects.
  assert.deepEqual((await db.query('SELECT * FROM d4u_custom_order')).rows, shipped)
  await apply(Migration20261210153000, 'up')
  const upgraded = await customizationCatalog(db)
  await db.query("INSERT INTO d4u_crm_contact_link(id,crm_contact_id,customer_id) VALUES ('link','crm','customer')")
  await assert.rejects(db.query("INSERT INTO d4u_crm_contact_link(id,crm_contact_id,customer_id) VALUES ('another','crm','other')"), { code: '23505' })
  await db.query("UPDATE d4u_crm_contact_link SET deleted_at=now() WHERE id='link'")
  await db.query("INSERT INTO d4u_crm_contact_link(id,crm_contact_id,customer_id) VALUES ('replacement','crm','other')")
  await db.query("UPDATE d4u_crm_contact_link SET crm_channel='chat',last_conversation_id='B' WHERE id='replacement'")
  await db.query(`UPDATE d4u_custom_order SET crm_contact_id='order-contact',crm_channel='chat',
    crm_conversation_id='A',source='crm_inbox',crm_agent_id='order-agent'`)
  await db.query(`INSERT INTO d4u_custom_payment_card (id,card_no,access_token,customer_id,customer_email,currency_code,
    total_amount_cents,ocean_over_limit,items_json,created_by_staff_id,raw_total_amount_cents,
    crm_contact_id,crm_channel,crm_conversation_id,source,crm_agent_id)
    VALUES ('card','CARD','fixture','customer','c@example.test','usd',100,false,'[]','s','{}','crm','chat','B','crm_inbox','card-agent')`)
  const hash = createHash('sha256').update('issued-before-rollback').digest('hex')
  await db.query(`INSERT INTO d4u_custom_payment_intent (id,intent_no,target_type,payment_card_id,customer_id,customer_email,
    currency_code,amount_cents,payment_provider,payment_mode,payment_method,selected_order_ids_json,amount_overrides_json,
    order_versions_json,return_path,request_fingerprint,idempotency_key,payment_config_version,expires_at,raw_amount_cents,return_token_hash)
    VALUES ('intent','PI','payment_card','card','customer','c@example.test','usd',100,'paypal_ppcp','online','paypal',
    '[]','{}','{}','/pay/return','fp','key',1,now(),'{}',$1)`, [hash])
  const checkoutData = async () => Promise.all(['d4u_crm_contact_link','d4u_custom_order','d4u_custom_payment_card','d4u_custom_payment_intent']
    .map(async table => (await db.query('SELECT * FROM ' + table + ' ORDER BY id')).rows))
  const issued = await checkoutData()
  await apply(Migration20261210153000, 'down')
  assert.deepEqual(await customizationCatalog(db), v5)
  assert.deepEqual((await db.query('SELECT * FROM d4u_custom_order')).rows, shipped)
  await apply(Migration20261210153000, 'up')
  assert.deepEqual(await customizationCatalog(db), upgraded)
  assert.deepEqual(await checkoutData(), issued)
  assert.deepEqual((await db.query('SELECT id FROM d4u_custom_payment_intent WHERE return_token_hash=$1', [hash])).rows, [{ id: 'intent' }])
  assert.equal((await db.query("SELECT to_regclass('d4u_checkout_v6_rollback') AS archive")).rows[0].archive, null)
  await apply(Migration20261213030000,'up')
  await apply(Migration20261214030000,'up')
  await db.query("INSERT INTO d4u_order_settlement VALUES ('test','order',2,false)")
  await apply(Migration20261214030000,'down')
  await apply(Migration20261214030000,'up')
  assert.equal((await db.query('SELECT settlement_sequence FROM d4u_order_settlement')).rows[0].settlement_sequence,2)
  await apply(Migration20261215081443,'up')
  await apply(Migration20261215081443,'up')
  await apply(Migration20261217093605,'up')
  await apply(Migration20261217093605,'up')
  await db.query(`INSERT INTO d4u_custom_product_spec
    (id, product_id, pricing_mode, deposit_cents, self_serve_deposit_enabled, deleted_at) VALUES
    ('a','a','custom_quote',5000,false,null), ('b','b','standard',5000,true,null),
    ('c','c','custom_quote',null,true,null), ('d','d','custom_quote',0,true,null),
    ('e','e','custom_quote',-1,false,null), ('f','f','custom_quote',5000,false,now())`)
  const specs = async () => (await db.query('SELECT * FROM d4u_custom_product_spec ORDER BY id')).rows
  await apply(Migration20261220090000, 'up')
  const migrated = await specs()
  assert.deepEqual(migrated.map(s => s.self_serve_deposit_enabled), [true,false,false,false,false,false])
  await apply(Migration20261220090000, 'up')
  assert.deepEqual(await specs(), migrated)
  await verifyCheckoutCatalog(db)
}

test('V5 and V6 migrate up/down/up, preserve earlier fulfillment data and match every model column, constraint and index', async t => {
  if (!process.env.CUSTOM_MIGRATION_TEST_PG_URL) {
    const db = new PGlite()
    t.after(() => db.close())
    return verifyMigrations(db)
  }
  const db = new Client({ connectionString: process.env.CUSTOM_MIGRATION_TEST_PG_URL })
  await db.connect()
  const schema = 'phase4a_' + randomUUID().replace(/-/g, '')
  try {
    await db.query('CREATE SCHEMA ' + schema)
    await db.query('SET search_path TO ' + schema)
    await verifyMigrations(db)
  } finally {
    await db.query('DROP SCHEMA ' + schema + ' CASCADE')
    await db.end()
  }
})

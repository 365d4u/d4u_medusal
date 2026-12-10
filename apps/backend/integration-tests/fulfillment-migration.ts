import assert from 'node:assert/strict'
import { Migration20261209000000 } from '../src/modules/customization/migrations/Migration20261209000000'
import { Migration20261209000001 } from '../src/modules/customization/migrations/Migration20261209000001'
import { Migration20261209082011 } from '../src/modules/customization/migrations/Migration20261209082011'
import { Migration20261209093345 } from '../src/modules/customization/migrations/Migration20261209093345'
import { Migration20261210091500 } from '../src/modules/customization/migrations/Migration20261210091500'
import { customizationCatalog, verifyCustomizationCatalog } from './customization-catalog'
import type { Connection } from '../src/modules/customization/store'

export async function verifyFulfillmentMigration(db: Connection) {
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
  await verifyCustomizationCatalog(db)
}

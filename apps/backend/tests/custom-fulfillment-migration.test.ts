import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { verifyFulfillmentMigration } from '../integration-tests/fulfillment-migration'

test('V5 migrations round-trip the v4 catalog and preserve historical reviews, webhook status and closed shipment audit', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await verifyFulfillmentMigration(db)
})

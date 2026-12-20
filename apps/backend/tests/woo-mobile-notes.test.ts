import { runMobileRoute } from './woo-mobile-fixture'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { GET } from '../src/api/wp-json/wc/v3/orders/[id]/notes/route'
import { issueWooMobilePassword } from '../src/compat/woo-mobile/auth'
import { database } from '../src/modules/payment-shared/security'

test('order notes follow staff order access while draft aliases stay private', async t => {
  const env = {...process.env}
  Object.assign(process.env, {
    WOO_MOBILE_ENABLED: 'true', STAFF_ACCESS_ENABLED: 'false', DATABASE_URL: 'postgres://fixture-notes',
  })
  const db = new PGlite()
  t.after(async () => {
    await db.close()
    for (const key of ['WOO_MOBILE_ENABLED', 'STAFF_ACCESS_ENABLED', 'DATABASE_URL']) {
      if (env[key] === undefined) delete process.env[key]
      else process.env[key] = env[key]
    }
  })
  await db.exec(`CREATE TABLE "user"(id text PRIMARY KEY, email text, first_name text, last_name text, deleted_at timestamptz);
    CREATE TABLE "order"(id text PRIMARY KEY, display_id integer, metadata jsonb, deleted_at timestamptz, is_draft_order boolean default false, created_at timestamptz);
    CREATE TABLE order_payment_collection(order_id text, payment_collection_id text, deleted_at timestamptz);
    CREATE TABLE payment_collection(id text, amount numeric, currency_code text, deleted_at timestamptz);
    CREATE TABLE payment(id text, payment_collection_id text, provider_id text, captured_at timestamptz, deleted_at timestamptz);
    CREATE TABLE payment_session(id text, payment_collection_id text, provider_id text, data jsonb, deleted_at timestamptz);
    CREATE TABLE d4u_custom_order(medusa_order_id text, deleted_at timestamptz);
    CREATE TABLE d4u_content_record(id text PRIMARY KEY, key text UNIQUE, payload jsonb, created_at timestamptz, updated_at timestamptz, deleted_at timestamptz);
    INSERT INTO "user"(id,email) VALUES ('staff-a','staff-a@example.invalid');
    INSERT INTO "order" VALUES
      ('own-order',210001,'{"woo_mobile_staff_id":"staff-a","woo_mobile_draft_id":"4000000000000001"}',NULL),
      ('other-order',210002,'{"woo_mobile_staff_id":"staff-b","woo_mobile_draft_id":"4000000000000002"}',NULL),
      ('unassigned-order',210003,'{}',NULL),
      ('custom-order',210004,'{"woo_mobile_staff_id":"staff-a"}',NULL);
    INSERT INTO d4u_custom_order VALUES ('custom-order',NULL);
    INSERT INTO d4u_content_record(id,key,payload) VALUES
      ('own','woo-mobile-order:4000000000000001','{"actor":"staff-a","phase":"issued","number":210001,"amount":{"note":"Private buyer message"}}'),
      ('other','woo-mobile-order:4000000000000002','{"actor":"staff-b","phase":"issued","number":210002}'),
      ('draft','woo-mobile-order:4000000000000003','{"actor":"staff-a","phase":"draft"}');`)
  t.mock.method(database(process.env.DATABASE_URL!), 'query', (sql: string, args: any[]) => db.query(sql, args))
  const staff = { id:'staff-a', email:'staff-a@example.invalid', first_name:'', last_name:'' }
  const device = await issueWooMobilePassword(staff, 'Android fixture')
  const basic = 'Basic ' + Buffer.from(staff.email + ':' + device.password).toString('base64')
  const get = (id: string, authorization?: string) =>
    runMobileRoute(GET, { params: {id}, headers: {authorization} })
  for (const id of ['210001','210002','210003','4000000000000001','4000000000000003']) {
    const res = await get(id, basic)
    assert.equal(res.code, 200)
    assert.deepEqual(res.body, [])
  }
  assert.equal((await get('210001')).code, 401)
  for (const id of ['4000000000000002','210004','999','bad']) {
    assert.equal((await get(id, basic)).code, 404)
  }
  process.env.STAFF_ACCESS_ENABLED='true'
  await db.exec(`INSERT INTO d4u_content_record(id,key,payload) VALUES
    ('grant','staff:staff-a','{"enabled":true,"pages":["invoices"],"create_invoices":true}')`)
  assert.equal((await get('210001',basic)).code, 200)
  assert.equal((await get('210002',basic)).code, 404)
  await db.exec('UPDATE "order" SET deleted_at=now() WHERE display_id=210001')
  assert.equal((await get('210001', basic)).code, 404)
  assert.equal((await get('4000000000000001', basic)).code, 404)
})

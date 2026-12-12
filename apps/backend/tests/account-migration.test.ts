import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { Client } from 'pg'
import { randomUUID } from 'node:crypto'
import { Migration20261212200000 as V10 } from '../src/modules/customer-account/migrations/Migration20261212200000'
import { accountSchemaV8 } from '../src/modules/customer-account/schema-v8'
import { Migration20261210210000 as V8 } from '../src/modules/customer-account/migrations/Migration20261210210000'
import { Migration20261210170000 as V7 } from '../src/modules/customer-account/migrations/Migration20261210170000'
import type { Connection } from '../src/modules/customization/store'
import snapshot from '../src/modules/customer-account/migrations/.snapshot-customer-account.json'
import { accountSchemaV7 } from '../src/modules/customer-account/schema-v7'

async function verify(db: Connection) {
  async function apply(direction: 'up'|'down', Migration = V7) {
    const m = new Migration(null!,null!)
    await m[direction]()
    await db.query('BEGIN')
    try {
      for (const sql of m.getQueries()) await db.query(String(sql))
      await db.query('COMMIT')
    } catch (error) { await db.query('ROLLBACK'); throw error }
  }
  const tables = ['d4u_customer_credential_state','d4u_customer_auth_mail_outbox','d4u_customer_auth_identity','d4u_customer_auth_otp','d4u_customer_refresh_session']
  async function catalog(c: Connection) {
    const rows = async (sql: string) => (await c.query(sql+' ORDER BY 1,2')).rows
    return {
      columns:await rows(`SELECT table_name,column_name,udt_name,column_default,is_nullable FROM information_schema.columns
        WHERE table_schema=current_schema() AND starts_with(table_name,'d4u_customer_')`),
      indexes:await rows(`SELECT tablename,indexname,replace(indexdef,quote_ident(current_schema())||'.','') AS definition
        FROM pg_indexes WHERE schemaname=current_schema() AND starts_with(tablename,'d4u_customer_')`),
      checks:await rows(`SELECT cl.relname,c.conname,pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c
        JOIN pg_class cl ON cl.oid=c.conrelid WHERE c.connamespace=current_schema()::regnamespace
        AND starts_with(cl.relname,'d4u_customer_') AND c.contype IN ('c','p','u')`),
    }
  }
  const values = () => Promise.all(tables.map(t=>db.query('SELECT * FROM '+t+' ORDER BY 1').then(r=>r.rows)))
  await apply('up')
  const v7 = await catalog(db)
  await apply('up',V8)
  const baseline = await catalog(db)
  const lite = new PGlite()
  try {
    for (const sql of [...accountSchemaV7,...accountSchemaV8]) await lite.query(sql)
    assert.deepEqual(await catalog(lite),baseline)
    await apply('up',V10)
    const v10 = await catalog(db)
    await db.query("INSERT INTO d4u_customer_google_challenge(token_hash,nonce_hash,expires_at) VALUES ('t','n',now())")
    await db.query("INSERT INTO d4u_customer_auth_mail_outbox(id,purpose,email_normalized,status,expires_at) VALUES ('skip','password_reset','none','skipped',now())")
    await apply('up',V10)
    await apply('down',V10)
    assert.deepEqual(await catalog(db),baseline)
    await apply('up',V10)
    assert.deepEqual(await catalog(db),v10)
    assert.equal((await db.query("SELECT nonce_hash FROM d4u_customer_google_challenge WHERE token_hash='t'")).rows[0].nonce_hash,'n')
    assert.equal((await db.query("SELECT status FROM d4u_customer_auth_mail_outbox WHERE id='skip'")).rows[0].status,'skipped')
    await apply('down',V10)
    await lite.query('CREATE SCHEMA model')
    await lite.query('SET search_path TO model')
    for (const table of snapshot.tables) {
      const columns = Object.values(table.columns).map(c => c.name+' '+c.type+(c.nullable ? '' : ' NOT NULL')+
        (c.default == null ? '' : ' DEFAULT '+c.default))
      await lite.query('CREATE TABLE '+table.name+' ('+columns.join(',')+')')
      for (const check of table.checks) await lite.query('ALTER TABLE '+table.name+' ADD CONSTRAINT '+check.name+' '+check.definition)
      for (const idx of table.indexes) {
        const keys = '('+idx.columnNames.join(',')+')'
        if ('expression' in idx && idx.expression) await lite.query(idx.expression)
        else if (idx.primary) await lite.query('ALTER TABLE '+table.name+' ADD PRIMARY KEY '+keys)
        else await lite.query('CREATE INDEX '+idx.keyName+' ON '+table.name+keys)
      }
    }
    assert.deepEqual(await catalog(lite),v10,'Generated Medusa model and V10 migration catalogs differ')
  } finally { await lite.close() }
  await db.query("INSERT INTO d4u_customer_auth_identity(id,customer_id,provider,provider_subject,email_normalized) VALUES ('i','c','google','s','e')")
  await db.query("INSERT INTO d4u_customer_auth_otp(id,email_normalized,purpose,code_hash,expires_at,consumed_at) VALUES ('o','e','login','hash',now(),now())")
  await db.query("INSERT INTO d4u_customer_refresh_session(id,customer_id,family_id,token_hash,revoked_at,deleted_at) VALUES ('s','c','f','hash',now(),now())")
  await db.query("INSERT INTO d4u_customer_credential_state(customer_id,password_verified_source,wp_password_retired_at,session_version,tokens_revoked_before) VALUES ('c','account_verified',now(),5,now())")
  await db.query("INSERT INTO d4u_customer_auth_mail_outbox(id,purpose,email_normalized,payload_ciphertext,expires_at) VALUES ('m','password_reset','x@example.test','opaque',now()+interval '10 minutes')")
  await db.query("INSERT INTO d4u_customer_refresh_session(id,customer_id,family_id,token_hash,device_id_hash,rotation_receipt_ciphertext,rotated_at,rotation_grace_until) VALUES ('r','c','f2','hash2','device','receipt',now(),now()+interval '5 seconds')")
  const before = await values()
  await apply('down',V8)
  assert.ok((await db.query("SELECT count(*) FROM d4u_customer_v8_rollback")).rows[0].count)
  for (const table of tables.slice(0,2)) assert.equal((await db.query('SELECT to_regclass($1) AS t',[table])).rows[0].t,null)
  await apply('down')
  for (const table of tables.slice(2)) assert.equal((await db.query('SELECT to_regclass($1) AS t',[table])).rows[0].t,null)
  await apply('up')
  assert.deepEqual((await catalog(db)).columns.filter(c=>c.table_name!=='d4u_customer_v8_rollback'),v7.columns)
  await apply('up',V8)
  assert.deepEqual(await catalog(db),baseline)
  assert.deepEqual(await values(),before)
  assert.equal((await db.query("SELECT to_regclass('d4u_customer_v7_rollback') AS archive")).rows[0].archive,null)
  console.log('V7 and V8 catalog and data round trip:',baseline.columns.length,'columns,',baseline.indexes.length,'indexes,',baseline.checks.length,'constraints.')
}
test('incremental V7, V8 and V10 migrations preserve credentials, tombstones, revocation state and exact catalog on up/down/up',async t=>{
  const url = process.env.ACCOUNT_TEST_PG_URL
  if (!url) {
    const db = new PGlite()
    t.after(()=>db.close())
    return verify(db)
  }
  assert.equal(new URL(url).hostname,'127.0.0.1')
  const db = new Client({connectionString:url})
  await db.connect()
  const schema = 'account_test_'+randomUUID().replace(/-/g,'')
  try {
    await db.query('CREATE SCHEMA '+schema)
    await db.query('SET search_path TO '+schema)
    await verify(db)
  } finally {
    await db.query('DROP SCHEMA '+schema+' CASCADE')
    await db.end()
  }
})

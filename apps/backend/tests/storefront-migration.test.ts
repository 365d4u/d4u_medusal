import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { Pool } from 'pg'
import type { Connection } from '../src/modules/customization/store'
import { migrateV9,migrateCheckout,saleCart } from './storefront-fixture'
import { reserveSales } from '../src/modules/storefront-checkout/holds'
import snapshot from '../src/modules/storefront-checkout/migrations/.snapshot-storefront-checkout.json'

async function migrationRoundTrip(db: Connection) {
  const values=async()=>Promise.all(snapshot.tables.map(t=>db.query('SELECT * FROM '+t.name+' ORDER BY 1').then(r=>r.rows)))
  await migrateV9(db,'up')
  await migrateCheckout(db,'up')
  for (const t of snapshot.tables) {
    const {rows}=await db.query('SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=$1',[t.name])
    assert.deepEqual(rows.map(r=>r.column_name).sort(),Object.keys(t.columns).sort())
    const indexes=await db.query('SELECT indexname FROM pg_indexes WHERE schemaname=current_schema() AND tablename=$1',[t.name])
    assert.deepEqual(indexes.rows.map(r=>r.indexname).sort(),t.indexes.map(i=>i.keyName).sort())
  }
  await db.query(`INSERT INTO d4u_storefront_checkout_attempt(id,attempt_ref,capability_hash,idempotency_key,idempotency_aliases,
    fingerprint_hash,cart_id,cart_revision,provider_id,return_profile,amount_major,currency_code,state,action_ciphertext,expires_at,deleted_at)
    VALUES('a','chk_a','hash','key','["alias"]','f','cart','r','p','next_storefront','10.20','usd','verifying','ciphertext',now(),now())`)
  await db.query("INSERT INTO d4u_catalog_sale_hold(id,product_id,variant_id,sale_version,cart_id,attempt_id,quantity,status,expires_at) VALUES('h','prod','var','version','cart','a',1,'held',now())")
  const before=await values()
  await migrateCheckout(db,'down')
  await migrateV9(db,'down')
  assert.equal((await db.query('SELECT count(*) AS n FROM d4u_storefront_v9_rollback')).rows[0].n.toString(),'2')
  await migrateV9(db,'up')
  await migrateCheckout(db,'up')
  assert.deepEqual(await values(),before)
  await assert.rejects(db.query("UPDATE d4u_catalog_sale_hold SET status='broken'"))
  await assert.rejects(db.query("INSERT INTO d4u_catalog_sale_hold SELECT 'other',product_id,variant_id,sale_version,cart_id,attempt_id,quantity,status,expires_at,created_at,updated_at,deleted_at FROM d4u_catalog_sale_hold"))
}
async function nativeTables(db: Connection) {
  for(const sql of [
    'CREATE TABLE product(id text PRIMARY KEY,metadata jsonb,deleted_at timestamptz)',
    'CREATE TABLE product_variant(id text PRIMARY KEY,metadata jsonb,deleted_at timestamptz)',
    'CREATE TABLE order_cart(cart_id text,order_id text,deleted_at timestamptz)',
    'CREATE TABLE d4u_content_record(id text,key text,deleted_at timestamptz)',
    `INSERT INTO product VALUES('prod','{"legacy":{"seckill":{"enabled":true,"price":10,"total":1}}}',NULL)`,
    `INSERT INTO product_variant VALUES('var','{"catalog_pricing":{"regular_price":20}}',NULL)`,
  ]) await db.query(sql)
}
type Tx = <T>(run:(db:Connection)=>Promise<T>)=>Promise<T>
async function compete(db:Connection,transaction:Tx) {
  const claim=(id:string)=>transaction(tx=>reserveSales(tx,saleCart(id),id,new Date(Date.now()+60000)))
  const outcomes=await Promise.allSettled([claim('one'),claim('two')])
  assert.equal(outcomes.filter(o=>o.status==='fulfilled').length,1)
  assert.equal((outcomes.find(o=>o.status==='rejected') as PromiseRejectedResult).reason.code,'SALE_QUOTA_EXHAUSTED')
  const winner=(await db.query("SELECT attempt_id FROM d4u_catalog_sale_hold WHERE status='held' AND attempt_id IN ('one','two')")).rows[0].attempt_id
  await claim(winner)
  await db.query("UPDATE d4u_catalog_sale_hold SET expires_at=now()-interval '1 second' WHERE attempt_id=$1",[winner])
  await claim('third')
  await db.query("UPDATE d4u_catalog_sale_hold SET status='released' WHERE attempt_id='third'")
  await claim('fourth')
  await db.query("UPDATE d4u_catalog_sale_hold SET status='converted' WHERE attempt_id='fourth'")
  await assert.rejects(claim('no-double-count'),{code:'SALE_QUOTA_EXHAUSTED'})
}
test('V9 and V11 PGlite up/down/up preserves data including tombstones and ciphertext, and the last allocation has a single winner',async()=>{
  const pg=new PGlite()
  try {
    await migrationRoundTrip(pg);await nativeTables(pg)
    await compete(pg,fn=>pg.transaction(fn))
  } finally {await pg.close()}
})
if (process.env.STOREFRONT_TEST_PG_URL) test('V9 and V11 isolated PostgreSQL 17.11 round trip and independent concurrent transactions',async()=>{
  const url=new URL(process.env.STOREFRONT_TEST_PG_URL!)
  assert.equal(url.hostname,'127.0.0.1');assert.ok(!['','8432','9000','5432'].includes(url.port))
  const pool=new Pool({connectionString:url.href})
  const schema='storefront_test_'+randomUUID().replace(/-/g,'')
  const control=await pool.connect()
  try {
    assert.match((await control.query('SHOW server_version')).rows[0].server_version,/^17\.11/)
    await control.query('CREATE SCHEMA '+schema)
    await control.query('SET search_path TO '+schema)
    await migrationRoundTrip(control);await nativeTables(control)
    await compete(control,async fn=>{
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('SET LOCAL search_path TO '+schema)
        const result=await fn(client)
        await client.query('COMMIT')
        return result
      } catch(err){await client.query('ROLLBACK');throw err} finally {client.release()}
    })
  } finally {
    await control.query('DROP SCHEMA '+schema+' CASCADE')
    control.release();await pool.end()
  }
})

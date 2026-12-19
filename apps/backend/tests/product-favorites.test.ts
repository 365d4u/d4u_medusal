import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { accountDatabase } from '../src/modules/customer-account/database'
import type { Connection } from '../src/modules/customization/store'
import { updateWishlist } from '../src/modules/legacy-content/product-favorites'
import { database } from '../src/modules/payment-shared/security'
import backfill, { backfillOptions, backfillProductFavorites } from '../src/scripts/backfill-product-favorites'
import { migrateFavorites } from './storefront-fixture'
import { storefrontPostgres } from './storefront-postgres'

async function fixture(db: Connection) {
  await migrateFavorites(db)
  await migrateFavorites(db)
  await db.query(`CREATE TABLE product AS SELECT id,jsonb_build_object('legacy',jsonb_build_object('favorites_count',n)) AS metadata,
    'published'::text AS status,deleted_at FROM (VALUES ('otm','248',null),('small','1',null),
    ('legacy','7.8',null),('empty','-1',null),('new',null,null),('deleted','900',now())) p(id,n,deleted_at)`)
  await db.query(`CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,
    updated_at timestamptz DEFAULT now(),deleted_at timestamptz)`)
  await db.query('CREATE UNIQUE INDEX live_key ON d4u_content_record(key) WHERE deleted_at IS NULL')
  await db.query(`INSERT INTO d4u_content_record(id,key,payload)
    SELECT 'w'||i,'wishlist:private-'||i,'{"ids":["otm","otm","small","deleted","unknown"],"other":"kept"}'
    FROM generate_series(1,227) i`)
  await db.query(`INSERT INTO d4u_content_record VALUES
    ('x','wishlist:removed','{"ids":["otm","empty"]}',now(),now()),
    ('y','share:private','{"ids":["otm","empty"]}',now(),null),
    ('z','wishlist:bad','{"ids":"otm"}',now(),null),
    ('a','wishlist:private-new','{"ids":["new","new",null,{}]}',now(),null)`)
}

async function stats(db: Connection) {
  return (await db.query(`SELECT product_id,historical_offset,wishlist_count
    FROM d4u_product_favorite_stat ORDER BY product_id`)).rows
}

test('backfill previews, creates once, preserves offsets on correction and never reports customers',async t=>{
  const pg = new PGlite()
  t.after(()=>pg.close())
  await fixture(pg)
  const run = (apply=false)=>pg.transaction(tx=>backfillProductFavorites(tx,apply))
  assert.equal(backfillOptions([]).apply,false)
  assert.throws(()=>backfillOptions(['--apply','--dry-run']))
  assert.throws(()=>backfillOptions(['--apply-all']))
  const preview = await run()
  assert.equal(preview.mode,'dry-run')
  assert.deepEqual(preview.counts,{scanned:5,with_legacy:3,with_wishlist:3,created:4,corrected:0,skipped:1})
  assert.deepEqual(preview.top5[0],{product_id:'otm',legacy_favorites_count:248,live_wishlist_count:227,historical_offset:21,favorites_count:248})
  assert.doesNotMatch(JSON.stringify(preview),/private|wishlist:|other|deleted|unknown/)
  assert.deepEqual(await stats(pg),[])
  assert.deepEqual(await run(true),{...preview,mode:'apply'})
  assert.deepEqual(await stats(pg),[
    {product_id:'legacy',historical_offset:7,wishlist_count:0},
    {product_id:'new',historical_offset:0,wishlist_count:1},
    {product_id:'otm',historical_offset:21,wishlist_count:227},
    {product_id:'small',historical_offset:0,wishlist_count:227},
  ])
  const snapshot = async()=>(await pg.query('SELECT *,xmin::text FROM d4u_product_favorite_stat ORDER BY product_id')).rows
  const before = await snapshot()
  await migrateFavorites(pg,'down')
  await migrateFavorites(pg)
  assert.deepEqual((await run(true)).counts,{...preview.counts,created:0,skipped:5})
  assert.deepEqual(await snapshot(),before)
  for (const field of ['historical_offset','wishlist_count'])
    await assert.rejects(pg.query('UPDATE d4u_product_favorite_stat SET '+field+'=-1'),{code:'23514'})

  // A real removal changes the live count. A later repair must not compensate it back to 248.
  await pg.query("UPDATE d4u_content_record SET deleted_at=now() WHERE id IN ('w1','a')")
  const repair = await run()
  assert.equal(repair.counts.corrected,3)
  assert.deepEqual(await snapshot(),before)
  assert.deepEqual(await run(true),{...repair,mode:'apply'})
  assert.deepEqual((await stats(pg)).slice(1,3),[
    {product_id:'new',historical_offset:0,wishlist_count:0},
    {product_id:'otm',historical_offset:21,wishlist_count:226},
  ])
  assert.equal((await run(true)).counts.skipped,5)
})

test('Medusa script honors --dry-run, --apply and a redacted JSON file',async t=>{
  const pg = new PGlite()
  const dir = await mkdtemp(join(tmpdir(),'favorite-report-'))
  const previous = process.env.DATABASE_URL
  const url = process.env.DATABASE_URL = 'postgres://backfill-fixture'
  t.after(async()=>{
    if (previous === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previous
    await pg.close()
    await rm(dir,{recursive:true,force:true})
  })
  await fixture(pg)
  t.mock.method(accountDatabase(database(url)),'run',run=>run({transaction:fn=>pg.transaction(fn)}))
  const log = t.mock.method(console,'log',()=>{})
  const file = join(dir,'report.json')
  for (const mode of ['--dry-run','--apply','--apply']) {
    const existing = (await stats(pg)).length
    await backfill({args:[mode,'--report-json',file]} as any)
    const json = await readFile(file,'utf8')
    assert.equal(json.trim(),log.mock.calls.at(-1)!.arguments[0])
    assert.doesNotMatch(json,/private|wishlist:/)
    assert.equal(JSON.parse(json).counts.created,existing ? 0 : 4)
    assert.equal((await stats(pg)).length,mode==='--dry-run' ? 0 : 4)
  }
})

test('first click initializes before membership changes, old users go 248→247→248 and new users 248→249',async t=>{
  const pg = new PGlite()
  t.after(()=>pg.close())
  await fixture(pg)
  const click = (action:'save'|'remove'|'add'|'toggle',actor='private-1')=>
    pg.transaction(tx=>updateWishlist(tx,actor,{product_id:'otm',action}))
  for (const action of ['remove','remove'] as const) {
    assert.deepEqual(await click(action),{ids:['small','deleted','unknown'],saved:false,favorites_count:247})
  }
  for (const action of ['add','add','save'] as const) assert.equal((await click(action))!.favorites_count,248)
  assert.equal((await pg.query<{value:string}>("SELECT payload->>'other' AS value FROM d4u_content_record WHERE id='w1'")).rows[0].value,'kept')
  assert.deepEqual(await click('add','first'),{ids:['otm'],saved:true,favorites_count:249})
  assert.deepEqual(await stats(pg),[{product_id:'otm',historical_offset:21,wishlist_count:228}])
  const report = await pg.transaction(tx=>backfillProductFavorites(tx,true))
  assert.equal(report.counts.corrected,0)
  assert.equal(report.top5[0].favorites_count,249)
  assert.equal((await click('toggle','first'))!.favorites_count,248)
  await pg.query('ALTER TABLE d4u_product_favorite_stat ADD CONSTRAINT test_failure CHECK (wishlist_count<228)')
  await assert.rejects(click('add','first'),{code:'23514'})
  assert.equal((await click('remove','first'))!.favorites_count,248)
  assert.deepEqual((await pg.query<{payload:unknown}>("SELECT payload FROM d4u_content_record WHERE key='wishlist:first'")).rows[0].payload,{ids:[]})
})

type Transaction = <T>(work:(tx:Connection)=>Promise<T>)=>Promise<T>
async function concurrentClicks(db: Connection, transaction: Transaction) {
  await fixture(db)
  const click = (actor:string,product_id='otm',action:'add'|'remove'='add')=>
    transaction(tx=>updateWishlist(tx,actor,{product_id,action}))
  const actors = Array.from({length:12},(_,i)=>'actor'+i)
  const additions = await Promise.all(actors.flatMap(actor=>[click(actor),click(actor)]))
  assert.equal(Math.max(...additions.map(result=>result!.favorites_count!)),260)
  assert.deepEqual(await stats(db),[{product_id:'otm',historical_offset:21,wishlist_count:239}])
  await Promise.all([
    ...actors.flatMap(actor=>[click(actor,'otm','remove'),click(actor,'otm','remove')]),
    ...['new','small','legacy'].map(id=>click('actor0',id)),
    transaction(tx=>backfillProductFavorites(tx,true)),
  ])
  assert.deepEqual((await stats(db)).map(s=>[s.product_id,s.historical_offset,s.wishlist_count]),[
    ['legacy',7,1],['new',0,2],['otm',21,227],['small',0,228],
  ])
  const {rows:[row]} = await db.query("SELECT payload FROM d4u_content_record WHERE key='wishlist:actor0'")
  assert.deepEqual(row.payload.ids.sort(),['legacy','new','small'])
  assert.equal((await transaction(tx=>backfillProductFavorites(tx,true))).counts.skipped,5)
}

test('parallel wishlist requests and reconciliation preserve customer sets and product totals',async t=>{
  const pg = new PGlite()
  t.after(()=>pg.close())
  await concurrentClicks(pg,fn=>pg.transaction(fn))
})

if (process.env.STOREFRONT_TEST_PG_URL) test('PG17 independent connections serialize first clicks, duplicate saves and reconciliation',async t=>{
  const {pool} = await storefrontPostgres(t)
  await concurrentClicks(pool,fn=>accountDatabase(pool).run(work=>work.transaction(fn)))
})

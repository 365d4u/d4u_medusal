import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { Redis } from 'ioredis'
import { POST as issue } from '../src/api/store/guest-favorites/session/route'
import { GET as list, POST as change } from '../src/api/store/guest-favorites/route'
import { POST as merge } from '../src/api/store/customers/me/wishlist/merge-guest/route'
import { sharedAccountLimiter } from '../src/lib/account-rate-limit'
import { guestFavoriteLimits } from '../src/lib/guest-favorites-http'
import { accountDatabase } from '../src/modules/customer-account/database'
import type { Connection } from '../src/modules/customization/store'
import { guestTokenHash, issueGuestSession, listGuestFavorites, mergeGuestFavorites,
  updateGuestFavorite } from '../src/modules/legacy-content/guest-favorites'
import { favoriteCounts, updateWishlist } from '../src/modules/legacy-content/product-favorites'
import { database } from '../src/modules/payment-shared/security'
import { backfillProductFavorites } from '../src/scripts/backfill-product-favorites'
import { guestFavoriteTokenHeader } from '../src/shared/contracts'
import { migrateFavorites } from './storefront-fixture'
import { storefrontPostgres } from './storefront-postgres'

async function fixture(db: Connection) {
  await migrateFavorites(db)
  await db.query(`CREATE TABLE product(id text PRIMARY KEY,status text,deleted_at timestamptz,metadata jsonb)`)
  await db.query(`CREATE TABLE sales_channel(id text PRIMARY KEY,is_disabled boolean,deleted_at timestamptz)`)
  await db.query(`CREATE TABLE product_sales_channel(product_id text,sales_channel_id text,deleted_at timestamptz)`)
  await db.query(`CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,
    updated_at timestamptz DEFAULT now(),deleted_at timestamptz)`)
  await db.query('CREATE UNIQUE INDEX live_key ON d4u_content_record(key) WHERE deleted_at IS NULL')
  await db.query(`INSERT INTO product VALUES ('a','published',null,'{"legacy":{"favorites_count":12}}'),
    ('b','published',null,null),('draft','draft',null,null),('gone','published',now(),null),
    ('other','published',null,null),('disabled','published',null,null)`)
  await db.query(`INSERT INTO sales_channel VALUES ('web',false,null),('off',true,null),('app',false,null)`)
  await db.query(`INSERT INTO product_sales_channel SELECT id,CASE id WHEN 'other' THEN 'app'
    WHEN 'disabled' THEN 'off' ELSE 'web' END,null FROM product`)
  await db.query(`INSERT INTO d4u_content_record VALUES ('alice','wishlist:alice','{"ids":["a"],"keep":1}',now(),null)`)
}

const invalid = {status:401,code:'INVALID_GUEST_TOKEN'}
const limited = {status:429,code:'RATE_LIMITED'}

test('guest Store routes enforce credentials, channel, expiry, private responses and authenticated one-shot merge',async t=>{
  const pg = new PGlite()
  const previous = process.env.DATABASE_URL
  const url = process.env.DATABASE_URL = 'postgres://guest-fixture'
  t.after(async()=>{
    if (previous===undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL=previous
    await pg.close()
  })
  await fixture(pg)
  t.mock.method(accountDatabase(database(url)),'run',run=>run({transaction:fn=>pg.transaction(fn)}))
  let token: string | undefined
  async function request(route: typeof issue,body={},status=200,overrides={}) {
    const req:any={headers:{[guestFavoriteTokenHeader]:token},socket:{remoteAddress:'192.0.2.3'},
      publishable_key_context:{key:'pk',sales_channel_ids:['web','off']},body,...overrides}
    const res:any={code:200,headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.code=n;return this},json(b){this.body=b}}
    await route(req,res)
    assert.equal(res.code,status,JSON.stringify(res.body))
    assert.match(res.headers['Cache-Control'],/no-store/)
    if (route!==issue && token) assert.ok(!JSON.stringify(res.body).includes(token))
    if (status===429) assert.equal(res.headers['Retry-After'],String(res.body.retry_after_seconds))
    return res.body
  }
  assert.equal((await request(issue,{},403,{publishable_key_context:undefined})).code,'SALES_CHANNEL_REQUIRED')
  assert.equal((await request(issue,{},403,{headers:{origin:'https://foreign.test'}})).code,'FORBIDDEN')
  assert.equal((await request(list,{},401)).code,invalid.code)
  const session = await request(issue,{},201)
  token = session.token
  assert.match(session.token,/^[a-f0-9]{64}$/)
  assert.ok(Date.parse(session.expires_at)>Date.now()+29*86400000)
  const stored = (await pg.query<any>('SELECT * FROM d4u_guest_favorite_session')).rows[0]
  assert.equal(stored.token_hash,createHash('sha256').update(session.token).digest('hex'))
  assert.ok(!JSON.stringify(stored).includes(session.token))
  for (const value of ['bad','f'.repeat(64)])
    assert.equal((await request(list,{},401,{headers:{[guestFavoriteTokenHeader]:value}})).code,invalid.code)
  await pg.query("UPDATE d4u_guest_favorite_session SET expires_at=now()+interval '1 hour'")
  const empty = await request(list)
  assert.deepEqual(empty.product_ids,[])
  assert.ok(Date.parse(empty.expires_at)>Date.now()+29*86400000)
  assert.equal((await request(change,{product_id:'a/',action:'save'},400)).code,'INVALID_INPUT')
  for (const product_id of ['unknown','draft','gone','other','disabled'])
    assert.equal((await request(change,{product_id,action:'save'},404)).code,'PRODUCT_NOT_FOUND')
  assert.deepEqual((await pg.query('SELECT * FROM d4u_product_favorite_stat')).rows,[])
  for (const [product_id,action,total] of [['a','save',13],['a','save',13],['b','remove',0],['b','save',1]]) {
    const result = await request(change,{product_id,action})
    assert.equal(result.saved,action==='save')
    assert.equal(result.favorites_count,total)
  }
  assert.deepEqual((await request(list)).product_ids,['a','b'])
  assert.equal((await pg.transaction(tx=>backfillProductFavorites(tx,true))).top5[0].favorites_count,13)
  assert.equal((await pg.transaction(tx=>updateWishlist(tx,'alice',{product_id:'a',action:'save'})))!.favorites_count,13)
  assert.equal((await request(merge,{},401)).code,'AUTH_REQUIRED')
  const me = {auth_context:{actor_type:'customer',actor_id:'alice'}}
  assert.equal((await request(merge,{customer_id:'bob'},400,me)).code,'INVALID_INPUT')
  // Force the last write to fail. Membership and both counters must also roll back.
  await pg.query('ALTER TABLE d4u_guest_favorite_session ADD CONSTRAINT fail_merge CHECK (merged_at IS NULL)')
  assert.equal((await request(merge,{},503,me)).code,'FAVORITES_UNAVAILABLE')
  assert.deepEqual((await request(list)).product_ids,['a','b'])
  assert.deepEqual(await favoriteCounts(pg,['a','b']),new Map([['a',13],['b',1]]))
  await pg.query('ALTER TABLE d4u_guest_favorite_session DROP CONSTRAINT fail_merge')
  const result = await request(merge,{},200,me)
  assert.deepEqual(result.product_ids,['a','b'])
  assert.equal(result.merged_count,1)
  assert.deepEqual(result.counts.sort((x,y)=>x.product_id.localeCompare(y.product_id)),
    [{product_id:'a',favorites_count:12},{product_id:'b',favorites_count:1}])
  assert.deepEqual((await pg.query('SELECT payload FROM d4u_content_record')).rows,[{payload:{ids:['a','b'],keep:1}}])
  assert.deepEqual((await pg.query('SELECT * FROM d4u_guest_favorite_item')).rows,[])
  const merged = (await pg.query<any>('SELECT * FROM d4u_guest_favorite_session')).rows[0]
  assert.ok(merged.revoked_at && merged.merged_at && merged.merged_customer_id==='alice')
  for (const route of [merge,list,change])
    assert.equal((await request(route,route===change ? {product_id:'a',action:'save'} : {},401,me)).code,invalid.code)
  token = (await request(issue,{},201)).token
  await pg.query('UPDATE d4u_guest_favorite_session SET expires_at=now()')
  assert.equal((await request(list,{},401)).code,invalid.code)
  for (let i=0;i<4;i++) await request(issue,{},201)
  assert.equal((await request(issue,{},429)).code,limited.code)
})

test('the session cap still allows a retry, removal and replacement',async t=>{
  const pg = new PGlite()
  t.after(()=>pg.close())
  await fixture(pg)
  const hash = guestTokenHash((await issueGuestSession(pg)).token)
  await pg.query(`INSERT INTO d4u_product_favorite_stat(product_id,guest_count)
    SELECT 'item'||i,1 FROM generate_series(1,199) i`)
  await pg.query(`INSERT INTO d4u_guest_favorite_item(session_id,product_id)
    SELECT id,product_id FROM d4u_guest_favorite_session CROSS JOIN d4u_product_favorite_stat`)
  const click = (product_id:string,action:'save'|'remove')=>pg.transaction(tx=>updateGuestFavorite(tx,hash,['web'],{product_id,action}))
  await click('a','save')
  assert.equal((await click('a','save')).favorites_count,13)
  await assert.rejects(click('b','save'),{status:409,code:'GUEST_FAVORITE_LIMIT'})
  for (let i=0;i<2;i++) assert.equal((await click('a','remove')).favorites_count,12)
  await click('b','save')
  assert.equal((await pg.transaction(tx=>listGuestFavorites(tx,hash))).product_ids.length,200)
})

if (process.env.STOREFRONT_TEST_PG_URL) test('PG17 concurrent toggles, member writes and overlapping merges conserve every count',async t=>{
  const {pool} = await storefrontPostgres(t)
  await fixture(pool)
  const run = <T>(fn:(tx:Connection)=>Promise<T>)=>accountDatabase(pool).run(work=>work.transaction(fn))
  const session = async()=>guestTokenHash((await run(issueGuestSession)).token)
  const hash = await session()
  const toggle = (token:string,product_id:string,expected_saved=false)=>run(tx=>
    updateGuestFavorite(tx,token,['web'],{product_id,action:'toggle',expected_saved}))
  const stats = async()=> (await pool.query(`SELECT product_id,historical_offset,wishlist_count,guest_count
    FROM d4u_product_favorite_stat ORDER BY product_id`)).rows
  for (const expected of [false,true,false]) {
    const results = await Promise.all(Array.from({length:24},()=>toggle(hash,'a',expected)))
    assert.ok(results.every(x=>x.saved===!expected && x.favorites_count===(expected ? 12 : 13)))
    assert.deepEqual(await stats(),[{product_id:'a',historical_offset:11,wishlist_count:1,guest_count:Number(!expected)}])
  }
  await toggle(hash,'b')
  await migrateFavorites(pool)
  await migrateFavorites(pool,'down')
  await migrateFavorites(pool)
  assert.deepEqual((await run(tx=>listGuestFavorites(tx,hash))).product_ids,['a','b'])
  assert.deepEqual(await favoriteCounts(pool,['a','b']),new Map([['a',13],['b',1]]))
  await assert.rejects(pool.query('UPDATE d4u_product_favorite_stat SET guest_count=-1'),{code:'23514'})
  const mergeAs = (token:string,actor:string)=>run(tx=>mergeGuestFavorites(tx,token,actor))
  const attempts = await Promise.allSettled(Array.from({length:8},()=>mergeAs(hash,'alice')))
  assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1)
  for (const entry of attempts) if (entry.status==='rejected') assert.equal(entry.reason.code,invalid.code)
  await assert.rejects(mergeAs(hash,'bob'),invalid)
  assert.deepEqual(await favoriteCounts(pool,['a','b']),new Map([['a',12],['b',1]]))
  const tokens = await Promise.all(Array.from({length:12},session))
  await Promise.all(tokens.map(async (token,i)=>{
    await toggle(token,i%2?'a':'b')
    await toggle(token,i%2?'b':'a')
  }))
  assert.deepEqual(await favoriteCounts(pool,['a','b']),new Map([['a',24],['b',13]]))
  await Promise.all([
    ...tokens.map((token,i)=>mergeAs(token,'member'+(i%4))),
    ...tokens.map((_,i)=>run(tx=>updateWishlist(tx,'member'+(i%4),{product_id:'a',action:'save'}))),
    run(tx=>backfillProductFavorites(tx,true)),
  ])
  assert.deepEqual(await stats(),[
    {product_id:'a',historical_offset:11,wishlist_count:5,guest_count:0},
    {product_id:'b',historical_offset:0,wishlist_count:5,guest_count:0},
  ])
  assert.equal((await run(tx=>backfillProductFavorites(tx,false))).counts.corrected,0)
  assert.equal((await pool.query('SELECT * FROM d4u_guest_favorite_item')).rowCount,0)
  assert.equal((await pool.query('SELECT * FROM d4u_guest_favorite_session WHERE revoked_at IS NOT NULL')).rowCount,13)

  // An in-flight last click either transfers with the session or is rejected.
  const last = await session()
  const [click,transfer] = await Promise.allSettled([toggle(last,'a'),mergeAs(last,'late')])
  assert.equal(transfer.status,'fulfilled')
  if (click.status==='rejected') assert.equal(click.reason.code,invalid.code)
  const accepted = click.status==='fulfilled'
  assert.deepEqual(transfer.value.product_ids,accepted ? ['a'] : [])
  assert.equal((await favoriteCounts(pool,['a'])).get('a'),16+Number(accepted))
  assert.equal((await pool.query('SELECT * FROM d4u_guest_favorite_item')).rowCount,0)
  await assert.rejects(toggle(last,'b'),invalid)
})

async function exerciseLimits(check: ReturnType<typeof guestFavoriteLimits>) {
  const key = randomUUID()
  const attempt = (i:number,dimension:string)=>check(
    key+(dimension==='ip' ? 'fixed' : dimension+i),'update',
    key+(dimension==='token' ? 'fixed' : dimension+i),
    key+(dimension==='product' ? 'fixed' : dimension+i))
  for (const [dimension,max] of [['ip',90],['token',40],['product',180]] as const) {
    for (let i=0;i<max;i++) await attempt(i,dimension)
    await assert.rejects(attempt(max,dimension),limited)
  }
  for (let i=0;i<6;i++) await check(key,'issue')
  await assert.rejects(check(key,'issue'),limited)
}

test('guest issue and three independent update buckets stay bounded during Redis failure',async()=>{
  await exerciseLimits(guestFavoriteLimits(sharedAccountLimiter(async()=>{throw new Error('offline')})))
})

if (process.env.GUEST_FAVORITES_TEST_REDIS_URL) test('real Redis runs the atomic limits across independent connections',async t=>{
  const url = new URL(process.env.GUEST_FAVORITES_TEST_REDIS_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.ok(url.port && url.port!=='6379')
  const clients = [new Redis(url.href),new Redis(url.href)]
  t.after(()=>clients.forEach(client=>client.disconnect()))
  let calls = 0
  const limiter = sharedAccountLimiter(async (script,n,...args)=>{
    const reply = await clients[calls++%2].eval(script,n,...args)
    return reply
  },()=>{throw new Error('Unexpected Redis fallback')})
  await exerciseLimits(guestFavoriteLimits(limiter))
  assert.ok(calls>300)
})

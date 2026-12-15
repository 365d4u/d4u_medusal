import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { accountDatabase } from '../src/modules/customer-account/database'
import { migrateFavorites } from './storefront-fixture'
import { POST } from '../src/api/store/customers/me/wishlist/route'
import { database } from '../src/modules/payment-shared/security'
import { LEGACY_CONTENT } from '../src/modules/legacy-content'

test('wishlist persists save/remove intent idempotently and retains legacy toggle and share',async t=>{
  const pg=new PGlite()
  const previous=process.env.DATABASE_URL
  const url=process.env.DATABASE_URL='postgres://wishlist-fixture'
  t.after(async()=>{
    if (previous===undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL=previous
    await pg.close()
  })
  await pg.exec(`CREATE TABLE d4u_content_record(id text PRIMARY KEY, key text, payload jsonb, created_at timestamptz, updated_at timestamptz, deleted_at timestamptz);
    CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
    CREATE TABLE product(id text PRIMARY KEY,metadata jsonb,status text,deleted_at timestamptz);
    INSERT INTO product VALUES ('prod_1',null,'published',null),('prod_2',null,'published',null),
      ('hidden',null,'draft',null),('deleted',null,'published',now())`)
  await migrateFavorites(pg)
  t.mock.method(accountDatabase(database(url)),'run',run=>run({transaction:fn=>pg.transaction(fn)}))
  let shared:any
  const content={
    listContentRecords:async ({key})=>(await pg.query('SELECT payload FROM d4u_content_record WHERE key=$1',[key])).rows,
    createContentRecords:async input=>{shared=input},
  }
  async function post(body:object,status=200,actor='one') {
    const req:any={auth_context:{actor_id:actor},body,scope:{resolve:key=>{assert.equal(key,LEGACY_CONTENT);return content}}}
    const res:any={code:200,status(n){this.code=n;return this},json(b){this.body=b}}
    await POST(req,res)
    assert.equal(res.code,status)
    return res.body
  }
  const product_id='prod_1'
  const saved={ids:[product_id],saved:true,favorites_count:1}, removed={ids:[],saved:false,favorites_count:0}
  assert.deepEqual(await post({product_id,action:'remove'}),removed)
  for (let i=0;i<3;i++) assert.deepEqual(await post({product_id,action:'save'}),saved)
  const share=await post({action:'share'})
  assert.ok(share.token && shared.key==='share:'+share.token)
  assert.deepEqual(shared.payload.ids,saved.ids)
  assert.deepEqual(await post({product_id,action:'add'},200,'two'),{...saved,favorites_count:2})
  assert.deepEqual(await post({product_id:'prod_2',action:'save'}),{ids:[product_id,'prod_2'],saved:true,favorites_count:1})
  for (let i=0;i<2;i++) assert.deepEqual(await post({product_id,action:'remove'}),{ids:['prod_2'],saved:false,favorites_count:1})
  assert.deepEqual(await post({product_id:'prod_2'}),removed)
  assert.deepEqual(await post({product_id,action:'toggle'}),{...saved,favorites_count:2})
  assert.deepEqual(await post({product_id}),{...removed,favorites_count:1})
  await post({product_id,action:'unknown'},400)
  await post({product_id:'hidden',action:'save'},404)
  assert.deepEqual(await post({product_id:'hidden',action:'remove'}),removed)
  for (const product_id of ['missing','deleted']) for (const action of ['remove','add','toggle'])
    assert.deepEqual(await post({product_id,action},404),{message:'Product not found'})
  assert.deepEqual((await pg.query("SELECT * FROM d4u_product_favorite_stat WHERE product_id IN ('missing','deleted')")).rows,[])
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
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
    CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL`)
  t.mock.method(database(url),'query',pg.query.bind(pg))
  let shared:any
  const content={
    listContentRecords:async ({key})=>(await pg.query('SELECT payload FROM d4u_content_record WHERE key=$1',[key])).rows,
    createContentRecords:async input=>{shared=input},
  }
  async function post(body:object,status=200,actor='one') {
    const req:any={auth_context:{actor_id:actor},body,scope:{resolve:key=>key===LEGACY_CONTENT ? content :
      {listProducts:async({id})=>id==='hidden'?[]:[{id}]}}}
    const res:any={code:200,status(n){this.code=n;return this},json(b){this.body=b}}
    await POST(req,res)
    assert.equal(res.code,status)
    return res.body
  }
  const product_id='prod_1'
  const saved={ids:[product_id],saved:true}, removed={ids:[],saved:false}
  assert.deepEqual(await post({product_id,action:'remove'}),removed)
  for (let i=0;i<3;i++) assert.deepEqual(await post({product_id,action:'save'}),saved)
  const share=await post({action:'share'})
  assert.ok(share.token && shared.key==='share:'+share.token)
  assert.deepEqual(shared.payload.ids,saved.ids)
  assert.deepEqual(await post({product_id,action:'save'},200,'two'),saved)
  assert.deepEqual(await post({product_id:'prod_2',action:'save'}),{ids:[product_id,'prod_2'],saved:true})
  for (let i=0;i<2;i++) assert.deepEqual(await post({product_id,action:'remove'}),{ids:['prod_2'],saved:false})
  assert.deepEqual(await post({product_id:'prod_2'}),removed)
  assert.deepEqual(await post({product_id,action:'toggle'}),saved)
  assert.deepEqual(await post({product_id}),removed)
  await post({product_id,action:'unknown'},400)
  await post({product_id:'hidden',action:'save'},404)
  assert.deepEqual(await post({product_id:'hidden',action:'remove'}),removed)
})

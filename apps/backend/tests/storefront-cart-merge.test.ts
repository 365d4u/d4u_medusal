import { mergeMetadata, Modules } from '@medusajs/framework/utils'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { refreshCartItemsWorkflowId, transferCartCustomerWorkflowId } from '@medusajs/medusa/core-flows'
import { GET as active } from '../src/api/store/customers/me/active-cart/route'
import { POST as bind } from '../src/api/store/carts/[id]/customer/route'
import { cartAccessError } from '../src/lib/storefront-cart-access'
import { saleVersion } from '../src/lib/storefront-pricing'
import type { Connection } from '../src/modules/customization/store'
import { database } from '../src/modules/payment-shared/security'
import { migrateV9 } from './storefront-fixture'
import { storefrontPostgres } from './storefront-postgres'

const ddl = `
  CREATE TABLE customer(id text PRIMARY KEY,has_account boolean,deleted_at timestamptz,email text);
  CREATE TABLE cart(id text PRIMARY KEY,customer_id text,email text,sales_channel_id text DEFAULT 'sc_a',currency_code text DEFAULT 'usd',
    region_id text DEFAULT 'reg_a',updated_at timestamptz DEFAULT now(),deleted_at timestamptz,completed_at timestamptz,metadata jsonb);
  CREATE TABLE cart_line_item(id text PRIMARY KEY,cart_id text REFERENCES cart(id),variant_id text,quantity int,metadata jsonb,
    product_id text DEFAULT 'p',is_custom_price boolean DEFAULT false,is_discountable boolean DEFAULT true,
    is_giftcard boolean DEFAULT false,requires_shipping boolean DEFAULT true,created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),deleted_at timestamptz);
  CREATE TABLE cart_payment_collection(cart_id text,payment_collection_id text,deleted_at timestamptz);
  CREATE TABLE payment_session(payment_collection_id text,status text,deleted_at timestamptz);
  CREATE TABLE order_cart(cart_id text,order_id text,deleted_at timestamptz);
  CREATE TABLE product_category(id text,handle text,parent_category_id text,is_active boolean,deleted_at timestamptz);
  CREATE TABLE product_category_product(product_id text,product_category_id text);
  CREATE TABLE d4u_content_record(id text,key text,deleted_at timestamptz);
  INSERT INTO customer VALUES ('alice',true),('bob',true),('guest',false);
  INSERT INTO cart(id,customer_id) VALUES ('local','guest'),('member','alice'),('foreign','bob');
  INSERT INTO cart_line_item VALUES ('m1','member','ring',2),('g1','local','ring',3),('g2','local','chain',1),('f1','foreign','ring',9);
`
const campaign = {enabled:true,price:10,total:5}
const legacy = {seckill:campaign}

async function setup(t: TestContext, postgres = false) {
  const prev = process.env.DATABASE_URL
  t.after(()=>{ if (prev===undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL=prev })
  let db: Connection
  const real = postgres ? await storefrontPostgres(t) : undefined
  const url = new URL(real?.url ?? 'postgres://cart-merge-fixture')
  process.env.DATABASE_URL=url.href
  url.searchParams.set('application_name','d4u_storefront_locks')
  if (real) {
    db=real.pool
    await migrateV9(db,'up')
    await db.query(ddl)
    t.after(()=>database(url.href).end())
  } else {
    const pg = new PGlite()
    t.after(()=>pg.close())
    db=pg
    await migrateV9(pg,'up')
    await pg.exec(ddl)
    // PGlite has a single session. Use the real SQL and the production
    // accountDatabase transaction adapter, adding pg's COMMIT result tag.
    t.mock.method(database(url.href),'connect',async()=>({
      query:async(sql,params)=>({...await pg.query(sql,params),command:sql}),release(){},
    }))
  }
  const calls: any[] = []
  const state = {failRefresh:false,localPromo:true}
  const graph = async ({entity,filters,fields})=>{
    switch(entity) {
      case 'customer': return {data:(await db.query('SELECT * FROM customer WHERE id=$1 AND deleted_at IS NULL',[filters.id])).rows}
      case 'cart': {
        if (Array.isArray(filters.id)) return {data:filters.id.map(id=>({id,promotions:[
          {code:'AUTO',is_automatic:true},...(id==='member' ? [{code:'OLD'}] : state.localPromo ? [{code:'NEW'}] : []),
        ]}))}
        assert.ok(fields.includes('shipping_methods.name') && fields.includes('total'))
        const {rows} = await db.query('SELECT * FROM cart WHERE id=$1 AND customer_id=$2 AND deleted_at IS NULL',[filters.id,filters.customer_id])
        const {rows:items} = await db.query('SELECT * FROM cart_line_item WHERE cart_id=$1 AND deleted_at IS NULL ORDER BY id',[filters.id])
        return {data:rows.map(row=>({...row,items}))}
      }
      case 'promotion': return {data:filters.code.map(code=>({code}))}
      case 'variant': return {data:filters.id.filter(id=>id!=='deleted').map(id=>({
        id,product_id:'p',title:id,manage_inventory:id==='limited',allow_backorder:false,sku:id,
        product:{id:'p',status:id==='draft'?'draft':'published',sales_channels:[{id:id==='other'?'sc_b':'sc_a'}],
          metadata:id.startsWith('sale')?{legacy}:{}},
        metadata:id==='sold' ? {source_stock_status:'outofstock'} : {},calculated_price:{calculated_amount:10},
      }))}
      case 'product_variant_inventory_items': return {data:[{variant_id:'limited',required_quantity:1,
        inventory:{location_levels:[{location_id:'a',available_quantity:4},{location_id:'b',available_quantity:999}]}}]}
      case 'sales_channel_locations':
        assert.equal(filters.sales_channel_id,'sc_a')
        return {data:[{stock_location_id:'a'}]}
      default: throw new Error(entity)
    }
  }
  const run = async (workflow,{input})=>{
    calls.push({workflow,input})
    if (workflow===transferCartCustomerWorkflowId)
      await db.query('UPDATE cart SET customer_id=$2 WHERE id=$1',[input.id,input.customer_id])
    else {
      assert.equal(workflow,refreshCartItemsWorkflowId)
      assert.equal(input.force_refresh,true)
      if (state.failRefresh) throw new Error('Native refresh unavailable')
    }
  }
  const cartModule = {async updateCarts(selector,patch) {
    const {rows} = await db.query('SELECT * FROM cart WHERE id=$1 AND customer_id=$2 AND completed_at IS NULL AND deleted_at IS NULL',
      [selector.id,selector.customer_id])
    for (const row of rows) {
      if (patch.metadata) await db.query('UPDATE cart SET metadata=$2 WHERE id=$1',[row.id,mergeMetadata(row.metadata,patch.metadata)])
      if (patch.email) await db.query('UPDATE cart SET email=$2 WHERE id=$1 AND email IS NOT DISTINCT FROM $3',[row.id,patch.email,selector.email])
    }
    return rows
  }}
  function request(id?: string, actor='alice', query={}) {
    return {scope:{resolve:key=>key==='query'?{graph}:key===Modules.CART?cartModule:{run}},params:{id},queryConfig:{fields:[]},query,
      method:id?'POST':'GET',originalUrl:id?'/store/carts/'+id+'/customer':'/store/customers/me/active-cart',
      headers:{authorization:'Bearer valid'},publishable_key_context:{sales_channel_ids:['sc_a','sc_b']},
      auth_context:actor?{actor_id:actor,actor_type:'customer'}:undefined} as any
  }
  async function call(id?: string, actor='alice', query={}) {
    const res:any={setHeader(key,val){this[key]=val},status(status){this.code=status;return this},json(body){this.body=body}}
    await (id ? bind : active)(request(id,actor,query),res)
    assert.equal(res['Cache-Control'],'private, no-store')
    return res
  }
  return {db,call,request,state,calls}
}

test('PGlite union retains the member cart, folds compatible metadata, retires the guest and rejects other owners', async t=>{
  const {db,call,request,calls} = await setup(t)
  await db.query(`UPDATE cart_line_item SET metadata='{"size":7,"gift":{"a":1,"b":2}}' WHERE id='m1'`)
  await db.query(`UPDATE cart_line_item SET metadata='{"gift":{"b":2,"a":1},"size":7}' WHERE id='g1'`)
  await db.query(`INSERT INTO cart_line_item VALUES ('g3','local','ring',1,'{"size":8}')`)
  await db.query(`UPDATE cart SET metadata='{"d4u_attribution_v1":{"first_touch":{"utm_source":"old"}}}' WHERE id='member'`)
  await db.query(`UPDATE cart SET metadata='{"d4u_attribution_v1":{"last_touch":{"utm_source":"new"}},"untrusted":true}' WHERE id='local'`)
  const {body,code} = await call('local')
  assert.equal(code,200)
  assert.equal(body.cart_id,'member')
  assert.equal(body.merged,true)
  assert.equal(body.merged_from_cart_id,'local')
  assert.deepEqual(body.cart.metadata,{d4u_attribution_v1:{first_touch:{utm_source:'old'},last_touch:{utm_source:'new'}}})
  assert.deepEqual(body.cart.items.map(i=>[i.id,i.quantity]),[['g2',1],['g3',1],['m1',5]])
  assert.deepEqual(body.merge_summary.incremented_items,[{item_id:'m1',variant_id:'ring',quantity:3}])
  assert.equal(body.merge_summary.added_items.length,2)
  assert.deepEqual(calls[0].input,{cart_id:'member',force_refresh:true,promo_codes:['NEW']})
  assert.equal((await db.query("SELECT * FROM cart WHERE id='local' AND deleted_at IS NULL")).rows.length,0)
  assert.equal((await db.query("SELECT * FROM cart_line_item WHERE cart_id='local' AND deleted_at IS NULL")).rows.length,0)
  assert.deepEqual(await cartAccessError({...request('local'),method:'GET'},'local',db),[404,'CART_RETIRED'])
  for (const id of ['local','member']) {
    assert.equal(await cartAccessError(request(id),id,db),undefined)
    const replay = await call(id)
    assert.deepEqual(replay.body,{cart_id:'member',cart:body.cart,merged:false})
    assert.deepEqual(await cartAccessError(request(id,'bob'),id,db),[409,'CART_OWNERSHIP_CONFLICT'])
    assert.equal((await call(id,'bob')).code,409)
  }
  assert.equal(calls.length,1)
  assert.equal((await call()).body.cart_id,'member')
  assert.equal((await call('foreign')).body.code,'CART_OWNERSHIP_CONFLICT')
  assert.equal((await call('foreign','guest')).code,401)
})

test('PGlite clamps pooled channel stock, SKU order limit and campaign usage, drops invalid historical rows',async t=>{
  const {db,call,state,calls} = await setup(t)
  state.localPromo=false
  await db.query(`INSERT INTO cart_line_item VALUES
    ('m2','member','limited',2),('g3','local','limited',5),('g4','local','limited',3),
    ('m3','member','sale1',2),('g5','local','sale2',4),('g6','local','chain',25),
    ('d1','member','draft',1),('d2','member','deleted',1),('d3','member','deposit',1),
    ('d4','member','other',1),('d5','member','sold',1),('d6','member',NULL,1)`)
  await db.query(`UPDATE cart_line_item SET metadata='{"size":9}' WHERE id='g4'`)
  await db.query(`INSERT INTO d4u_catalog_sale_hold(id,product_id,variant_id,sale_version,cart_id,attempt_id,quantity,status,expires_at)
    VALUES ('hold','p','sale1',$1,'elsewhere','attempt',1,'held',now()+interval '1 hour')`,[saleVersion(legacy,campaign)])
  const {body} = await call('local')
  assert.deepEqual(calls[0].input.promo_codes,['OLD'])
  assert.deepEqual(body.cart.items.map(i=>[i.variant_id,i.quantity]).sort(),[['chain',20],['limited',4],['ring',5],['sale1',2],['sale2',2]])
  assert.deepEqual(body.merge_summary.clamped_items.map(i=>[i.item_id,i.requested_quantity,i.quantity,i.reason]).sort(),
    [['g2',26,20,'order_limit'],['g4',3,0,'stock'],['g5',4,2,'sale'],['m2',7,4,'stock']])
  assert.deepEqual(body.merge_summary.dropped_items.map(i=>i.item_id).sort(),['d1','d2','d3','d4','d5','d6','g4'])
})

test('PGlite recovery scopes by actor and permitted channel and skips empty, deleted, ordered and paying carts', async t=>{
  const {db,call} = await setup(t)
  assert.equal((await call(undefined,'')).code,401)
  assert.equal((await call(undefined,'guest')).code,401)
  assert.equal((await call(undefined,'alice',{customer_id:'bob'})).code,400)
  assert.equal((await call(undefined,'alice',{sales_channel_id:'sc_private'})).code,403)
  await db.query(`UPDATE cart SET completed_at=now() WHERE id='member'`)
  assert.deepEqual((await call()).body,{cart_id:null,cart:null})
  await db.query(`INSERT INTO cart(id,customer_id,sales_channel_id,updated_at) VALUES
    ('old','alice','sc_a','2025-01-01'),('new','alice','sc_b','2025-01-02'),('empty','alice','sc_a',now()),
    ('deleted','alice','sc_a',now()),('ordered','alice','sc_a',now()),('private','alice','sc_private',now()),('paying','alice','sc_a',now())`)
  await db.query("UPDATE cart SET deleted_at=now() WHERE id='deleted'")
  await db.query("INSERT INTO order_cart VALUES ('ordered','ord')")
  await db.query("INSERT INTO cart_payment_collection VALUES ('paying','pc')")
  await db.query("INSERT INTO payment_session VALUES ('pc','pending')")
  await db.query(`INSERT INTO cart_line_item SELECT 'line-'||id,id,'ring',1 FROM cart WHERE id<>'empty'`)
  assert.equal((await call()).body.cart_id,'new')
  assert.equal((await call(undefined,'alice',{sales_channel_id:'sc_a'})).body.cart_id,'old')
  assert.equal((await call('member')).code,404)
  assert.equal((await call('private')).code,404)
  assert.equal((await call('ordered')).code,404)
})

test('PGlite fast transfer never mixes regions, currencies, channels or invalid-only history',async t=>{
  const {db,call,calls}=await setup(t)
  await db.query("UPDATE cart SET currency_code='cad' WHERE id='member'")
  await db.query(`INSERT INTO cart(id,customer_id,sales_channel_id,region_id) VALUES
    ('alt','alice','sc_b','reg_a'),('other','alice','sc_a','reg_b'),('invalid','alice','sc_a','reg_a')`)
  await db.query(`INSERT INTO cart_line_item VALUES ('a','alt','ring',1),('b','other','ring',1),('c','invalid','deposit',1)`)
  const {body}=await call('local')
  assert.equal(body.merged,false)
  assert.equal(body.cart_id,'local')
  assert.equal(body.cart.customer_id,'alice')
  assert.equal(calls[0].workflow,transferCartCustomerWorkflowId)
})

test('PGlite rolls back SQL failure, fences pending totals and retries a failed native refresh without adding twice',async t=>{
  const {db,call,state,request}=await setup(t)
  await db.query("ALTER TABLE cart ADD CONSTRAINT test_failure CHECK (deleted_at IS NULL)")
  await assert.rejects(call('local'),/test_failure/)
  assert.deepEqual((await db.query("SELECT quantity,cart_id FROM cart_line_item WHERE id='m1'")).rows,[{quantity:2,cart_id:'member'}])
  await db.query('ALTER TABLE cart DROP CONSTRAINT test_failure')
  state.failRefresh=true
  await assert.rejects(call('local'),/Native refresh unavailable/)
  assert.deepEqual(await cartAccessError({...request('member'),method:'GET'},'member',db),[409,'CART_REFRESH_REQUIRED'])
  state.failRefresh=false
  assert.equal((await call('local')).body.cart.items.find(i=>i.id==='m1').quantity,5)
  assert.equal((await call('member')).body.merged,false)
})

if (process.env.STOREFRONT_TEST_PG_URL) test('PG17 concurrent claims and recovery share customer and cart locks across connections',async t=>{
  const {call,db,calls}=await setup(t,true)
  await db.query("INSERT INTO cart(id) VALUES ('second')")
  await db.query("INSERT INTO cart_line_item VALUES ('second1','second','ring',4)")
  const results=await Promise.all([call('local'),call('local'),call('second'),call('second'),call()])
  assert.equal(results.filter(r=>r.body.merged).length,2)
  assert.ok(results.every(r=>r.body.cart_id==='member'))
  assert.equal(calls.length,2)
  assert.equal((await call()).body.cart.items.find(i=>i.id==='m1').quantity,9)
})

test('member email backfill respects an existing address and ownership',async t=>{
  const {db,call}=await setup(t)
  await db.query("UPDATE customer SET email=' alice@example.test ' WHERE id='alice'")
  assert.equal((await call('member')).body.cart.email,'alice@example.test')
  await db.query("UPDATE cart SET email='gift@example.test' WHERE id='member'")
  assert.equal((await call('member')).body.cart.email,'gift@example.test')
  assert.equal((await call('foreign')).code,409)
  assert.equal((await db.query("SELECT email FROM cart WHERE id='foreign'")).rows[0].email,null)
})

if (process.env.STOREFRONT_TEST_PG_URL) test('PG17 protects either side of a merge until a payment is safe to retry',async t=>{
  const {call,db,calls}=await setup(t,true)
  await db.query(`CREATE TABLE d4u_payment_intent(business_env text,target_type text,target_id text,status text);
    CREATE TABLE d4u_payment_gateway_evidence(business_env text,target_type text,target_ref text,allocation_status text)`)
  const env=process.env.BUSINESS_ENVIRONMENT || 'test'
  for (const id of ['local','member']) {
    for (const state of ['capturing','awaiting_clearing','captured_pending_fulfillment','manual_review_required']) {
      await db.query("INSERT INTO d4u_payment_intent VALUES ($1,'cart',$2,$3)",[env,id,state])
      const blocked=await call('local')
      assert.equal(blocked.code,409)
      assert.equal(blocked.body.code,'PAYMENT_IN_PROGRESS')
      await db.query('DELETE FROM d4u_payment_intent')
    }
    for(const allocation of ['allocated','manual_resolution_required']) {
      await db.query("INSERT INTO d4u_payment_gateway_evidence VALUES ($1,'storefront_checkout',$2,$3)",[env,id,allocation])
      assert.equal((await call('local')).code,409)
      await db.query('DELETE FROM d4u_payment_gateway_evidence')
    }
  }
  assert.equal(calls.length,0)
  await db.query("INSERT INTO d4u_payment_intent VALUES ($1,'cart','local','awaiting_customer'),($1,'cart','member','failed')",[env])
  assert.equal((await call('local')).body.merged,true)
  assert.equal(calls.length,1)
})

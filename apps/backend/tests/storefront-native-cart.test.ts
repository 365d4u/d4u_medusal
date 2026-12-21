import { upsertProductSpec } from '../src/modules/customization/product-specs'
import { GET as storeProduct } from '../src/api/store/products/[id]/route'
import { GET as collections } from '../src/api/store/collections/route'
import { GET as collection } from '../src/api/store/collections/[id]/route'
import { GET as categories } from '../src/api/store/product-categories/route'
import { GET as category } from '../src/api/store/product-categories/[id]/route'
import { readMigrationProducts, runCustomProductPricingMigration } from '../src/scripts/migrate-custom-product-pricing'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import express from 'express'
import { Client } from 'pg'
import loadMedusa from '@medusajs/medusa/loaders/index'
import { Modules, ProductStatus } from '@medusajs/framework/utils'
import { createCartWorkflow, createProductsWorkflow, createPromotionsWorkflow } from '@medusajs/medusa/core-flows'
import { POST as add } from '../src/api/store/carts/[id]/line-items/route'
import { POST as update, DELETE as remove } from '../src/api/store/carts/[id]/line-items/[line_id]/route'
import { POST as promote } from '../src/api/store/carts/[id]/promotions/route'
import { POST as ship } from '../src/api/store/carts/[id]/shipping-methods/route'
import { POST as complete } from '../src/api/store/carts/[id]/complete/route'
import { POST as bind } from '../src/api/store/carts/[id]/customer/route'
import { database } from '../src/modules/payment-shared/security'
import { nativeCustomTaxonomy } from './native-custom-taxonomy'
import { migrateFavorites, migrateV9 } from './storefront-fixture'

// Native module/link migrations need their own database, not a shared schema.
// Boot a default local Medusa app with no project .env, jobs or external providers.
async function nativeApp(t: TestContext) {
  const url = new URL(process.env.STOREFRONT_TEST_PG_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.ok(!['','5432','8432','9000','3001'].includes(url.port))
  assert.equal(url.search,'')
  const admin = new Client({connectionString:url.href})
  await admin.connect()
  const name = 'native_cart_'+randomUUID().replace(/-/g,'')
  const directory = await mkdtemp(join(tmpdir(),'native-cart-'))
  const previous = {...process.env}
  let created = false
  let shutdown: (() => Promise<void>) | undefined
  t.after(async()=>{
    try { await shutdown?.() }
    finally {
      process.env = previous
      try { if (created) await admin.query('DROP DATABASE '+name+' WITH (FORCE)') }
      finally { await admin.end(); await rm(directory,{recursive:true,force:true}) }
    }
  })
  await admin.query('CREATE DATABASE '+name)
  created = true
  url.pathname = '/'+name
  process.env.DATABASE_URL = url.href
  process.env.MEDUSA_WORKER_MODE = 'server'
  await symlink(resolve('node_modules'),join(directory,'node_modules'),'dir')
  await symlink(resolve('package.json'),join(directory,'package.json'))
  await writeFile(join(directory,'medusa-config.js'),`
    const {defineConfig} = require('@medusajs/framework/utils')
    module.exports = defineConfig({projectConfig:{databaseUrl:process.env.DATABASE_URL,
      workerMode:'server',http:{jwtSecret:'test',cookieSecret:'test',storeCors:'',authCors:'',adminCors:''}}})
  `)
  await promisify(execFile)(resolve('node_modules/.bin/medusa'),['db:migrate','--skip-scripts','--execute-safe-links'],{
    cwd:directory, timeout:90000, env:{HOME:process.env.HOME,PATH:process.env.PATH,DATABASE_URL:url.href,MEDUSA_DISABLE_TELEMETRY:'true'},
  })
  const app = await loadMedusa({directory,expressApp:express(),skipLoadingEntryPoints:true})
  const pool = database(url.href)
  url.searchParams.set('application_name','d4u_storefront_locks')
  shutdown = async()=>{ await app.shutdown(); await pool.end(); await database(url.href).end() }
  const client = await pool.connect()
  try { await migrateV9(client,'up') } finally { client.release() }
  await pool.query('CREATE TABLE d4u_content_record(id text,key text,deleted_at timestamptz)')
  await migrateFavorites(pool)
  return {container:app.container,pool}
}

if (process.env.STOREFRONT_TEST_PG_URL) test('PG17 native addToCartWorkflow, line edits and promotions serialize with real member merges', {timeout:150000}, async t=>{
  const {container,pool} = await nativeApp(t)
  const [channel] = await container.resolve(Modules.SALES_CHANNEL).listSalesChannels()
  const profile = await container.resolve(Modules.FULFILLMENT).createShippingProfiles({name:'Default',type:'default'})
  const region = await container.resolve(Modules.REGION).createRegions({name:'US',currency_code:'usd'})
  const customer = await container.resolve(Modules.CUSTOMER).createCustomers({email:'member@example.test',has_account:true})
  const {result:[product]} = await createProductsWorkflow(container).run({input:{products:[{
    title:'Ring',status:ProductStatus.PUBLISHED,shipping_profile_id:profile.id,sales_channels:[{id:channel.id}],
    options:[{title:'Size',values:['7','8']}],
    variants:['7','8'].map(size=>({title:'Size '+size,options:{Size:size},manage_inventory:false,prices:[{currency_code:'usd',amount:10}]})),
  }]}})
  await t.test('Medusa USD graph and catalog use dollars, migration only removes native deposit prices',async()=>{
    const {result:custom} = await createProductsWorkflow(container).run({input:{products:[50,100,750].map(amount=>({
      title:'Bespoke '+amount,status:ProductStatus.PUBLISHED,shipping_profile_id:profile.id,sales_channels:[{id:channel.id}],
      metadata:{legacy:{category_slugs:['high-custom']}},options:[{title:'Size',values:['7']}],
      variants:[{title:'Default',options:{Size:'7'},manage_inventory:false,prices:[{currency_code:'usd',amount}]}],
    }))}})
    const products = await readMigrationProducts(pool,container)
    const pricing = container.resolve(Modules.PRICING)
    const amounts = products.flatMap(p=>p.prices.map(price=>Number(price.amount))).sort((a,b)=>a-b)
    assert.deepEqual(amounts,[50,100,750])
    const {rows} = await pool.query(`SELECT l.price_set_id FROM product_variant_price_set l
      JOIN product_variant v ON v.id=l.variant_id WHERE v.product_id=ANY($1::text[])`,[custom.map(p=>p.id)])
    const computed = await pricing.calculatePrices({id:rows.map(r=>r.price_set_id)},{context:{currency_code:'usd',region_id:region.id}})
    assert.deepEqual(computed.map(c=>Number(c.calculated_amount)).sort((a,b)=>a-b),amounts)
    const result = await runCustomProductPricingMigration({products,pricing,db:pool,apply:true})
    assert.equal(result.counts.removed_prices,2)
    assert.deepEqual((await pool.query('SELECT deposit_cents,self_serve_deposit_enabled FROM d4u_custom_product_spec ORDER BY 1')).rows,[
      {deposit_cents:5000,self_serve_deposit_enabled:true},
      {deposit_cents:10000,self_serve_deposit_enabled:true},
    ])
    const again = await readMigrationProducts(pool,container)
    assert.deepEqual(again.flatMap(p=>p.prices.map(price=>Number(price.amount))),[750])
    assert.equal((await pricing.listPriceSets({id:rows.map(r=>r.price_set_id)})).length,3)
    assert.equal((await container.resolve(Modules.PRODUCT).listProductVariants({product_id:custom.map(p=>p.id)})).length,3)
    assert.equal((await runCustomProductPricingMigration({products:again,pricing,db:pool,apply:true})).counts.inserted,0)
  })
  await t.test('Medusa consolidates custom categories, quotes and live legacy filters idempotently',()=>
    nativeCustomTaxonomy(container,pool,channel.id,profile.id))
  const [ring,other] = product.variants!
  const create = async (quantity:number, member=false) => (await createCartWorkflow(container).run({input:{
    region_id:region.id,sales_channel_id:channel.id,...(member && {customer_id:customer.id}),
    items:[{variant_id:ring.id,quantity}],
  }})).result
  const member = await create(2,true)
  const guest = await create(3)
  async function call(handler:(req:any,res:any)=>Promise<unknown>,id:string,path:string,body={},method='POST',line_id?:string) {
    const req = {scope:container.createScope(),params:{id,line_id},method,originalUrl:'/store/carts/'+id+'/'+path,
      queryConfig:{fields:['id','items.*','total']},body,validatedBody:body,headers:{authorization:'Bearer test'},
      auth_context:{actor_id:customer.id,actor_type:'customer'},publishable_key_context:{sales_channel_ids:[channel.id]}}
    const res:any = {setHeader(){},status(code){this.code=code;return this},json(value){this.body=value}}
    await handler(req,res)
    return res
  }
  await t.test('an explicit quote stops a native retail SKU with no category or legacy metadata',async()=>{
    const input = {product_id:product.id,updated_by:'editor'}
    await upsertProductSpec(pool,{...input,pricing_mode:'custom_quote',deposit_cents:5000})
    const response = await call(add,member.id,'line-items',{variant_id:ring.id,quantity:1})
    assert.deepEqual([response.code,response.body.code],[409,'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT'])
    const detail = async()=>{
      const req:any = {scope:container.createScope(),params:{id:product.id},queryConfig:{fields:['title','variants.id','variants.price_set.prices.*']}}
      const res:any = {json(body){this.body=body}}
      await storeProduct(req,res)
      return res.body.product
    }
    const quote = await detail()
    assert.equal(quote.favorites_count,0)
    assert.equal(quote.custom_pricing.deposit_cents,5000)
    assert.equal(quote.variants[0].price_set,undefined)
    await upsertProductSpec(pool,{...input,pricing_mode:'standard'})
    assert.equal((await detail()).custom_pricing,null)
  })
  await t.test('native collections and categories hide quoted product and variant prices on expansion',async()=>{
    const service = container.resolve(Modules.PRODUCT)
    const group = await service.createProductCollections({title:'Rings'})
    const section = await service.createProductCategories({name:'Jewelry',is_active:true})
    const {result:[item]} = await createProductsWorkflow(container).run({input:{products:[{
      title:'Made to order',status:ProductStatus.PUBLISHED,shipping_profile_id:profile.id,sales_channels:[{id:channel.id}],
      collection_id:group.id,category_ids:[section.id],metadata:{legacy:{price:100}},
      options:[{title:'Size',values:['7']}],variants:[{title:'Default',options:{Size:'7'},manage_inventory:false,
        metadata:{catalog_pricing:{price:100}},prices:[{currency_code:'usd',amount:100}]}],
    }]}})
    await upsertProductSpec(pool,{product_id:item.id,pricing_mode:'custom_quote',deposit_cents:5000,updated_by:'editor'})
    for (const [route,id] of [[collections,group.id],[collection,group.id],[categories,section.id],[category,section.id]] as const) {
      const fields = ['id','products.metadata','products.variants.metadata','products.variants.prices']
      const req:any = {scope:container.createScope(),params:{id},filterableFields:{id},queryConfig:{fields,pagination:{skip:0,take:10}}}
      const res:any = {status(){return this},json(body){this.body=body}}
      await route(req,res)
      const body = res.body
      const row = body.collection ?? body.collections?.[0] ?? body.product_category ?? body.product_categories?.[0]
      const [quote] = row.products
      assert.equal(quote.id,item.id)
      assert.equal(quote.custom_pricing.deposit_cents,5000)
      assert.equal(quote.metadata.legacy,undefined)
      assert.equal(quote.variants[0].metadata.catalog_pricing,undefined)
      assert.equal(quote.variants[0].prices,undefined)
    }
  })
  const blocker = await pool.connect()
  try {
    async function waitFor(condition:string) {
      const deadline = Date.now()+5000
      do {
        const {rows} = await pool.query(`SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND ${condition}`)
        if (rows.length) return rows[0].pid
        await delay(10)
      } while (Date.now()<deadline)
      assert.fail('No PostgreSQL waiter for '+condition)
    }
    const {rows:[{pid}]} = await blocker.query('SELECT pg_backend_pid() AS pid')
    const line = async (variant=ring.id) => (await pool.query(
      'SELECT id,quantity,unit_price FROM cart_line_item WHERE cart_id=$1 AND variant_id=$2 AND deleted_at IS NULL',[member.id,variant])).rows[0]
    const lineId = (await line()).id
    // Native UPDATE is blocked after computing 2+1. A separate bind connection
    // must wait on the cart advisory lock, never enter its snapshot transaction.
    await blocker.query('BEGIN')
    await blocker.query('SELECT id FROM cart_line_item WHERE id=$1 FOR UPDATE',[lineId])
    const adding = call(add,member.id,'line-items',{variant_id:ring.id,quantity:1})
    const nativePid = await Promise.race([waitFor(`${pid}=ANY(pg_blocking_pids(pid))`),adding.then(()=>assert.fail('add bypassed barrier'))])
    const nativeStatement = await pool.query('SELECT query FROM pg_stat_activity WHERE pid=$1',[nativePid])
    assert.match(nativeStatement.rows[0].query,/update .*cart_line_item/i)
    const merging = call(bind,guest.id,'customer')
    try {
      const mergePid = await Promise.race([waitFor("application_name='d4u_storefront_locks' AND wait_event='advisory'"),merging.then(()=>assert.fail('merge bypassed lock'))])
      assert.notEqual(nativePid,mergePid)
    } finally { await blocker.query('ROLLBACK') }
    const [added,merged] = await Promise.all([adding,merging])
    assert.equal(added.code,200)
    assert.equal(merged.body.cart_id,member.id)
    assert.equal(merged.body.merged,true)
    assert.equal((await line()).quantity,6)
    assert.equal(Number(merged.body.cart.total),60)

    // Reverse the ordering. Pause merge after it holds source and destination,
    // then queue real update, delete, promo and a stale write to the retired ID.
    await call(add,member.id,'line-items',{variant_id:other.id,quantity:1})
    const otherId = (await line(other.id)).id
    await createPromotionsWorkflow(container).run({input:{promotionsData:[{
      code:'TEN',type:'standard',status:'active',application_method:{type:'percentage',target_type:'items',allocation:'across',value:10},
    }]}})
    const source = await create(1)
    await blocker.query('BEGIN')
    await blocker.query('SELECT id FROM cart WHERE id=$1 FOR UPDATE',[source.id])
    const union = call(bind,source.id,'customer')
    await Promise.race([waitFor(`${pid}=ANY(pg_blocking_pids(pid))`),union.then(()=>assert.fail('merge bypassed barrier'))])
    const writers = [
      call(update,member.id,'line-items/'+lineId,{quantity:8},'POST',lineId),
      call(remove,member.id,'line-items/'+otherId,{},'DELETE',otherId),
      call(promote,member.id,'promotions',{promo_codes:['TEN']}),
      call(add,source.id,'line-items',{variant_id:ring.id,quantity:1}),
      call(ship,source.id,'shipping-methods',{option_id:'obsolete'}),
      call(complete,source.id,'complete'),
    ]
    try {
      await waitFor("application_name='d4u_storefront_locks' AND wait_event='advisory' OFFSET 5")
    } finally { await blocker.query('ROLLBACK') }
    const [joined,edited,deleted,promoted,...stale] = await Promise.all([union,...writers])
    assert.equal(joined.body.merged,true)
    assert.deepEqual([edited.code,deleted.code,promoted.code],[200,200,200])
    for (const res of stale) assert.deepEqual([res.code,res.body.code],[404,'CART_RETIRED'])
    assert.equal((await line()).quantity,8)
    assert.equal(await line(other.id),undefined)
    const final = await call(bind,member.id,'customer')
    assert.equal(Number(final.body.cart.total),72)
    // Hold the same key on a separate session. A timeout must release the
    // checked-out connection and skip the native mutation entirely.
    const lock = ['d4u-account:storefront-cart:'+member.id]
    await blocker.query('SELECT pg_advisory_lock(hashtextextended($1,0))',lock)
    try {
      const busy = await call(add,member.id,'line-items',{variant_id:ring.id,quantity:1})
      assert.deepEqual([busy.code,busy.body.code],[503,'CART_BUSY'])
    } finally { await blocker.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',lock) }
    await pool.query(`UPDATE cart SET metadata='{"d4u_cart_merge_pending":[]}' WHERE id=$1`,[member.id])
    const pending = await call(add,member.id,'line-items',{variant_id:ring.id,quantity:1})
    assert.deepEqual([pending.code,pending.body.code],[409,'CART_REFRESH_REQUIRED'])
    assert.equal((await line()).quantity,8)
  } finally { blocker.release(true) }
  assert.equal((await pool.query('SELECT 1 FROM pg_locks WHERE locktype=\'advisory\' AND database=(SELECT oid FROM pg_database WHERE datname=current_database())')).rowCount,0)
})

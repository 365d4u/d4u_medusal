import assert from 'node:assert/strict'
import { test } from 'node:test'
import { realpath } from 'node:fs/promises'
import { setImmediate as tick } from 'node:timers/promises'
import { Pool } from 'pg'
import { flowStudioOrders } from '../src/adapters/flow-studio-orders'
import { accountService, type AccountDependencies } from '../src/modules/customer-account/account'
import { accountDatabase } from '../src/modules/customer-account/database'
import { importFlowCustomers } from '../src/modules/customer-account/flow-customer-import'
import { mailboxWhitespace } from '../src/modules/customer-account/flow-customer-candidates'
import { importFlowStaging } from '../src/modules/customer-account/flow-order-staging-import'
import { productsMode, refreshEnabled, refreshInterval, studioTimeout } from '../src/modules/customer-account/flow-products-config'
import { mirrorDetail, mirrorListSql, mirrorProducts, mirrorRows } from '../src/modules/customer-account/flow-products-read'
import { refreshQueue } from '../src/modules/customer-account/flow-products-refresh'
import { claimFlowProducts, refreshFlowProducts } from '../src/modules/customer-account/flow-products-write'
import { stageGalleries, stageMediaFixture } from './stage-media-fixture'

const email = 'buyer@example.test'
const id = 'cus_buyer'
const table = 'public.d4u_flow_order_staging'

test('configuration fails closed, accepts only successful envelopes, bounds SWR and coalesces even on Redis loss', async t => {
  const env = { ...process.env }
  t.after(() => { process.env = env })
  for (const key of ['FLOW_PRODUCTS_MODE','FLOW_PRODUCTS_REFRESH_ENABLED','FLOW_PRODUCTS_REFRESH_STALE_MS','FLOW_STUDIO_TIMEOUT_MS'])
    delete process.env[key]
  assert.equal(productsMode(), 'direct')
  assert.equal(refreshEnabled(), false)
  assert.equal(studioTimeout(), 10000)
  assert.equal(refreshInterval(), 900000)
  const warn = t.mock.method(console, 'warn', () => {})
  process.env.FLOW_PRODUCTS_MODE = email
  assert.equal(productsMode(), 'direct')
  assert.equal(warn.mock.callCount(), 1)
  assert.ok(!JSON.stringify(warn.mock.calls).includes(email))
  process.env.FLOW_PRODUCTS_MODE = ' MIRROR '
  assert.ok(refreshEnabled())
  process.env.FLOW_PRODUCTS_REFRESH_STALE_MS = '1'
  assert.equal(refreshInterval(), 60000)
  process.env.FLOW_PRODUCTS_REFRESH_STALE_MS = '1e9'
  assert.equal(refreshInterval(), 86400000)
  for (const body of [{success:false,products:[]},{success:null,products:[]},{products:[null]}])
    await assert.rejects(flowStudioOrders(email, async () => Response.json(body)), {status:503})
  const keys: string[] = [], ttls: number[] = []
  let active = 0, peak = 0, runs = 0
  const enqueue = refreshQueue(async (key, ttl) => {
    keys.push(key)
    ttls.push(ttl)
    if (keys.length === 1) return false
    throw Error('offline')
  })
  const run = async () => { runs++; peak = Math.max(peak, ++active); await tick(); active-- }
  for (let round = 0; round < 2; round++)
    for (let i = 0; i < 6; i++) enqueue(i + email, run)
  assert.equal(runs, 0)
  for (let i = 0; i < 10; i++) await tick()
  enqueue('1' + email, run)
  await tick()
  assert.equal(keys.length, 6)
  assert.deepEqual(ttls,Array(6).fill(86400000))
  assert.ok(keys.every(key => /:[0-9a-f]{64}$/.test(key) && !key.includes('@')))
  assert.equal(peak, 2)
  assert.equal(runs, 5)
})

async function nativeFixtures(pool: Pool) {
  await pool.query(`
    INSERT INTO currency(code,symbol,symbol_native,name,raw_rounding,decimal_digits)
      VALUES ('usd','$','$','USD','{}',2),('jpy','¥','¥','JPY','{}',0) ON CONFLICT DO NOTHING;
    INSERT INTO "order"(id,customer_id,currency_code,metadata)
      VALUES ('standard','cus_buyer','jpy','{}'),('custom','cus_buyer','usd','{"custom_order_id":"custom_1"}'),
        ('draft','cus_buyer','usd','{}'),('unknown','cus_buyer','usd','{}');
    UPDATE "order" SET is_draft_order=true WHERE id='draft';
    INSERT INTO order_summary(id,order_id,totals) VALUES ('summary','standard','{"current_order_total":405}');
    INSERT INTO payment_collection(id,currency_code,amount,raw_amount,authorized_amount,captured_amount,refunded_amount,status)
      VALUES ('pc','jpy',405,'{}',405,405,0,'completed');
    INSERT INTO order_payment_collection(id,order_id,payment_collection_id) VALUES ('link','standard','pc');
    INSERT INTO payment_session(id,currency_code,amount,raw_amount,provider_id,payment_collection_id)
      VALUES ('ps','jpy',405,'{}','fixture','pc');
    INSERT INTO payment(id,currency_code,amount,raw_amount,provider_id,payment_collection_id,payment_session_id,captured_at)
      VALUES ('p','jpy',405,'{}','fixture','pc','ps',now());
    INSERT INTO capture(id,amount,raw_amount,payment_id) VALUES ('cap',405,'{}','p');
    INSERT INTO d4u_custom_order(id,order_no,medusa_order_id,status,promoted_at,customer_id,customer_email,title,
      product_id,variant_id,sku,product_classification,product_total_cents,paid_total_cents,threshold_policy_code,
      threshold_policy_snapshot_json,spec_json,staff_id)
      VALUES ('custom_1','CC-88','custom','active',now(),'cus_buyer','buyer@example.test','Pendant',
        'prod','variant','sku','physical',10000,2500,'fixture','{"policy_id":"test"}','{}','staff');
    INSERT INTO d4u_custom_payment_tranche(id,custom_order_id,idempotency_key,amount_cents,currency_code,provider,
      payment_method,status,paid_at,actor_type,actor_id,metadata_json)
      VALUES ('tranche','custom_1','test',2500,'usd','manual','manual','captured',now(),'staff','staff','{}')`)
}

// Only a new local clone of a migrated Medusa PG17 database. Flow is always stubbed.
if (process.env.FLOW_PRODUCTS_TEST_PG_DIR) test('PG17 Products modes, bindings, ledger, SWR and indexed VIP read', async t => {
  const url = new URL(process.env.DATABASE_URL!)
  assert.equal(url.hostname, '127.0.0.1')
  assert.ok(+url.port > 10000 && !url.search && !url.password && url.pathname === '/products_495')
  assert.equal(process.env.BUSINESS_ENVIRONMENT, 'test')
  const pool = new Pool({connectionString:url.href})
  t.after(() => pool.end())
  const {rows:[info]} = await pool.query(`SELECT current_setting('data_directory') AS dir,
    current_setting('server_version_num')::int AS version,current_database() AS db,inet_server_port() AS port`)
  assert.equal(await realpath(info.dir),await realpath(process.env.FLOW_PRODUCTS_TEST_PG_DIR!))
  assert.equal(Math.floor(info.version/10000),17)
  assert.equal(info.port,+url.port)
  assert.equal(info.db,'products_495')
  assert.equal((await pool.query('SELECT id FROM customer LIMIT 1')).rows.length,0)
  const db = accountDatabase(pool)
  const client = await pool.connect()
  try {
    await importFlowStaging(client, [
      {product_no:'CD1',email,customer_no:'CUS01',status:'Completed',total_price_amount:100,total_received_amount:20,
        detail_json:{shipment:{carrier:'DHL'},galleries:{flat_design:['https://img.365d4u.cn/a.jpg']}}},
      {product_no:' #cd1 ',email,customer_no:'CUS01',status:'Cancelled',product_name:'Second'},
      {product_no:'CD2',email:'bad',customer_no:'CUS02'},
      {product_no:'CD3',email:'multi@example.test',customer_no:'CUS03'},
    ],true)
    const result = await importFlowCustomers(client,[{flow_cus_id:'CUS02',email_normalized:'fixed@example.test',
      rule_source:'B3_CLEAN',snapshot_at:new Date(Date.now()+1000).toISOString()}],{apply:true,batchId:'test'})
    assert.equal(result.b3_linked,1)
  } finally { client.release() }
  const {rows:[fixed]} = await pool.query(`SELECT flow_email_normalized,linked_customer_id FROM ${table} WHERE order_no='CD2'`)
  assert.equal(fixed.flow_email_normalized,'fixed@example.test')
  assert.equal((await mirrorRows(pool,fixed.linked_customer_id,fixed.flow_email_normalized)).length,1)
  await pool.query(`UPDATE customer SET email='changed@example.test' WHERE id=$1`,[fixed.linked_customer_id])
  assert.equal((await mirrorRows(pool,fixed.linked_customer_id,fixed.flow_email_normalized)).length,0)
  await pool.query(`INSERT INTO customer(id,email,has_account) VALUES
    ('cus_buyer','buyer@example.test',true),('other','multi@example.test',true),('guest',' MULTI@example.test ',false);
    INSERT INTO d4u_customer_refresh_session(id,customer_id,family_id,token_hash,expires_at)
      VALUES ('session','cus_buyer','family','hash',now()+interval '1 day')`)
  await db.run(work => claimFlowProducts(work,'other','multi@example.test'))
  assert.equal((await mirrorRows(pool,'other','multi@example.test')).length,0)
  await pool.query(`DELETE FROM customer WHERE id='guest';
    INSERT INTO ${table}(id,source_key,flow_product_no,flow_email_normalized,flow_cus_id,order_no,status,audit_bucket)
    VALUES ('FS_'||repeat('D',32),'flow:new_products:CD4','CD4','multi@example.test','CUS04','CD4','','B2_NOT_IN_MEDUSA')`)
  await db.run(work => claimFlowProducts(work,'other','multi@example.test'))
  assert.equal((await mirrorRows(pool,'other','multi@example.test')).length,0)
  const buyer = {id,email,has_account:true}
  const vipBuyer = {id:'vip',email:'vip@example.test',has_account:true}
  const direct = {ID:'DIRECT','Customer ID':'CUS01'}
  const flow = t.mock.method(globalThis,'fetch',async () => Response.json({products:[direct]}))
  const service = accountService({ db, native: {
    get:async (key:string) => key === id ? buyer : vipBuyer,
    find:async (address:string) => address === email ? buyer : vipBuyer,
    passwordProviders:async()=>[],
  } } as unknown as AccountDependencies)
  const page = () => service.studioOrders(id,'family')
  delete process.env.REDIS_URL
  let logged!: () => void
  const compared = new Promise<void>(resolve => { logged=resolve })
  const logs = t.mock.method(console,'info',()=>logged())
  for (const mode of ['direct','shadow']) {
    process.env.FLOW_PRODUCTS_MODE = mode
    assert.equal((await page()).orders[0].order_no,'DIRECT')
  }
  await compared
  assert.equal(logs.mock.callCount(),1)
  assert.deepEqual(Object.keys(logs.mock.calls[0].arguments[1] as object).sort(),
    ['direct_count','direct_ms','mirror_count','mirror_ms','only_in_direct_count','only_in_mirror_count'])
  assert.equal((await mirrorRows(pool,id,email)).length,0)
  process.env.FLOW_PRODUCTS_MODE = 'mirror'
  process.env.FLOW_PRODUCTS_REFRESH_ENABLED = 'false'
  await assert.rejects(service.studioOrders(id,undefined),{status:403})
  assert.equal((await mirrorRows(pool,id,email)).length,0)
  const first = await page()
  assert.equal(first.orders.length,2)
  const [one,two] = first.orders.sort((a,b) => a.detail_key! < b.detail_key! ? -1 : 1)
  assert.notEqual(one.detail_key,two.detail_key)
  assert.equal(one.order_no,two.order_no)
  assert.equal((await service.studioOrder(id,'family','CD1')).order.detail_key,one.detail_key)
  const mediaClient = await pool.connect()
  try { await stageMediaFixture(mediaClient,'CD1') } finally { mediaClient.release() }
  for (const piece of first.orders) {
    const {order} = await service.studioOrder(id,'family',piece.detail_key!)
    assert.deepEqual(order.galleries,piece.status === 'Completed'
      ? [{kind:'sketch',media:[{type:'image',url:'https://img.365d4u.cn/a.jpg'}]},...stageGalleries] : [])
    assert.equal(order.status,piece.status)
    assert.equal(order.balance_cents,piece.status === 'Completed' ? 8000 : null)
    assert.equal(await mirrorDetail(pool,'other','multi@example.test',piece.detail_key!),null)
  }
  await assert.rejects(service.studioOrder(id,'family',(await pool.query(`SELECT id FROM ${table} WHERE order_no='CD2'`)).rows[0].id),{status:404})
  assert.equal(flow.mock.callCount(),2)
  process.env.FLOW_PRODUCTS_MODE = 'direct'
  assert.equal((await page()).orders[0].order_no,'DIRECT')
  process.env.FLOW_PRODUCTS_MODE = 'mirror'
  process.env.FLOW_PRODUCTS_REFRESH_ENABLED = 'true'
  const refresh = (products: unknown[]) => refreshFlowProducts(db,id,email,async()=>Response.json({success:true,products}))
  const update = {...direct,ID:'CD1',record_id:'',STATU_TS:'Delivered','ALREADY PAID':100,
    '3d_design':['https://img.365d4u.cn/cad.jpg'],storefront_detail:{shipment:{tracking_number:'ABC'}}}
  await refresh([update,{...direct,ID:'NEW'}, {...direct,ID:'TEST_WEB_1','PRODUCT NAME':'[Test] fixture'}])
  await refresh([{...update,ID:'NEW',STATU_TS:'must not arrive'}, {...direct,ID:'NEW'}])
  assert.deepEqual((await pool.query(`SELECT source_key FROM ${table} WHERE order_no='CD1' ORDER BY source_key`)).rows,
    [{source_key:'flow:new_products: #cd1 '},{source_key:'flow:new_products:CD1'}])
  const changed = await mirrorDetail(pool,id,email,first.orders.find(o=>o.status==='Completed')!.detail_key!)
  assert.equal(changed?.status,'Delivered')
  assert.equal(changed?.balance_cents,0)
  assert.equal(changed?.galleries.length,3)
  assert.deepEqual(changed?.galleries[2],stageGalleries[1])
  assert.equal(changed?.shipment?.carrier,'DHL')
  assert.equal(changed?.shipment?.tracking_number,'ABC')
  assert.equal((await mirrorRows(pool,id,email)).length,3)
  await pool.query(`UPDATE ${table} SET link_source='admin_manual' WHERE order_no='NEW';
    UPDATE ${table} SET link_source='hold' WHERE flow_product_no=' #cd1 '`)
  await refresh([{...update,ID:'NEW'},{...update,ID:' #cd1 '}])
  const beforeError = await mirrorRows(pool,id,email)
  await refresh([])
  await assert.rejects(refreshFlowProducts(db,id,email,async()=>Response.json({success:false,products:[]})),{status:503})
  await assert.rejects(refresh([direct,{...direct,'Customer ID':'CUS02'}]),{status:409})
  assert.deepEqual(await mirrorRows(pool,id,email),beforeError)
  assert.deepEqual((await pool.query(`SELECT status FROM ${table} WHERE link_source IN ('admin_manual','hold') ORDER BY status`)).rows,
    [{status:''},{status:'Cancelled'}])
  await pool.query(`UPDATE ${table} SET flow_email_normalized='buyer@example.test',link_source='hold',
    audit_bucket='C1_MULTI_CUS' WHERE order_no='CD3'`)
  await refresh([{...direct,ID:'C1-REJECTED'}])
  assert.equal(await mirrorDetail(pool,id,email,'C1-REJECTED'),null)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release=resolve })
  flow.mock.mockImplementation(async()=>{ await gate; return Response.json({products:[]}) })
  try {
    const a = await page()
    assert.equal(a.orders.length,2)
    assert.equal((await page()).orders.length,2)
    await tick()
    assert.equal(flow.mock.callCount(),4)
  } finally { release() }
  await nativeFixtures(pool)
  const paid = async () => (await db.run(work => mirrorProducts(work,id,email,['standard','custom']))).native_orders
  assert.deepEqual((await paid()).map(o=>[o.order_kind,o.net_minor,o.minor_digits]).sort(),[['custom',2500,2],['standard',405,0]])
  const ledgerTimes: number[] = []
  for (let n=0;n<100;n++) {
    const start = performance.now()
    const rows = await paid()
    ledgerTimes.push(performance.now()-start)
    assert.equal(rows.length,2)
  }
  const ledgerP95 = ledgerTimes.sort((a,b)=>a-b)[94]
  t.diagnostic(`100 merged reads including both native ledgers p95=${ledgerP95.toFixed(2)}ms`)
  await db.run(work => work.transaction(async tx => {
    await tx.query('SET TRANSACTION READ ONLY')
    assert.deepEqual((await mirrorProducts(work,id,email,['standard'])).native_orders.map(o=>o.order_kind),['standard'])
    assert.deepEqual((await mirrorProducts(work,id,email,['custom'])).native_orders.map(o=>o.order_kind),['custom'])
    assert.deepEqual((await mirrorProducts(work,id,email,['invoice'])).native_orders,[])
    assert.equal((await mirrorDetail(work,id,email,'CD1'))?.status,'Delivered')
  }))
  assert.deepEqual((await db.run(work => mirrorProducts(work,'other','multi@example.test',['custom','standard']))).native_orders,[])
  await pool.query(`UPDATE ${table} SET native_order_id='standard' WHERE order_no='NEW';
    UPDATE d4u_custom_order SET order_no=' #cd1 ' WHERE id='custom_1'`)
  assert.deepEqual(await paid(),[])
  await pool.query(`UPDATE ${table} SET native_order_id=null WHERE order_no='NEW';
    UPDATE payment_collection SET refunded_amount=405 WHERE id='pc';
    INSERT INTO refund(id,payment_id,amount,raw_amount,status) VALUES ('refund','p',405,'{}','succeeded')`)
  assert.deepEqual(await paid(),[])
  await pool.query(`UPDATE ${table} SET link_source='auto_order_no',flow_email_normalized=NULL WHERE order_no='NEW'`)
  assert.ok(await mirrorDetail(pool,id,email,'NEW'))
  await pool.query(`INSERT INTO customer(id,email,has_account) VALUES ('vip','vip@example.test',true);
    INSERT INTO d4u_customer_refresh_session(id,customer_id,family_id,token_hash,expires_at)
      VALUES ('vip_session','vip','vip_family','vip_hash',now()+interval '1 day');
    INSERT INTO ${table}(id,source_key,flow_product_no,order_no,status,title,link_source,audit_bucket,
      linked_customer_id,flow_email_normalized,total_cents,paid_cents,preview_url,detail_json)
    SELECT 'FS_'||upper(md5(n::text)), 'flow:new_products:VIP'||n,'VIP'||n,'VIP'||n,'In production',
      'Handcrafted pendant','auto_email','A1_LINKED',CASE WHEN n<=250 THEN 'vip' ELSE 'user'||n END,
      CASE WHEN n<=250 THEN 'vip@example.test' ELSE 'user'||n||'@example.test' END,
      10000,5600,'https://img.365d4u.cn/item.jpg',
      jsonb_build_object('stage_updates',jsonb_build_object('sketch',repeat('x',5000)))
    FROM generate_series(1,40000) n;
    ANALYZE ${table}`)
  const args = ['vip','vip@example.test',mailboxWhitespace]
  const plan = (await pool.query('EXPLAIN ANALYZE '+mirrorListSql,args)).rows.map(r=>r['QUERY PLAN']).join('\n')
  assert.match(plan,/idx_d4u_flow_staging_linked_customer/)
  assert.doesNotMatch(mirrorListSql,/detail_json|SELECT \*/i)
  process.env.FLOW_PRODUCTS_REFRESH_ENABLED = 'false'
  const list = () => service.studioOrders('vip','vip_family')
  const vip = await list()
  assert.equal(vip.orders.length,250)
  const bytes = Buffer.byteLength(JSON.stringify(vip))
  assert.ok(bytes<128*1024)
  const times: number[] = []
  for (let n=0;n<100;n++) {
    const start = performance.now()
    await list()
    times.push(performance.now()-start)
  }
  const p95 = times.sort((a,b)=>a-b)[94]
  t.diagnostic(plan)
  t.diagnostic(`VIP 250 products, ${bytes} bytes, 100 account reads p95=${p95.toFixed(2)}ms`)
  assert.ok(p95<20 && ledgerP95<20)
})

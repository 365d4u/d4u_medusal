import { POST as retired } from '../src/api/wp-json/cus365d/v1/auto_create_order/route'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { authenticateWoo,createInput,listOptions,statusIds,legacyOrder,nativeOrder,orderSource } from '../src/lib/woocommerce-contract'
import { wooHandler,wooDependencies } from '../src/lib/woocommerce-http'
import { crmWebsiteInvoice } from '../src/lib/woocommerce-crm-invoice'
import { GET as wooOrders } from '../src/api/wp-json/wc/v3/orders/route'
import { GET as wooOrder } from '../src/api/wp-json/wc/v3/orders/[id]/route'
import { GET as wooStatus } from '../src/api/wp-json/cus365d/v1/get_order_status/route'
import { WooRepository } from '../src/lib/woocommerce-repository'
import { importWooSnapshots,validateWooSnapshots } from '../src/lib/woocommerce-snapshot'
import { invoiceCompatKey,invoiceShortKey,validInvoiceKey,invoiceSharePath } from '../src/lib/invoices'
import { paidPayload } from '../src/lib/paid-notifications'
import { redactWooUrl,registerWooLogRedaction } from '../src/lib/woocommerce-logging'

const env={WOO_COMPAT_CONSUMER_KEY:'ck_test',WOO_COMPAT_CONSUMER_SECRET:'cs_test',WOO_COMPAT_CREATE_ENABLED:'true',STOREFRONT_URL:'https://store.example.invalid'}
const credentials={consumer_key:'ck_test',consumer_secret:'cs_test'}
const snapshot=(id:number,status='processing')=>({id,number:String(id),status,order_key:'wc_order_fixture',currency:'USD',total:'12.00',billing:{email:'fixture@example.invalid'},shipping:{},meta_data:[{key:'is_respond_order',value:'1'},{key:'_respond',value:'fixture-contact'}],refunds:[],date_created_gmt:'2026-09-01T00:00:00',date_modified_gmt:'2026-09-03T00:00:00',date_paid_gmt:'2026-09-02T00:00:00'})
function response(){return {code:0,body:null as any,headers:{} as Record<string,string>,setHeader(k:string,v:string){this.headers[k]=v},status(n:number){this.code=n;return this},json(body:any){this.body=body;return this}}}

test('HTTP logging redacts Woo query credentials including failed requests and referrers',()=>{
  const url='/wp-json/wc/v3/orders?consumer_key=PRIVATE&consumer_secret=PRIVATE2&page=1'
  assert.equal(redactWooUrl(url),'/wp-json/wc/v3/orders?consumer_key=[redacted]&consumer_secret=[redacted]&page=1')
  assert.equal(redactWooUrl('/orders?consumer%5fsecret=PRIVATE'),'/orders?consumer%5fsecret=[redacted]')
  registerWooLogRedaction()
  const morgan=require('morgan'),req={originalUrl:url,headers:{referer:'https://example.invalid'+url}}
  assert.equal(morgan.url(req).includes('PRIVATE'),false)
  assert.equal(morgan.referrer(req).includes('PRIVATE'),false)
})

test('HTTP request URL and Referer redact custom payment card tokens on both token routes', () => {
  registerWooLogRedaction()
  const morgan = require('morgan')
  for (const path of ['/pay/secret-test-token', '/store/payment-cards/secret-test-token/payment-intents',
    '/custom-payment-cards/secret-test-token', '/store/custom-orders/payment-cards/secret-test-token/pay',
    '/custom-payment/return?ref=secret-test-token', '/custom-payment/callback?token=secret-test-token&PayerID=secret-test-token&intent_id=secret-test-token']) {
    const safe = path.replaceAll('secret-test-token', '[REDACTED]')
    const req = { originalUrl: path, headers: { referer: 'https://example.invalid' + path } }
    assert.equal(morgan.url(req), safe)
    assert.equal(morgan.referrer(req), 'https://example.invalid' + safe)
  }
})

test('Woo authentication preserves Basic and query credentials and fails closed',()=>{
  assert.doesNotThrow(()=>authenticateWoo({},credentials,env))
  assert.doesNotThrow(()=>authenticateWoo({authorization:'Basic '+Buffer.from('ck_test:cs_test').toString('base64')},{},env))
  for(const headers of [{authorization:'Bearer bad'},{authorization:'Basic !!!'}])assert.throws(()=>authenticateWoo(headers,credentials,env),{status:401})
  assert.throws(()=>authenticateWoo({}, {...credentials,consumer_secret:'wrong'},env),{status:401})
  assert.throws(()=>authenticateWoo({},credentials,{}),{status:503})
  assert.doesNotThrow(()=>authenticateWoo({},credentials,{WOO_COMPAT_API_KEYS:JSON.stringify([{...credentials}])}))
})
test('Woo parameters match observed callers, timezone boundaries and decimal invoice amounts',()=>{
  assert.deepEqual(statusIds(['00123','-1','missing','123','4abc',0]),['123','4'])
  assert.deepEqual(statusIds('-1,0'),[])
  assert.throws(()=>statusIds([]),{code:'invalid_order_ids'})
  assert.throws(()=>statusIds(Array(1001).fill('1')))
  const q=listOptions({page:'2',per_page:'100',after:'2026-09-01T00:00:00',status:'any',orderby:'date',order:'desc'},'Asia/Shanghai')
  assert.equal(q.after,'2026-08-31T16:00:00.000Z')
  assert.equal(q.page,2)
  for(const query of [{page:'-1'},{per_page:101},{order:'desc; SELECT 1'},{after:'tomorrow'},{status:'captured'}])assert.throws(()=>listOptions(query))
  assert.throws(()=>listOptions({after:'2026-03-08T02:30:00'},'America/Los_Angeles'))
  assert.equal(createInput({name:'<b>Custom Piece</b>',amount:'12.9',respond_id:'42'}).amount,12.9)
  const crm=createInput({name:'Fee',amount:'12.09',crm_id:'42'}).metadata
  assert.ok('_crm' in crm);assert.equal(crm._crm,'42')
  assert.throws(()=>createInput({name:'Fee',amount:1,respond_id:'1',crm_id:'2'}),{code:'invalid_source_id'})
  assert.equal(createInput({name:'Fee',amount:0.99,respond_id:'1'}).amount,0.99)
  for (const amount of ['1e2', '12.009', '1.0001', '12abc', '10USD', '0.00', '-3']) {
    assert.throws(()=>createInput({name:'Fee',amount,crm_id:'42'}),{code:'invalid_amount'})
  }
})
test('Source flags, token aliases and existing Medusa links remain consistent',()=>{
  const r={token:'a'.repeat(64)},key=invoiceCompatKey(r.token)
  assert.match(key,/^wc_order_[A-Za-z0-9]{13}$/)
  assert.equal(invoiceCompatKey(r.token),key)
  const old='wc_order_'+createHash('sha256').update('woocommerce:'+r.token).digest('hex').slice(0,32)
  assert.ok(validInvoiceKey(r,old))
  assert.equal(validInvoiceKey({token:'b'.repeat(64)},old),false)
  for(const invalid of [old.slice(0,22),key.slice(0,-1),key+'a','wc_order_'+ 'a'.repeat(13)])
    assert.equal(validInvoiceKey(r,invalid),false)
  assert.ok(validInvoiceKey(r,key));assert.ok(validInvoiceKey(r,invoiceShortKey(r.token)));assert.ok(validInvoiceKey(r,r.token))
  assert.equal(validInvoiceKey({token:'b'.repeat(64)},key),false)
  assert.equal(orderSource({is_respond_order:'0',is_crm_order:'1',_wc_order_attribution_source_type:'admin'}),'CRM')
  assert.equal(orderSource({is_respond_order:'1',is_crm_order:1}),'Respond')
  assert.equal(orderSource({_wc_order_attribution_source_type:'organic'}),'organic')
  assert.equal(paidPayload({display_id:200001,total:1,created_at:'2026-09-01',metadata:{is_respond_order:0,is_crm_order:1}}, {provider_id:'pp_paypal_paypal',data:{capture_id:'capture-fixture'},captured_at:'2026-09-01'})?.source_type,'CRM')
})
test('Serialization preserves native IDs and excludes internal metadata and gateway secrets',()=>{
  const order={id:'order_internal',display_id:200000,currency_code:'usd',total:12,created_at:'2026-09-01T00:00:00Z',updated_at:'2026-09-02T00:00:00Z',metadata:{woo_compat:true,is_crm_order:1,_crm:'fixture',invoice_request_key:'PRIVATE'},items:[{title:'Fee',quantity:1,unit_price:12}]}
  const invoice={display_id:order.display_id,token:'a'.repeat(64)},key=invoiceCompatKey(invoice.token)
  const out=nativeOrder(order,{status:'processing',paid_at:'2026-09-02T00:00:00Z'},invoice,[{provider_id:'pp_paypal_paypal',captured_at:'2026-09-02',data:{binding:{order_id:'paypal-fixture'},capture_id:'capture-fixture',seal:'PRIVATE'},refunds:[{id:'ref_fixture',amount:2}]}],key,env.STOREFRONT_URL,'Asia/Shanghai')
  assert.equal(out.id,200000);assert.equal(out.total,'12.00');assert.equal(out.status,'processing');assert.equal(out.date_created,'2026-09-01T08:00:00')
  assert.equal(out.fee_lines.length,1);assert.equal(out.line_items.length,0)
  assert.equal(out.order_key,key);assert.equal(out.payment_url,env.STOREFRONT_URL+invoiceSharePath(invoice))
  assert.equal(out.transaction_id,'capture-fixture');assert.equal(out.refunds[0].total,'-2.00')
  assert.equal(JSON.stringify(out).includes('PRIVATE'),false)
  assert.ok(out.meta_data.some(m=>m.key==='_ppcp_paypal_order_id'&&m.value==='paypal-fixture'))
  const old={id:123,status:'wc-completed',total_amount:'7.50',origin:'Respond',meta_data:[]}
  assert.equal(legacyOrder(old).status,'completed');legacyOrder(old);assert.equal(old.meta_data.length,0)
  assert.equal(legacyOrder(old).payment_url,'')
  assert.deepEqual(legacyOrder({id:123,woo_rest:snapshot(123)}),snapshot(123))
})
test('CRM invoices require the trusted worker, bind the request, preserve cents and suppress duplicate email',async()=>{
  const calls:any[]=[]
  const handler=crmWebsiteInvoice({
    createInvoice:async (...args:any[])=>{calls.push(args);return {display_id:200001}},
    invoiceRecord:async()=>({token:'a'.repeat(64)}),
    repository:()=>({summaries:async()=>[]}),
  } as any,{...env,WOO_CRM_WORKER_IPS:'192.0.2.3'})
  const key='payment-request:123'
  const req={socket:{remoteAddress:'127.0.0.1'},headers:{'x-forwarded-for':'192.0.2.3','idempotency-key':key},
    body:{name:'Deposit',amount:'12.39',crm_id:'9007199254740993',request_id:key,note:'Due now',metadata:{no_ocean_limit:true}}}
  const run=async(override:any={})=>{const r=response();await handler({...req,...override} as any,r as any);return r}
  assert.equal((await run({socket:{remoteAddress:'192.0.2.4'}})).code,410)
  assert.equal((await run({headers:{...req.headers,'x-forwarded-for':'192.0.2.3, 192.0.2.8'}})).code,410)
  assert.equal((await run({body:{...req.body,request_id:'other'}})).code,400)
  assert.equal((await run({body:{...req.body,respond_id:'1'}})).code,400)
  assert.equal(calls.length,0)
  const r=await run()
  assert.equal(r.code,200)
  assert.equal(r.body.source,'CRM')
  assert.equal(r.body.order_id,200001)
  assert.equal(r.body.payment_url,env.STOREFRONT_URL+'/payit/200001/'+invoiceCompatKey('a'.repeat(64)))
  await run()
  assert.equal(calls[0][3],calls[1][3])
  assert.equal(calls[0][1].items[0].unit_price,12.39)
  assert.equal(calls[0][4].suppressEmail,true)
  assert.equal(calls[0][4].metadata._crm,'9007199254740993')
  assert.equal(calls[0][4].metadata.no_ocean_limit,undefined)
})

test('HTTP contracts: authenticated reads, anonymous batch, retired writes and no extra sends',async()=>{
  let received:any,reads=0
  const repository:any={list:async()=>{reads++;return {orders:[snapshot(12)],total:1,pages:1,partial:true}},detail:async()=>({order:snapshot(12),partial:false}),summaries:async()=>[],status:async()=>({'12':{status:'processing',source_type:'Respond',exists:true}})}
  const deps:any={repository:()=>repository,createInvoice:async(...args:any[])=>{received=args;return {display_id:200000}},invoiceRecord:async()=>({token:'a'.repeat(64)})}
  let res=response();await wooHandler('list',deps,env)({query:{},headers:{}},res);assert.equal(res.code,401);assert.equal(reads,0)
  res=response();await wooHandler('list',deps,env)({query:credentials,headers:{}},res);assert.equal(res.code,200);assert.ok(Array.isArray(res.body));assert.equal(res.headers['X-WP-TotalPages'],'1');assert.equal(res.headers['X-D4U-Legacy-Partial'],'true')
  res=response();await wooHandler('status',deps,env)({query:{order_ids:'12'},headers:{}},res);assert.deepEqual(res.body,{success:true,data:{'12':{status:'processing',source_type:'Respond',exists:true}}})
  res=response();await wooHandler('status',deps,env)({body:{order_ids:[-1]},headers:{}},res);assert.deepEqual(res.body,{success:true,data:[]})
  res=response();await wooHandler('status',deps,env)({body:{},headers:{}},res);assert.equal(res.code,400);assert.equal(res.body.code,'invalid_order_ids')
  const req={scope:{},headers:{'idempotency-key':'stable-request'},body:{name:'Custom',amount:12.9,respond_id:'42',note:'Customer note',metadata:{invoice_created_by:'attacker'}}}
  res=response();await retired(req as any,res as any)
  assert.equal(res.code,410)
  assert.deepEqual(res.body,{code:'LEGACY_WOO_RETIRED',message:'Legacy WooCommerce order creation endpoint is retired.'})
  assert.equal(received,undefined)

})

test('PostgreSQL repository: mixed-source pagination, payment states, collisions and snapshot import',async(t)=>{
  const db=new PGlite()
  const pool:any={query:(s:string,p?:any[])=>db.query(s,p),connect:async()=>({query:(s:string,p?:any[])=>db.query(s,p),release(){}})}
  try{
    await db.exec(`CREATE TABLE "order"(id text PRIMARY KEY,display_id integer,metadata jsonb DEFAULT '{}',created_at timestamptz,updated_at timestamptz,status text,version int DEFAULT 1,is_draft_order boolean DEFAULT false,deleted_at timestamptz);
      ALTER TABLE "order" ADD COLUMN currency_code text DEFAULT 'usd';
      CREATE TABLE payment_session(id text,payment_collection_id text,provider_id text,status text,data jsonb,deleted_at timestamptz);
      CREATE TABLE order_summary(order_id text,version int,totals jsonb,deleted_at timestamptz);
      CREATE TABLE d4u_custom_order(medusa_order_id text,deleted_at timestamptz);
      CREATE TABLE payment_collection(id text PRIMARY KEY,amount numeric,captured_amount numeric,refunded_amount numeric,authorized_amount numeric,deleted_at timestamptz);
      CREATE TABLE order_payment_collection(order_id text,payment_collection_id text,deleted_at timestamptz);
      CREATE TABLE payment(id text,payment_collection_id text,provider_id text,data jsonb,captured_at timestamptz,canceled_at timestamptz,created_at timestamptz,deleted_at timestamptz);
      CREATE TABLE refund(id text,payment_id text,amount numeric,note text,deleted_at timestamptz);
      CREATE TABLE d4u_content_record(id text,key text UNIQUE,payload jsonb,updated_at timestamptz,deleted_at timestamptz);
      INSERT INTO "order"(id,display_id,created_at,updated_at,status,metadata) VALUES ('native',200000,'2026-09-01T00:00:00Z','2026-09-02T00:00:00Z','pending','{"is_crm_order":1,"_crm":"fixture"}');
      INSERT INTO order_summary VALUES ('native',1,'{"current_order_total":12}',NULL);
      INSERT INTO payment_collection VALUES ('pc',12,12,0,12,NULL);
      INSERT INTO order_payment_collection VALUES ('native','pc',NULL);
      INSERT INTO payment VALUES ('pay','pc','pp_paypal_paypal','{"capture_id":"fixture"}','2026-09-02T00:00:00Z',NULL,'2026-09-01T00:00:00Z',NULL);`)
    await db.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$2,$3)',['legacy','order:123',JSON.stringify({id:123,type:'shop_order',status:'wc-pending',total_amount:9,date_created_gmt:'2026-09-01 00:00:00',date_updated_gmt:'2026-09-01 00:00:00',origin:'Respond'})])
    const scope={resolve:()=>({graph:async()=>({data:[{id:'native',display_id:200000,currency_code:'usd',total:12,created_at:'2026-09-01',updated_at:'2026-09-02',metadata:{is_crm_order:1,_crm:'fixture'},items:[]}]})})}
    const repo=new WooRepository(scope,pool,'UTC')
    await t.test('Woo routes hide promoted custom orders from reads, counts and display number collisions', async t => {
      t.mock.method(wooDependencies, 'repository', () => repo)
      const original = process.env.WOO_COMPAT_API_KEYS
      process.env.WOO_COMPAT_API_KEYS = JSON.stringify([credentials])
      t.after(() => {
        if (original === undefined) delete process.env.WOO_COMPAT_API_KEYS
        else process.env.WOO_COMPAT_API_KEYS = original
      })
      await db.exec(`INSERT INTO "order"(id,display_id,status,metadata) VALUES
        ('custom-both',200001,'pending','{"d4u_ledger_authority":"customization_module","order_kind":"custom_bespoke"}'),
        ('early-custom',123,'pending','{"custom_order_id":"co_early"}'),
        ('custom-authority',123,'pending','{"d4u_ledger_authority":"customization_module"}'),
        ('custom-kind',200002,'pending','{"order_kind":"custom_bespoke"}')`)
      const list = response()
      await wooOrders({ query: credentials }, list)
      assert.equal(list.code, 200)
      assert.equal(list.headers['X-WP-Total'], '2')
      assert.deepEqual(list.body.map(order => order.id), [200000, 123])
      const history = response()
      await wooOrder({ params: { id: '123' }, query: credentials }, history)
      assert.equal(history.code, 200)
      assert.equal(history.body.id, 123)
      const status = response()
      await wooStatus({ query: { order_ids: '200000,200001,200002,123' } }, status)
      assert.equal(status.code, 200)
      assert.deepEqual(status.body.data['200000'], { status: 'processing', source_type: 'CRM', exists: true })
      assert.deepEqual(status.body.data['123'], { status: 'pending', source_type: 'Respond', exists: true })
      for (const id of ['200001', '200002']) {
        assert.deepEqual(status.body.data[id], { status: null, source_type: '', exists: false })
        const detail = response()
        await wooOrder({ params: { id }, query: credentials }, detail)
        assert.equal(detail.code, 404)
      }
    })
    await t.test('Pagination combines namespaces before sorting and filters; empty pages retain totals',async()=>{
      const one=await repo.list(listOptions({per_page:1})),two=await repo.list(listOptions({per_page:1,page:2})),empty=await repo.list(listOptions({page:3,per_page:1}))
      assert.equal(one.total,2);assert.equal(one.pages,2);assert.equal(one.orders[0].id,200000);assert.equal(two.orders[0].id,123);assert.equal(two.partial,true);assert.deepEqual(empty.orders,[]);assert.equal(empty.total,2)
      assert.equal((await repo.list(listOptions({status:'processing'}))).total,1)
      assert.equal((await repo.list(listOptions({after:'2026-09-01T00:00:00Z'}))).total,0)
      assert.equal((await repo.list(listOptions({before:'2026-09-02T00:00:00Z'}))).total,2)
    })
    await t.test('paid installment status agrees in lists, details, filters and batch lookup',async()=>{
      for (const method of ['afterpay','klarna']) {
        await db.query("UPDATE payment SET provider_id=$1",['pp_oceanpayment-'+method+'_oceanpayment'])
        const page=await repo.list(listOptions({status:'paid'}))
        assert.equal(page.total,1)
        assert.equal(page.orders[0].status,'paid')
        assert.equal(page.orders[0].needs_payment,false)
        assert.equal(page.orders[0].date_paid_gmt,'2026-09-02T00:00:00')
        assert.equal((await repo.detail('200000')).order.status,'paid')
        assert.equal((await repo.status(['200000']))['200000'].status,'paid')
        await db.exec(`UPDATE "order" SET status='completed' WHERE id='native'`)
        assert.equal((await repo.detail('200000')).order.status,'completed')
        await db.exec('UPDATE payment_collection SET refunded_amount=12')
        assert.equal((await repo.detail('200000')).order.status,'refunded')
        await db.exec(`UPDATE "order" SET status='pending' WHERE id='native'; UPDATE payment_collection SET refunded_amount=0`)
      }
      await db.exec("UPDATE payment SET provider_id='pp_paypal_paypal'")
    })
    await t.test('Status lookup preserves unknown IDs and source; partial refunds stay paid',async()=>{
      assert.deepEqual(await repo.status(['123','200000','999']),{'123':{status:'pending',source_type:'Respond',exists:true},'200000':{status:'processing',source_type:'CRM',exists:true},'999':{status:null,source_type:'',exists:false}})
      await assert.rejects(repo.detail('999'),{status:404})
      await db.exec("UPDATE payment_collection SET refunded_amount=2; INSERT INTO refund VALUES ('refund1','pay',2,'Fixture',NULL)")
      const partial=(await repo.detail('200000')).order;assert.equal(partial.status,'processing');assert.equal(partial.refunds[0].total,'-2.00')
      await db.exec('UPDATE payment_collection SET refunded_amount=12');assert.equal((await repo.detail('200000')).order.status,'refunded')
      await db.exec('UPDATE payment_collection SET captured_amount=0,refunded_amount=0');assert.equal((await repo.detail('200000')).order.status,'on-hold')
      await db.exec('UPDATE payment_collection SET authorized_amount=0');assert.equal((await repo.detail('200000')).order.status,'pending')
      await db.exec("UPDATE \"order\" SET status='canceled'");assert.equal((await repo.detail('200000')).order.status,'cancelled')
    })
    await t.test('Snapshots enrich only existing archives, preserve full contracts, reject stale imports atomically',async()=>{
      assert.equal(await importWooSnapshots(pool,[snapshot(123)]),1)
      const detail=await repo.detail('123');assert.equal(detail.partial,false);assert.deepEqual(detail.order,snapshot(123));assert.equal((await repo.status(['123']))['123'].source_type,'Respond')
      assert.equal(await importWooSnapshots(pool,[snapshot(123)]),1)
      await assert.rejects(importWooSnapshots(pool,[{...snapshot(123),date_modified_gmt:'2026-08-01T00:00:00'}]),/older/)
      await assert.rejects(importWooSnapshots(pool,[snapshot(123,'refunded'),snapshot(999)]),/matching historical archive/)
      assert.equal((await repo.detail('123')).order.status,'processing')
      assert.throws(()=>validateWooSnapshots([snapshot(123),snapshot(123)]),/duplicate/)
    })
    await t.test('An overlapping number fails closed without reassigning either order',async()=>{
      await db.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$2,$3)',['conflict','order:200000',JSON.stringify({id:200000,type:'shop_order',total_amount:1})])
      await assert.rejects(repo.detail('200000'),{code:'woocommerce_order_id_conflict',status:409})
      await assert.rejects(repo.status(['200000']),{status:409})
      await assert.rejects(repo.list(listOptions({})),{status:409})
      assert.equal((await db.query<any>(`SELECT display_id FROM "order" WHERE id='native'`)).rows[0].display_id,200000)
      assert.equal((await repo.detail('123')).order.id,123)
    })
  }finally{await db.close()}
})

test('WOO-01: unified Klarna/Afterpay awaiting_clearing (80000) shows paid + method in Woo App & CRM, and degrades cleanly without d4u_payment_intent table',async()=>{
  const db=new PGlite()
  const pool:any={query:(s:string,p?:any[])=>db.query(s,p),connect:async()=>({query:(s:string,p?:any[])=>db.query(s,p),release(){}})}
  try{
    await db.exec(`CREATE TABLE "order"(id text PRIMARY KEY,display_id integer,metadata jsonb DEFAULT '{}',created_at timestamptz,updated_at timestamptz,status text,version int DEFAULT 1,is_draft_order boolean DEFAULT false,currency_code text DEFAULT 'usd',deleted_at timestamptz);
      CREATE TABLE payment_session(id text,payment_collection_id text,provider_id text,status text,data jsonb,deleted_at timestamptz);
      CREATE TABLE order_summary(order_id text,version int,totals jsonb,deleted_at timestamptz);
      CREATE TABLE d4u_custom_order(medusa_order_id text,deleted_at timestamptz);
      CREATE TABLE payment_collection(id text PRIMARY KEY,amount numeric,captured_amount numeric,refunded_amount numeric,authorized_amount numeric,deleted_at timestamptz);
      CREATE TABLE order_payment_collection(order_id text,payment_collection_id text,deleted_at timestamptz);
      CREATE TABLE payment(id text,payment_collection_id text,provider_id text,data jsonb,captured_at timestamptz,canceled_at timestamptz,created_at timestamptz,deleted_at timestamptz);
      CREATE TABLE refund(id text,payment_id text,amount numeric,note text,deleted_at timestamptz);
      CREATE TABLE d4u_content_record(id text,key text UNIQUE,payload jsonb,updated_at timestamptz,deleted_at timestamptz);
      INSERT INTO "order"(id,display_id,created_at,updated_at,status,metadata,currency_code) VALUES
        ('inv_k',200701,'2026-12-26T00:00:00Z','2026-12-26T00:00:00Z','pending','{"is_invoice":true,"is_crm_order":1}','usd'),
        ('inv_a',200702,'2026-12-26T00:01:00Z','2026-12-26T00:01:00Z','pending','{"is_invoice":true,"is_crm_order":1}','usd');
      INSERT INTO order_summary VALUES ('inv_k',1,'{"current_order_total":150}',NULL),('inv_a',1,'{"current_order_total":240.5}',NULL);
      INSERT INTO payment_collection VALUES ('pc_k',150,0,0,0,NULL),('pc_a',240.5,0,0,0,NULL);
      INSERT INTO order_payment_collection VALUES ('inv_k','pc_k',NULL),('inv_a','pc_a',NULL);`)
    const byId:Record<string,any>={
      inv_k:{id:'inv_k',display_id:200701,currency_code:'usd',total:150,created_at:'2026-12-26T00:00:00Z',updated_at:'2026-12-26T00:00:00Z',metadata:{is_invoice:true,is_crm_order:1},items:[]},
      inv_a:{id:'inv_a',display_id:200702,currency_code:'usd',total:240.5,created_at:'2026-12-26T00:01:00Z',updated_at:'2026-12-26T00:01:00Z',metadata:{is_invoice:true,is_crm_order:1},items:[]},
    }
    const scope={resolve:()=>({graph:async({filters}:any)=>({data:byId[filters.id]?[byId[filters.id]]:[]})})}
    const repo=new WooRepository(scope,pool,'UTC')
    // Before d4u_payment_intent exists: zero error, both remain pending.
    assert.equal((await repo.detail('200701')).order.status,'pending')
    assert.equal((await repo.status(['200701','200702']))['200701'].status,'pending')
    assert.equal((await repo.list(listOptions({status:'pending'}))).total,2)

    // Install d4u_payment_intent and insert unified 80000 awaiting_clearing intents (zero payment_session/payment rows).
    await db.exec(`CREATE TABLE d4u_payment_intent(id text PRIMARY KEY,business_env text,target_type text,target_id text,
      status text,channel text,provider_id text,clearing_kind text,amount_cents bigint,currency_code text,
      authorized_at timestamptz,created_at timestamptz DEFAULT now());`)
    const envName=process.env.BUSINESS_ENVIRONMENT||(process.env.NODE_ENV==='production'?'production':'test')
    // Mismatched rows (wrong env, wrong amount, awaiting_customer, wrong clearing_kind) must NEVER flip pending -> paid.
    await db.query(`INSERT INTO d4u_payment_intent(id,business_env,target_type,target_id,status,channel,provider_id,clearing_kind,amount_cents,currency_code) VALUES
      ('bad_env','other-env','invoice','inv_k','awaiting_clearing','klarna','pp_oceanpayment-klarna_oceanpayment','ocean_80000',15000,'usd'),
      ('bad_amt',$1,'invoice','inv_k','awaiting_clearing','klarna','pp_oceanpayment-klarna_oceanpayment','ocean_80000',14900,'usd'),
      ('bad_st',$1,'invoice','inv_k','awaiting_customer','klarna','pp_oceanpayment-klarna_oceanpayment','ocean_80000',15000,'usd'),
      ('bad_ck',$1,'invoice','inv_k','awaiting_clearing','klarna','pp_oceanpayment-klarna_oceanpayment','paypal_pending',15000,'usd')`,[envName])
    assert.equal((await repo.detail('200701')).order.status,'pending')

    await db.query(`INSERT INTO d4u_payment_intent(id,business_env,target_type,target_id,status,channel,provider_id,clearing_kind,amount_cents,currency_code,authorized_at) VALUES
      ('upi_k',$1,'invoice','inv_k','awaiting_clearing','klarna','pp_oceanpayment-klarna_oceanpayment','ocean_80000',15000,'usd',now()),
      ('upi_a',$1,'invoice','inv_a','awaiting_clearing','afterpay','pp_oceanpayment-afterpay_oceanpayment','ocean_80000',24050,'usd',now())`,[envName])

    const klarnaDetail=(await repo.detail('200701')).order
    assert.equal(klarnaDetail.status,'paid')
    assert.equal(klarnaDetail.payment_method,'oceanpayment_klarana')
    assert.equal(klarnaDetail.payment_method_title,'Klarna')
    assert.equal(klarnaDetail.needs_payment,false)
    assert.equal(klarnaDetail.needs_processing,true)
    assert.equal(klarnaDetail.date_paid,null)
    assert.equal(klarnaDetail.transaction_id,'')

    const afterpayDetail=(await repo.detail('200702')).order
    assert.equal(afterpayDetail.status,'paid')
    assert.equal(afterpayDetail.payment_method,'oceanpayment_afterpay')
    assert.equal(afterpayDetail.payment_method_title,'Cash App Afterpay')

    const paidList=await repo.list(listOptions({status:'paid'}))
    assert.equal(paidList.total,2)
    assert.deepEqual(
      paidList.orders.map(o=>({id:o.id,status:o.status,method:o.payment_method,title:o.payment_method_title})),
      [
        {id:200702,status:'paid',method:'oceanpayment_afterpay',title:'Cash App Afterpay'},
        {id:200701,status:'paid',method:'oceanpayment_klarana',title:'Klarna'},
      ]
    )
    const crmStatus=await repo.status(['200701','200702'])
    assert.equal(crmStatus['200701'].status,'paid')
    assert.equal(crmStatus['200702'].status,'paid')
  }finally{await db.close()}
})

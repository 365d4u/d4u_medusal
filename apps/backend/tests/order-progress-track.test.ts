import { seedSketchVersions } from './stage-media-fixture'
import { projectProgressCard } from '../src/modules/customer-account/paid-order-projection'
import { disabledRefund, historicalRefund } from './historical-refund-fixture'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { realpath } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { test, type TestContext } from 'node:test'
import express from 'express'
import { createDefaultGenericJewelryAnchor } from '../src/shared/contracts'
import { fixture, finance } from './customization-fixture'
import { installmentLines } from '../src/modules/oceanpayment/installments'
import { billing, protocolFixture } from './custom-gateway-fixture'
import { customOutbox, dispatchPendingCustomOutboxEvents } from '../src/modules/customization/outbox'
import { createPaymentIntent, capturePaymentIntent } from '../src/workflows/customization/intents'
import { recoverPendingRefunds, refundUnallocatedIntent } from '../src/workflows/customization/refunds'
import { accountDatabase } from '../src/modules/customer-account/database'
import { recordManualRefund } from '../src/modules/customer-account/manual-refunds'
import { type CustomizationRuntime, getCard } from '../src/modules/customization/store'
import { checkoutCard } from '../src/modules/customization/queries'
import { POST as confirm } from '../src/api/store/track/confirm/route'
import { reconcilePaidOrders } from '../src/modules/customer-account/reconcile-paid-orders'
import { paymentStatusSql } from '../src/modules/customer-account/order-products'
import { allowsStaffRequest } from '../src/lib/staff-access'
import { exerciseProgressQueue } from './order-progress-queue-fixture'
import { GET as queue } from '../src/api/admin/order-progress-queue/route'
import { POST as dismiss } from '../src/api/admin/order-progress-queue/[orderId]/dismiss/route'
import { GET as quickOrders } from '../src/api/admin/order-progress-links/orders/route'
import { GET as shortList, POST as shortCreate } from '../src/api/admin/short-links/route'
import { POST as shortRevoke } from '../src/api/admin/short-links/[namespace]/[code]/revoke/route'
import { staffAudit } from '../src/lib/staff-audit'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { GET as search } from '../src/api/admin/order-progress-links/customers/search/route'
import { POST as createNotice } from '../src/api/admin/order-progress/route'
import { POST as create, GET as list } from '../src/api/admin/order-progress-links/route'
import { POST as revokeAdmin } from '../src/api/admin/order-progress-links/[id]/revoke/route'
import { Migration20261223051700 } from '../src/modules/customer-account/migrations/Migration20261223051700'
import middlewares from '../src/api/middlewares'
import { POST as issue } from '../src/api/internal/order-progress-links/route'
import { POST as revoke } from '../src/api/internal/order-progress-links/[id]/revoke/route'
import { POST as resolve } from '../src/api/store/track/resolve/route'
import { database, sha256 } from '../src/modules/payment-shared/security'
import { Migration20261223010000 } from '../src/modules/customer-account/migrations/Migration20261223010000'
import { Migration20261223052300 } from '../src/modules/customer-account/migrations/Migration20261223052300'
import { Migration20261223052301 } from '../src/modules/customer-account/migrations/Migration20261223052301'
import { Migration20261223052303 } from '../src/modules/customer-account/migrations/Migration20261223052303'
import { Migration20261224052304 } from '../src/modules/customer-account/migrations/Migration20261224052304'
import { Migration20261224052305 } from '../src/modules/customer-account/migrations/Migration20261224052305'
import { Migration20261224052400 } from '../src/modules/customer-account/migrations/Migration20261224052400'
import { Migration20261224064800 } from '../src/modules/customer-account/migrations/Migration20261224064800'
import { Migration20261229220000 } from '../src/modules/customer-account/migrations/Migration20261229220000'
import { Migration20261230150000 } from '../src/modules/customer-account/migrations/Migration20261230150000'
import { projectPaidOrder } from '../src/modules/customer-account/paid-order-projection'
import { assertPaymentCurrent } from '../src/modules/customer-account/order-payment-links'
import { redactWooUrl } from '../src/lib/woocommerce-logging'

const pgDir = process.env.ORDER_PROGRESS_TEST_PG_DIR
const issuePath = '/internal/order-progress-links'
const trackPath = '/store/track/resolve'
const cdn = 'https://img.3654u.top/'
const secret = 'local-test'
const product = 'CD26DEC0001'
const legacy='FLOW-2025-01'
const initialOwner='CUS514'

test('short link management grants are method-specific and logs omit searches and bearer codes',()=>{
  const base='/admin/short-links', revoke=base+'/pay/Bill_00-1/revoke'
  const orders={enabled:true,super_admin:false,pages:['custom-orders'],create_invoices:false,manage_payment_limit:false}
  const manager={...orders,pages:['short-links']}
  assert.ok(allowsStaffRequest(orders,'GET',base+'?q=test'))
  assert.ok(!allowsStaffRequest(orders,'POST',base))
  assert.ok(!allowsStaffRequest(orders,'POST',revoke))
  assert.ok(allowsStaffRequest({...orders,pages:['orders']},'GET',base))
  for (const grant of [manager,{...orders,super_admin:true,pages:[]}]) {
    assert.ok(allowsStaffRequest(grant,'GET',base))
    assert.ok(allowsStaffRequest(grant,'POST',base))
    assert.ok(allowsStaffRequest(grant,'POST',revoke))
    assert.ok(!allowsStaffRequest(grant,'GET',revoke))
    assert.ok(!allowsStaffRequest(grant,'POST',base+'/g/invalid!/revoke'))
    assert.ok(!allowsStaffRequest(grant,'DELETE',base))
  }
  assert.equal(redactWooUrl(base+'?q=https://example.test/private'),base)
  assert.equal(redactWooUrl(revoke),base+'/:namespace/:code/revoke')
})

async function setup(t: TestContext) {
  // By default the backend suite needs neither a network database nor a sibling build.
  if (!pgDir) process.env.DATABASE_URL = 'postgres://localhost/unused_progress_test'
  const url = new URL(process.env.DATABASE_URL!)
  const db = database(process.env.DATABASE_URL!)
  t.after(async () => { await db.end() })
  const psp = protocolFixture()
  let rt:CustomizationRuntime
  if (pgDir) {
    assert.equal(url.hostname,'127.0.0.1')
    assert.ok(Number(url.port)>10000 && !url.password && !url.searchParams.has('host'))
    assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
    const {rows:[identity]} = await db.query(`SELECT current_setting('data_directory') AS dir,
      current_setting('server_version_num')::int AS version`)
    assert.equal(await realpath(identity.dir),await realpath(pgDir))
    assert.equal(Math.floor(identity.version/10000),17)
    assert.equal((await db.query("SELECT to_regclass('public.d4u_order_progress_link') AS name")).rows[0].name,
      'd4u_order_progress_link')
    rt = {
      acl:{
        async resolvePhysicalAnchorSku(){return createDefaultGenericJewelryAnchor({physical_product_id:'prod_test',physical_variant_id:'var_test'})},
        async resolveOrEnsureCustomer(){throw new Error('Expected an existing customer')},
        async cancelMedusaOrder(){throw new Error('No native fulfillment')},
      },
      reader:{query:db.query.bind(db),snapshot:run=>run(db)},
      async transaction(run) {
        const client = await db.connect()
        try {
          await client.query('BEGIN')
          const result = await run({query:client.query.bind(client),eventSink:customOutbox,
            async promoteDraftToMedusaOrder(){throw new Error('No native fulfillment')}})
          await client.query('COMMIT')
          return result
        } catch(error) {
          await client.query('ROLLBACK')
          throw error
        } finally {client.release()}
      },
    }
  } else {
    const f=await fixture()
    await f.pg.exec(`CREATE TABLE "order"(id text PRIMARY KEY,customer_id text,deleted_at timestamptz,
        status text,is_draft_order boolean,metadata jsonb);
      CREATE TABLE provider_identity(entity_id text,auth_identity_id text,provider text,deleted_at timestamptz);
      CREATE TABLE auth_identity(id text,app_metadata jsonb,deleted_at timestamptz);
      CREATE TABLE d4u_customer_auth_identity(customer_id text,email_normalized text,email_verified boolean,deleted_at timestamptz);
      CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,updated_at timestamptz,deleted_at timestamptz)`)
    rt=f.rt
    t.after(()=>f.pg.close())
    t.mock.method(db,'query',f.pg.query.bind(f.pg))
    await db.query('CREATE TABLE customer (id text PRIMARY KEY,email text,metadata jsonb,deleted_at timestamptz,has_account boolean DEFAULT false)')
  }
  rt.returnRefSecret="fixture-only"
  rt.intentGateway=psp.gateway
  delete rt.gateway
  for (const Migration of [Migration20261223010000,Migration20261223051700,Migration20261223052300,
    Migration20261223052301,Migration20261223052303,Migration20261224052304,Migration20261224052305,Migration20261224052400,Migration20261224052400,
    Migration20261224064800,Migration20261224064800,Migration20261229220000,Migration20261230150000]) {
    const m = new Migration(null!,null!)
    await m.up()
    for (const sql of m.getQueries()) await db.query(String(sql))
  }
  for (const Migration of [Migration20261224052400,Migration20261224064800]) {
    const rollback = new Migration(null!,null!)
    await rollback.down()
    assert.deepEqual(rollback.getQueries(),[])
  }
  const id = 'ORD_'+randomBytes(16).toString('hex').toUpperCase()
  const details = { current_stage:'production',stage_updates:{sketch:'2026-12-01',cad:'private',email:'private'},
    galleries:[{kind:'sketch',media:[{url:cdn+'hidden.jpg'}]}],
    payments:[{amount_cents:123456,paid_at:'2026-12-01'}],shipment:{tracking_number:'private'} }
  const source='FS_'+id.slice(4)
  await db.query('INSERT INTO d4u_customer_profile(customer_no) VALUES($1)',[initialOwner])
  await db.query(`INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,order_no,status,audit_bucket,flow_cus_id)
    VALUES($1,$1,$2,'OLD-ALIAS','private','ok',$3)`,[source,legacy,initialOwner])
  await db.query(`INSERT INTO d4u_order(id,order_no,customer_no,origin,fulfillment_mode,title,status,preview_url,
    detail_json,current_stage,sketch_at,product_total_cents,grand_total_cents,total_paid_cents)
    VALUES($1,$2,$3,'legacy_flow','bespoke','Ring','active',$4,$5,'production','2026-12-01T00:00:00Z',123456,123456,23456)`,
    [id,product,initialOwner,cdn+'cover.png',JSON.stringify(details)])
  await db.query(`INSERT INTO d4u_order_source(id,source_system,source_key,order_id,legacy_order_no)
    VALUES($1,'flow_staging',$1,$2,'FLOW-OLD')`,[source,id])
  for (const [n,[kind,file]] of [['sketch','flat.png'],['cad','cad.png'],['wax','wax.png'],['casting','cast.mp4'],
    ['sketch','hidden.jpg'],['cad','crop.jpg'],['cad','private%40example.jpg']].entries()) {
    await db.query(`INSERT INTO d4u_order_stage_media(id,source_system,source_report_id,order_id,order_no,legacy_staging_id,
      gallery_kind,media_type,media_url,is_visible,snapshot_at,sort_order)
      VALUES($1,'legacy_stage_media',$1,$2,$3,$4,$5,$6,$7,$8,'2026-12-01'::timestamptz+$9::int*interval '1 second',$9)`,
      [id+n,id,legacy,source,kind,file.endsWith('mp4')?'video':'image',cdn+file,n!==4,n])
  }
  return {db,rt,psp,id}
}

async function listen(t: TestContext, server: Server) {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(() => new Promise<void>(done => server.close(() => done())))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return 'http://127.0.0.1:'+address.port
}

test('order progress issuance, anonymous projection, revocation and two-dimensional limits', async t => {
  delete process.env.FLOW_TRANSITION_READONLY_CUSTOM_ORDERS
  delete process.env.ORDER_PROGRESS_PAYMENT_ENABLED
  delete process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED
  const {db,rt,psp,id} = await setup(t)
  const app = express()
  const route = middlewares.routes?.find(r => r.matcher === trackPath)
  assert.ok(route)
  assert.equal(route.bodyParser,false)
  app.post(trackPath,...route.middlewares as express.RequestHandler[],resolve as express.RequestHandler)
  app.post(issuePath,express.json(),issue as express.RequestHandler)
  app.post(issuePath+'/:id/revoke',express.json(),(req,_res,next)=>{
    Object.assign(req,{scope:{resolve:()=>rt}})
    next()
  },revoke as express.RequestHandler)
  const adminPath='/admin/order-progress-links'
  const confirmPath='/store/track/confirm'
  app.use((req,_res,next)=>{
    Object.assign(req,{scope:{resolve:()=>rt},...(req.get('staff') && {
      auth_context:{actor_type:'user',actor_id:'staff_514'},staff_grant:{enabled:true,pages:[req.get('staff')]},
    })})
    next()
  })
  const confirmation=middlewares.routes!.find(r=>r.matcher===confirmPath)!
  app.post(confirmPath,...confirmation.middlewares as express.RequestHandler[],confirm as express.RequestHandler)
  const queuePath='/admin/order-progress-queue'
  app.get(queuePath,queue as express.RequestHandler)
  app.post(queuePath+'/:orderId/dismiss',express.json(),staffAudit as express.RequestHandler,dismiss as express.RequestHandler)
  app.get(adminPath+'/orders',quickOrders as express.RequestHandler)
  if (pgDir) app.use('/admin/short-links',staffAudit as express.RequestHandler)
  app.get('/admin/short-links',shortList as express.RequestHandler)
  app.post('/admin/short-links',express.json(),shortCreate as express.RequestHandler)
  app.post('/admin/short-links/:namespace/:code/revoke',express.json(),shortRevoke as express.RequestHandler)
  app.get(adminPath+'/customers/search',search as express.RequestHandler)
  app.get(adminPath,list as express.RequestHandler)
  if (pgDir) app.post(adminPath,staffAudit as express.RequestHandler)
  app.post(adminPath,express.json(),create as express.RequestHandler)
  app.post('/admin/order-progress',express.json(),createNotice as express.RequestHandler)
  app.post(adminPath+'/:id/revoke',express.json(),revokeAdmin as express.RequestHandler)
  const origin = await listen(t,createServer(app))
  process.env.CUSTOMER_AUTH_TRUSTED_PROXIES = '127.0.0.1'
  process.env.STOREFRONT_PUBLIC_ORIGIN = 'https://www.365d4u.com'
  delete process.env.ORDER_PROGRESS_LINK_TOKEN
  delete process.env.SHORTLINK_API_URL
  delete process.env.SHORTLINK_API_TOKEN
  const post = (path:string, body:unknown, key=secret, ip='192.0.2.1') => fetch(origin+path,{
    method:'POST', headers:{'content-type':'application/json','x-order-progress-token':key,'x-forwarded-for':ip},
    body:typeof body === 'string' ? body : JSON.stringify(body),
  })
  const track = (token:string,ip?:string) => post(trackPath,{token},'',ip)
  const input = {product_no:' '+legacy.toLowerCase()+' ',focus_stage:'wax',created_by:'private'}
  assert.equal((await post(issuePath,input)).status,503)
  assert.equal((await post(issuePath+'/missing/revoke',{})).status,503)
  process.env.ORDER_PROGRESS_LINK_TOKEN = secret
  assert.equal((await post(issuePath,input,'wrong')).status,401)
  assert.equal((await post(issuePath+'/missing/revoke',{},'wrong')).status,401)
  assert.equal((await post(issuePath,{product_no:'missing'})).status,404)
  for (const extra of [{ttl_days:0},{ttl_days:366},{ttl_days:1.2},{focus_stage:'production'},{create_short_link:1}])
    assert.equal((await post(issuePath,{...input,...extra})).status,400)
  const response = await post(issuePath,input)
  assert.equal(response.status,201)
  const link = await response.json()
  assert.deepEqual(Object.keys(link).sort(),['expires_at','id','track_url'])
  assert.match(link.id,/^OPL_[a-f0-9]+$/)
  assert.match(link.track_url,/^https:\/\/www\.365d4u\.com\/track\/pt_[A-Za-z0-9_-]{43}$/)
  const token = link.track_url.split('/').pop()
  assert.doesNotMatch(redactWooUrl(link.track_url),/pt_/)
  const {rows:[stored]} = await db.query('SELECT * FROM public.d4u_order_progress_link WHERE id=$1',[link.id])
  assert.equal((await db.query('SELECT order_no FROM d4u_order_progress_link_item WHERE link_id=$1',[link.id])).rows[0].order_no,product)
  const rollback=new Migration20261224052400(null!,null!)
  await rollback.down()
  for (const sql of rollback.getQueries()) await db.query(String(sql))
  const replay=new Migration20261224052400(null!,null!)
  await replay.up()
  for (const sql of replay.getQueries()) await db.query(String(sql))
  assert.equal(stored.token_hash,sha256(token))
  assert.equal(JSON.stringify(stored).includes(token),false)
  assert.ok(Math.abs(Date.parse(link.expires_at)-Date.now()-90*86400000)<10000)

  const malformed = await post(trackPath,'{"token":'+token+'}')
  assert.equal(malformed.status,400)
  assert.doesNotMatch(await malformed.text(),/pt_/)
  assert.equal((await post(trackPath,{token:'x'.repeat(2048)})).status,413)
  for (const body of [{token,extra:true},{token:123},{token:token+'x'},{token:'bad'}])
    assert.equal((await post(trackPath,body)).status,400)
  const missing = await track('pt_'+'z'.repeat(43))
  assert.equal(missing.status,404)
  assert.deepEqual(await missing.json(),{status:'not_found'})
  const active = await track(token)
  assert.equal(active.status,200)
  assert.equal(active.headers.get('set-cookie'),null)
  assert.equal(active.headers.get('cache-control'),'private, no-store')
  assert.equal(active.headers.get('referrer-policy'),'no-referrer')
  const image = (name:string) => ({type:'image',url:cdn+name})
  const projection=await active.json()
  assert.deepEqual(Object.keys(projection).sort(),['currency_code','expires_at','items','link_id','status','summary'])
  assert.equal(projection.link_id,link.id)
  assert.equal(projection.expires_at,link.expires_at)
  assert.doesNotMatch(JSON.stringify(projection),/private|123456|23456|customer|shipment|tracking_number|hidden.jpg|@/)
  const [piece]=projection.items
  assert.deepEqual(piece,{item_id:piece.item_id,focus_stage:'wax',order_no:product,product_title:'Ring',
    thumbnail_url:cdn+'cover.png',current_stage:'production',milestone_label:null,amount_cents:0,next_amount_cents:0,
    status:'pending',confirmed_at:null,paid_at:null,payment_url:null,
    timeline:['sketch','cad','production','ready','shipping','delivered'].map(stage=>({stage,updated_at:stage==='sketch'?'2026-12-01T00:00:00.000Z':null})),
    media_groups:[
      {kind:'sketch',media:[image('flat.png')]},{kind:'cad',media:[image('cad.png'),image('crop.jpg')]},
      {kind:'wax',media:[image('wax.png')]},{kind:'casting',media:[{type:'video',url:cdn+'cast.mp4'}]},{kind:'finished',media:[]},
    ],
  })
  await t.test('track shows one visible sketch revision, falls back and keeps independent CAD media',async()=>{
    await seedSketchVersions(db,id)
    for (const version of [2,1]) {
      if (version===1) await db.query(`UPDATE d4u_order_stage_media SET is_visible=false
        WHERE order_id=$1 AND gallery_kind='sketch' AND version_no=2`,[id])
      const current=(await (await track(token,'192.0.2.123')).json()).items[0]
      const expected=Array.from({length:version+3},(_,i)=>image(`sketch-${version}-${i+1}.jpg`))
      assert.deepEqual(current.media_groups[0].media,expected)
      assert.deepEqual(current.media_groups[1],piece.media_groups[1])
      assert.equal(current.thumbnail_url,expected[0].url)
      assert.doesNotMatch(JSON.stringify(current),/version_no|stage_version_id|revision_note|flat.png/)
    }
    await db.query("DELETE FROM d4u_order_stage_media WHERE order_id=$1 AND stage_version_id IS NOT NULL",[id])
    await db.query("DELETE FROM d4u_order_stage_version WHERE order_id=$1",[id])
    await db.query("UPDATE d4u_order SET preview_url=$2 WHERE id=$1",[id,cdn+'cover.png'])
  })
  assert.equal((await post(confirmPath,{token,mode:'all',extra:'x'.repeat(2048)})).status,413)
  const free=await post(confirmPath,{token,mode:'all',amount_cents:999})
  assert.equal((await free.json()).status,'confirmed_no_payment')
  assert.equal((await db.query('SELECT id FROM d4u_custom_payment_card')).rows.length,0)
  await t.test('public progress titles hide phone numbers and embedded IDs but retain jewelry specifications',async()=>{
    const hidden=['Ring 13800138000','+1 415-555-0199','(415) 555-0199','415.555.0199','Pendant 555-0199',
      'Ring OPL_abc123','Chain ORD_01ABC','Pendant CUS1234 gold','Bracelet(CC_AB-12)','戒指ord_abc123']
    const visible=['18K Gold Pendant 2.5ct','18K White Gold Diamond Cuban Link Chain',
      'Custom Moissanite Ring 2.5ct','14K Ring 6.5mm 2026']
    for (const title of [...hidden,...visible]) {
      await db.query('UPDATE public.d4u_order SET title=$1 WHERE id=$2',[title,id])
      const response=await track(token,'192.0.2.122')
      assert.equal(response.status,200)
      assert.equal((await response.json()).items[0].product_title,hidden.includes(title)?'Custom Jewelry':title,title)
    }
  })
  await db.query(`UPDATE public.d4u_order SET title='private@example.test',status='private',
    preview_url='https://img.365d4u.cn/private.png' WHERE order_no=$1`,[product])
  const protectedOrder = (await (await track(token)).json()).items[0]
  assert.equal(protectedOrder.product_title,'Custom Jewelry')
  assert.equal(protectedOrder.status,'confirmed_no_payment')
  assert.equal(protectedOrder.thumbnail_url,null)
  assert.equal((await post(issuePath+'/'+link.id+'/revoke',{})).status,200)
  const revoked = await track(token)
  assert.equal(revoked.status,200)
  assert.deepEqual(await revoked.json(),{status:'expired'})

  const service = pgDir
    ? require('../../shortlink/dist/server').shortlinkServer(db,
      require('../../shortlink/dist/config').configuration({SHORTLINK_API_TOKEN:secret,
        SHORTLINK_PUBLIC_BASE_URL:'https://testmedusa.365d4u.com/s/'}))
    : createServer((req,res) => {
      assert.equal(req.headers['x-shortlink-api-token'],secret)
      if (req.url==='/api/links/revoke-by-entity') { res.writeHead(200).end('{}');return }
      assert.equal(req.url,'/api/links')
      res.writeHead(201).end(JSON.stringify({short_url:'https://s.365d4u.com/p/abc123AB'}))
    })
  const base = await listen(t,service)
  process.env.SHORTLINK_API_URL = base
  process.env.SHORTLINK_API_TOKEN = secret
  const shortened = await post(issuePath,{...input,ttl_days:1,create_short_link:true})
  assert.equal(shortened.status,201)
  const both = await shortened.json()
  assert.match(both.short_url,pgDir ? /^https:\/\/testmedusa\.365d4u\.com\/s\/p\/[a-zA-Z0-9]{8}$/
    : /^https:\/\/s\.365d4u\.com\/p\/[a-zA-Z0-9]{8}$/)
  assert.ok(Math.abs(Date.parse(both.expires_at)-Date.now()-86400000)<10000)
  if (pgDir) {
    const redirect = await fetch(base+new URL(both.short_url).pathname,{redirect:'manual'})
    assert.equal(redirect.status,302)
    assert.equal(redirect.headers.get('location'),both.track_url)
  }
  await db.query('UPDATE public.d4u_order_progress_link SET expires_at=now() WHERE id=$1',[both.id])
  assert.deepEqual(await (await track(both.track_url.split('/').pop())).json(),{status:'expired'})
  const plain = await post(issuePath,{...input,create_short_link:false})
  assert.equal(plain.status,201)
  assert.equal((await plain.json()).short_url,undefined)
  let calls = 0
  process.env.SHORTLINK_API_URL = await listen(t,createServer((_req,res) => {
    calls++
    res.writeHead(307,{Location:base+'/api/links'}).end('private')
  }))
  const failed = await post(issuePath,{...input,create_short_link:true})
  assert.equal(failed.status,502)
  assert.deepEqual(await failed.json(),{code:'SHORTLINK_CREATE_FAILED'})
  const degraded = await post(issuePath,input)
  assert.equal(degraded.status,201)
  assert.equal((await degraded.json()).short_url,undefined)
  assert.equal(calls,2)

  let shortPath = '/team_1/s/p/abc123AB'
  process.env.SHORTLINK_API_URL = await listen(t,createServer((_req,res) => {
    res.writeHead(201).end(JSON.stringify({short_url:'https://testmedusa.365d4u.com'+shortPath}))
  }))
  const prefixed = await post(issuePath,{...input,create_short_link:true})
  assert.equal(prefixed.status,201)
  assert.equal((await prefixed.json()).short_url,'https://testmedusa.365d4u.com'+shortPath)
  for (shortPath of ['/s/../p/abc123AB','/s//p/abc123AB','/s/pay/abc123AB','/s/p/abc123AB?','/s/p/abc123AB#','/s/p/abc']) {
    assert.equal((await post(issuePath,{...input,create_short_link:true})).status,502)
  }

  assert.equal((await post(confirmPath,{token,mode:'all'})).status,410)
  assert.equal((await post(confirmPath,{token:both.track_url.split('/').pop(),mode:'all'})).status,410)
  process.env.SHORTLINK_API_URL=base
  await exercisePayments(t,{db,rt,psp,id},origin,adminPath,confirmPath,base)
  if (pgDir) await t.test('PG17 queue lifecycle, backfill, ownership and repricing',()=>
    exerciseProgressQueue(db,origin))
  const unknown = () => 'pt_'+randomBytes(32).toString('base64url')
  const fixed = unknown()
  for (let i=0;i<30;i++) {
    assert.equal((await track(unknown(),'192.0.2.2')).status,404)
    assert.equal((await track(fixed,'198.51.100.'+(i+1))).status,404)
  }
  for (const blocked of [await track(unknown(),'192.0.2.2'),await track(fixed,'198.51.100.40')]) {
    assert.equal(blocked.status,429)
    assert.ok(Number(blocked.headers.get('retry-after'))>0)
    assert.equal(blocked.headers.get('cache-control'),'private, no-store')
  }
})

async function exercisePayments(t:TestContext,{db,rt,psp,id}:Awaited<ReturnType<typeof setup>>,origin:string,admin:string,path:string,base:string) {
  const uid=()=>randomBytes(16).toString('hex').toUpperCase()
  const cus='CUS'+uid(),crm='crm-'+uid(),customer='cus_'+uid(),email=uid().toLowerCase()+'@example.test'
  const alias='alias@example.test'
  await db.query('INSERT INTO customer(id,email,has_account) VALUES($1,$2,true)',[customer,email])
  await db.query('INSERT INTO d4u_customer_profile(customer_no,crm_id) VALUES($1,$2),($3,NULL)',[cus,crm,'CUS999'])
  await db.query(`UPDATE d4u_customer_profile SET status='merged',merged_into_customer_no=$1 WHERE customer_no=$2`,[cus,initialOwner])
  await db.query(`INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,is_primary)
    VALUES($1,$2,$3,$4,true),($5,$2,$6,NULL,false)`,['CID_'+uid(),cus,email,customer,'CID_'+uid(),alias])
  await db.query(`UPDATE d4u_order SET title='Ring',preview_url=$2,status='active' WHERE id=$1`,[id,cdn+'cover.png'])
  const add=async (owner:string,n:string,opening=0)=>{
    const key='ORD_'+uid()
    await db.query(`INSERT INTO d4u_order(id,order_no,customer_no,origin,fulfillment_mode,title,status,
        product_total_cents,grand_total_cents,total_paid_cents)
      VALUES($1,$2,$3,$4,'bespoke','Ring','active',60000,60000,$5)`,
      [key,n,owner,opening?'legacy_flow':'website_admin',opening])
    return key
  }
  const second=await add(cus,'CD26DEC0002'),third=await add(initialOwner,product+'C',10000),other=await add('CUS999',product+'D')
  await db.query("UPDATE d4u_order SET legacy_order_no='FLOW-B' WHERE id=$1",[second])
  assert.equal(redactWooUrl(admin+'/customers/search?q='+email),admin+'/customers/search')
  const headers={'content-type':'application/json',staff:'orders','x-forwarded-for':'192.0.2.15'}
  const request=(url:string,body?:unknown)=>fetch(origin+url,{headers,...(body?{method:'POST',body:JSON.stringify(body)}:{})})
  const result=async (url:string,body?:unknown,status=200)=>{
    const response=await request(url,body)
    const data=await response.json()
    assert.equal(response.status,status,JSON.stringify(data))
    return data
  }
  assert.equal((await fetch(origin+admin)).status,401)
  assert.equal((await fetch(origin+admin,{headers:{staff:'products'}})).status,403)
  await t.test('Flow transition permits a zero-only short link without a mailbox or price',async()=>{
    const unpriced=await add('CUS999','CD26DEC0234')
    await db.query('UPDATE d4u_order SET product_total_cents=NULL,grand_total_cents=NULL WHERE id=$1',[unpriced])
    const quick=await result(admin+'/orders?customer_no=CUS999')
    assert.equal(quick.can_collect,false)
    assert.equal(quick.orders.find(o=>o.order_id===unpriced).grand_total_cents,null)
    assert.ok(quick.orders.every(o=>o.suggested_payment_cents==='0'))
    const priced=quick.orders.find(o=>o.order_id===other)
    assert.deepEqual([priced.grand_total_cents,priced.total_paid_cents,priced.remaining_cents],['60000','0','60000'])
    const free={order_id:unpriced,amount_cents:0}
    for (const term of [{amount_cents:1},{next_amount_cents:1}]) {
      const denied=await result(admin,{items:[free,{order_id:other,...term}]},403)
      assert.equal(denied.code,'PROGRESS_PAYMENT_DISABLED')
      assert.match(denied.message,/纯进度通知/)
    }
    assert.equal((await result(admin,{items:[{...free,next_amount_cents:1}]},403)).code,'PROGRESS_PAYMENT_DISABLED')
    if (pgDir) {
      await auditQueue.flush()
      assert.equal((await db.query(`SELECT count(*)::int n FROM d4u_staff_audit_log WHERE actor_id='staff_514'
        AND status_code=403 AND safe_summary_json->>'error_code'='PROGRESS_PAYMENT_DISABLED'`)).rows[0].n,3)
    }
    const link=await result(admin,{items:[free],create_short_link:true},201)
    assert.ok(link.short_url)
    const token=link.track_url.split('/').pop()
    const view=await result(trackPath,{token})
    assert.equal(view.items[0].next_amount_cents,0)
    assert.equal(view.items[0].payment_url,null)
    assert.equal((await result(path,{token,mode:'all'})).status,'confirmed_no_payment')
    await result(admin+'/'+link.id+'/revoke',{})
    assert.equal((await result(trackPath,{token})).status,'expired')
  })
  process.env.ORDER_PROGRESS_PAYMENT_ENABLED='true'
  for (const q of [email,alias,cus,initialOwner,crm,product,legacy,'FLOW-OLD','OLD-ALIAS','FLOW-B','CD26DEC0002']) {
    const {customers}=await result(admin+'/customers/search?q='+encodeURIComponent(q))
    assert.equal(customers.length,1)
    assert.equal(customers[0].orders.length,3)
    assert.equal(customers[0].can_collect,true)
    assert.equal(customers[0].customer_no,cus)
    const historical=customers[0].orders.find(o=>o.order_id===third)
    assert.equal(historical.paid_ratio_bps,1667)
    assert.equal(historical.thresholds.total_paid_cents,'10000')
    assert.equal(historical.thresholds.policy_mode,'deposit_plus_ratio')
    assert.equal(customers[0].orders.find(o=>o.order_id===id).media_counts.cad,2)
  }
  await result(admin+'/orders',undefined,400)
  const quick=await result(admin+'/orders?customer_no='+initialOwner)
  assert.equal(quick.customer_no,cus)
  assert.equal(quick.orders.length,3)
  const current=quick.orders.find(o=>o.order_id===id)
  assert.equal(current.title,'Ring')
  assert.equal(current.fulfillment_mode,'bespoke')
  assert.equal(current.current_stage,'production')
  assert.equal(current.preview_url,cdn+'crop.jpg')
  assert.equal(current.product_total_cents,'123456')
  assert.equal(current.grand_total_cents,'123456')
  assert.equal(current.total_paid_cents,'23456')
  assert.equal(current.remaining_cents,'100000')
  assert.equal(current.suggested_payment_cents,'100000')
  const items=[{order_id:id,focus_stage:'sketch',next_amount_cents:0},
    {order_no:'FLOW-B',focus_stage:'cad',milestone_label:'3D Design Fee',next_amount_cents:30000},
    {order_id:third,focus_stage:'casting',milestone_label:'Final Balance',next_amount_cents:30000}]
  const foreign={order_id:other,next_amount_cents:100}
  assert.equal((await result(admin,{items:[items[0],foreign]},400)).code,'CROSS_CUSTOMER_NOT_ALLOWED')
  assert.equal((await result(admin,{items:[foreign]},400)).code,'BILLING_EMAIL_REQUIRED')
  await result(admin,{items:[items[1],{order_id:second,next_amount_cents:1}]},400)
  await result(admin,{items:[{...items[0],milestone_label:email}]},400)
  const link=await result(admin,{items,created_by:'forged'},201)
  const token=link.track_url.split('/').pop()
  const load=()=>result(trackPath,{token})
  const fresh=await load()
  assert.equal(fresh.summary.pending_count,3)
  assert.equal(fresh.summary.total_amount_cents,60000)
  assert.doesNotMatch(JSON.stringify(fresh),/customer|crm_id|private|order_id|email|address|phone|123456|23456|@/)
  // Hold and ambiguous assignments must also invalidate existing tokens.
  headers['x-forwarded-for']='192.0.2.18'
  await db.query("UPDATE d4u_customer_profile SET status='hold' WHERE customer_no=$1",[cus])
  await result(trackPath,{token},404)
  assert.deepEqual((await result(admin+'/customers/search?q='+alias)).customers,[])
  await db.query("UPDATE d4u_customer_profile SET status='active' WHERE customer_no=$1",[cus])
  await t.test('stale staging does not revoke a formal link but bad numbers and live conflicts do',async()=>{
    await db.query("UPDATE d4u_order SET deleted_at=now() WHERE id=$1",[id])
    await result(admin,{items},404)
    await result(trackPath,{token},404)
    await db.query("UPDATE d4u_order SET deleted_at=NULL,customer_no=NULL WHERE id=$1",[id])
    await result(admin,{items},404)
    await db.query("UPDATE d4u_order SET customer_no=$2,order_no='invalid!' WHERE id=$1",[id,initialOwner])
    await result(admin,{items},404)
    await db.query("UPDATE d4u_order SET order_no=$2 WHERE id=$1",[id,product])
    for (const bucket of ['C3_MULTI_EMAIL','C1_MULTI_CUS']) {
      await db.query(`UPDATE d4u_flow_order_staging SET link_source='hold',audit_bucket=$2,
        flow_email_normalized=$3 WHERE flow_product_no=$1`,[legacy,bucket,alias])
      assert.equal((await load()).items.length,3)
      assert.equal((await result(admin+'/customers/search?q='+alias)).customers.length,1)
    }
    await db.query("UPDATE d4u_customer_profile SET audit_status='conflict_multi_cus' WHERE customer_no=$1",[cus])
    await result(trackPath,{token},404)
    await result(admin,{items},400)
    assert.deepEqual((await result(admin+'/customers/search?q='+alias)).customers,[])
    await db.query("UPDATE d4u_customer_profile SET audit_status='ok' WHERE customer_no=$1",[cus])
    await db.query("UPDATE d4u_customer_identity SET status='conflict' WHERE email_normalized=$1",[alias])
    await result(trackPath,{token},404)
    await db.query("UPDATE d4u_customer_identity SET status='active' WHERE email_normalized=$1",[alias])
    await db.query("UPDATE d4u_flow_order_staging SET audit_bucket='BAD_ORDER_NO' WHERE flow_product_no=$1",[legacy])
    await result(trackPath,{token},404)
    await result(admin,{items},404)
    await db.query("UPDATE d4u_flow_order_staging SET link_source='unlinked',audit_bucket='ok',flow_email_normalized=NULL WHERE flow_product_no=$1",[legacy])
  })
  await db.query("UPDATE d4u_customer_identity SET status='hold' WHERE email_normalized=$1",[email])
  await result(trackPath,{token},404)
  await db.query("UPDATE d4u_customer_identity SET status='active' WHERE email_normalized=$1",[email])
  await db.query("UPDATE d4u_order SET preview_url=$2 WHERE id=$1",[id,cdn+'hidden.jpg'])
  assert.equal((await load()).items[0].thumbnail_url,null)
  await db.query("UPDATE d4u_order SET customer_no='CUS999' WHERE id=$1",[third])
  await result(trackPath,{token},404)
  await db.query("UPDATE d4u_order SET customer_no=$2 WHERE id=$1",[third,initialOwner])
  await result(admin,{items:[{...items[2],next_amount_cents:50001}]},409)
  headers['x-forwarded-for']='192.0.2.15'
  const single={token,mode:'single',item_ids:[fresh.items[1].item_id],next_amount_cents:1}
  await result(path,{...single,item_ids:['foreign']},400)
  delete process.env.ORDER_PROGRESS_PAYMENT_ENABLED
  assert.equal((await result(path,single,403)).code,'PROGRESS_PAYMENT_DISABLED')
  process.env.ORDER_PROGRESS_PAYMENT_ENABLED='true'
  const [one,two]=await Promise.all([result(path,single),result(path,single)])
  assert.deepEqual(one,two)
  assert.match(one.payment_url,/^\/pay\/[A-Za-z0-9_-]{43}$/)
  assert.equal(one.total_amount_cents,30000)
  const old=await getCard(db,one.payment_url.slice(5),true)
  const cardCount=async()=>Number((await db.query('SELECT count(*) FROM d4u_custom_payment_card WHERE customer_id=$1',[customer])).rows[0].count)
  assert.equal(await cardCount(),1)
  delete process.env.ORDER_PROGRESS_PAYMENT_ENABLED
  assert.equal((await load()).items[1].payment_url,null)
  assert.equal((await result(path,single,403)).code,'PROGRESS_PAYMENT_DISABLED')
  process.env.ORDER_PROGRESS_PAYMENT_ENABLED='true'
  assert.equal((await load()).items[1].payment_url,one.payment_url)
  const all={token,mode:'all',amount_cents:1}
  const merged=await result(path,all)
  assert.deepEqual(await result(path,all),merged)
  assert.equal((await result(path,single)).payment_url,merged.payment_url)
  assert.equal(merged.total_amount_cents,60000)
  assert.equal((await getCard(db,old.id)).status,'cancelled')
  assert.equal(await cardCount(),2)
  const card=await getCard(db,merged.payment_url.slice(5),true)
  const firstConfirmation=await load()
  assert.equal(firstConfirmation.summary.confirmed_unpaid_count,2)
  assert.equal(firstConfirmation.summary.confirmed_no_payment_count,1)
  assert.ok(firstConfirmation.items.slice(1).every(i=>i.payment_url===merged.payment_url))
  const view=await checkoutCard(db,card)
  assert.equal(view.items.length,2)
  for (const i of card.items_json) {
    assert.equal(i.item_type,'flow_order_milestone')
    assert.equal(i.allow_customer_deselect,false)
    assert.equal(i.physical_sku,'CUSTOM-JEWELRY-GENERIC')
    assert.equal(i.requires_shipping,true)
  }
  const actor={type:'card' as const,id:'token-holder'}
  const start=(access:string,extra={})=>createPaymentIntent(rt,{id:access,actor,body:{
    payment_provider:'paypal_ppcp',idempotency_key:uid(),...extra}})
  await assert.rejects(start(old.access_token),{httpStatus:409})
  await assert.rejects(start(card.access_token,{selected_order_ids:[fresh.items[1].item_id]}),{httpStatus:400})
  await db.query('UPDATE d4u_custom_payment_card SET total_amount_cents=1 WHERE id=$1',[card.id])
  await assert.rejects(start(card.access_token),{httpStatus:409})
  await db.query('UPDATE d4u_custom_payment_card SET total_amount_cents=60000 WHERE id=$1',[card.id])
  const intent=await start(card.access_token)
  assert.equal(intent.amount_cents,60000)
  // A legacy notified row missing its customer-confirm event must close on verified settlement.
  await db.query("UPDATE d4u_order_progress_queue SET status='notified',confirmed_at=null WHERE order_id=$1",[second])
  const paid=await capturePaymentIntent(rt,{id:intent.id,actor,cardToken:card.access_token,body:{}})
  assert.equal(paid.card.status,'paid')
  assert.equal((await db.query('SELECT status FROM d4u_order_progress_queue WHERE order_id=$1',[second])).rows[0].status,'confirmed')
  const balances=async()=> (await db.query(`SELECT total_paid_cents::text paid,paid_ratio_bps ratio
    FROM d4u_order WHERE id=ANY($1::text[]) ORDER BY order_no`,[[second,third]])).rows
  const projected=[{paid:'40000',ratio:6667},{paid:'30000',ratio:5000}]
  assert.deepEqual(await balances(),projected)
  assert.equal((await db.query(`SELECT id FROM d4u_order_payment_link WHERE source_kind='card' AND source_ref=$1
    AND entry_kind='capture' AND delta_cents=30000`,[card.id])).rows.length,2)
  if (pgDir) {
    assert.deepEqual(await projectPaidOrder('intent',intent.id),{state:'verified',inserted:0})
    await assertPaymentCurrent(db,second,'30000')
    assert.deepEqual(await balances(),projected)
  }
  const after=await load()
  assert.deepEqual(after.summary,{pending_count:0,paid_count:2,confirmed_no_payment_count:1,confirmed_unpaid_count:0,
    remaining_amount_cents:0,total_items:3,total_amount_cents:60000})
  assert.ok(after.items.every(i=>i.confirmed_at && !i.payment_url))
  assert.equal((await db.query('SELECT id FROM d4u_order_progress_link_item WHERE payment_card_id=$1 AND paid_at IS NOT NULL',[card.id])).rows.length,2)
  const receipt=(await getCard(db,card.id)).receipt_json!
  assert.equal(receipt.card.settled_items[0].order_id,second)
  assert.equal(receipt.card.settled_items[0].amount_cents,30000)
  assert.equal(receipt.card.receipt.items[1].order_no,product+'C')
  assert.equal((await db.query('SELECT id FROM d4u_custom_order')).rows.length,0)
  const {rows:events}=await db.query(`SELECT * FROM d4u_custom_outbox_event WHERE aggregate_id=$1 AND event_type='custom_payment_card.settled'`,[card.id])
  assert.deepEqual(events.map(e=>e.delivery_channel).sort(),['amqp','customer_email','webhook'])
  const mail:string[]=[]
  await dispatchPendingCustomOutboxEvents(rt,{env:{CUSTOM_ORDER_EMAIL_ENABLED:'1',CUSTOM_STOREFRONT_URL:'https://store.example.test',
    PAID_SMTP_HOST:'mail.example.test',PAID_SMTP_USER:'test',PAID_SMTP_PASSWORD:'test',PAID_SMTP_FROM:'orders@example.test'},
    createTransport:()=>({async sendMail(msg){mail.push(msg.text);return {accepted:[email]}},close(){}})})
  assert.equal(mail.length,1)
  assert.match(mail[0],/600\.00/)
  assert.match(mail[0],/3D Design Fee/)
  await assert.rejects(refundUnallocatedIntent(rt,{id:intent.id,actor:finance,
    body:{amount_cents:100,idempotency_key:'unassigned-split',reason:'Adjustment'}}),disabledRefund)
  const refund=()=>refundUnallocatedIntent(rt,{id:intent.id,actor:finance,
    body:{amount_cents:60000,idempotency_key:'flow-refund',reason:'Adjustment'}})
  await assert.rejects(refund(),disabledRefund)
  await assert.rejects(refund(),disabledRefund)
  assert.deepEqual(await balances(),projected)
  assert.ok(!psp.operations.some(op=>op.endsWith('/refund')))
  // Resume with the historical combined refund projected before the cutoff.
  await historicalRefund(rt,60000,{intent:intent.id})
  await rt.transaction(tx=>projectProgressCard(tx,intent.id,card.id))
  assert.deepEqual(await balances(),[{paid:'10000',ratio:1667},{paid:'0',ratio:0}])
  assert.equal((await result(path,single)).status,'paid')
  assert.equal(await cardCount(),2)
  const page=await result(admin+'?limit=1&offset=0')
  assert.equal(page.links[0].summary.paid_count,2)
  assert.equal(page.links[0].created_by,'staff_514')
  assert.equal(page.links[0].short_url,link.short_url)
  assert.equal((await result(admin+'/'+link.id+'/revoke',{})).short_link_revoked,true)
  if (pgDir) {
    const redirect=await fetch(base+new URL(link.short_url).pathname,{redirect:'manual'})
    assert.notEqual(redirect.headers.get('location'),link.track_url)
  }
  assert.equal((await load()).status,'expired')
  const next=await result(admin,{items,create_short_link:false},201)
  const nextToken=next.track_url.split('/').pop()
  const nextData=await result(trackPath,{token:nextToken})
  const fee=await result(path,{token:nextToken,mode:'single',item_ids:[nextData.items[1].item_id]})
  const inFlight=await start(fee.payment_url.slice(5))
  await db.query('UPDATE d4u_order SET total_paid_cents=grand_total_cents WHERE id=$1',[second])
  assert.equal((await result(path,{token:nextToken,mode:'all'},409)).code,'PAYMENT_PENDING')
  await db.query('UPDATE d4u_order SET total_paid_cents=0 WHERE id=$1',[second])
  assert.equal((await result(path,{token:nextToken,mode:'all'},409)).code,'PAYMENT_PENDING')
  assert.equal(await cardCount(),3)
  await capturePaymentIntent(rt,{id:inFlight.id,actor,cardToken:fee.payment_url.slice(5),body:{}})
  const rest=await result(path,{token:nextToken,mode:'all'})
  assert.equal(rest.total_amount_cents,30000)
  assert.equal(await cardCount(),4)
  const previous=await getCard(db,rest.payment_url.slice(5),true)
  await db.query('UPDATE d4u_custom_payment_card SET expires_at=now() WHERE id=$1',[previous.id])
  const stale=await result(trackPath,{token:nextToken})
  assert.equal(stale.items[2].payment_url,null)
  const replacement=await result(path,{token:nextToken,mode:'all'})
  assert.notEqual(replacement.payment_url,rest.payment_url)
  assert.equal(replacement.total_amount_cents,30000)
  await assert.rejects(start(previous.access_token),{httpStatus:409})
  await db.query("UPDATE d4u_customer_identity SET status='revoked' WHERE customer_no=$1",[cus])
  await result(trackPath,{token:nextToken},404)
  await result(path,{token:nextToken,mode:'all'},409)
  await result(admin,{items,create_short_link:false},400)
  await assert.rejects(start(replacement.payment_url.slice(5)),{httpStatus:409})
  await db.query("UPDATE d4u_customer_identity SET status='active' WHERE customer_no=$1",[cus])
  await result(admin+'/'+next.id+'/revoke',{})
  await assert.rejects(start(replacement.payment_url.slice(5)),{httpStatus:409})

  // Sibling checkouts cannot fund the same order concurrently. After settlement
  // the stale card stays blocked but its link may issue a smaller replacement.
  headers['x-forwarded-for']='192.0.2.19'
  const sibling=async()=>{
    const notice=await result(admin,{items:[items[2]],create_short_link:false},201)
    const token=notice.track_url.split('/').pop()
    const charge=await result(path,{token,mode:'all'})
    return {token,access:charge.payment_url.slice(5)}
  }
  const a=await sibling(),b=await sibling()
  const pending=await start(a.access)
  await assert.rejects(start(b.access),{code:'PAYMENT_PENDING'})
  await capturePaymentIntent(rt,{id:pending.id,actor,cardToken:a.access,body:{}})
  await assert.rejects(start(b.access),{code:'BALANCE_CHANGED'})
  const repriced=await result(trackPath,{token:b.token})
  assert.equal(repriced.items[0].payment_url,null)
  assert.equal(repriced.items[0].next_amount_cents,20000)
  const freshCard=await result(path,{token:b.token,mode:'all'})
  assert.equal(freshCard.total_amount_cents,20000)
  assert.notEqual(freshCard.payment_url,'/pay/'+b.access)
  assert.deepEqual(await balances(),projected)
  const adjustedToken=freshCard.payment_url.slice(5)
  const adjusted=await start(adjustedToken)
  await capturePaymentIntent(rt,{id:adjusted.id,actor,cardToken:adjustedToken,body:{}})
  assert.equal((await balances())[0].paid,'60000')
  assert.equal((await result(trackPath,{token:b.token})).items[0].status,'paid')

  // Exercise the maximum card size on every non-PayPal rail. The approved
  // terminal and redirect are simulated, while the real line limits apply.
  headers['x-forwarded-for']='192.0.2.16'
  const maximum:{order_id:string;milestone_label:string;next_amount_cents:number;focus_stage:string}[] = []
  for (const provider of ['ocean_card','ocean_applepay','klarna','afterpay']) {
    maximum.length=0
    for (let n=0;n<20;n++) maximum.push({order_id:await add(cus,product+'Z'+n+uid()),
      milestone_label:'Production Deposit',next_amount_cents:2000,focus_stage:'casting'})
    await result(admin,{items:[...maximum,items[0]]},400)
    const many=await result(admin,{items:maximum,create_short_link:false},201)
    const bearer=many.track_url.split('/').pop()
    const batch=await result(path,{token:bearer,mode:'all'})
    assert.equal(batch.total_amount_cents,40000)
    const gateway:typeof psp.gateway={...psp.gateway,async lockConfig(){return {version:1}}}
    if (provider==='klarna' || provider==='afterpay') {
      gateway.createSession=async (i,_bill,_ip,lines)=>{
        assert.equal(lines?.length,20)
        const fields=installmentLines(lines!,'400.00',provider==='klarna'?'Klarna':'Afterpay')
        assert.equal(fields.productSku.split(',')[0],'CUSTOM-JEWELRY-GENERIC')
        return {id:i.intent_no,checkout:{mode:'installment'}}
      }
    } else {
      gateway.lockConfig=psp.gateway.lockConfig
    }
    const checkout=await createPaymentIntent({...rt,intentGateway:gateway},{id:batch.payment_url.slice(5),actor,
      ip:'192.0.2.1',body:{payment_provider:provider,idempotency_key:uid(),billing_address:billing}})
    assert.equal(checkout.status,'pending_gateway')
    assert.equal(checkout.amount_cents,40000)
  }

  headers['x-forwarded-for']='192.0.2.30'
  const aId=await add(cus,'CD26DEC0101'), bId=await add(initialOwner,'CD26DEC0102',10000)
  const freeId=await add(cus,'CD26DEC0103'), cancelled=await add(cus,'CD26DEC0104')
  await db.query("UPDATE d4u_order SET status='draft' WHERE id=ANY($1)",[[aId,freeId]])
  await db.query("UPDATE d4u_order SET status='cancelled' WHERE id=$1",[cancelled])
  const eligible=(await result(admin+'/orders?customer_no='+cus)).orders.map(o=>o.order_id)
  assert.ok(eligible.includes(aId) && eligible.includes(bId) && !eligible.includes(cancelled))
  const split=[{order_id:aId,amount_cents:30000},{order_id:bId,amount_cents:20000},{order_id:freeId,amount_cents:0}]
  for (const amount_cents of [-1,0.1,'100',null]) await result(admin,{items:[{order_id:aId,amount_cents}]},400)
  await result(admin,{items:[{...split[0],next_amount_cents:1}]},400)
  await result(admin,{items:[{order_id:cancelled,amount_cents:0}]},404)
  assert.equal((await result(admin,{items:[...split,{order_id:other,amount_cents:0}]},400)).code,'CROSS_CUSTOMER_NOT_ALLOWED')
  const notice=await result(admin,{items:split,create_short_link:true},201)
  const bearer=notice.track_url.split('/').pop()
  const preview=await result(trackPath,{token:bearer})
  assert.deepEqual(preview.items.map(i=>i.amount_cents),[30000,20000,0])
  assert.equal(preview.summary.remaining_amount_cents,50000)
  const approve=()=>result(path,{token:bearer,mode:'all'})
  const approved=await approve()
  assert.deepEqual(await approve(),approved)
  assert.match(approved.payment_url,/^\/pay\//)
  assert.equal(approved.total_amount_cents,50000)
  const aggregate=await getCard(db,approved.payment_url.slice(5),true)
  assert.deepEqual(aggregate.items_json.map(i=>{
    assert.ok(i.item_type==='flow_order_milestone')
    return [i.order_id,i.order_no,i.amount_cents]
  }),
    [[aId,'CD26DEC0101',30000],[bId,'CD26DEC0102',20000]])
  const attempt=await start(aggregate.access_token)
  assert.equal(attempt.amount_cents,50000)
  await capturePaymentIntent(rt,{id:attempt.id,actor,cardToken:aggregate.access_token,body:{}})
  const snapshot=async()=> (await db.query(`SELECT total_paid_cents::text,paid_ratio_bps,status,${paymentStatusSql}
    FROM d4u_order WHERE id=ANY($1) ORDER BY order_no`,[[aId,bId,freeId]])).rows
  const expected=[
    {total_paid_cents:'30000',paid_ratio_bps:5000,status:'active',payment_status:'partially_paid'},
    {total_paid_cents:'30000',paid_ratio_bps:5000,status:'active',payment_status:'partially_paid'},
    {total_paid_cents:'0',paid_ratio_bps:0,status:'draft',payment_status:'unpaid'},
  ]
  const allocations=async()=> (await db.query(`SELECT order_id,delta_cents::text,target_kind FROM d4u_order_payment_link
    WHERE source_kind='card' AND source_ref=$1 ORDER BY delta_cents DESC`,[aggregate.id])).rows
  const expectedEntries=[{order_id:aId,delta_cents:'30000',target_kind:'order'},{order_id:bId,delta_cents:'20000',target_kind:'order'}]
  assert.deepEqual(await snapshot(),expected)
  assert.deepEqual(await allocations(),expectedEntries)
  const settled=await result(trackPath,{token:bearer})
  assert.equal(settled.summary.remaining_amount_cents,0)
  assert.equal(settled.items[2].status,'confirmed_no_payment')
  if (pgDir) {
    assert.deepEqual(await projectPaidOrder('intent',attempt.id),{state:'verified',inserted:0})
    assert.deepEqual(await snapshot(),expected)
    // Simulate a missed projection on this private PG fixture, keeping the settled receipt and evidence.
    await db.query("DELETE FROM d4u_order_payment_link WHERE source_kind='card' AND source_ref=$1",[aggregate.id])
    await db.query("UPDATE d4u_order SET status='draft',total_paid_cents=0 WHERE id=$1",[aId])
    await db.query("UPDATE d4u_order SET total_paid_cents=10000 WHERE id=$1",[bId])
    for (let run=0;run<2;run++) {
      const rescan=await reconcilePaidOrders()
      assert.ok(rescan.scanned>0)
      assert.equal(rescan.review,0)
      assert.deepEqual(await snapshot(),expected)
      assert.deepEqual(await allocations(),expectedEntries)
    }
    delete process.env.ORDER_PROGRESS_PAYMENT_ENABLED
    const short='/admin/short-links'
    const progressLinks=await result(short+'?namespace=p&q='+notice.id)
    assert.equal(progressLinks.count,1)
    const progressLink=progressLinks.links[0]
    assert.equal(progressLink.short_url,notice.short_url)
    await result(short,{target_url:notice.track_url},403)
    headers.staff='short-links'
    const general={target_url:'https://shop.365d4u.com/sale',custom_code:'Sale_A-1',title:'Sale link'}
    const saved=await result(short,general,201)
    assert.equal(saved.namespace,'g')
    assert.equal((await result(short,general,409)).code,'SHORT_CODE_TAKEN')
    const listed=await result(short+'?q=sale%20link&status=active&namespace=g')
    assert.equal(listed.count,1)
    assert.equal(listed.links[0].created_by,'staff_514')
    await result(short+'/g/'+saved.code+'/revoke',{})
    const bill={namespace:'pay',target_url:'https://www.365d4u.com/pay/bill-test',entity_ref:'bill-test'}
    for (const payload of [bill,{...bill,idempotency_key:'explicit-key'}]) {
      const pair=await Promise.all([result(short,payload,201),result(short,payload,201)])
      assert.deepEqual(pair[0],pair[1])
    }
    headers.staff='orders'
    for (const filter of ['', '?namespace=g', '?namespace=pay']) {
      const restricted=await result(short+filter)
      assert.ok(restricted.count>0)
      assert.ok(restricted.links.every(link=>link.namespace==='p'))
    }
    headers.staff='short-links'
    const revoke=short+'/'+progressLink.namespace+'/'+progressLink.code+'/revoke'
    await result(revoke,{})
    await result(revoke,{})
    assert.equal((await result(trackPath,{token:bearer})).status,'expired')
    await result(path,{token:bearer,mode:'all'},410)
    const redirect=await fetch(base+new URL(notice.short_url).pathname,{redirect:'manual'})
    assert.notEqual(redirect.headers.get('location'),notice.track_url)
    await auditQueue.flush()
    const audit=(await db.query("SELECT * FROM d4u_staff_audit_log WHERE resource_type='short-links' AND actor_id='staff_514'")).rows
    assert.ok(audit.some(r=>r.http_method==='GET' && r.outcome==='success'))
    assert.ok(audit.some(r=>r.http_method==='POST' && r.outcome==='denied'))
    assert.ok(audit.some(r=>r.http_method==='POST' && r.status_code===201))
    assert.ok(audit.some(r=>r.action.endsWith('/revoke') && r.outcome==='success'))
    assert.doesNotMatch(JSON.stringify(audit),/pt_|explicit-key|bill-test|Sale_A-1/)
  }

  headers.staff='custom-orders'
  process.env.ORDER_PROGRESS_PAYMENT_ENABLED='true'
  await t.test('manual links can repeat for unfinished test and standard orders and survive completion',async()=>{
    headers['x-forwarded-for']='192.0.2.31'
    const ready=await add(initialOwner,'CD26DEC0201',60000)
    const standard=await add(cus,'#687')
    await db.query("UPDATE d4u_order SET is_test=true,current_stage='ready' WHERE id=$1",[ready])
    await db.query(`UPDATE d4u_order SET fulfillment_mode='standard',current_stage='shipping',
      shipping_carrier='顺丰',tracking_number='SF687',line_items='[{"product_title":"Gold Band"}]',
      product_total_cents=NULL,grand_total_cents=NULL WHERE id=$1`,[standard])
    await db.query(`INSERT INTO d4u_order_stage_media
      (id,order_id,order_no,source_system,source_report_id,gallery_kind,media_type,media_url,is_visible,snapshot_at)
      SELECT 'std-'||v,$1,'#687','website_admin','std-'||v,CASE WHEN v='hidden' THEN 'finished' ELSE v END,
        'image','https://img.3654u.top/'||v||'.jpg',v<>'hidden',now()
      FROM unnest(ARRAY['finished','cad','hidden']) v`,[standard])
    await db.query(`INSERT INTO d4u_order_stage_media
      (id,order_id,order_no,source_system,source_report_id,gallery_kind,media_type,media_url,is_visible,snapshot_at)
      SELECT 'std-extra-'||n,$1,'#687','website_admin','std-extra-'||n,'finished','image',
        'https://img.3654u.top/finished-'||n||'.jpg',true,now() FROM generate_series(1,14) n`,[standard])
    const ids=[ready,standard]
    const available=async()=>(await result(admin+'/orders?customer_no='+cus)).orders.map(o=>o.order_id)
    const before=await available()
    for (const order_id of ids) assert.ok(before.includes(order_id))
    for (const q of ['CD26DEC0201','%23687']) {
      const {customers}=await result(admin+'/customers/search?q='+q)
      assert.ok(ids.every(id=>customers[0].orders.some(o=>o.order_id===id)))
    }
    const items=ids.map(order_id=>({order_id,amount_cents:0}))
    delete process.env.ORDER_PROGRESS_PAYMENT_ENABLED
    const cadLink=await result(admin,{items:[{...items[1],focus_stage:'cad'}]},201)
    assert.equal((await result(trackPath,{token:cadLink.track_url.split('/').pop()})).items[0].focus_stage,'cad')
    const single=await result('/admin/order-progress',{items:[items[1]],create_short_link:true},201)
    assert.ok(single.short_url)
    const issue=async()=>{
      const link=await result(admin,{items,create_short_link:true},201)
      assert.ok(link.short_url)
      const token=link.track_url.split('/').pop()
      assert.match(token,/^pt_[A-Za-z0-9_-]{43}$/)
      const view=await result(trackPath,{token})
      assert.deepEqual(view.items.map(i=>i.focus_stage),[null,'finished'])
      const piece=view.items[1]
      assert.deepEqual([piece.order_no,piece.product_title,piece.fulfillment_mode,piece.order_status,
        piece.shipping_carrier,piece.tracking_number,piece.timeline,piece.next_amount_cents,piece.payment_url],
        ['#687','Gold Band','standard','shipping','顺丰','SF687',[],0,null])
      assert.deepEqual(piece.media_groups.map(group=>group.kind),['sketch','cad','wax','casting','finished'])
      assert.deepEqual(piece.media_groups[1].media,[{type:'image',url:cdn+'cad.jpg'}])
      assert.deepEqual(piece.media_groups[4].media.map(m=>m.url).sort(),
        [cdn+'finished.jpg',...Array.from({length:14},(_,i)=>cdn+'finished-'+(i+1)+'.jpg')].sort())
      return token
    }
    const first=await issue(),second=await issue()
    await db.query("UPDATE d4u_order_stage_media SET is_visible=false WHERE order_id=$1",[standard])
    const empty=await result(admin,{items:[items[1]]},201)
    const emptyView=await result(trackPath,{token:empty.track_url.split('/').pop()})
    assert.equal(emptyView.items[0].focus_stage,null)
    assert.deepEqual(emptyView.items[0].media_groups.map(g=>g.media.length),[0,0,0,0,0])
    process.env.ORDER_PROGRESS_PAYMENT_ENABLED='true'
    assert.notEqual(first,second)
    await db.query("UPDATE d4u_order SET current_stage='delivered' WHERE id=$1",[ready])
    assert.equal((await result(trackPath,{token:first})).items.length,2)
    await db.query("UPDATE d4u_order SET current_stage='completed' WHERE id=$1",[standard])
    await result(admin,{items:[items[1]]},404)
    await db.query("UPDATE d4u_order SET status='completed',current_stage=NULL WHERE id=$1",[standard])
    const after=await available()
    for (const item of items) {
      assert.ok(!after.includes(item.order_id))
      await result(admin,{items:[item]},404)
    }
    await db.query("UPDATE d4u_order SET status='delivered',current_stage=NULL WHERE id=$1",[ready])
    await result(admin,{items:[items[0]]},404)
    for (const token of [first,second]) {
      assert.equal((await result(trackPath,{token})).items.length,2)
      await result(path,{token,mode:'all'})
    }
  })
  if (!pgDir) return
  headers['x-forwarded-for']='192.0.2.20'
  const settle=async(count:number)=>{
    const items:{order_id:string;next_amount_cents:number}[]=[]
    for (let n=0;n<count;n++) items.push({order_id:await add(cus,product+uid()),next_amount_cents:10000})
    const notice=await result(admin,{items,create_short_link:false},201)
    const charge=await result(path,{token:notice.track_url.split('/').pop(),mode:'all'})
    const cardToken=charge.payment_url.slice(5)
    const {id}=await start(cardToken)
    await capturePaymentIntent(rt,{id,actor,cardToken,body:{}})
    return {id,order:items[0].order_id}
  }
  const gatewayRefund=(id:string,amount:number,key=uid())=>refundUnallocatedIntent(rt,{id,actor:finance,
    body:{amount_cents:amount,idempotency_key:key,reason:'Adjustment'}})
  const manual=(order:string,amount:number)=>accountDatabase(db).run(work=>recordManualRefund(work,order,'staff_514',
    {amount_cents:amount,idempotency_key:uid(),refund_channel:'bank_transfer',reason:'Returned offline'}))
  const paidCents=async(order:string)=>Number((await db.query('SELECT total_paid_cents FROM d4u_order WHERE id=$1',[order])).rows[0].total_paid_cents)
  const reservations=async(id:string)=>(await db.query('SELECT status FROM d4u_custom_refund WHERE payment_intent_id=$1 ORDER BY status',[id])).rows.map(r=>r.status)
  const conflict=disabledRefund

  await t.test('PG17 overlapping progress reservations stay pending during recovery',async()=>{
    const {id,order}=await settle(1)
    const before=psp.operations.length
    await Promise.all([1,2].map(()=>assert.rejects(gatewayRefund(id,2000),disabledRefund)))
    for (let n=0;n<2;n++) await historicalRefund(rt,2000,{intent:id,status:'pending'})
    await recoverPendingRefunds(rt)
    assert.deepEqual(await reservations(id),['pending','pending'])
    assert.equal(await paidCents(order),10000)
    assert.equal(psp.operations.length,before)
    await assert.rejects(manual(order,100),{status:409,code:'REFUND_BALANCE_CONFLICT'})
  })

  await t.test('PG17 deducts manual refunds before gateway reservation and blocks combined cards',async()=>{
    const combined=await settle(2)
    const single=await settle(1)
    await manual(combined.order,100)
    await manual(single.order,3000)
    const before=psp.operations.length
    await assert.rejects(gatewayRefund(combined.id,20000),conflict)
    await assert.rejects(gatewayRefund(single.id,7001),conflict)
    assert.equal(psp.operations.length,before)
    assert.deepEqual(await reservations(combined.id),[])
    assert.deepEqual(await reservations(single.id),[])
    assert.equal(await paidCents(combined.order),9900)
    await assert.rejects(gatewayRefund(single.id,2000),conflict)
    assert.equal(psp.operations.length,before)
    assert.equal(await paidCents(single.order),7000)
    await assertPaymentCurrent(db,single.order,'7000')
    assert.deepEqual(await projectPaidOrder('intent',single.id),{state:'verified',inserted:0})
  })
}

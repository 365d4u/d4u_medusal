import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { realpath } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { test, type TestContext } from 'node:test'
import express from 'express'
import { PGlite } from '@electric-sql/pglite'
import middlewares from '../src/api/middlewares'
import { POST as issue } from '../src/api/internal/order-progress-links/route'
import { POST as revoke } from '../src/api/internal/order-progress-links/[id]/revoke/route'
import { POST as resolve } from '../src/api/store/track/resolve/route'
import { database, sha256 } from '../src/modules/payment-shared/security'
import { Migration20261223010000 } from '../src/modules/customer-account/migrations/Migration20261223010000'
import { Migration20261223050600 } from '../src/modules/customer-account/migrations/Migration20261223050600'
import { Migration20261223051400 } from '../src/modules/customer-account/migrations/Migration20261223051400'
import { importCroperMedia } from '../src/modules/customer-account/croper-stage-media-import'
import { redactWooUrl } from '../src/lib/woocommerce-logging'

const pgDir = process.env.ORDER_PROGRESS_TEST_PG_DIR
const issuePath = '/internal/order-progress-links'
const trackPath = '/store/track/resolve'
const cdn = 'https://img.3654u.top/'
const secret = 'local-test'
const product = 'CD' + randomBytes(6).toString('hex').toUpperCase()

async function setup(t: TestContext) {
  // By default the backend suite needs neither a network database nor a sibling build.
  if (!pgDir) process.env.DATABASE_URL = 'postgres://localhost/unused_progress_test'
  const url = new URL(process.env.DATABASE_URL!)
  const db = database(process.env.DATABASE_URL!)
  t.after(async () => { await db.end() })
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
  } else {
    const memory = new PGlite()
    t.after(() => memory.close())
    t.mock.method(db,'query',memory.query.bind(memory))
  }
  for (const Migration of [Migration20261223010000,Migration20261223050600,Migration20261223051400,Migration20261223051400]) {
    const m = new Migration(null!,null!)
    await m.up()
    for (const sql of m.getQueries()) await db.query(String(sql))
  }
  const rollback = new Migration20261223051400(null!,null!)
  await rollback.down()
  assert.deepEqual(rollback.getQueries(),[])
  const id = 'FS_'+randomBytes(16).toString('hex').toUpperCase()
  const details = { current_stage:'production',stage_updates:{sketch:'2026-12-01',cad:'private',email:'private'},
    galleries:[{kind:'sketch',media:[{url:cdn+'hidden.jpg'}]}],
    payments:[{amount_cents:123456,paid_at:'2026-12-01'}],shipment:{tracking_number:'private'} }
  await db.query(`INSERT INTO public.d4u_flow_order_staging
    (id,source_key,flow_product_no,order_no,title,status,audit_bucket,preview_url,detail_json,
     flow_cus_id,flow_email_normalized,linked_customer_id,total_cents,paid_cents)
    VALUES ($1,$1,$2,$3,'Ring','In Production','private',$4,$5,'private','private@example.test','private',123456,23456)`,
  [id,' '+product.toLowerCase()+' ',product,cdn+'cover.png',JSON.stringify(details)])
  const flat = {product_no:product,folder_type:'flat',media_type:'image',snapshot_at:'2026-12-23T00:00:00Z'}
  const result = await importCroperMedia(db,[
    {...flat,source_report_id:product+'1',url:cdn+'flat.png'},
    {...flat,source_report_id:product+'2',folder_type:'3d',url:cdn+'cad.png'},
    {...flat,source_report_id:product+'3',folder_type:'prod',prod_subtype:'wax',url:cdn+'wax.png'},
    {...flat,source_report_id:product+'4',folder_type:'prod',prod_subtype:'silver',media_type:'video',url:cdn+'cast.mp4'},
    {...flat,source_report_id:product+'5',url:cdn+'hidden.jpg'},
    {...flat,source_report_id:product+'6',folder_type:'3d',crop_index:2,url:cdn+'crop.jpg'},
  ],{apply:true})
  assert.equal(result.inserted,6)
  await db.query('UPDATE public.d4u_flow_order_stage_media SET is_visible=false WHERE source_report_id=$1',[product+'5'])
  return db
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
  const db = await setup(t)
  const app = express()
  const route = middlewares.routes?.find(r => r.matcher === trackPath)
  assert.ok(route)
  assert.equal(route.bodyParser,false)
  app.post(trackPath,...route.middlewares as express.RequestHandler[],resolve as express.RequestHandler)
  app.post(issuePath,express.json(),issue as express.RequestHandler)
  app.post(issuePath+'/:id/revoke',express.json(),revoke as express.RequestHandler)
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
  const input = {product_no:' '+product.toLowerCase()+' ',focus_stage:'wax',created_by:'private'}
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
  assert.equal(stored.flow_product_no,product)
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
  assert.equal(active.headers.get('cache-control'),'private, no-store')
  assert.equal(active.headers.get('referrer-policy'),'no-referrer')
  const image = (name:string) => ({type:'image',url:cdn+name})
  assert.deepEqual(await active.json(),{status:'active',focus_stage:'wax',expires_at:link.expires_at,order:{
    order_no:product,title:'Ring',status:'In Production',preview_url:cdn+'cover.png',
    current_stage:'production',stage_updates:{sketch:'2026-12-01'},galleries:[
      {kind:'sketch',media:[image('flat.png')]},{kind:'cad',media:[image('cad.png'),image('crop.jpg')]},
      {kind:'wax',media:[image('wax.png')]},{kind:'casting',media:[{type:'video',url:cdn+'cast.mp4'}]},
    ],
  }})
  await db.query(`UPDATE public.d4u_flow_order_staging SET title='private@example.test',status='private',
    preview_url='https://img.365d4u.cn/private.png' WHERE order_no=$1`,[product])
  const protectedOrder = (await (await track(token)).json()).order
  assert.equal(protectedOrder.title,'Custom jewelry')
  assert.equal(protectedOrder.status,'')
  assert.equal(protectedOrder.preview_url,null)
  assert.equal((await post(issuePath+'/'+link.id+'/revoke',{})).status,200)
  const revoked = await track(token)
  assert.equal(revoked.status,200)
  assert.deepEqual(await revoked.json(),{status:'expired'})

  const service = pgDir
    ? require('../../shortlink/dist/server').shortlinkServer(db,
      require('../../shortlink/dist/config').configuration({SHORTLINK_API_TOKEN:secret}))
    : createServer((req,res) => {
      assert.equal(req.headers['x-shortlink-api-token'],secret)
      assert.equal(req.url,'/api/links')
      res.writeHead(201).end(JSON.stringify({short_url:'https://s.365d4u.com/p/abc123AB'}))
    })
  const base = await listen(t,service)
  process.env.SHORTLINK_API_URL = base
  process.env.SHORTLINK_API_TOKEN = secret
  const shortened = await post(issuePath,{...input,ttl_days:1,create_short_link:true})
  assert.equal(shortened.status,201)
  const both = await shortened.json()
  assert.match(both.short_url,/^https:\/\/s\.365d4u\.com\/p\/[a-zA-Z0-9]{8}$/)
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

import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import express from 'express'
import cookies from 'cookie-parser'
import session from 'express-session'
import { createMedusaContainer } from '@medusajs/framework/utils'
import { asValue } from '@medusajs/framework/awilix'
import { configManager } from '@medusajs/framework/config'
import loadApi from '@medusajs/medusa/loaders/api'
import { register } from '../instrumentation'
import { Migration20261214150000 } from '../src/modules/staff-iam/migrations/Migration20261214150000'
import { Migration20261220180000 } from '../src/modules/staff-iam/migrations/Migration20261220180000'
import { iamConfig } from '../src/modules/staff-iam/config'
import { randomToken, seal } from '../src/modules/staff-iam/sessions'
import { database, sha256 } from '../src/modules/payment-shared/security'
import { previewCache, previewKey } from '../src/lib/storefront-preview-redis'
import { registerWooLogRedaction } from '../src/lib/woocommerce-logging'
import { PREVIEW_HEADERS, type StorefrontPreviewExchangeResponse } from '../src/shared/contracts'
import { fixture } from './customization-fixture'
import { nativeReadFixture, linkPromotions } from './order-center-fixture'

const issuePath = '/admin/customer-tools/preview-codes'
const root = '/api/internal/storefront-preview'
const center = root+'/order-center/orders', custom = root+'/custom-orders'
const studio = root+'/studio-orders', studioDetail = studio+'/detail?order_no='
const secret = randomToken()
const internal = { [PREVIEW_HEADERS.internal]:secret }

// CI without a Redis binary uses a test-only store. Setting PREVIEW_TEST_REDIS_SERVER
// exercises the actual Lua commands on a private socket, never a configured service.
async function isolatedCache(t: TestContext) {
  const binary = process.env.PREVIEW_TEST_REDIS_SERVER
  if (binary) {
    t.diagnostic('Preview cache uses a private Redis process and real Lua scripts')
    const dir = await mkdtemp('/tmp/d4u-preview-')
    const socket = dir+'/redis.sock'
    const server = spawn(binary,['--port','0','--unixsocket',socket,'--save','','--appendonly','no','--dir',dir])
    t.after(async () => {
      previewCache.disconnect()
      if (server.exitCode === null) {
        const stopped = once(server,'exit')
        server.kill()
        await stopped
      }
      await rm(dir,{recursive:true,force:true})
    })
    await new Promise<void>((done, reject) => {
      server.once('error',reject)
      server.once('exit',() => reject(new Error('Redis exited during startup')))
      server.stdout.on('data', chunk => { if (/Ready to accept connections/i.test(chunk.toString())) done() })
    })
    process.env.REDIS_URL = socket
    return
  }
  const store = new Map<string,string>()
  let issued = 0
  t.mock.method(previewCache,'rateAllowed',async () => ++issued <= 30)
  t.mock.method(previewCache,'save',async (key:string, data:object) => { store.set(key,JSON.stringify(data)) })
  t.mock.method(previewCache,'read',async (key:string) => store.get(key) ?? null)
  t.mock.method(previewCache,'consume',async (key:string) => {
    const raw = store.get(key)
    store.delete(key)
    return raw ?? null
  })
}

test('storefront preview through the Medusa file router with verified human IAM and PostgreSQL',async t => {
  const previous = {...process.env}
  t.after(() => { process.env = previous })
  const { pg,rt,draft,pay } = await fixture()
  t.after(() => pg.close())
  await nativeReadFixture(pg)
  const piece = await draft()
  await pay(piece.id,10000,'deposit')
  await linkPromotions(pg)
  const foreign = await draft({customer_id:'cus_b',customer_email:'b@example.test'})
  const app = express()
  const server = app.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const origin = 'http://127.0.0.1:'+(server.address() as AddressInfo).port
  const sid = randomToken()
  Object.assign(process.env,{
    NODE_ENV:'test',DATABASE_URL:'postgres://local-preview-fixture',STAFF_IAM_ENABLED:'true',
    STAFF_CONSOLE_ORIGIN:'',STAFF_CONSOLE_BASE_PATH:'',STAFF_IAM_UPSTREAM_APP_ID:'test-app',
    IAM_ISSUER:'https://issuer.example.org', IAM_CLIENT_ID:'iam-client',IAM_CLIENT_SECRET:randomToken(),
    IAM_SCOPES:'openid profile',IAM_RESOURCE:origin+'/resource',IAM_INTERNAL_RESOURCE:origin+'/internal',
    IAM_REDIRECT_URI:origin+'/auth/staff/iam/callback',STAFF_IAM_TOKEN_ENCRYPTION_KEY:randomToken(),
    JWT_SECRET:randomToken(),COOKIE_SECRET:randomToken(),STOREFRONT_PREVIEW_INTERNAL_SECRET:secret,
  })
  delete process.env.REDIS_URL
  await isolatedCache(t)
  const config = iamConfig()
  for (const migration of [new Migration20261214150000(null!,null!),new Migration20261220180000(null!,null!)]) {
    await migration.up()
    for (const sql of migration.getQueries()) await pg.query(String(sql))
  }
  await pg.exec(`
    CREATE TABLE "user"(id text PRIMARY KEY,email text,deleted_at timestamptz);
    INSERT INTO "user" VALUES('staff-1','staff@example.test');
    CREATE TABLE customer(id text PRIMARY KEY,email text,first_name text,last_name text,phone text,
      company_name text,has_account boolean DEFAULT true,created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),deleted_at timestamptz);
    INSERT INTO customer VALUES ('cus_a','a@example.test','Ann','Lee'),('cus_b','b@example.test','Bob','Li');
    INSERT INTO d4u_staff_iam_binding(id,issuer,subject,user_id,upstream_provider,upstream_app_id,upstream_subject,display_name)
      VALUES ('binding','https://issuer.example.org','subject','staff-1','feishu','test-app','open-1','Tester');
    INSERT INTO d4u_staff_directory_employee(upstream_provider,upstream_app_id,open_id,name,listed)
      VALUES ('feishu','test-app','open-1','Tester',true);
    INSERT INTO d4u_staff_direct_grant(upstream_provider,upstream_app_id,open_id,permissions)
      VALUES ('feishu','test-app','open-1','{customers,orders,custom-orders,invoices}');
  `)
  await pg.query(`INSERT INTO d4u_staff_iam_session(id,session_token_hash,issuer,subject,iam_session_id,
    client_id,user_id,access_token_enc,scopes_json,expires_at) VALUES
    ('local',$1,$2,'subject','upstream',$3,'staff-1',$4,'[]',now()+interval '1 hour')`,
    [sha256(sid),config.issuer,config.clientId,seal(config.key,'session:local','staff-1')])
  const db = database(process.env.DATABASE_URL!)
  t.mock.method(db,'query',pg.query.bind(pg))
  t.mock.method(db,'connect',async () => ({query:pg.query.bind(pg),release(){}}))
  const scope = createMedusaContainer()
  const logs: string[] = []
  const log = (...args: unknown[]) => logs.push(String(args))
  const services = {
    configModule:configManager.loadConfig({projectConfig:{projectConfig:{http:{
      jwtSecret:process.env.JWT_SECRET!,cookieSecret:process.env.COOKIE_SECRET!,
      adminCors:origin,storeCors:origin,authCors:origin,
    }}},baseDir:process.cwd()}),
    logger:{debug:log,warn:log,error:log,info:log},customizationRuntime:rt,
    auth:{ async listProviderIdentities() { return [] } },
  }
  for (const [key,value] of Object.entries(services)) scope.register(key,asValue(value))
  registerWooLogRedaction()
  app.use(require('morgan')(':url :referrer',{stream:{ write: log }}))
  app.use(cookies(),session({secret:process.env.COOKIE_SECRET!,resave:false,saveUninitialized:false}))
  app.use((req:any,_res,next) => { req.scope=scope; next() })
  register()
  await loadApi({ app,container:scope as any,plugins:[{resolve:resolve('src'),name:'app',id:'app',version:'0.0.1',options:{}}] })

  const admin = {cookie:'d4u_staff_iam_sid='+sid, origin}
  // Only the local HTTP test client can reach the network. Exercise the real Flow adapter.
  const localFetch = fetch
  const flow = t.mock.method(globalThis,'fetch',async () => Response.json({products:[]}))
  async function request(path: string, method: string, headers: Record<string,string>, body?: unknown) {
    const response = await localFetch(origin+path, {method,headers:{...headers,'content-type':'application/json'},
      body:body === undefined ? undefined : JSON.stringify(body)})
    const text = await response.text()
    const result = {status:response.status,headers:response.headers,data:text.startsWith('{') ? JSON.parse(text) : {}}
    assert.equal(response.headers.get('set-cookie'),null)
    return result
  }
  async function expect(path:string,status:number,headers:Record<string,string>,body?:unknown,method=body?'POST':'GET') {
    const result = await request(path,method,headers,body)
    assert.equal(result.status,status,method+' '+path+' got '+result.status+' '+(result.data.code ?? ''))
    if (status === 200) assert.match(result.headers.get('cache-control') ?? '',/no-store/)
    return result.data
  }
  const issue = (status=200) => expect(issuePath,status,admin,{customer_id:'cus_a'})
  const exchange = (code:string,status=200) => expect(root+'/exchange',status,internal,{code})
  const headers = (view:StorefrontPreviewExchangeResponse) => ({
    ...internal,[PREVIEW_HEADERS.session]:view.preview_token,[PREVIEW_HEADERS.view]:view.view_id,
  })
  const permissions = (...pages:string[]) => pg.query('UPDATE d4u_staff_direct_grant SET permissions=$1',[pages])
  const restore = () => permissions('customers','orders','custom-orders','invoices')
  const audits = async () => (await pg.query<{id:string,created_at:Date,details:unknown}>(
    'SELECT * FROM d4u_staff_access_audit ORDER BY created_at')).rows

  await t.test('Admin search, human-only issuance, missing customer and storage outage',async () => {
    const results = await expect('/admin/customer-tools/search?q=Ann',200,admin)
    assert.equal(results.customers[0].order_count,2)
    assert.equal(results.allowed_studio_orders,true)
    await expect('/admin/customer-tools/search?q=a@example.test',200,admin)
    assert.deepEqual(results.authorized_order_kinds,['standard','custom','invoice'])
    await expect(issuePath,403,{origin},{customer_id:'cus_a'})
    await expect(issuePath,403,{...admin,'x-d4u-integration-key':'machine'},{customer_id:'cus_a'})
    await expect(issuePath,403,{origin,authorization:'Basic bWFjaGluZTo='},{customer_id:'cus_a'})
    await expect(issuePath,404,admin,{customer_id:'missing'})
    await expect(issuePath,400,admin,{customer_id:'cus_a',actor_user_id:'other'})
    const fail = t.mock.method(previewCache,'save',async () => { throw new Error('offline') })
    try { await issue(503) } finally { fail.mock.restore() }
    await permissions('customers')
    await expect('/admin/customer-tools/search?q=%23204819',403,admin)
    await issue(403)
    await permissions('orders')
    await issue(403)
    await restore()
    assert.equal((await audits()).length,0)
  })

  await t.test('internal secret, deny by default even for unknown paths and unsupported methods',async () => {
    delete process.env.STOREFRONT_PREVIEW_INTERNAL_SECRET
    await expect(center,503,internal)
    process.env.STOREFRONT_PREVIEW_INTERNAL_SECRET=secret
    await expect(center,403,{})
    await expect(root+'/exchange',403,{[PREVIEW_HEADERS.internal]:'wrong'},{code:randomToken()})
    for (const [method,path] of [['POST',center],['PUT',custom],['PATCH',custom+'/one'],['DELETE',center+'/one'],
      ['GET',root+'/exchange'],['POST',root+'/exchange/'],['POST',center+'/ordinary/actions'],
      ['GET',custom+'/one/payment-intents'],['GET',root+'/profile'],['GET',root],['GET',root+'-other']]) {
      assert.equal((await expect(path,403,internal,undefined,method)).code,'READ_ONLY_PREVIEW_FORBIDDEN')
    }
    await expect(center,403,internal,undefined,'HEAD')
    await expect(center,401,internal)
    await expect(root+'/exchange?code=secretInQuery',400,internal,{code:randomToken()})
    assert.ok(!logs.some(line => line.includes('secretInQuery')))
  })

  await t.test('racing exchanges consume once, one audit, scoped public projections only',async () => {
    const issued = await issue()
    assert.equal(issued.expires_in_seconds,60)
    assert.equal(issued.allowed_studio_orders,true)
    assert.deepEqual(issued.customer_summary,{id:'cus_a',email:'a@example.test',first_name:'Ann',last_name:'Lee'})
    const codeKey = previewKey(config,'code',issued.code)
    assert.ok(!codeKey.includes(issued.code))
    const raw = await previewCache.read(codeKey)
    assert.ok(raw && !raw.includes(issued.code) && !raw.includes('example.test'))
    assert.equal(JSON.parse(raw).expires_at-JSON.parse(raw).created_at,60000)
    assert.equal(JSON.parse(raw).allowed_studio_orders,true)
    const before = Date.now()
    const results = await Promise.all([1,2].map(() => request(root+'/exchange','POST',internal,{code:issued.code})))
    assert.deepEqual(results.map(r => r.status).sort(),[200,401])
    const view = results.find(r => r.status === 200)!.data
    assert.ok(Date.parse(view.expires_at) >= before+300000 && Date.parse(view.expires_at) <= Date.now()+300000)
    assert.deepEqual(view.customer_summary,issued.customer_summary)
    assert.deepEqual(view.authorized_order_kinds,issued.authorized_order_kinds)
    assert.equal(view.allowed_studio_orders,true)
    assert.match(view.preview_token,/^[\w-]{43}$/)
    assert.notEqual(view.preview_token,view.view_id)
    await exchange(issued.code,401)
    assert.equal(await previewCache.read(codeKey),null)
    const records = await audits()
    assert.equal(records.length,1)
    assert.deepEqual(records[0],{
      id:records[0].id,created_at:records[0].created_at,upstream_provider:'feishu',upstream_app_id:'test-app',
      actor_id:'staff-1',action:'customer_storefront_preview',target_id:'cus_a',
      details:{staff_open_id:'open-1',customer_id:'cus_a',scope:'storefront_orders:read_only',kinds:view.authorized_order_kinds},
    })
    const auth = headers(view)
    const savedSession = await previewCache.read(previewKey(config,'session',view.preview_token))
    assert.ok(savedSession && !savedSession.includes(view.preview_token) && !savedSession.includes('example.test'))
    assert.equal(JSON.parse(savedSession).scope,'storefront_orders:read_only')
    assert.equal(JSON.parse(savedSession).view_id,view.view_id)
    assert.equal(JSON.parse(savedSession).allowed_studio_orders,true)
    assert.equal(JSON.parse(savedSession).expires_at,Date.parse(view.expires_at))
    await expect(center,401,{...auth,[PREVIEW_HEADERS.view]:randomToken()})
    await expect(center,401,{...auth,[PREVIEW_HEADERS.session]:randomToken()})
    await expect(center,401,{...internal,[PREVIEW_HEADERS.view]:view.view_id})
    await expect(center,401,{...internal,[PREVIEW_HEADERS.session]:view.preview_token})
    await expect(center,403,{...auth,[PREVIEW_HEADERS.internal]:randomToken()})
    await expect(center+'/ordinary/actions',403,auth,{action:'cancel'})
    await expect(custom+'/'+piece.id+'/payment-intents',403,auth,{})
    await expect(custom+'/'+piece.id+'/artifacts/one/review',403,auth,{})
    await expect(center,403,auth,undefined,'OPTIONS')
    await expect(center+'?customer_id=cus_b',400,auth)
    await expect(custom+'?customer_id=cus_b',400,auth)
    await expect(custom+'/'+piece.id+'?fields=*',400,auth)
    await expect(center+'/bill',404,auth)
    await expect(custom+'/'+foreign.id,404,auth)
    const page = await expect(center+'?limit=20&offset=0',200,auth)
    assert.equal(page.count,2)
    assert.deepEqual(page.orders.map(o => o.order_id).sort(),['order_'+piece.id,'ordinary'].sort())
    const detail = await expect(center+'/ordinary',200,auth)
    assert.equal(detail.order.order_id,'ordinary')
    assert.equal(detail.order.finance,undefined)
    assert.equal(detail.order.aliases,undefined)
    const pieces = await expect(custom,200,auth)
    assert.equal(pieces.count,1)
    assert.equal(pieces.orders[0].id,piece.id)
    assert.equal(pieces.pending_approvals_count,0)
    const progress = await expect(custom+'/'+piece.id,200,auth)
    assert.equal(progress.order.id,piece.id)
    assert.equal(progress.stages.length,4)
    assert.doesNotMatch(JSON.stringify([page,detail,pieces,progress]),/PRIVATE|customer_email|customer_id|access_token/)
    assert.equal((await audits()).length,1)
    assert.ok(!logs.some(line => [issued.code,view.preview_token,secret,'a@example.test'].some(value => line.includes(value))))
  })

  await t.test('downgrades intersect both at exchange and on reads, later grants cannot expand access',async () => {
    await permissions('customers','orders','custom-orders')
    const {code} = await issue()
    await permissions('customers','orders','invoices')
    const view = await exchange(code)
    assert.deepEqual(view.authorized_order_kinds,['standard'])
    assert.equal(view.allowed_studio_orders,false)
    assert.deepEqual((await audits()).at(-1)?.details,{staff_open_id:'open-1',customer_id:'cus_a',
      scope:'storefront_orders:read_only',kinds:['standard']})
    await restore()
    const auth = headers(view)
    assert.equal((await expect(center,200,auth)).count,1)
    await expect(center+'/order_'+piece.id,404,auth)
    await expect(center+'?order_kind=custom',403,auth)
    await expect(custom,403,auth)
    await expect(custom+'/'+piece.id,403,auth)
    await expect(studio,403,auth)
    await expect(studioDetail+'CD1',403,auth)
    const broad = headers(await exchange((await issue()).code))
    const beforeLoss = await issue()
    await permissions('customers','orders')
    await expect(custom,403,broad)
    await expect(studio,403,broad)
    const limited = await issue()
    assert.equal(limited.allowed_studio_orders,false)
    await expect(center+'/order_'+piece.id,404,broad)
    await permissions('customers','custom-orders')
    await expect(center,403,auth)
    await permissions('orders')
    await expect(center,403,broad)
    await exchange(beforeLoss.code,403)
    await restore()
    const limitedView = await exchange(limited.code)
    assert.equal(limitedView.allowed_studio_orders,false)
    await expect(studio,403,headers(limitedView))
    assert.equal(flow.mock.callCount(),0)
  })

  await t.test('Products require a scoped preview and only accept the two exact GETs',async () => {
    const view = await exchange((await issue()).code)
    const auth = headers(view)
    const before = flow.mock.callCount()
    for (const path of [studio,studioDetail+'CD1']) {
      await expect(path,403,{[PREVIEW_HEADERS.session]:view.preview_token,[PREVIEW_HEADERS.view]:view.view_id})
      await expect(path,403,{...auth,[PREVIEW_HEADERS.internal]:randomToken()})
      await expect(path,401,{...internal,cookie:'customer=cus_b',authorization:'Bearer customer'})
      await expect(path,401,{...auth,[PREVIEW_HEADERS.view]:randomToken()})
      await expect(path,401,{...auth,[PREVIEW_HEADERS.session]:randomToken()})
      for (const method of ['POST','PATCH','PUT','DELETE','HEAD','OPTIONS'])
        await expect(path,403,auth,undefined,method)
    }
    for (const path of ['/','/CD1','/detail/other','/payment-intents'])
      await expect(studio+path,403,auth)
    for (const path of [studio+'?email=b@example.test',studio+'?order_no=CD1',studio+'/detail',studioDetail,
      studioDetail+'cd1',studioDetail+'%23CD1',studioDetail+'A'.repeat(81),studioDetail+'CD1&order_no=CD2',
      studioDetail+'CD1&customer_id=cus_b']) await expect(path,400,auth)
    const legacy = JSON.parse((await previewCache.read(previewKey(config,'session',view.preview_token)))!)
    delete legacy.allowed_studio_orders
    const token = randomToken()
    await previewCache.save(previewKey(config,'session',token),legacy,300)
    const old = {...auth,[PREVIEW_HEADERS.session]:token}
    await expect(custom,200,old)
    await expect(studio,403,old)
    assert.equal(flow.mock.callCount(),before)
  })

  const mailbox = (value: string | null) => pg.query("UPDATE customer SET email=$1 WHERE id='cus_a'",[value])
  const product = {ID:' #cd 1/2 ', 'Customer ID':'CUS101','PRODUCT NAME':'<b>Ring</b>',STATU_TS:'<i>In production</i>',
    'PRODUCT PIC':['https://other.example.test/tracker.jpg','https://img.365d4u.cn/ring.jpg'],
    'TOTAL PRICE':'100.50','ALREADY PAID':25,flat_design:['https://img.365d4u.cn/design.jpg'],
    '3d_design':['https://img.365d4u.cn/cad.mp4'],record_id:'PRIVATE'}
  const detailPath = studioDetail+encodeURIComponent('CD 1/2')

  await t.test('shared mailboxes block Products for both customer IDs but leave All Orders isolated',async t => {
    t.after(async () => {
      await pg.exec(`
        UPDATE customer SET email='a@example.test',has_account=true WHERE id='cus_a';
        UPDATE customer SET email='b@example.test',has_account=true WHERE id='cus_b';
      `)
    })
    await pg.exec("UPDATE customer SET email='a@example.test',has_account=false WHERE id='cus_b'")
    const member = await exchange((await issue()).code)
    const guestCode = await expect(issuePath,200,admin,{customer_id:'cus_b'})
    const guest = await exchange(guestCode.code)
    assert.notEqual(member.preview_token,guest.preview_token)
    assert.notEqual(member.view_id,guest.view_id)
    const a = headers(member), b = headers(guest)
    const before = flow.mock.callCount()
    async function expectConflict() {
      for (const auth of [a,b]) {
        for (const path of [studio,detailPath])
          assert.deepEqual(await expect(path,409,auth),{code:'STUDIO_ORDER_OWNER_CONFLICT'})
      }
    }
    await expectConflict()
    await mailbox(' A@Example.test ')
    await expectConflict()
    const ids = async (auth: typeof a) => (await expect(center,200,auth)).orders.map(o => o.order_id).sort()
    assert.deepEqual(await ids(a),['order_'+piece.id,'ordinary'].sort())
    assert.deepEqual(await ids(b),['bill'])
    await expect(center+'/ordinary',404,b)
    await expect(center+'/bill',404,a)
    for (const registered of [true,false]) {
      await pg.query("UPDATE customer SET has_account=$1 WHERE id IN ('cus_a','cus_b')",[registered])
      await expectConflict()
    }
    // accountEmail would strip these spaces and query B's mailbox, but SQL TRIM does not.
    await mailbox('\u00a0A@Example.test\u3000')
    for (const path of [studio,detailPath])
      assert.deepEqual(await expect(path,409,a),{code:'STUDIO_ORDER_OWNER_CONFLICT'})
    assert.equal(flow.mock.callCount(),before)
  })

  await t.test('Products recheck for a second live customer created during each Flow request',async t => {
    const auth = headers(await exchange((await issue()).code))
    t.after(async () => { await pg.exec("DELETE FROM customer WHERE id='cus_new'") })
    for (const path of [studio,detailPath]) {
      flow.mock.mockImplementationOnce(async () => {
        await pg.exec("INSERT INTO customer(id,email,has_account) VALUES('cus_new',' A@Example.test ',false)")
        return Response.json({products:[product]})
      })
      assert.deepEqual(await expect(path,409,auth),{code:'STUDIO_ORDER_OWNER_CONFLICT'})
      await pg.exec("DELETE FROM customer WHERE id='cus_new'")
    }
  })

  await t.test('a soft-deleted customer sharing the mailbox does not hide Products',async t => {
    const auth = headers(await exchange((await issue()).code))
    await pg.exec("INSERT INTO customer(id,email,deleted_at) VALUES('cus_old',' A@Example.test ',now())")
    t.after(async () => { await pg.exec("DELETE FROM customer WHERE id='cus_old'") })
    flow.mock.mockImplementationOnce(async () => Response.json({products:[product]}))
    assert.equal((await expect(studio,200,auth)).orders[0].order_no,'CD 1/2')
    flow.mock.mockImplementationOnce(async () => Response.json({products:[product]}))
    assert.equal((await expect(detailPath,200,auth)).order.order_no,'CD 1/2')
  })

  await t.test('Products use the current bound mailbox and exclude only active local numbers for that customer',async t => {
    await permissions('customers','custom-orders')
    t.after(async () => { await restore(); await mailbox('a@example.test') })
    const view = await exchange((await issue()).code)
    assert.deepEqual(view.authorized_order_kinds,['custom'])
    assert.equal(view.allowed_studio_orders,true)
    const auth = {...headers(view),cookie:'customer=cus_b',authorization:'Bearer customer'}
    await mailbox('  A+Flow@Example.test  ')
    const own = await draft(), removed = await draft()
    await pg.query("UPDATE d4u_custom_order SET order_no=' #cd002 ' WHERE id=$1",[own.id])
    await pg.query("UPDATE d4u_custom_order SET order_no='CD 1/2' WHERE id=$1",[foreign.id])
    await pg.query("UPDATE d4u_custom_order SET order_no='CD003',deleted_at=now() WHERE id=$1",[removed.id])
    const products = [product,{...product,ID:'CD 1/2'},{...product,ID:'CD002'},{...product,ID:'CD003'}]
    const start = flow.mock.callCount()
    flow.mock.mockImplementation(async () => Response.json({products}))
    t.after(() => flow.mock.mockImplementation(async () => Response.json({products:[]})))
    const summary = {order_no:'CD 1/2',title:'Ring',status:'In production',preview_url:'https://img.365d4u.cn/ring.jpg',
      total_cents:10050,paid_cents:2500}
    assert.deepEqual(await expect(studio,200,auth),{orders:[summary,{...summary,order_no:'CD003'}],count:2})
    assert.deepEqual(await expect(detailPath,200,auth),{order:{...summary,current_stage:'production',
      stage_updates:{},balance_cents:7550,payments:[],shipment:null,galleries:[
        {kind:'sketch',media:[{type:'image',url:'https://img.365d4u.cn/design.jpg'}]},
        {kind:'cad',media:[{type:'video',url:'https://img.365d4u.cn/cad.mp4'}]},
      ]}})
    for (const number of ['CD002','MISSING'])
      assert.deepEqual(await expect(studioDetail+number,404,auth),{code:'STUDIO_ORDER_NOT_FOUND'})
    assert.equal(flow.mock.callCount()-start,4)
    for (const call of flow.mock.calls.slice(start)) {
      const [url,init] = call.arguments
      assert.equal(String(url),'https://flow.365d4u.cn/en_products?email=a%2Bflow%40example.test')
      assert.equal(init?.method,'GET')
      assert.deepEqual(init?.headers,{Accept:'application/json'})
      assert.equal(init?.redirect,'error')
      assert.equal(init?.cache,'no-store')
      assert.ok(init?.signal)
    }
    assert.ok(!logs.some(line => [secret,view.preview_token,view.view_id,'a+flow@example.test','b@example.test']
      .some(value => line.includes(value))))
  })

  await t.test('missing or invalid email never reaches Flow, deleted customers cannot be previewed',async t => {
    const auth = headers(await exchange((await issue()).code))
    t.after(async () => {
      await pg.query("UPDATE customer SET deleted_at=NULL,email='a@example.test' WHERE id='cus_a'")
    })
    const before = flow.mock.callCount()
    for (const email of [null,'  ','bad','a/b@example.test','a@example.test,b@example.test']) {
      await mailbox(email)
      assert.deepEqual(await expect(studio,200,auth),{orders:[],count:0,empty_reason:'missing_customer_email'})
      assert.deepEqual(await expect(detailPath,404,auth),{code:'STUDIO_ORDER_NOT_FOUND'})
    }
    await pg.query("UPDATE customer SET deleted_at=now(),email='a@example.test' WHERE id='cus_a'")
    for (const path of [studio,detailPath]) await expect(path,404,auth)
    assert.equal(flow.mock.callCount(),before)
  })

  await t.test('Products preserve ownership conflicts and upstream errors without leaking private values',async () => {
    const view = await exchange((await issue()).code)
    const auth = headers(view)
    assert.deepEqual(await expect(studio,200,auth),{orders:[],count:0})
    for (const path of [studio,detailPath]) {
      flow.mock.mockImplementationOnce(async () => Response.json({products:[product,{ID:'CD2','Customer ID':'CUS202'}]}))
      assert.deepEqual(await expect(path,409,auth),{code:'STUDIO_ORDER_OWNER_CONFLICT'})
      flow.mock.mockImplementationOnce(async () => { throw new Error('a@example.test '+secret+' '+view.preview_token) })
      assert.deepEqual(await expect(path,503,auth),{code:'STUDIO_ORDERS_UNAVAILABLE'})
    }
    assert.ok(!logs.some(line => [secret,view.preview_token,'a@example.test'].some(value => line.includes(value))))
  })

  await t.test('Products recheck IAM and mailbox ownership after Flow returns',async t => {
    const auth = headers(await exchange((await issue()).code))
    t.after(async () => { await restore(); await mailbox('a@example.test') })
    flow.mock.mockImplementationOnce(async () => {
      await permissions('customers','orders')
      return Response.json({products:[product]})
    })
    await expect(studio,403,auth)
    await restore()
    flow.mock.mockImplementationOnce(async () => {
      await mailbox('changed@example.test')
      return Response.json({products:[product]})
    })
    await expect(detailPath,401,auth)
  })

  await t.test('expiry, IAM revocation and Redis errors never fall back to customer credentials',async () => {
    const code = (await issue()).code
    const auth = headers(await exchange((await issue()).code))
    const getRecord = previewCache.read.bind(previewCache)
    const wrongScope = t.mock.method(previewCache,'read',async (key:string) => {
      const record = await getRecord(key)
      return JSON.stringify({...JSON.parse(record!),scope:'other'})
    })
    try { await expect(center,401,auth) } finally { wrongScope.mock.restore() }
    const now = Date.now()
    let advanced = 60001
    const clock = t.mock.method(Date,'now',() => now+advanced)
    try {
      await exchange(code,401)
      await expect(center,200,auth)
      advanced = 300001
      await expect(center,401,auth)
    } finally { clock.mock.restore() }
    const fail = t.mock.method(previewCache,'read',async () => { throw new Error('offline') })
    try { await expect(center,503,auth) } finally { fail.mock.restore() }
    const revoked = await issue()
    await pg.query(`INSERT INTO d4u_staff_iam_revoked_session(issuer,iam_session_id,source) VALUES ($1,'upstream','push')`,[config.issuer])
    await expect(center,401,auth)
    await exchange(revoked.code,401)
    await pg.exec('DELETE FROM d4u_staff_iam_revoked_session')
    await pg.exec('UPDATE d4u_staff_iam_session SET revoked_at=now()')
    await expect(custom,401,auth)
    await pg.exec('UPDATE d4u_staff_iam_session SET revoked_at=NULL')
  })

  await t.test('audit failure consumes the code but cannot issue a token, Redis failure rolls back audit',async () => {
    const n = (await audits()).length
    const {code} = await issue()
    await pg.exec(`ALTER TABLE d4u_staff_access_audit ADD CONSTRAINT reject_preview CHECK (false) NOT VALID`)
    const result = await exchange(code,503)
    assert.equal(result.preview_token,undefined)
    await pg.exec('ALTER TABLE d4u_staff_access_audit DROP CONSTRAINT reject_preview')
    await exchange(code,401)
    const unavailable = await issue()
    const fail = t.mock.method(previewCache,'save',async () => { throw new Error('offline') })
    try { await exchange(unavailable.code,503) } finally { fail.mock.restore() }
    assert.equal((await audits()).length,n)
  })

  await t.test('per-staff code rate limit',async () => {
    for (let i=0;i<30;i++) {
      const response = await request(issuePath,'POST',admin,{customer_id:'cus_a'})
      if (response.status===429) return
      assert.equal(response.status,200)
    }
    assert.fail('Expected a rate limit within the window')
  })
})

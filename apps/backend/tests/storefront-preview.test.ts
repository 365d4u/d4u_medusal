import { Migration20261223052300 } from '../src/modules/customer-account/migrations/Migration20261223052300'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import express from 'express'
import { Pool } from 'pg'
import cookies from 'cookie-parser'
import session from 'express-session'
import { createMedusaContainer } from '@medusajs/framework/utils'
import { asValue } from '@medusajs/framework/awilix'
import { configManager } from '@medusajs/framework/config'
import loadApi from '@medusajs/medusa/loaders/api'
import { register } from '../instrumentation'
import { mirrorProducts } from '../src/modules/customer-account/flow-products-read'
import { Migration20261223051700 } from '../src/modules/customer-account/migrations/Migration20261223051700'
import { Migration20261223010000 } from '../src/modules/customer-account/migrations/Migration20261223010000'
import { Migration20261223050600 } from '../src/modules/customer-account/migrations/Migration20261223050600'
import { stageGalleries, stageMediaFixture } from './stage-media-fixture'
import { Migration20261214150000 } from '../src/modules/staff-iam/migrations/Migration20261214150000'
import { Migration20261220180000 } from '../src/modules/staff-iam/migrations/Migration20261220180000'
import { iamConfig } from '../src/modules/staff-iam/config'
import { randomToken, seal } from '../src/modules/staff-iam/sessions'
import { database, sha256 } from '../src/modules/payment-shared/security'
import LandingService from '../src/modules/landing/service'
import { Migration20261223180000 } from '../src/modules/landing/migrations/Migration20261223180000'
import { landingCache } from '../src/lib/landing-preview-redis'
import { LANDING_PREVIEW_HEADERS } from '../src/shared/contracts'
import { cliBearer } from '../src/modules/staff-iam/cli'
import { previewCache, previewKey } from '../src/lib/storefront-preview-redis'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { registerWooLogRedaction } from '../src/lib/woocommerce-logging'
import { PREVIEW_HEADERS, type StorefrontPreviewExchangeResponse } from '../src/shared/contracts'
import { fixture } from './customization-fixture'
import { chatFixture } from './chat-fixture'
import { nativeReadFixture, linkPromotions } from './order-center-fixture'

const issuePath = '/admin/customer-tools/preview-codes'
const root = '/api/internal/storefront-preview'
const center = root+'/order-center/orders', custom = root+'/custom-orders'
const studio = root+'/studio-orders', studioDetail = studio+'/detail?order_no='
const chat = root+'/chat-history', media = chat+'/media'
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
  const auditCapture = t.mock.method(auditQueue,'add',(_row:Parameters<typeof auditQueue.add>[0])=>{})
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
      company_name text,metadata jsonb,has_account boolean DEFAULT true,created_at timestamptz DEFAULT now(),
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
  t.mock.method(db,'connect',async () => ({
    query: (sql: string | {text:string,values:unknown[]}, values?:unknown[]) =>
      typeof sql === 'string' ? pg.query(sql,values) : pg.query(sql.text,sql.values),
    release(){},
  }))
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
    const result = {status:response.status,headers:response.headers,text,data:text.startsWith('{') ? JSON.parse(text) : {}}
    assert.equal(response.headers.get('set-cookie'),null)
    return result
  }
  async function expect(path:string,status:number,headers:Record<string,string>,body?:unknown,method=body?'POST':'GET') {
    const result = await request(path,method,headers,body)
    assert.equal(result.status,status,method+' '+path.split('?')[0]+' got '+result.status+' '+(result.data.code ?? ''))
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
    assert.equal(results.allowed_chat_history,true)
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
    assert.equal(issued.allowed_chat_history,true)
    assert.deepEqual(issued.customer_summary,{id:'cus_a',email:'a@example.test',first_name:'Ann',last_name:'Lee'})
    const codeKey = previewKey(config,'code',issued.code)
    assert.ok(!codeKey.includes(issued.code))
    const raw = await previewCache.read(codeKey)
    assert.ok(raw && !raw.includes(issued.code) && !raw.includes('example.test'))
    assert.equal(JSON.parse(raw).expires_at-JSON.parse(raw).created_at,60000)
    assert.equal(JSON.parse(raw).allowed_studio_orders,true)
    assert.equal(JSON.parse(raw).allowed_chat_history,true)
    const before = Date.now()
    const results = await Promise.all([1,2].map(() => request(root+'/exchange','POST',internal,{code:issued.code})))
    assert.deepEqual(results.map(r => r.status).sort(),[200,401])
    const view = results.find(r => r.status === 200)!.data
    assert.ok(Date.parse(view.expires_at) >= before+300000 && Date.parse(view.expires_at) <= Date.now()+300000)
    assert.deepEqual(view.customer_summary,issued.customer_summary)
    assert.deepEqual(view.authorized_order_kinds,issued.authorized_order_kinds)
    assert.equal(view.allowed_studio_orders,true)
    assert.equal(view.allowed_chat_history,true)
    assert.match(view.preview_token,/^[\w-]{43}$/)
    assert.notEqual(view.preview_token,view.view_id)
    await exchange(issued.code,401)
    assert.equal(await previewCache.read(codeKey),null)
    const records = await audits()
    assert.equal(records.length,1)
    assert.deepEqual(records[0],{
      id:records[0].id,created_at:records[0].created_at,upstream_provider:'feishu',upstream_app_id:'test-app',
      actor_id:'staff-1',action:'customer_storefront_preview',target_id:'cus_a',
      details:{staff_open_id:'open-1',customer_id:'cus_a',scope:'storefront_orders:read_only',kinds:view.authorized_order_kinds,
        allowed_chat_history:true},
    })
    const auth = headers(view)
    const savedSession = await previewCache.read(previewKey(config,'session',view.preview_token))
    assert.ok(savedSession && !savedSession.includes(view.preview_token) && !savedSession.includes('example.test'))
    assert.equal(JSON.parse(savedSession).scope,'storefront_orders:read_only')
    assert.equal(JSON.parse(savedSession).view_id,view.view_id)
    assert.equal(JSON.parse(savedSession).allowed_studio_orders,true)
    assert.equal(JSON.parse(savedSession).allowed_chat_history,true)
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
      scope:'storefront_orders:read_only',kinds:['standard'],allowed_chat_history:true})
    await restore()
    const auth = headers(view)
    assert.equal((await expect(center,200,auth)).count,1)
    assert.equal(auditCapture.mock.calls.at(-1)?.arguments[0].actor_id,'staff-1')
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
    await expect(chat,403,broad)
    await expect(media+'?key='+randomToken(),403,broad)
    await exchange(beforeLoss.code,403)
    await restore()
    const limitedView = await exchange(limited.code)
    assert.equal(limitedView.allowed_studio_orders,false)
    assert.equal(limitedView.allowed_chat_history,true)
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

  await t.test('shared mailboxes block Products and chats for both customer IDs but leave All Orders isolated',async t => {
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
        for (const path of [chat,media+'?key='+randomToken()])
          assert.deepEqual(await expect(path,409,auth),{code:'CHAT_ACCOUNT_CONFLICT'})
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
      assert.deepEqual(await expect(chat,200,auth),{
        threads:[],selected:null,messages:[],earlier:null,empty_reason:'missing_customer_email',
      })
      assert.deepEqual(await expect(media+'?key='+randomToken(),404,auth),{code:'MEDIA_UNAVAILABLE'})
    }
    await pg.query("UPDATE customer SET deleted_at=now(),email='a@example.test' WHERE id='cus_a'")
    for (const path of [studio,detailPath,chat,media+'?key='+randomToken()]) await expect(path,404,auth)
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

  await t.test('mirror preview scopes native kinds, rechecks grants and never claims or refreshes',async t => {
    const auth = headers(await exchange((await issue()).code))
    const start = flow.mock.callCount()
    await pg.exec('ALTER TABLE order_line_item ADD title text, ADD deleted_at timestamptz')
    for (const Migration of [Migration20261223010000,Migration20261223050600,Migration20261223051700]) {
      const migration = new Migration(null!,null!)
      await migration.up()
      for (const sql of migration.getQueries()) await pg.query(String(sql))
    }
    const key = 'FS_'+'A'.repeat(32)
    await pg.query(`INSERT INTO public.d4u_flow_order_staging
      (id,source_key,flow_product_no,order_no,status,flow_email_normalized,flow_cus_id,link_source,linked_customer_id,audit_bucket)
      VALUES ($1,'flow:new_products:AD1','AD1','AD1','Completed','a@example.test','CUS1','auto_email','cus_a','A1_LINKED'),
        ('FS_'||repeat('B',32),'flow:new_products:AD2','AD2','AD2','','a@example.test','CUS1','unlinked',null,'B2_NOT_IN_MEDUSA'),
        ('FS_'||repeat('C',32),'flow:new_products:AD3','AD3','AD3','','b@example.test','CUS2','auto_email','cus_b','A1_LINKED')`,[key])
    const snapshot = async () => (await pg.query('SELECT id,link_source,linked_customer_id,updated_at FROM public.d4u_flow_order_staging ORDER BY id')).rows
    await stageMediaFixture(pg,'AD1')
    const before = await snapshot()
    process.env.FLOW_PRODUCTS_MODE = 'mirror'
    process.env.FLOW_PRODUCTS_REFRESH_ENABLED = 'true'
    t.after(async () => {
      delete process.env.FLOW_PRODUCTS_MODE
      delete process.env.FLOW_PRODUCTS_REFRESH_ENABLED
      await restore()
    })
    const result = await expect(studio,200,auth)
    assert.deepEqual(result.orders.map(row => row.detail_key),[key])
    assert.deepEqual(result.native_orders.map(row => row.order_kind).sort(),['custom','standard'])
    assert.doesNotMatch(JSON.stringify(result),/flow_cus_id|@|CUSTOMER_ID|PRIVATE|detail_json|issue_flags/)
    const detail = (await expect(studioDetail+key,200,auth)).order
    assert.equal(detail.order_no,'AD1')
    assert.deepEqual(detail.galleries,stageGalleries)
    assert.doesNotMatch(JSON.stringify(detail),/croper|source_report_id|FSM_|hidden\.jpg/)
    assert.equal((await expect(studioDetail+'AD1',200,auth)).order.detail_key,key)
    await expect(studioDetail+'FS_'+'C'.repeat(32),404,auth)
    await t.test('a second registered mailbox previews the same bridge-only pieces and galleries read-only',async () => {
      await pg.exec(`INSERT INTO d4u_flow_customer_staging(flow_cus_id,crm_id) VALUES ('CUS1','101');
        UPDATE d4u_flow_order_staging SET crm_id='101' WHERE flow_cus_id='CUS1';
        INSERT INTO d4u_flow_customer_email(id,flow_cus_id,crm_id,email_normalized)
        VALUES ('FCE_'||repeat('A',32),'CUS1','101','a@example.test'),
               ('FCE_'||repeat('B',32),'CUS1','101','second@example.test');
        UPDATE customer SET email='second@example.test' WHERE id='cus_a'`)
      const state = async () => (await pg.query('SELECT id,linked_customer_id,updated_at FROM d4u_flow_customer_email ORDER BY id')).rows
      const original = await state()
      const page = await expect(studio,200,auth)
      assert.deepEqual(page.orders,(await mirrorProducts(pg,'cus_a','second@example.test',[])).orders)
      assert.equal(page.orders.length,2)
      assert.deepEqual((await expect(studioDetail+key,200,auth)).order.galleries,stageGalleries)
      await expect(studioDetail+'AD3',404,auth)
      assert.deepEqual(await snapshot(),before)
      assert.deepEqual(await state(),original)
      await pg.exec("UPDATE d4u_flow_customer_email SET email_status='revoked' WHERE email_normalized='second@example.test'")
      assert.equal((await expect(studio,200,auth)).orders.length,0)
      await expect(studioDetail+key,404,auth)
      await pg.exec("UPDATE customer SET email='a@example.test' WHERE id='cus_a'")
      assert.deepEqual((await expect(studio,200,auth)).orders,page.orders)
    })
    await t.test('machine sync authenticates, links early uploads by product number and scopes hides',async () => {
      const path = '/internal/croper/stage-media/sync'
      const token = randomToken()
      const machine = { 'x-croper-sync-token':token }
      const original = { product_no:'new1', source_report_id:'101', folder_type:'3d', media_type:'image',
        url:'https://img.3654u.top/whole.jpg', snapshot_at:'2026-12-22T12:00:00Z' }
      const crop = { ...original,source_report_id:'102',crop_index:0,url:'https://img.3654u.top/crop.jpg' }
      const wax = { ...original,source_report_id:'103',folder_type:'prod',prod_subtype:'wax' }
      const silver = { ...wax,source_report_id:'104',prod_subtype:'silver',media_type:'video',url:'https://img.3654u.top/silver.mp4' }
      const body = { source_system:'croper',items:[crop,original,wax,silver,{...original,url:original.url+'?token=bad'}] }
      delete process.env.CROPER_STAGE_MEDIA_SYNC_TOKEN
      await expect(path,503,machine,body)
      process.env.CROPER_STAGE_MEDIA_SYNC_TOKEN = token
      await expect(path,401,auth,body)
      await expect(path,401,{ 'x-croper-sync-token':'wrong' },body)
      for (const invalid of [{}, {source_system:'other',items:[crop]}, {items:Array(201).fill(crop)},
        {hides:Array(201).fill({source_report_ids:['1']})},{hides:[{}]},{hides:[{product_no:'NEW1'}]},
        {items:[{...original,internal:true}]},{hides:[{source_report_ids:[]}]}]) await expect(path,400,machine,invalid)
      await expect(path,413,machine,{items:['x'.repeat(512*1024)]})
      const result = {ok:true,inserted:4,updated:0,unchanged:0,hidden:0,rejected_url:1,unlinked_pending_staging:4}
      assert.deepEqual(await expect(path,200,machine,body),result)
      assert.deepEqual(await expect(path,200,machine,body),{...result,inserted:0,unchanged:4})
      await expect(studioDetail+'NEW1',404,auth)
      await pg.exec(`INSERT INTO public.d4u_flow_order_staging
        (id,source_key,flow_product_no,order_no,status,flow_email_normalized,link_source,linked_customer_id,audit_bucket)
        VALUES ('FS_'||repeat('D',32),'new','NEW1','NEW1','','a@example.test','auto_email','cus_a','A1_LINKED')`)
      const galleries = async () => (await expect(studioDetail+'NEW1',200,auth)).order.galleries
      assert.deepEqual((await galleries())[0].media,[{type:'image',url:original.url},{type:'image',url:crop.url}])
      assert.equal((await expect(path,200,machine,body)).updated,4)
      const hides = [{source_report_ids:['102']},{product_no:'new1',folder_type:'prod'}]
      assert.equal((await expect(path,200,machine,{hides})).hidden,3)
      assert.equal((await expect(path,200,machine,{hides})).hidden,0)
      assert.equal((await expect(path,200,machine,body)).unchanged,4)
      assert.deepEqual(await galleries(),[{kind:'cad',media:[{type:'image',url:original.url}]}])
      assert.deepEqual((await expect(studioDetail+key,200,auth)).order.galleries,stageGalleries)
      await pg.exec("DELETE FROM public.d4u_flow_order_staging WHERE flow_product_no='NEW1'")
      delete process.env.CROPER_STAGE_MEDIA_SYNC_TOKEN
    })
    await permissions('customers','custom-orders')
    assert.deepEqual((await expect(studio,200,auth)).native_orders.map(row=>row.order_kind),['custom'])
    await permissions('customers','orders')
    await expect(studio,403,auth)
    await expect(studioDetail+key,403,auth)
    assert.deepEqual(await snapshot(),before)
    assert.equal(flow.mock.callCount(),start)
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

  await t.test('chat GETs reject unscoped reads, identity selectors, mutations and pre-chat credentials',async () => {
    const before = flow.mock.callCount()
    const issued = await issue()
    const code = randomToken()
    const oldCode = JSON.parse((await previewCache.read(previewKey(config,'code',issued.code)))!)
    delete oldCode.allowed_chat_history
    await previewCache.save(previewKey(config,'code',code),oldCode,60)
    const legacy = await exchange(code)
    assert.equal(legacy.allowed_chat_history,false)
    const view = await exchange(issued.code)
    const auth = headers(view)
    const oldSession = JSON.parse((await previewCache.read(previewKey(config,'session',view.preview_token)))!)
    delete oldSession.allowed_chat_history
    const token = randomToken()
    await previewCache.save(previewKey(config,'session',token),oldSession,300)
    const old = {...auth,[PREVIEW_HEADERS.session]:token}
    await expect(center,200,old)
    const key = randomToken()
    for (const path of [chat,media+'?key='+key]) {
      for (const method of ['POST','PUT','PATCH','DELETE','HEAD','OPTIONS']) await expect(path,403,auth,undefined,method)
      await expect(path,403,headers(legacy))
      await expect(path,403,old)
      await expect(path,403,{...auth,[PREVIEW_HEADERS.internal]:randomToken()})
      await expect(path,401,{...internal,cookie:'customer=cus_b',authorization:'Bearer customer'})
      await expect(path,401,{...auth,[PREVIEW_HEADERS.view]:randomToken()})
      await expect(path,401,{...auth,[PREVIEW_HEADERS.session]:randomToken()})
    }
    for (const suffix of ['/','/messages','/send','/media/','/media/other']) await expect(chat+suffix,403,auth)
    for (const path of [chat+'?customer_id=cus_b',chat+'?email=b@example.test',chat+'?channel=email',chat+'?thread=1',
      chat+'?earlier='+key,chat+'?thread='+key+'&thread='+key,media,media+'?key=x',media+'?key='+key+'&key='+key,
      media+'?key='+key+'&url=https://example.test']) {
      assert.deepEqual(await expect(path,400,auth),{code:'INVALID_PREVIEW_REQUEST'})
    }
    assert.equal(flow.mock.callCount(),before)
    assert.ok(!logs.some(line => line.includes(key)))
  })

  await t.test('chat preview uses the real read-only CRM queries, pagination and per-view media tickets',async t => {
    const master = new Migration20261223052300(null!,null!)
    await master.up()
    for (const sql of master.getQueries()) await pg.query(String(sql))
    await pg.exec(`UPDATE d4u_flow_customer_staging SET crm_id='84001' WHERE flow_cus_id='CUS1';
      UPDATE d4u_flow_customer_email SET crm_id='84001' WHERE flow_cus_id='CUS1'`)
    const crm = await chatFixture(t)
    const sql: string[] = []
    // Substitute only the CRM connection. Medusa, the Flow adapter and all visibility SQL run normally.
    t.mock.method(Pool.prototype,'connect',async () => ({
      async query(statement:string,params?:unknown[]) {
        sql.push(statement)
        return crm.query(statement,params)
      },
      release(){},
    }))
    const flowToken = randomToken()
    Object.assign(process.env,{
      FLOW_STUDIO_ORDERS_TOKEN:flowToken,ACCOUNT_CHAT_WORKSPACE_ID:'1',
      ACCOUNT_CHAT_CRM_READ_URL:'postgresql://127.0.0.1:1/crm_db',ACCOUNT_CHAT_CRM_CA_BASE64:'dGVzdA==',
      ACCOUNT_CHAT_CRM_TLS_NAME:'crm.example.test',
    })
    t.after(async () => {
      await restore()
      await mailbox('a@example.test')
      await pg.exec("DELETE FROM customer WHERE id='cus_extra'")
      flow.mock.mockImplementation(async () => Response.json({products:[]}))
    })
    await permissions('customers','orders')
    const view = await exchange((await issue()).code)
    assert.equal(view.allowed_studio_orders,false)
    assert.equal(view.allowed_chat_history,true)
    const auth = {...headers(view),cookie:'customer=cus_b',authorization:'Bearer customer'}
    const other = headers(await exchange((await issue()).code))
    await mailbox(' A@Example.test ')
    await pg.exec("INSERT INTO customer(id,email,deleted_at) VALUES('cus_extra','a@example.test',now())")
    const crmId = () => Response.json({crm_id:'84001'})
    // A successful response must preserve both the guarded first chunk and the rest in order.
    const video = () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from('cl'))
        controller.enqueue(Buffer.from('ip'))
        controller.close()
      },
    }),{status:206,headers:{
      'content-length':'4','content-range':'bytes 0-3/24','content-type':'video/mp4',
    }})
    flow.mock.mockImplementation(async url => String(url).startsWith('https://img.3654u.top/') ? video() : crmId())
    const start = flow.mock.callCount()
    const page = await expect(chat,200,auth)
    const [url,init] = flow.mock.calls[start].arguments
    assert.equal(String(url),'https://flow.365d4u.cn/api/integrations/storefront/crm-id')
    assert.deepEqual(JSON.parse(String(init?.body)),{email:'a@example.test'})
    assert.equal(init?.redirect,'error')
    assert.deepEqual(page.threads.map(row => row.channel),['instagram','whatsapp'])
    assert.equal(page.messages.length,30)
    assert.equal(page.messages.at(-2).side,'support')
    assert.equal(page.selected,page.threads[0].key)
    assert.ok(page.earlier)
    assert.doesNotMatch(JSON.stringify(page),/private|example.test|3654u.top|crm_id|customer_id|conversation_id|originalUrl/)
    const thread = chat+'?thread='+page.selected
    const earlier = '&earlier='+page.earlier
    const second = await expect(thread+earlier,200,auth)
    assert.deepEqual(second.messages.map(row => row.text),['first','visible-1','visible-2','visible-3'])
    assert.equal(second.earlier,null)
    const whatsapp = chat+'?thread='+page.threads[1].key
    assert.equal((await expect(whatsapp,200,auth)).messages[0].text,'second channel')
    await expect(whatsapp+earlier,400,auth)
    await expect(thread,404,other)
    const files = page.messages.at(-1).media
    assert.deepEqual(files.map(f => f.type),['image','video'])
    const clip = media+'?key='+files[1].key
    await expect(clip,404,other)
    const beforeRanges = flow.mock.callCount()
    for (const range of ['bytes=-0','bytes=-000','bytes=8-5','bytes=0-4,6-7'])
      assert.deepEqual(await expect(clip,416,{...auth,range}),{code:'INVALID_RANGE'})
    assert.equal(flow.mock.callCount(),beforeRanges)
    const partial = await request(clip,'GET',{...auth,range:'bytes=0-3'})
    assert.equal(partial.status,206)
    assert.equal(partial.text,'clip')
    assert.equal(partial.headers.get('content-type'),'video/mp4')
    assert.equal(partial.headers.get('content-range'),'bytes 0-3/24')
    assert.equal(partial.headers.get('cache-control'),'private, no-store')
    const [source,options] = flow.mock.calls.at(-1)!.arguments
    assert.equal(String(source),'https://img.3654u.top/crm-inbox-video/video.mp4')
    assert.deepEqual(options?.headers,{'Accept-Encoding':'identity',Range:'bytes=0-3'})
    assert.equal(options?.redirect,'error')
    assert.ok(sql.length > 0)
    for (let i=0;i<sql.length;i+=3) {
      assert.equal(sql[i],'BEGIN READ ONLY')
      assert.match(sql[i+1],/^SELECT /)
      assert.equal(sql[i+2],'ROLLBACK')
    }
    await t.test('local secondary email uses no Flow request, including media and revocation',async () => {
      await pg.exec(`INSERT INTO d4u_customer_profile(customer_no,crm_id) VALUES ('CUS1','84001');
        INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,source)
        VALUES ('CID_'||repeat('A',32),'CUS1','a@example.test','admin_manual')`)
      try {
        const local = headers(await exchange((await issue()).code))
        const start = flow.mock.callCount()
        const page = await expect(chat,200,local)
        assert.equal(page.messages.length,30)
        await expect(chat+'?thread='+page.selected+'&earlier='+page.earlier,200,local)
        const path = media+'?key='+page.messages.at(-1).media[1].key
        const result = await request(path,'GET',{...local,range:'bytes=0-3'})
        assert.equal(result.text,'clip')
        assert.equal(flow.mock.callCount(),start+1)
        assert.match(String(flow.mock.calls[start].arguments[0]),/^https:\/\/img\./)
        await pg.exec("UPDATE d4u_customer_identity SET status='revoked'")
        await expect(path,401,local)
        const blocked = headers(await exchange((await issue()).code))
        assert.deepEqual((await expect(chat,200,blocked)).threads,[])
        assert.equal(flow.mock.callCount(),start+1)
      } finally {
        await pg.exec("DELETE FROM d4u_customer_identity; DELETE FROM d4u_customer_profile")
      }
    })
    await t.test('CRM absence, conflict, throttling and failure return safe results',async () => {
      const before=sql.length
      for (const response of [Response.json({crm_id:null}),new Response(null,{status:409}),
        new Response(null,{status:429}),null]) {
        flow.mock.mockImplementationOnce(async () => {
          if (!response) throw new Error('a@example.test '+flowToken)
          return response
        })
        assert.deepEqual(await expect(chat,200,auth),{threads:[],selected:null,messages:[],earlier:null})
      }
      assert.equal(sql.length,before, 'a prepared connection must not read data without an owner')
    })
    await t.test('media rechecks after the first nonempty chunk and discloses zero bytes on denial',async () => {
      for (const [status,code,change] of [
        [403,'READ_ONLY_PREVIEW_FORBIDDEN',() => permissions('orders')],
        [401,'PREVIEW_EXPIRED',() => pg.exec('UPDATE d4u_staff_iam_session SET revoked_at=now()')],
        [401,'PREVIEW_EXPIRED',() => mailbox('changed@example.test')],
        [409,'CHAT_ACCOUNT_CONFLICT',() => pg.exec("UPDATE customer SET deleted_at=NULL WHERE id='cus_extra'")],
      ] as const) {
        let pulls = 0, cancelled = false
        flow.mock.mockImplementation(async url => {
          if (!String(url).startsWith('https://img.3654u.top/')) return crmId()
          // Deliver 200 headers immediately. No prefetch: revoke only while a body read is pending.
          const body = new ReadableStream<Uint8Array>({
            async pull(controller) {
              if (++pulls === 1) return controller.enqueue(new Uint8Array())
              if (pulls === 2) {
                await change()
                return controller.enqueue(Buffer.from('PRIVATE'))
              }
              controller.enqueue(Buffer.from('CLIP'))
              controller.close()
            },
            cancel() { cancelled = true },
          }, { highWaterMark: 0 })
          return new Response(body,{status:200,headers:{'content-type':'video/mp4','content-length':'11'}})
        })
        const result = await request(clip,'GET',auth)
        assert.equal(result.status,status)
        assert.match(result.headers.get('content-type') ?? '',/^application\/json/)
        assert.equal(result.text,JSON.stringify({code}))
        assert.equal(pulls,2)
        assert.equal(cancelled,true)
        await pg.exec('UPDATE d4u_staff_iam_session SET revoked_at=NULL')
        await restore()
        await mailbox('a@example.test')
        await pg.exec("UPDATE customer SET deleted_at=now() WHERE id='cus_extra'")
      }
      flow.mock.mockImplementation(async url => String(url).startsWith('https://img.3654u.top/') ? video() : crmId())
    })
    await t.test('in-flight change of live owner, mailbox or permission discards JSON and media',async () => {
      for (const path of [chat,clip]) {
        flow.mock.mockImplementationOnce(async () => {
          await pg.exec("UPDATE customer SET deleted_at=NULL WHERE id='cus_extra'")
          return crmId()
        })
        assert.deepEqual(await expect(path,409,auth),{code:'CHAT_ACCOUNT_CONFLICT'})
        await pg.exec("UPDATE customer SET deleted_at=now() WHERE id='cus_extra'")
        flow.mock.mockImplementationOnce(async () => {
          await mailbox('changed@example.test')
          return crmId()
        })
        await expect(path,401,auth)
        await mailbox('a@example.test')
        flow.mock.mockImplementationOnce(async () => {
          await permissions('orders')
          return crmId()
        })
        await expect(path,403,auth)
        await restore()
      }
      flow.mock.mockImplementation(async url => {
        if (!String(url).startsWith('https://img.3654u.top/')) return crmId()
        await permissions('orders')
        return video()
      })
      assert.deepEqual(await expect(clip,403,{...auth,range:'bytes=0-3'}),{code:'READ_ONLY_PREVIEW_FORBIDDEN'})
    })
    assert.ok(!logs.some(line => [secret,view.preview_token,view.view_id,flowToken,'a@example.test','visible-4',
      page.selected,page.earlier,files[1].key].some(value => line.includes(value))))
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
      await expect(chat,401,auth)
      await expect(media+'?key='+randomToken(),401,auth)
    } finally { clock.mock.restore() }
    const fail = t.mock.method(previewCache,'read',async () => { throw new Error('offline') })
    try { await expect(center,503,auth) } finally { fail.mock.restore() }
    const revoked = await issue()
    await pg.query(`INSERT INTO d4u_staff_iam_revoked_session(issuer,iam_session_id,source) VALUES ($1,'upstream','push')`,[config.issuer])
    await expect(center,401,auth)
    await expect(chat,401,auth)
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

  await t.test('landing CLI, independent IAM handoffs, bounded sessions, conditional reads, permission loss and revocation',async t=>{
    process.env.LANDING_PREVIEW_INTERNAL_SECRET='  '
    process.env.STOREFRONT_PREVIEW_INTERNAL_SECRET=' '+secret+' '
    t.after(()=>{
      delete process.env.LANDING_PREVIEW_INTERNAL_SECRET
      process.env.STOREFRONT_PREVIEW_INTERNAL_SECRET=secret
    })
    const migration = new Migration20261223180000(null!,null!)
    await migration.up()
    for (const statement of migration.getQueries()) await pg.query(String(statement))
    const service = new LandingService()
    scope.register('landing',asValue(service))
    let channel='A'
    scope.register('query',asValue({ graph:async ()=>({ data:[{ token:'pk_test',sales_channels_link:[{sales_channel_id:channel}] }] }) }))
    scope.register('sales_channel',asValue({ listSalesChannels:async ()=>[{id:'A',name:'365D4U Storefront'}] }))
    // Stub only the catalog reads. The catalog SQL is exercised by storefront-catalog.test.ts.
    t.mock.method(db,'query',async (sql:string,values?:unknown[])=>{
      if (sql.includes('FROM sales_channel')) return { rows:[{id:'A'}] }
      if (sql.includes('FROM region ')) return { rows:[{id:'r',name:'USA',currency_code:'usd'}] }
      if (sql.includes('FROM product p') || sql.includes('high_custom') || sql.includes('SELECT payload FROM d4u_content_record'))
        return { rows:[] }
      return pg.query(sql,values)
    })
    if (process.env.PREVIEW_TEST_REDIS_SERVER) t.after(()=>landingCache.disconnect())
    else {
      const store = new Map<string,string>()
      t.mock.method(landingCache,'issue',async (key:string,data:object)=>{ store.set(key,JSON.stringify(data)) })
      t.mock.method(landingCache,'consume',async (key:string)=>{
        const raw=store.get(key)
        store.delete(key)
        return raw ?? null
      })
      t.mock.method(landingCache,'read',async (key:string)=>store.get(key) ?? null)
      t.mock.method(landingCache,'save',async (key:string,data:object,renew:boolean)=>{
        if (renew && !store.has(key)) return false
        store.set(key,JSON.stringify(data))
        return true
      })
      t.mock.method(landingCache,'revoke',async ()=>{ store.clear() })
    }
    const cli = { authorization:'Bearer '+cliBearer(config,sid),'x-d4u-cli-version':'0.11.0' }
    const path='/admin/catalog-cli/landing/'
    const internalRoot='/store/internal/landing-preview/'
    const auth = { 'x-publishable-api-key':'pk_test',[LANDING_PREVIEW_HEADERS.internal]:secret }
    const input = { key:'test',blocks:[{type:'waterfall'}] }
    await permissions('landing-edit')
    const schema = await expect(path+'schema',200,cli)
    assert.equal(schema.components.length,2)
    await expect(path+'validate',413,cli,{...input,title:'a'.repeat(129*1024)})
    assert.equal((await expect(path+'validate',200,cli,input)).valid,true)
    assert.equal((await pg.query('SELECT * FROM d4u_landing_draft')).rows.length,0)
    const first = await expect(path+'preview',200,cli,{draft:input})
    const id=first.draft_id
    assert.match(first.preview_url,/^https:\/\/[^/?]+\/preview\/landing\/ld_[\w-]+$/)
    assert.equal((await expect(path+'preview',409,cli,input)).current_revision,1)
    assert.deepEqual((await expect(path+id,200,cli)).draft,input)
    assert.equal((await expect(path+id+'/status',200,cli)).status,'active')
    const ticket = async () => expect('/admin/landing-preview/handoff',200,admin,{ draft_id:id })
    const exchange = async (code:string,status=200)=>expect(internalRoot+'exchange',status,auth,{code})
    const a=await ticket(), b=await ticket()
    const expiredCode=await ticket()
    const later=Date.now()+61000
    const advanced=t.mock.method(Date,'now',()=>later)
    try { await exchange(expiredCode.code,401) } finally { advanced.mock.restore() }
    assert.equal(a.expires_in_seconds,60)
    assert.notEqual(a.code,b.code)
    await expect(internalRoot+'exchange',403,{'x-publishable-api-key':'pk_test'},{code:a.code})
    const deviceA=await exchange(a.code), deviceB=await exchange(b.code)
    await exchange(a.code,401)
    assert.notEqual(deviceA.preview_token,deviceB.preview_token)
    const headers={...auth,[LANDING_PREVIEW_HEADERS.session]:deviceA.preview_token}
    const other={...auth,[LANDING_PREVIEW_HEADERS.session]:deviceB.preview_token}
    const url=internalRoot+id
    const page=await expect(url,200,headers)
    assert.equal(page.etag,'"1:1"')
    const conditional={...headers,'if-none-match':page.etag}
    await expect(url,304,conditional)
    channel='B'
    await expect(url,403,conditional)
    channel='A'
    await expect(url+'?waterfall_page=2',200,conditional)
    await expect(url+'?waterfall_page=2',304,conditional)
    await expect(url+'?waterfall_page=100000&waterfall_limit=48',200,conditional)
    await expect(url+'?waterfall_page=100001',400,conditional)
    await expect(url,200,other)
    const refreshed=await expect(path+id+'/refresh',200,cli,{})
    assert.deepEqual([refreshed.revision,refreshed.product_revision],[1,2])
    await permissions('tracking')
    await expect(url,403,other)
    await expect('/admin/landing-preview/handoff',403,admin,{draft_id:id})
    await permissions('landing-preview')
    assert.equal((await expect(url,200,headers)).etag,'"1:2"')
    const afterSession=Date.now()+301000
    const timeout=t.mock.method(Date,'now',()=>afterSession)
    try { await expect(url,401,headers) } finally { timeout.mock.restore() }
    await expect(path+id+'/revoke',403,cli,{})
    await permissions('landing-edit')
    await pg.exec("UPDATE d4u_landing_draft SET expires_at=now()+interval '30 seconds'")
    await expect(url,200,other)
    const record=JSON.parse((await landingCache.read(deviceB.preview_token))!)
    assert(record.expires<=Date.now()+30000)
    await pg.exec("UPDATE d4u_landing_draft SET expires_at=now()-interval '1 second'")
    await expect(url,410,headers)
    await pg.exec("UPDATE d4u_landing_draft SET expires_at=now()+interval '1 hour'")
    await expect(path+id+'/revoke',200,cli,{})
    assert.equal(await landingCache.read(deviceA.preview_token),null)
    assert.equal(await landingCache.read(deviceB.preview_token),null)
    await expect(url,410,other)
    assert.equal((await expect(path+id+'/status',200,cli)).status,'revoked')
  })
})

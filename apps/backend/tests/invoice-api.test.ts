import { test } from 'node:test'
import { eventSchemaV8 } from '../src/modules/customization/schema-events-v8'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import express from 'express'
import { Client } from 'pg'
import { PGlite } from '@electric-sql/pglite'
import { asValue } from '@medusajs/framework/awilix'
import { configManager } from '@medusajs/framework/config'
import { createMedusaContainer, Modules } from '@medusajs/framework/utils'
import loadApi from '@medusajs/medusa/loaders/api'
import { invoiceCompatKey, invoiceShortKey, invoiceUnifiedToken } from '../src/lib/invoices'
import { database } from '../src/modules/payment-shared/security'

test('Medusa invoice routes resolve both link formats without consulting customer identity', async t => {
  const env = { ...process.env }
  const url = 'postgres://invoice-route-fixture'
  Object.assign(process.env, { DATABASE_URL: url, PAYPAL_ENABLED: 'true', OCEAN_ENABLED: 'true', OCEAN_LIMIT_ENABLED: 'false' })
  const db = new PGlite(), pool = database(url)
  t.after(async () => {
    for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name]
    Object.assign(process.env, env)
    await db.close()
    await pool.end()
  })
  t.mock.method(pool, 'query', db.query.bind(db))
  for (const sql of eventSchemaV8.filter(s=>s.startsWith('CREATE'))) await db.exec(sql)
  await db.exec(`
    CREATE TABLE d4u_content_record(key text PRIMARY KEY, payload jsonb, deleted_at timestamptz, updated_at timestamptz);
    CREATE TABLE d4u_invoice_audit(invoice_number text, source text, operation text, actor text, after_value jsonb);
    CREATE TABLE "order"(id text,metadata jsonb,deleted_at timestamptz);
    CREATE TABLE payment_collection(id text,deleted_at timestamptz);
    CREATE TABLE payment_session(id text,provider_id text,payment_collection_id text,deleted_at timestamptz);
    INSERT INTO payment_collection VALUES ('pc_a');
    INSERT INTO payment_session VALUES ('payses_2','pp_paypal_paypal','pc_a');
    CREATE TABLE d4u_custom_order(medusa_order_id text);
    CREATE TABLE d4u_order_action(order_id text,business_env text,state text,action text,result jsonb);
    CREATE TABLE d4u_payment_gateway_evidence(business_env text,target_type text,target_ref text,allocation_status text,session_id text);
  `)
  const record = { display_id:200005, order_id:'order_a', token:'a'.repeat(64), payment_collection_id:'pc_a',
    amount:125, currency_code:'usd', created_at:'2026-12-01T00:00:00Z' }
  const other = { ...record, display_id:200006, order_id:'order_b', token:'b'.repeat(64), payment_collection_id:'pc_b' }
  for (const row of [record,other]) {
    await db.query('INSERT INTO d4u_content_record(key,payload) VALUES ($1,$2)', ['invoice:' + row.display_id,JSON.stringify(row)])
    await db.query('INSERT INTO "order"(id,metadata) VALUES ($1,$2)', [row.order_id,'{}'])
  }
  const config = configManager.loadConfig({ projectConfig: { projectConfig: { http: { jwtSecret:'fixture', cookieSecret:'fixture',
    adminCors:'http://localhost',storeCors:'http://localhost',authCors:'http://localhost' } } }, baseDir:process.cwd() })
  let graphReads=0, captured = 0, identityReads = 0
  const sessions: any[] = [], updates: any[] = [], attempts: any[] = []
  const scope = createMedusaContainer()
  scope.register('configModule',asValue(config))
  scope.register('logger',asValue({ debug() {},info() {},warn() {},error() {} }))
  scope.register('query',asValue({ async graph({entity,filters}) {
    if (entity === 'api_key') return { data: filters.token === 'pk_test' ? [{token:'pk_test',sales_channels_link:[]}] : [] }
    graphReads++
    assert.equal(entity,'order')
    assert.deepEqual(filters,{id:record.order_id})
    return { data:[{ id:record.order_id, display_id:record.display_id, status:'pending', total:record.amount, currency_code:'usd',
      items:[{title:'Deposit',quantity:1,unit_price:125}], payment_collections:[{id:'pc_a',captured_amount:captured,payment_sessions:attempts}] }] }
  } }))
  scope.register(Modules.LOCKING,asValue({ execute: (_key,run) => run() }))
  scope.register(Modules.ORDER,asValue({ updateOrders: (id,fields) => updates.push({id,...fields}) }))
  scope.register(Modules.PAYMENT,asValue({
    listPaymentSessions: () => attempts,
    createPaymentSession: (id,input) => {
      assert.equal(id,'pc_a')
      sessions.push(input)
      return { id:'payses_' + sessions.length, ...input }
    },
  }))
  const app = express()
  app.use((req:any,_res,next) => {
    req.scope = scope
    req.session = { get auth_context() { identityReads++; return {actor_id:'unrelated',actor_type:'customer'} } }
    next()
  })
  await loadApi({app,container:scope as any,plugins:[{resolve:resolve('src'),name:'app',id:'app',version:'0.0.1',options:{}}]})
  const server = app.listen(0,'127.0.0.1')
  t.after(() => new Promise<void>((done,reject) => server.close(e => e ? reject(e) : done())))
  await once(server,'listening')
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/store/invoices/'
  const token = invoiceUnifiedToken(record), path = 'by-token/' + token, old = String(record.display_id)
  const keys = [invoiceShortKey(record.token),invoiceCompatKey(record.token),record.token,token]
  const key = (value:string) => ({'x-invoice-key':value})
  async function request(link:string, status:number, body?:object, headers:Record<string,string> = {}) {
    const response = await fetch(base + link, { method:body ? 'POST' : 'GET', body:JSON.stringify(body),
      headers:{'content-type':'application/json','x-publishable-api-key':'pk_test',...headers} })
    const data = await response.json() as any
    assert.equal(response.status,status,JSON.stringify(data))
    assert.equal(response.headers.get('cache-control'),'private, no-store')
    assert.equal(response.headers.get('referrer-policy'),'no-referrer')
    return data
  }

  await t.test('Publishable key is required and a malformed or cross-invoice token never falls back to a header', async () => {
    for (const headers of [{}, {'x-publishable-api-key':'invalid'}] as Record<string,string>[]) {
      const response = await fetch(base + path, {headers})
      assert.equal(response.status,400)
      assert.match((await response.json() as any).message,/publishable/i)
    }
    const crossed = invoiceUnifiedToken({...other,token:record.token})
    for (const suffix of ['', '/method','/payment','/complete']) {
      const body = suffix ? {} : undefined
      for (const bad of [crossed,token.replace('4abp','04abp'),token.slice(0,-1)+'x',...keys.slice(0,3)]) {
        const error = await request('by-token/' + bad + suffix,404,body,key(other.token))
        assert.equal(error.type,'not_found')
      }
      await request(old + suffix,404,body)
      await request(old + suffix,404,body,key(invoiceUnifiedToken(other)))
    }
    assert.deepEqual((await db.query('SELECT * FROM d4u_invoice_audit')).rows,[])
    assert.equal(sessions.length + updates.length,0)
  })

  await t.test('Legacy keys and token-only GET converge on the same payment path', async () => {
    const view = await request(path,200)
    assert.equal(view.invoice.payment_path,'/pay/' + token)
    assert.equal(view.invoice.status,'unpaid')
    assert.equal(JSON.stringify(view).includes(record.token),false)
    assert.deepEqual(await request(path,200,undefined,{...key(other.token),cookie:'fixture=session',authorization:'Bearer invalid'}),view)
    for (const k of keys) assert.deepEqual(await request(old,200,undefined,key(k)),view)
  })

  await t.test('Both routes use server amounts, version fencing, provider paths, payer IP and payment-link audits', async () => {
    const paypal = 'pp_paypal_paypal', ocean = 'pp_oceanpayment_oceanpayment'
    const payment = { provider_id:paypal, payment_version:0, email:'buyer@example.test', ip_address:'192.0.2.33',terms_accepted:true,
      shipping_address:{first_name:'Ada',last_name:'Test',address_1:'Main',city:'LA',country_code:'US',province:'CA',postal_code:'90001',phone:'+12125552345'},
      customer_id:'unrelated',amount:1 }
    for (const missing of [
      {email:''}, {email:'a@b@c.test'}, {email:['buyer@example.test']}, {shipping_address:{}},
      {terms_accepted:false}, {terms_accepted:undefined}, {terms_accepted:'true'},
      {same_address:false}, {same_address:false,billing_address:{...payment.shipping_address,province:''}},
      {same_address:false,billing_address:{...payment.shipping_address,postal_code:'  '}},
      ...Object.keys(payment.shipping_address).map(key => ({shipping_address:{...payment.shipping_address,[key]:'  '}})),
    ]) {
      const error = await request(path + '/payment',400,{...payment,...missing})
      assert.equal(error.type,'invalid_data')
    }
    assert.equal(sessions.length,0)
    assert.deepEqual((await db.query('SELECT session_id FROM d4u_payment_contact')).rows,[])
    const selected = await request(path + '/method',200,{provider_id:ocean,payment_version:0})
    assert.deepEqual(selected.invoice.payment_choice,{provider_id:ocean,version:1})
    await request(path + '/payment',400,payment)
    const oceanSession = await request(old + '/payment',200,{...payment,provider_id:ocean,payment_version:1},
      {...key(keys[0]),'x-forwarded-for':'203.0.113.9'})
    assert.equal(oceanSession.session.provider_id,ocean)
    const switched = await request(old + '/method',200,{provider_id:paypal,payment_version:1},key(keys[1]))
    assert.equal(switched.invoice.payment_choice.version,2)
    const paypalSession = await request(path + '/payment',200,{...payment,payment_version:2},
      {'x-forwarded-for':'::1, 192.0.2.67','user-agent':'Invoice browser'})
    assert.deepEqual((await db.query("SELECT contact_json->'payer_client' AS client FROM d4u_payment_contact WHERE payment_version='2'")).rows,
      [{client:{client_ip_address:'192.0.2.67',client_user_agent:'Invoice browser'}}])
    assert.doesNotMatch(JSON.stringify([sessions,paypalSession]),/192\.0\.2\.67|Invoice browser|payer_client/)
    assert.equal(paypalSession.session.provider_id,paypal)
    assert.equal(sessions.length,2)
    assert.equal(sessions[0].data.ip_address,'203.0.113.9')
    assert.equal(sessions[1].data.ip_address,'')
    for (const {amount,data} of sessions) {
      assert.equal(amount,record.amount)
      assert.match(data.cancel_path,/^\/pay\/irt_/)
      assert.equal(data.return_path,data.cancel_path+'?payment_return=1')
      assert.ok(!data.return_path.includes(token))
      assert.equal(data.back_path,data.return_path)
      const returned=await request('by-token/'+data.cancel_path.slice('/pay/'.length),200)
      assert.equal(returned.invoice.payment_path,data.cancel_path)
      assert.ok(!JSON.stringify(returned).includes(token))
    }
    assert.deepEqual(updates,[])
    assert.deepEqual((await db.query('SELECT payment_version FROM d4u_payment_contact ORDER BY session_id')).rows,
      [{payment_version:'1'},{payment_version:'2'}])
    assert.equal((await request(path + '/complete',200,{})).invoice.status,'unpaid')
    captured = record.amount
    assert.equal((await request(path + '/complete',200,{})).invoice.status,'paid')
    assert.equal((await request(old + '/complete',200,{},key(record.token))).invoice.status,'paid')
    await request(path + '/payment',400,{...payment,payment_version:2})
    assert.equal(sessions.length,2)
    const {rows} = await db.query('SELECT DISTINCT invoice_number,actor FROM d4u_invoice_audit')
    assert.deepEqual(rows,[{invoice_number:old,actor:'payment_link'}])
  })
  await t.test('SSE rechecks a held eCheck at the heartbeat without database triggers', async context => {
    captured = 0
    attempts.push({id:'payses_2',provider_id:'pp_paypal_paypal',status:'pending',data:{invoice_payment_version:2}})
    const receipt = 'paypal-receipt:payses_2'
    await db.query('INSERT INTO d4u_content_record(key,payload) VALUES ($1,$2)', [receipt,{status:'pending',reason:'ECHECK'}])
    context.mock.method(Client.prototype, 'connect', async () => {})
    context.mock.method(Client.prototype, 'query', async () => ({}))
    context.mock.timers.enable({apis:['setInterval']})
    const stream = await fetch(base + old + '/events', {
      headers:{...key(token),'x-publishable-api-key':'pk_test'}, signal:AbortSignal.timeout(5000),
    })
    assert.equal(stream.status,200)
    assert.match(stream.headers.get('content-type')!, /^text\/event-stream/)
    const reader = stream.body!.getReader()
    const decoder = new TextDecoder()
    async function readUntil(marker: string) {
      let text = ''
      while (!text.includes(marker)) {
        const { value,done } = await reader.read()
        assert.equal(done,false)
        text += decoder.decode(value)
      }
      return text
    }
    assert.match(await readUntil('"echeck"'), /event: payment-status\ndata: {"status":"on_hold","payment_reason":"echeck"}/)
    const reads=graphReads
    context.mock.timers.tick(15000)
    await readUntil('keep-alive')
    await db.query('SELECT 1')
    assert.equal(graphReads,reads)
    await db.query('UPDATE d4u_content_record SET payload=$2 WHERE key=$1', [receipt,{status:'failed'}])
    context.mock.timers.tick(15000)
    assert.match(await readUntil('"failed"'), /event: payment-status\ndata: {"status":"failed"}/)
    assert.equal((await reader.read()).done,true)
  })
  await t.test('an unpaid Klarna return stays unpaid while an approved receipt blocks both payment routes until a terminal result', async () => {
    const klarna = 'pp_oceanpayment-klarna_oceanpayment'
    const selection = { ...record, payment_provider:klarna, payment_version:3 }
    const change = { provider_id:'pp_paypal_paypal', payment_version:3 }
    const retry = { provider_id:klarna, payment_version:3, terms_accepted:true }
    const choose = () => db.query("UPDATE d4u_content_record SET payload=$1 WHERE key='invoice:200005'", [selection])
    const attempt = (id:string) => ({id, provider_id:klarna, status:'pending', data:{
      invoice_payment_version:3, mode:'installment', invoice_number:record.display_id,
      binding:{method:'Klarna', session_id:id, trade_id:'trade-'+id, amount:'125.00', currency:'USD'},
    }})
    const confirmation = () => request(path+'/complete',200,{status:'canceled'})
    const sessionCount = sessions.length
    attempts.length = 0
    await choose()
    assert.equal((await confirmation()).invoice.status,'unpaid')
    attempts.push(attempt('payses_klarna'))
    assert.equal((await request(path,200)).invoice.status,'unpaid')
    // Unpaid Klarna return with zero gateway approval/receipt leaves invoice unpaid (never deadlocked in on_hold).
    assert.equal((await confirmation()).invoice.status,'unpaid')
    assert.equal((await request(old,200,undefined,key(record.token))).invoice.status,'unpaid')
    assert.equal((await request(path,200)).invoice.status,'unpaid')
    assert.equal(sessions.length,sessionCount)
    assert.equal((await db.query("SELECT 1 FROM d4u_content_record WHERE key LIKE 'ocean-receipt:%'")).rows.length,0)
    const receipt = {response_type:'1',notice_type:'transaction',methods:'Klarna',order_number:attempts[0].id,
      payment_id:attempts[0].data.binding.trade_id,payment_status:'0',payment_authType:'1'}
    const receiptKey='ocean-receipt:'+attempts[0].id
    await db.query('INSERT INTO d4u_content_record(key,payload) VALUES ($1,$2)', [receiptKey,{
      ...receipt,payment_status:'-1',payment_details:'80000:Transaction Approved',order_amount:'125.00',order_currency:'USD',
    }])
    assert.equal((await confirmation()).invoice.status,'approved')
    assert.equal((await request(old,200,undefined,key(record.token))).invoice.status,'approved')
    for (const [route,headers] of [[old,key(keys[0])],[path,{}]] as const) {
      assert.match((await request(route+'/method',400,change,headers)).message,/approved/i)
      assert.match((await request(route+'/payment',400,retry,headers)).message,/approved/i)
    }
    assert.equal(sessions.length,sessionCount)
    await db.query('UPDATE d4u_content_record SET payload=$1 WHERE key=$2',[receipt,receiptKey])
    assert.equal((await confirmation()).invoice.status,'failed')
    assert.equal((await request(path+'/method',200,change)).invoice.payment_choice.provider_id,change.provider_id)

    await choose()
    attempts[0] = attempt('payses_canceled')
    assert.equal((await confirmation()).invoice.status,'unpaid')
    attempts[0].status = 'canceled'
    assert.equal((await request(path,200)).invoice.status,'failed')
    assert.equal((await request(path+'/method',200,change)).invoice.payment_choice.provider_id,change.provider_id)

    await choose()
    attempts[0] = attempt('payses_success')
    assert.equal((await confirmation()).invoice.status,'unpaid')
    captured = record.amount
    assert.equal((await request(path,200)).invoice.status,'paid')
    assert.match((await request(path+'/payment',400,retry)).message,/already been paid/)
  })
  assert.equal(identityReads,0)
})

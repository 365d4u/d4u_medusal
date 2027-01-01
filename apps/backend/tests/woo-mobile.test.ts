import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readdirSync, readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { test } from 'node:test'
import express from 'express'
import { PGlite } from '@electric-sql/pglite'
import { asValue } from '@medusajs/framework/awilix'
import { configManager } from '@medusajs/framework/config'
import { createMedusaContainer, Modules } from '@medusajs/framework/utils'
import loadApi from '@medusajs/medusa/loaders/api'
import { database } from '../src/modules/payment-shared/security'
import { currentStaffGrant } from '../src/lib/staff-access'
import { hashScryptPassword, scryptPasswordOps } from '../src/lib/auth/scrypt-password'
import { WooMobileOrders } from '../src/compat/woo-mobile/orders'
import { parseMobileAmount } from '../src/compat/woo-mobile/order-input'
import { redactWooUrl } from '../src/lib/woocommerce-logging'
import { nativeReadFixture } from './order-center-fixture'

const wc = '/wp-json/wc/v3'
const orders = wc + '/orders'
const me = '/wp-json/wp/v2/users/me'
const devices = me + '/application-passwords'
const analytics = '/wp-json/wc-analytics'
const approve = '/wp-admin/authorize-application.php'
const noncePath = '/wp-admin/admin-ajax.php?action=rest-nonce'
const login = '/wp-login.php'
const xml = '/xmlrpc.php'
const origin = 'https://shop.invalid'
const basic = (user:string, password:string) => ({authorization:'Basic '+Buffer.from(user+':'+password).toString('base64')})
const settings = [wc+'/system_status',wc+'/settings/general',wc+'/settings/wc_admin',
  wc+'/settings/wc_admin/woocommerce_date_type','/wp-json/wc-admin/onboarding/tasks']
const reports = [analytics+'/reports/orders/stats',analytics+'/reports/revenue/stats',
  analytics+'/reports/products',analytics+'/leaderboards',analytics+'/leaderboards/products']
const totals = wc+'/reports/orders/totals'
const products = wc+'/products'
const protectedGets = [...settings,...reports,totals,products,orders+'/99/notes',me,devices,noncePath]

test('Woo Mobile stays isolated and uses only public Medusa imports', () => {
  const src = resolve(__dirname, '../src')
  const compat = resolve(src, 'compat/woo-mobile')
  for (const file of readdirSync(resolve(src, 'lib'), { recursive: true, encoding: 'utf8' })) {
    assert.doesNotMatch(file, /(^|[/\\])woo-mobile-/)
    if (file.endsWith('.ts')) {
      assert.doesNotMatch(readFileSync(resolve(src, 'lib', file), 'utf8'), /compat\/woo-mobile/, file)
    }
  }
  for (const file of readdirSync(compat, { recursive: true, encoding: 'utf8' })) {
    if (file.endsWith('.ts')) {
      assert.doesNotMatch(readFileSync(resolve(compat, file), 'utf8'), /@medusajs\/[^/'"\s]+\/dist\//, file)
    }
  }
})

async function setup(db:PGlite) {
  await nativeReadFixture(db)
  await db.exec(`
    ALTER TABLE d4u_content_record ADD PRIMARY KEY(id), ADD created_at timestamptz, ADD updated_at timestamptz;
    CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
    CREATE TABLE "user"(id text PRIMARY KEY,email text,first_name text,last_name text,deleted_at timestamptz);
    CREATE TABLE auth_identity(id text PRIMARY KEY,app_metadata jsonb,deleted_at timestamptz);
    CREATE TABLE provider_identity(id text PRIMARY KEY,entity_id text NOT NULL,provider text NOT NULL,auth_identity_id text NOT NULL,provider_metadata jsonb,deleted_at timestamptz);
    CREATE TABLE auth_mfa_factor(id text PRIMARY KEY,auth_identity_id text NOT NULL,provider text NOT NULL,status text NOT NULL,deleted_at timestamptz);
    INSERT INTO "user" VALUES ('staff','staff@example.test','Local','Staff');
    INSERT INTO d4u_content_record(id,key,payload) VALUES
      ('grant','staff:staff','{"enabled":true,"pages":["invoices"],"create_invoices":true}'),
      ('store','store','{"region_id":"us","sales_channel_id":"online"}');
    CREATE TABLE d4u_custom_order(medusa_order_id text,deleted_at timestamptz);
    INSERT INTO d4u_custom_order VALUES ('ordinary',NULL);
    ALTER TABLE "order" ADD billing_address_id text;
    UPDATE "order" SET metadata='{"custom_order_id":"custom","invoice_created_by":"staff"}' WHERE id='bill';
    UPDATE "order" SET metadata='{"invoice_created_by":"staff"}' WHERE id='guest';
    ALTER TABLE refund ADD note text, ADD created_at timestamptz;
    ALTER TABLE order_item ADD unit_price numeric;
    ALTER TABLE order_line_item ADD product_id text, ADD title text, ADD product_title text, ADD variant_title text,
      ADD unit_price numeric, ADD is_tax_inclusive boolean, ADD deleted_at timestamptz;
    CREATE TABLE order_line_item_tax_line(item_id text,rate numeric,deleted_at timestamptz);
    CREATE TABLE order_line_item_adjustment(item_id text,amount numeric,is_tax_inclusive boolean,deleted_at timestamptz);
    CREATE TABLE "return"(id text,order_id text,deleted_at timestamptz,canceled_at timestamptz,received_at timestamptz);
    CREATE TABLE return_item(return_id text,item_id text,deleted_at timestamptz,received_quantity numeric);
    CREATE TABLE region(id text,automatic_taxes boolean,deleted_at timestamptz);
    INSERT INTO region VALUES ('us',false);
    CREATE TABLE product(id text,title text,status text,metadata jsonb,thumbnail text,deleted_at timestamptz);
    INSERT INTO product VALUES ('ring','Ring','published','{"legacy_id":5}'), ('hidden','Hidden','draft','{}');
    INSERT INTO order_item(order_id,item_id,quantity) VALUES ('guest','line',1),('ordinary','line',9);
    INSERT INTO order_line_item(id,product_id,unit_price,title) VALUES ('line','ring',30,'Ring');
    INSERT INTO capture VALUES ('paid','authorized',30);
  `)
}

test('Woo Mobile on the Medusa file router and offline PostgreSQL', async t => {
  const env = { ...process.env }
  const db = new PGlite()
  const url = 'postgres://woo-mobile.invalid/local'
  const pool = database(url)
  t.after(async () => { process.env = env; await db.close(); await pool.end() })
  const serviceKey = randomUUID(), serviceSecret = randomUUID()
  const staffEmail = 'staff@example.test', password = randomUUID()+'&#%+= '
  Object.assign(process.env,{ DATABASE_URL:url, STOREFRONT_URL:origin, COOKIE_SECRET:randomBytes(32).toString('hex'),
    STAFF_ACCESS_ENABLED:'true',STAFF_IAM_ENABLED:'false',WOO_COMPAT_TIMEZONE:'UTC', FEISHU_DEFAULT_ROLE:'',
    WOO_COMPAT_API_KEYS:'[]', WOO_COMPAT_CONSUMER_KEY:serviceKey, WOO_COMPAT_CONSUMER_SECRET:serviceSecret })
  delete process.env.WOO_MOBILE_ENABLED
  delete process.env.STAFF_PASSWORD_LOGIN_ENABLED
  await setup(db)
  const passwordHash = await hashScryptPassword(password, { logN: 10, r: 8, p: 1 })
  async function seedStaffAuth(email: string, userId: string) {
    const authId = 'identity_' + userId
    await db.query(`INSERT INTO auth_identity(id,app_metadata) VALUES ($1,$2::jsonb) ON CONFLICT (id) DO NOTHING`, [authId, JSON.stringify({ user_id: userId })])
    await db.query(`INSERT INTO provider_identity(id,entity_id,provider,auth_identity_id,provider_metadata) VALUES ($1,$2,'emailpass',$3,$4::jsonb) ON CONFLICT (id) DO NOTHING`, ['prov_' + userId, email, authId, JSON.stringify({ password: passwordHash })])
  }
  await seedStaffAuth(staffEmail, 'staff')
  const setMfa = async (userId: string, enabled: boolean) => {
    const authId = 'identity_' + userId
    await db.query('DELETE FROM auth_mfa_factor WHERE auth_identity_id=$1', [authId])
    if (enabled) {
      await db.query(`INSERT INTO auth_mfa_factor(id,auth_identity_id,provider,status) VALUES ($1,$2,'totp','enabled')`, ['mfa_' + userId, authId])
    }
  }
  const query = db.query.bind(db)
  t.mock.method(pool,'query',query)
  t.mock.method(pool,'connect',async () => ({query,release(){}}))
  const scope = createMedusaContainer()
  const app = express()
  const config = configManager.loadConfig({projectConfig:{projectConfig:{http:{
    jwtSecret:randomUUID(),cookieSecret:process.env.COOKIE_SECRET,storeCors:origin,adminCors:origin,authCors:origin,
  }}},baseDir:process.cwd()})
  const verifySpy = t.mock.method(scryptPasswordOps, 'verifyScryptPassword')
  scope.register('configModule',asValue(config))
  scope.register('logger',asValue({debug(){},warn(){},info(){},error(){}}))
  scope.register(Modules.AUTH,asValue({authenticate:()=>{throw new Error('Unexpected Modules.AUTH')},listAuthMfa:()=>{throw new Error('Unexpected Modules.AUTH')}}))
  scope.register(Modules.LOCKING,asValue({execute:(_key,run) => run()}))
  scope.register('query',asValue({async graph({entity,filters}) {
    if (entity === 'product') return {data:[{id:'ring',title:'Ring',handle:'ring',variants:[
      {id:'variant',calculated_price:{calculated_amount:30}}]}]}
    if (entity !== 'order') return {data:[]}
    const {rows} = await db.query<any>('SELECT * FROM "order" WHERE id=$1',[filters.id])
    return {data:rows.map(row=>({...row,items:row.metadata.woo_mobile_fees?.map(fee=>({
      title:fee.name,quantity:1,unit_price:fee.total,
    })) ?? []}))}
  }}))
  app.use((req:any,_res,next) => { req.scope=scope; req.session={}; next() })
  await loadApi({app,container:scope as any,plugins:[{resolve:resolve('src'),name:'app',id:'app',version:'0.0.1',options:{}}]})
  const server = app.listen(0,'127.0.0.1')
  t.after(() => { server.closeAllConnections(); server.close() })
  await once(server,'listening')
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port
  async function request(path:string,status:number,headers:Record<string,string>={},body?:unknown,method=body===undefined?'GET':'POST') {
    const res=await fetch(base+path,{method,redirect:'manual',headers:{'content-type':'application/json',...headers},
      body:typeof body==='string'?body:JSON.stringify(body)})
    const text=await res.text()
    assert.equal(res.status,status,method+' '+path.split('?')[0]+' returned '+res.status)
    const data=res.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : null
    return {data,text,headers:res.headers,cookie:res.headers.get('set-cookie')?.split(';')[0] ?? ''}
  }
  const get = async (path:string,headers:Record<string,string>) => (await request(path,200,headers)).data
  const form = {'content-type':'application/x-www-form-urlencoded',origin}
  const credentials = new URLSearchParams({log:staffEmail,pwd:password,redirect_to:noncePath}).toString()
  const service = basic(serviceKey,serviceSecret)

  await t.test('Default off and explicit false gate every mobile-only method before parsing or authentication',async () => {
    await request('/wp-json',404)
    process.env.WOO_MOBILE_ENABLED='false'
    const paths = [...protectedGets,login,xml,'/wp-admin/',approve,'/wp-json/']
    for (const path of paths) assert.equal((await request(path,404)).data.code,'rest_no_route')
    for (const path of [login,xml,'/wp-admin/',approve,devices,orders,orders+'/99']) {
      assert.equal((await request(path,404,{},'{')).data.code,'rest_no_route')
    }
    await request(orders+'/99',404,{},'{}','PUT')
    for (const path of [orders+'/99',devices+'/'+randomUUID()]) await request(path,404,{},undefined,'DELETE')
    assert.equal(verifySpy.mock.callCount(),0)
    await request(orders,401)
    await request(orders+'/99',401)
    assert.equal((await get(orders,service)).length,2)
    assert.equal((await get(orders+'/99',service)).id,99)
    await request('/wp-json/cus365d/v1/auto_create_order',410,{}, {})
  })

  await t.test('Store, Admin and native session guards remain in place with either flag',async () => {
    for (const flag of ['false','true']) {
      process.env.WOO_MOBILE_ENABLED=flag
      for (const path of ['/store/custom-orders','/store/payment-cards/ref','/store/account/profile']) {
        await request(path,400)
      }
      await request('/store/checkout/attempts',400,{}, {})
      for (const path of ['/admin/payment-cards','/admin/custom-orders']) await request(path,401)
      await request('/auth/session',401,{},undefined,'DELETE')
      await request('/auth/session/',401,{},undefined,'DELETE')
    }
  })

  process.env.WOO_MOBILE_ENABLED='true'
  await t.test('Discovery, XML parsing, protected endpoints and service consumers',async () => {
    assert.equal((await get('/wp-json/',{})).authentication['application-passwords'].endpoints.authorization,origin+approve)
    await request(xml,405)
    const xmlHeaders={'content-type':'text/xml'}
    assert.match((await request(xml,200,xmlHeaders,'<methodCall><methodName>system.listMethods</methodName></methodCall>')).text,/wp.getUsersBlogs/)
    assert.match((await request(xml,200,xmlHeaders,'<!DOCTYPE invalid><methodCall/>')).text,/-32700/)
    await request(xml,413,xmlHeaders,'a'.repeat(8193))
    await request(login,413,form,'a'.repeat(8193))
    for (const path of protectedGets) await request(path,401)
    assert.equal((await request('/wp-admin/',302)).headers.get('location'),origin+login)
    assert.match((await request(login,200)).text,/loginform/)
    assert.equal((await get(orders,service)).length,2)
    await request(orders,401,service,{status:'auto-draft'})
  })

  await t.test('No password pairing through IAM-only, MFA-protected or cross-origin sign-in',async () => {
    process.env.STAFF_IAM_ENABLED='true'
    assert.match((await request(login,200,form,credentials)).text,/login_error/)
    process.env.STAFF_IAM_ENABLED='false'
    const callsBeforeCrossOrigin = verifySpy.mock.callCount()
    await request(login,200,{...form,origin:'https://other.invalid'},credentials)
    assert.equal(verifySpy.mock.callCount(),callsBeforeCrossOrigin)
    await setMfa('staff', true)
    assert.match((await request(login,200,form,credentials)).text,/login_error/)
    await setMfa('staff', false)
  })

  // Woo Android 26.2 NonceRestClient posts a form with an absolute nonce URL.
  const androidForm={'content-type':'application/x-www-form-urlencoded; charset=UTF-8'}
  const androidLogin=(pwd:string)=>new URLSearchParams({log:staffEmail,pwd,redirect_to:origin+noncePath})+'&'
  await t.test('Android 26.2 recognizes rejected credentials without an unexpected-response dialog',async () => {
    const wrong=randomUUID()
    const denied=await request(login,200,{...androidForm,'accept-language':'zh-CN'},androidLogin(wrong))
    // loginBodyFailure and extractErrorMessage require both the WP shake marker and a div.
    assert.ok(denied.text.includes("document.querySelector('form').classList.add('shake')"))
    const message=denied.text.match(/<div[^>]*id="login_error"[^>]*>([\s\S]+?)<\/div>/)?.[1]
    assert.match(message ?? '',/Medusa.*邮箱.*密码/)
    assert.match(denied.text,/<form name="loginform"/)
    assert.ok(!denied.text.includes(wrong) && !denied.text.includes(staffEmail))
    assert.equal(denied.cookie,'')
    assert.equal(denied.headers.get('location'),null)
    assert.doesNotMatch(denied.text,/<script/i)
    assert.doesNotMatch((await request(login,200)).text,/login_error|classList\.add/)
  })
  const signed=await request(login,302,androidForm,androidLogin(password))
  assert.equal(signed.headers.get('location'),origin+noncePath)
  assert.ok(signed.headers.get('set-cookie')?.includes('Secure; HttpOnly; SameSite=Strict'))
  const cookie=signed.cookie
  const nonce=(await request(noncePath,200,{cookie})).text
  const pairing={cookie,'x-wp-nonce':nonce,origin}
  const appId=randomUUID()
  const device={name:'<mobile>',app_id:appId}
  const issued=(await request(devices,201,pairing,device)).data
  const mobile=basic(staffEmail,issued.password)

  await t.test('Production admin bookmarks open Medusa without forwarding parameters or interrupting pairing',async () => {
    process.env.STOREFRONT_URL='https://www.365d4u.com/'
    try {
      for (const path of ['/wp-admin','/wp-admin/','/wp-admin?redirect_to=https://example.invalid/']) {
        const {headers}=await request(path,302)
        assert.equal(headers.get('location'),'https://madmin.365d4u.com/')
        assert.equal(headers.get('referrer-policy'),'no-referrer')
        assert.match(headers.get('cache-control') ?? '',/no-store/)
      }
      assert.match((await request('/wp-admin/',200,{cookie})).text,/Paired Woo devices/)
      assert.match((await request(login,200)).text,/loginform/)
      await request(noncePath,401)
    } finally { process.env.STOREFRONT_URL=origin }
  })

  await t.test('Cookie binding, nonce, device digest and application-password XML-RPC',async () => {
    await request(noncePath,401,{cookie:cookie+'x'})
    await request(devices,401,{cookie},device)
    await request(devices,401,{...pairing,origin:'https://other.invalid'},device)
    await request(devices,409,pairing,device)
    const saved=await db.query<any>("SELECT payload FROM d4u_content_record WHERE key LIKE 'woo-mobile-device:%'")
    assert.equal(saved.rows.length,1)
    assert.ok(!JSON.stringify(saved.rows).includes(issued.password))
    assert.equal((await get(devices,pairing))[0].digest,undefined)
    assert.deepEqual(await get(devices+'?page=2',pairing),[])
    await request(devices+'?page=0',400,pairing)
    assert.equal(redactWooUrl(orders+'?search=hidden'),orders+'?search=[redacted]')
    assert.match((await request('/wp-admin/',200,{cookie})).text,/&lt;mobile&gt;/)
    assert.equal((await get(me,mobile)).email,staffEmail)
    assert.equal((await get(me,pairing)).email,staffEmail)
    const rpc='<methodCall><methodName>wp.getUsersBlogs</methodName><params><param><value>'+staffEmail+
      '</value></param><param><value><string>'+issued.password+'</string></value></param></params></methodCall>'
    const response=await request(xml,200,{'content-type':'application/xml'},rpc)
    assert.ok(response.text.includes(origin+xml) && !response.text.includes(issued.password))
  })

  await t.test('Authorization form requires CSRF and only redirects to the fixed app callback',async () => {
    const input={app_id:randomUUID(),app_name:'Woo',success_url:'woocommerce://application-password'}
    await request(approve+'?'+new URLSearchParams({...input,success_url:origin}),400)
    const page=await request(approve+'?'+new URLSearchParams(input),200)
    const csrf=page.text.match(/name="csrf" value="([a-f0-9]+)"/)?.[1]
    assert.ok(csrf)
    const body=new URLSearchParams({...input,csrf,log:staffEmail,pwd:password}).toString()
    await request(approve,403,form,body)
    const result=await request(approve,302,{...form,cookie:page.cookie},body)
    assert.equal(result.text,'')
    const callback=new URL(result.headers.get('location')!)
    assert.ok(callback.protocol==='woocommerce:' && callback.host==='application-password')
    const second=basic(staffEmail,callback.searchParams.get('password')!)
    assert.equal((await get(me,second)).email,staffEmail)
    await request(devices+'/'+input.app_id,401,mobile,undefined,'DELETE')
    await request('/wp-admin/',303,{...form,cookie},new URLSearchParams({uuid:input.app_id,_wpnonce:nonce}).toString())
    await request(me,401,second)
    assert.equal(redactWooUrl(approve+'?csrf=hidden'),approve)
  })

  await t.test('Woo Android browser authorization uses its own fixed callback without an app_id',async () => {
    const app_name='com.woocommerce.android.app-client.Test-Phone'
    const success_url='woocommerce://login'
    for (const url of [success_url+'.other',success_url+'?next=evil',success_url+'/path','woocommerce://application-password']) {
      await request(approve+'?'+new URLSearchParams({app_name,success_url:url}),400)
    }
    const page=await request(approve+'?app_name='+app_name+'&success_url='+success_url,200)
    assert.match(page.headers.get('content-security-policy') ?? '',/form-action 'self' woocommerce:\/\/login;/)
    const hiddenFields=(html:string)=>Object.fromEntries(Array.from(
      html.matchAll(/type="hidden" name="([^"]+)" value="([^"]*)"/g),m=>[m[1],m[2]]))
    const hidden=hiddenFields(page.text)
    assert.equal(hidden.app_id,undefined)
    assert.equal(hidden.success_url,success_url)
    assert.equal(hidden.app_name,app_name)
    const body={...hidden,log:staffEmail,pwd:password}
    const headers={...form,cookie:page.cookie}
    await request(approve,403,form,new URLSearchParams(body).toString())
    await request(approve,400,headers,new URLSearchParams({...body,success_url:success_url+'@other'}).toString())
    const wrong=randomUUID()
    const denied=await request(approve,200,{...headers,'accept-language':'en-US'},new URLSearchParams({...body,pwd:wrong}).toString())
    assert.equal(denied.headers.get('location'),null)
    assert.match(denied.text,/Medusa staff email and password/)
    assert.ok(!denied.text.includes(wrong) && !denied.text.includes(staffEmail))
    const retry=hiddenFields(denied.text)
    assert.notEqual(retry.csrf,hidden.csrf)
    assert.equal(retry.success_url,success_url)
    const result=await request(approve,302,{...form,cookie:denied.cookie},
      new URLSearchParams({...retry,log:staffEmail,pwd:password}).toString())
    const callback=new URL(result.headers.get('location')!)
    assert.equal(callback.protocol+'//'+callback.host,success_url)
    assert.equal(callback.searchParams.get('site_url'),origin)
    assert.equal(callback.searchParams.get('user_login'),staffEmail)
    assert.equal(result.text,'')
    const appPassword=callback.searchParams.get('password')!
    assert.ok(appPassword && appPassword!==password)
    const paired=basic(staffEmail,appPassword)
    assert.equal((await get(me,paired)).email,staffEmail)
    const granted=(await get(devices,pairing)).find((d:{name:string})=>d.name===app_name)
    await request(devices+'/'+granted.uuid,200,paired,undefined,'DELETE')
    await request(me,401,paired)
  })

  await t.test('iOS Collect Payment can resolve the store country from general settings', async () => {
    const rows = await get(wc+'/settings/general/', mobile)
    const countries = rows.filter((row:{id:string}) => row.id === 'woocommerce_default_country')
    assert.equal(countries.length, 1)
    assert.equal(countries[0].type, 'select')
    assert.equal(countries[0].value, 'US')
  })

  await t.test('Staff only see their invoices, including totals, notes, search and Android timestamps',async () => {
    const list=await request(orders+'?search=Ring&status=pending,on-hold',200,mobile)
    assert.equal(list.headers.get('x-wp-total'),'1')
    assert.deepEqual(list.data.map(row=>row.id),[99])
    assert.equal((await get(orders+'?search=99',mobile))[0].id,99)
    const summary=await get(orders+'?_fields=id,date_created_gmt,date_modified_gmt&include=99',mobile)
    assert.deepEqual(Object.keys(summary[0]).sort(),['date_created_gmt','date_modified_gmt','id'])
    assert.deepEqual(await get(orders+'?exclude=99',mobile),[])
    assert.deepEqual(await get(orders+'/99/notes',mobile),[])
    for (const number of [17,10001]) {
      await request(orders+'/'+number,404,mobile)
      await request(orders+'/'+number+'/notes',404,mobile)
    }
    assert.equal((await get(totals,mobile)).reduce((sum,row)=>sum+row.total,0),1)
    await request(orders+'?search='+('x'.repeat(513)),400,mobile)
    await request(orders+'?per_page=101',400,mobile)
    await request(orders+'?modified_after=invalid',400,mobile)
  })

  await t.test('Settings, products, analytics and leaderboards exclude tagged and linked custom orders',async () => {
    await db.exec(`UPDATE d4u_content_record SET payload='{"enabled":true,"pages":["orders"]}' WHERE id='grant'`)
    for (const path of settings) await request(path,200,mobile)
    assert.equal((await get(products,mobile))[0].price,'30.00')
    await request(products+'?include=bad',400,mobile)
    assert.equal((await get(orders+'/10001',mobile)).id,10001) // Archive only, native link is custom.
    await request(orders+'/17/notes',404,mobile)
    await request(orders,403,mobile,{status:'auto-draft'})
    for (const path of reports.slice(0,2)) {
      const {totals}=await get(path+'?interval=day',mobile)
      assert.equal(totals.orders_count,1)
      assert.equal(totals.total_sales,30)
    }
    assert.equal((await get(reports[2],mobile))[0].items_sold,1)
    assert.equal((await get(reports[3],mobile))[0].id,'products')
    assert.equal((await get(reports[4],mobile)).rows[0][1].value,1)
    await request(reports[0]+'?interval=invalid',400,mobile)
    await db.exec(`UPDATE d4u_content_record SET payload='{"enabled":true,"pages":["invoices"],"create_invoices":true}' WHERE id='grant'`)
  })

  await t.test('Shop readers with invoice creation can read notes but cannot refund or post notes',async () => {
    await db.exec(`UPDATE d4u_content_record SET payload='{"enabled":true,"pages":["orders","invoices"],"create_invoices":true}' WHERE id='grant';
      INSERT INTO d4u_content_record(id,key,payload) VALUES
        ('notes','woo-order-notes:10001','{"order_record_id":"legacy_fixture","notes":[{"id":36,"note":"Paid","date_created_gmt":"2026-03-01T17:01:02"}]}')`)
    const path=orders+'/10001'
    assert.equal((await get(path+'/notes/',mobile))[0].note,'Paid')
    await request(path+'/notes',404,mobile,{note:'changed'})
    await request(path+'/refunds',404,mobile,{amount:'10.00'})
    await request(wc+'/refunds',404,mobile,{amount:'10.00'})
    await request(path,404,mobile,{status:'refunded'},'PUT')
    assert.equal((await get(path,mobile)).status,'paid')
    await db.exec(`UPDATE d4u_content_record SET payload='{"enabled":true,"pages":["invoices"],"create_invoices":true}' WHERE id='grant'`)
  })

  await t.test('Draft aliases are owner-scoped, idempotent, editable and discardable',async () => {
    const key={...mobile,'idempotency-key':randomUUID()}
    const body={status:'auto-draft'}
    const draft=(await request(orders,201,key,body)).data
    const path=orders+'/'+draft.id
    assert.equal((await request(orders,201,key,body)).data.id,draft.id)
    await request(orders,409,key,{status:'checkout-draft'})
    assert.equal((await get(path,mobile)).status,'auto-draft')
    assert.equal(await new WooMobileOrders(scope,pool).getDraft('other',String(draft.id)),null)
    await request(path,400,mobile,{status:'pending'},'PUT')
    await request(path,400,mobile,{set_paid:true})
    await request(path,413,mobile,JSON.stringify({customer_note:'x'.repeat(98304)}),'PUT')
    const edit={fee_lines:[{name:'Deposit',total:'20.5000',tax_status:'taxable'}]}
    const updated=(await request(path,200,mobile,edit,'PUT')).data
    assert.equal(updated.total,'20.50')
    assert.equal((await request(path,200,mobile,edit,'PUT')).data.fee_lines.length,1)
    assert.deepEqual(await get(path+'/notes',mobile),[])
    await request(path,200,mobile,{fee_lines:[{id:1,name:null,total:'20.50'}]})
    assert.equal((await get(path,mobile)).total,'0.00')
    await request(path,200,mobile,undefined,'DELETE')
    await request(path,404,mobile)
    await request(orders,404,key,body)
  })

  await t.test('Invoice submission retries keep one request ID, suppress email and return the unified payment URL',async () => {
    const key={...mobile,'idempotency-key':randomUUID()}
    const input={status:'checkout-draft',fee_lines:[{name:'Balance',total:'24.30'}]}
    const draft=(await request(orders,201,key,input)).data
    const requests:string[]=[]
    // Substitute the external invoice workflow only. Persist and re-read its
    // result through the real SQL repository and HTTP route.
    const serviceOrders=new WooMobileOrders(scope,pool,async (_scope,invoice,actor,requestId,options)=>{
      requests.push(requestId)
      assert.equal(actor,'staff')
      assert.equal(options?.suppressEmail,true)
      assert.equal(invoice.items[0].unit_price,'24.30')
      if (requests.length===1) throw new Error('Transient failure')
      await db.query('INSERT INTO "order"(id,display_id,metadata) VALUES ($1,$2,$3)',['new',123,JSON.stringify(options?.metadata)])
      await db.query('INSERT INTO order_summary(order_id,totals) VALUES ($1,$2)',['new','{"current_order_total":24.30}'])
      await db.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$2,$3)',
        ['invoice','invoice:123',JSON.stringify({display_id:123,token:randomBytes(32).toString('hex')})])
      return {display_id:123}
    })
    const submit=() => serviceOrders.update('staff',String(draft.id),{status:'pending'})
    await assert.rejects(submit,/Transient failure/)
    const issued=await submit()
    assert.equal(issued.id,123)
    assert.equal(issued.payment_url,origin+'/payit/123/'+issued.order_key)
    assert.match(issued.order_key,/^wc_order_[A-Za-z0-9]{13}$/)
    assert.equal(issued.fee_lines[0].total,'24.30')
    assert.equal((await request(orders+'/'+draft.id,200,mobile,{status:'pending'},'PUT')).data.id,123)
    assert.equal((await request(orders,201,key,input)).data.id,123)
    assert.equal((await get(orders+'/123',mobile)).id,123)
    await request(orders+'/123',400,mobile,{status:'refunded'},'PUT')
    await request(orders+'/123',409,mobile,{customer_note:'changed'})
    await request(orders+'/'+draft.id,409,mobile,undefined,'DELETE')
    assert.equal(requests.length,2)
    assert.equal(new Set(requests).size,1)
  })

  await t.test('Paid invoice delivery details use the verified receipt only for authorized Woo devices', async () => {
    const path=orders+'/200137'
    const provider='pp_oceanpayment-afterpay_oceanpayment'
    const shipping={first_name:'Sam',last_name:'Example',company:'A & B',address_1:'14 Test Street',address_2:'Unit <7>',
      city:'Austin',province:'TX',postal_code:'78701',country_code:'us',phone:'+1 512 555 0123'}
    const billing={...shipping,first_name:'Bill',address_1:'21 Billing Lane',phone:'555-0125'}
    const contact={shipping_address:shipping,billing_address:billing,customer_id:null,owner_email:'',
      email:'payer@example.invalid',currency_code:'usd',amount:'486.00'}
    await db.exec(`
      CREATE TABLE d4u_payment_contact(business_env text,session_id text,target_type text,target_id text,provider_id text,
        collection_id text,payment_version text,contact_json jsonb);
      CREATE TABLE d4u_payment_gateway_evidence(business_env text,session_id text,allocation_status text,target_type text,target_ref text);
      INSERT INTO "order"(id,display_id,metadata,customer_id) VALUES
        ('addr-order',200137,'{"is_invoice":true,"invoice_created_by":"other"}',NULL);
      INSERT INTO order_summary(order_id,totals) VALUES ('addr-order','{"current_order_total":486}');
      INSERT INTO order_payment_collection(order_id,payment_collection_id) VALUES ('addr-order','addr-collection');
      INSERT INTO payment_collection(id,amount,captured_amount) VALUES ('addr-collection',486,486);
      INSERT INTO d4u_content_record(id,key,payload) VALUES ('addr-inv','invoice:200137',
        '{"amount":"486.00","order_id":"addr-order","display_id":200137,"payment_collection_id":"addr-collection","token":"${randomBytes(32).toString('hex')}"}');
      INSERT INTO payment(id,payment_collection_id,payment_session_id,provider_id,amount,captured_at,data) VALUES
        ('addr-paid','addr-collection','addr-session','${provider}',486,now(),
         '{"invoice_payment_version":2,"binding":{"session_id":"addr-session"},"shipping_address":{"address_1":"untrusted"}}'),
        ('addr-retry','addr-collection','failed-session','${provider}',486,NULL,
         '{"shipping_address":{"address_1":"untrusted retry"}}');`)
    await db.query(`INSERT INTO d4u_payment_contact VALUES ($1,'addr-session','invoice','addr-order',$2,'addr-collection','2',$3)`,
      [process.env.BUSINESS_ENVIRONMENT||'test',provider,JSON.stringify(contact)])
    await request(path,404,mobile)
    await request(path+'/notes',404,mobile)
    await db.exec(`UPDATE d4u_content_record SET payload='{"enabled":true,"pages":["orders","invoices"],"create_invoices":true}' WHERE id='grant'`)
    const detail=await get(path,mobile)
    assert.equal(detail.shipping.first_name,'Sam')
    assert.equal(detail.shipping.address_1,shipping.address_1)
    assert.equal(detail.shipping.address_2,shipping.address_2)
    assert.equal(detail.shipping.phone,shipping.phone)
    assert.equal(detail.shipping.state,'TX')
    assert.equal(detail.shipping.postcode,'78701')
    assert.equal(detail.shipping.country,'US')
    assert.equal(detail.billing.address_1,billing.address_1)
    assert.equal(detail.billing.email,contact.email)
    assert.equal(detail.customer_note,'')
    assert.deepEqual(await get(path+'?_fields=shipping.city',mobile),{shipping:{city:'Austin'}})
    assert.deepEqual((await get(orders+'?include=200137',mobile))[0].shipping,detail.shipping)
    assert.equal((await get(path,service)).shipping.address_1,'')
    const notes=await get(path+'/notes/',mobile)
    const note=notes.find((n:any)=>n.author==='收件信息')
    assert.equal(note.customer_note,false)
    assert.equal(note.note,'收件人：Sam Example\n电话：+1 512 555 0123\n客户邮箱：payer@example.invalid\n收件地址：A &amp; B, 14 Test Street, Unit &lt;7&gt;, Austin, TX 78701, US\n账单地址：A &amp; B, 21 Billing Lane, Unit &lt;7&gt;, Austin, TX 78701, US')
    assert.doesNotMatch(JSON.stringify(notes),/untrusted|addr-session|wc_order_|555-0125/)
    assert.deepEqual(await get(path+'/notes/',mobile),notes)
    await request(path+'/refunds',404,mobile,{amount:'1.00'})
    await db.exec(`UPDATE d4u_payment_contact SET target_id='some-other-order'`)
    assert.equal((await get(path,mobile)).shipping.address_1,'')
    assert.equal((await get(path+'/notes',mobile)).some((n:any)=>n.author==='收件信息'),false)
    await db.exec(`UPDATE d4u_payment_contact SET target_id='addr-order';
      UPDATE payment SET captured_at=now() WHERE id='addr-retry'`)
    assert.equal((await get(path,mobile)).shipping.address_1,'')
    await db.exec(`UPDATE payment SET captured_at=NULL WHERE id='addr-retry';
      INSERT INTO order_address(id,address_1,city,country_code) VALUES ('new-shipping','Corrected Address','Austin','us');
      UPDATE "order" SET shipping_address_id='new-shipping' WHERE id='addr-order'`)
    const corrected=(await get(path+'/notes',mobile)).find((n:any)=>n.author==='收件信息')
    assert.equal(corrected.id,note.id)
    assert.match(corrected.note,/Corrected Address/)
    assert.doesNotMatch(corrected.note,/Test Street|555 0123/)
    await db.exec(`UPDATE "order" SET billing_address_id='new-shipping' WHERE id='addr-order'`)
    const same=(await get(path+'/notes',mobile)).find((n:any)=>n.author==='收件信息')
    assert.match(same.note,/客户邮箱：payer@example.invalid/)
    assert.doesNotMatch(same.note,/账单地址|Billing Lane/)
    await db.exec(`UPDATE "order" SET email='staff-recipient@example.invalid' WHERE id='addr-order';
      UPDATE payment SET captured_at=NULL WHERE id='addr-paid'`)
    assert.doesNotMatch(JSON.stringify(await get(path+'/notes',mobile)),/payer@|staff-recipient|客户邮箱|Billing Lane/)
    await db.exec(`UPDATE d4u_content_record SET payload='{"enabled":true,"pages":["invoices"],"create_invoices":true}' WHERE id='grant'`)
  })

  await t.test('Repeated failed pairing attempts are bounded without charging customer login quotas',async () => {
    const wrong = new URLSearchParams({log:'other@example.test',pwd:randomUUID()}).toString()
    for (let attempt=0;attempt<8;attempt++) await request(login,200,form,wrong)
    await request(login,429,form,wrong)
    await request(me,200,mobile)
  })

  await t.test('Grant changes, feature shutdown and self-revocation take effect for existing devices',async () => {
    await db.exec(`UPDATE d4u_content_record SET payload='{"enabled":false}' WHERE id='grant'`)
    await request(orders,403,mobile)
    await db.exec(`UPDATE d4u_content_record SET payload='{"enabled":true,"pages":["orders"]}' WHERE id='grant'`)
    process.env.WOO_MOBILE_ENABLED='false'
    await request(orders,401,mobile)
    await request(me,404,mobile)
    process.env.WOO_MOBILE_ENABLED='true'
    await request(devices+'/'+appId,200,mobile,undefined,'DELETE')
    await request(me,401,mobile)
  })

  await t.test('IAM keeps console access separate from the two Woo service accounts', async () => {
    Object.assign(process.env,{
      STAFF_IAM_ENABLED:'true',STAFF_PASSWORD_LOGIN_ENABLED:'true',STAFF_IAM_UPSTREAM_APP_ID:'fixture',
      IAM_ISSUER:'https://iam.invalid/issuer', IAM_CLIENT_ID:'fixture', IAM_CLIENT_SECRET:randomUUID(),
      IAM_SCOPES:'openid', IAM_RESOURCE:origin+'/api', IAM_INTERNAL_RESOURCE:origin+'/internal',
      IAM_REDIRECT_URI:origin+'/auth/staff/iam/callback',STAFF_IAM_TOKEN_ENCRYPTION_KEY:randomUUID(),
    })
    await db.exec(`CREATE TABLE d4u_staff_iam_binding(user_id text,issuer text,upstream_provider text,
        upstream_app_id text,subject text,upstream_subject text);
      INSERT INTO d4u_content_record(id,key,payload) VALUES ('notes','woo-order-notes:10001',
        '{"order_record_id":"legacy_fixture","notes":[{"id":36,"note":"Paid","date_created_gmt":"2026-03-01T17:01:02"}]}') ON CONFLICT DO NOTHING`)
    // A local grant alone cannot sign any other employee in when IAM is active.
    assert.match((await request(login,200,form,credentials)).text,/login_error/)
    for (const id of ['reply','support']) {
      const email=id+'@365d4u.com'
      await seedStaffAuth(email, id)
      await db.query('INSERT INTO "user"(id,email) VALUES ($1,$2)',[id,email])
      await db.query(`INSERT INTO d4u_staff_iam_binding VALUES ($1,'https://iam.invalid/issuer','feishu','fixture','bound',$1)`,[id])
      const grant={enabled:true,super_admin:id==='support',pages:id==='support'?[]:['orders','invoices'],create_invoices:true}
      await db.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$2,$3)',[id,'staff:'+id,JSON.stringify(grant)])
      assert.equal(await currentStaffGrant(id),null)
      const fields=(pwd:string)=>new URLSearchParams({log:email,pwd,redirect_to:origin+noncePath}).toString()
      // A binding blocks local Woo grants even for the two service addresses.
      assert.match((await request(login,200,form,fields(password))).text,/login_error/)
      await db.query('DELETE FROM d4u_staff_iam_binding WHERE user_id=$1',[id])
      assert.match((await request(login,200,form,fields('wrong'))).text,/login_error/)
      await setMfa(id, true)
      assert.match((await request(login,200,form,fields(password))).text,/login_error/)
      await setMfa(id, false)
      const signedIn=await request(login,302,form,fields(password))
      const headers={cookie:signedIn.cookie}
      const nonce=(await request(noncePath,200,headers)).text
      const key=(await request(devices,201,{...headers,'x-wp-nonce':nonce,origin},{name:'test-'+id})).data
      const deviceAuth=basic(email,key.password)
      assert.equal((await get(me,deviceAuth)).email,email)
      assert.equal((await get(orders+'/10001',deviceAuth)).status,'paid')
      assert.equal((await get(orders+'/10001/notes/',deviceAuth))[0].note,'Paid')
      assert.ok((await get(reports[0]+'?interval=day',deviceAuth)).totals)
      const draft=(await request(orders,201,deviceAuth,{status:'auto-draft'})).data
      await request(orders+'/'+draft.id,400,deviceAuth,{status:'refunded'},'PUT')
      await request(orders+'/10001/refunds',404,deviceAuth,{amount:'1.00'})
      await request(wc+'/refunds',404,deviceAuth,{amount:'1.00'})
      await request(orders+'/10001',404,deviceAuth,{status:'refunded'},'PUT')
      assert.equal((await get(orders+'/10001',deviceAuth)).status,'paid')
      await db.query(`UPDATE d4u_content_record SET payload='{"enabled":true,"pages":["orders"]}' WHERE key=$1`,['staff:'+id])
      await request(orders,403,deviceAuth,{status:'auto-draft'})
      await db.query(`UPDATE d4u_content_record SET payload='{"enabled":false}' WHERE key=$1`,['staff:'+id])
      await request(me,401,deviceAuth)
      await request(noncePath,401,headers)
      await db.query('UPDATE d4u_content_record SET deleted_at=now() WHERE key=$1',['staff:'+id])
      assert.match((await request(login,200,form,fields(password))).text,/login_error/)
    }
  })
})

test('Woo order input rejects unsafe fields, amounts, contacts and invalid metadata',()=>{
  for (const body of [{currency:['USD']},{dp:[2]},{status:'paid'},{set_paid:true},{customer_id:1},{billing:{email:'bad'}},
    {payment_method:'card'},{line_items:[{}]},{meta_data:[{key:'invoice_created_by',value:'other'}]},
    {fee_lines:[{name:'test',total:'1000001'}]},{fee_lines:[{name:'test',total:'0.001'}]},
    {fee_lines:[{name:'test',total:'10',id:1}]},{fee_lines:[{name:'test\0',total:'10'}]}]) {
    assert.throws(()=>parseMobileAmount(body),{code:'rest_invalid_param'})
  }
})

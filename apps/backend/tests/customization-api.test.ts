import { importedHighCustomSku, migrateV9, saleCart } from './storefront-fixture'
import { cartRevision } from '../src/modules/storefront-checkout/cart'
import { assertCatalogSession, standardCartItemsEligible } from '../src/lib/catalog-checkout'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { resolve } from 'node:path'
import type { AddressInfo } from 'node:net'
import express from 'express'
import sessionMiddleware from 'express-session'
import { feishuIdentity } from '../src/lib/feishu-access'
import { authenticate } from '@medusajs/framework/http'
import { createMedusaContainer } from '@medusajs/framework/utils'
import { asFunction } from '@medusajs/framework/awilix'
import { register } from '../instrumentation'
import { sign } from 'jsonwebtoken'
import { configManager } from '@medusajs/framework/config'
import loadApi from '@medusajs/medusa/loaders/api'
import { database } from '../src/modules/payment-shared/security'
import { billing, protocolFixture } from './custom-gateway-fixture'
import { redactWooUrl } from '../src/lib/woocommerce-logging'
import { accountFixture } from './account-fixture'
import { accountRoutes } from './account-api-cases'
import { linkPromotions, nativeReadFixture } from './order-center-fixture'
import { verifyCheckoutRoutes } from './checkout-api-cases'
import { finance, fixture } from './customization-fixture'
import type { Row } from '../src/modules/customization/store'
import { settleCombinedPaymentCard } from '../src/workflows/customization/cards'

test('Medusa file router serves all custom order endpoints with live staff grants, bearer ownership and token-only payment cards', async t => {
  const { rt, pg, draft: commandDraft, pay: commandDeposit, card: commandCard } = await fixture()
  t.after(() => pg.close())
  await migrateV9(pg,'up')
  const url = 'postgres://phase2a-access-fixture', secret = 'test-customization-auth'
  const original = { ...process.env }
  const origin = 'https://store.example.test'
  Object.assign(process.env, { CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED:'true', DATABASE_URL: url, STAFF_ACCESS_ENABLED: 'true', FEISHU_DEFAULT_ROLE: 'manual', STOREFRONT_URL: origin })
  delete process.env.CUSTOM_STOREFRONT_URL
  t.after(() => { for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original) })
  const orderRoles: Record<string,string> = { manager: 'supervisor', finance: 'finance', 'finance-only': 'finance', 'order-admin': 'admin' }
  const grant = (id: string) => ({ enabled: true, super_admin: id === 'admin', create_invoices: false, manage_payment_limit: id === 'limit-manager',
    pages: id === 'viewer' ? ['orders'] : id === 'finance-only' ? [] : ['custom-orders'], custom_order_role: orderRoles[id] ?? 'staff' })
  await pg.exec(`CREATE TABLE "user"(id text PRIMARY KEY, deleted_at timestamptz);
    CREATE TABLE customer(id text PRIMARY KEY,has_account boolean,deleted_at timestamptz);
    CREATE TABLE cart(id text PRIMARY KEY,customer_id text,sales_channel_id text,deleted_at timestamptz,metadata jsonb);
    CREATE TABLE order_payment_collection(order_id text,payment_collection_id text,deleted_at timestamptz);
    CREATE TABLE order_cart(order_id text,cart_id text,deleted_at timestamptz);
    CREATE TABLE cart_payment_collection(cart_id text,payment_collection_id text,deleted_at timestamptz);
    INSERT INTO customer VALUES ('cus_a',true,null),('guest',false,null);
    INSERT INTO cart VALUES ('test-cart','cus_a','sc_primary',null),('guest-cart','guest','sc_primary',null),
      ('anonymous-cart',null,'sc_primary',null),('foreign-cart',null,'sc_foreign',null);
    INSERT INTO cart VALUES('unscoped-cart','guest',null,null);
    INSERT INTO cart_payment_collection VALUES('test-cart','collection',null),('unscoped-cart','unscoped-collection',null);
    CREATE TABLE d4u_content_record(id text PRIMARY KEY, key text, payload jsonb, created_at timestamptz, updated_at timestamptz, deleted_at timestamptz);
    CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL;`)
  for (const id of ['admin', 'employee', 'manager', 'finance', 'finance-only', 'order-admin', 'limit-manager', 'viewer']) {
    await pg.query('INSERT INTO "user"(id) VALUES ($1)', [id])
    await pg.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$2,$3)', [id, 'staff:' + id, JSON.stringify(grant(id))])
  }
  const query = pg.query.bind(pg)
  t.mock.method(database(url), 'query', query)
  t.mock.method(database(url), 'connect', async () => ({ query, release() {} }))
  const app = express()
  const config = configManager.loadConfig({ projectConfig: { projectConfig: { http: {
    jwtSecret: secret, cookieSecret: secret, adminCors: 'http://localhost', storeCors: 'http://localhost', authCors: 'http://localhost' } } }, baseDir: process.cwd() })
  const services: Row = { customizationRuntime: rt, configModule: config, logger: { debug() {}, info() {}, warn() {}, error() {} },
    async remoteQuery() { return [{ sales_channels:[{id:'sc_primary'}], id: 'test-cart', customer: { email: 'a@example.test' } }] },
    query: { async graph() { return { data: [{ token: 'pk_test', sales_channels_link: [{sales_channel_id:'sc_primary'}] }] } } } }
  const account = await accountFixture(pg,secret)
  for (const actor of ['cus_a','cus_b','cus_other']) {
    await account.auth.createProviderIdentities({ provider:'customer-emailpass', entity_id:actor+'@example.test', auth_identity_id:'identity-'+actor })
  }
  services.accountDependencies = account.deps
  services.auth = account.auth
  const scope = createMedusaContainer()
  for (const key of Object.keys(services)) scope.register(key,asFunction(() => services[key]))
  app.use(sessionMiddleware({ secret, resave: false, saveUninitialized: false }))
  app.use((req: any, _res, next) => {
    req.scope = scope
    if (req.headers.cookie === 'fixture=session') req.session.auth_context = { actor_type: 'customer', actor_id: 'cus_a' }
    next()
  })
  app.post('/fixture/staff-login', authenticate('user', ['bearer']), (req: any, res) => {
    req.session.auth_context = req.auth_context
    res.sendStatus(200)
  })
  register()
  await loadApi({
    app,
    container: scope as any,
    plugins: [{ resolve: resolve('src'), name: 'app', id: 'app', version: '0.0.1', options: {} }],
  })
  const server = app.listen(0, '127.0.0.1')
  t.after(() => new Promise<void>((done, reject) => server.close(e => e ? reject(e) : done())))
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  async function request(path: string, status: number, who?: string, body?: Row, method = body ? 'POST' : 'GET', cookie = false, extraHeaders: Record<string,string> = {}) {
    const headers = { 'content-type': 'application/json', 'x-publishable-api-key': 'pk_test', ...extraHeaders,
      ...(cookie ? { cookie: 'fixture=session' } : {}), ...(who ? { authorization: 'Bearer ' + sign({
        actor_type: who.startsWith('cus_') ? 'customer' : 'user', actor_id: who, auth_identity_id: 'identity-' + who }, secret) } : {}) }
    const response = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined })
    if (path.startsWith('/store/payment-cards/')) {
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    }
    const data = await response.json() as Row
    assert.equal(response.status, status, method + ' ' + path + ' ' + JSON.stringify(data))
    return data
  }
  for (const path of ['/store/carts','/store/carts/test-cart']) {
    for (const name of ['order_kind','legacy_id','source','d4u_custom_billing'])
      assert.deepEqual(await request(path,400,'cus_a',{metadata:{[name]:true}}),{code:'INVALID_INPUT'})
  }
  const admin = '/admin/custom-orders', store = '/store/custom-orders'
  await t.test('Flow transition guards the legacy staff draft, pricing, stage and offline finance routes',async sub=>{
    delete process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED
    delete process.env.FLOW_TRANSITION_READONLY_CUSTOM_ORDERS
    sub.after(()=>{process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'})
    for (const suffix of ['', '/drafts', '/piece/quote-revisions', '/piece/advance-stage', '/piece/ship',
      '/piece/complete', '/piece/cancel', '/piece/payments', '/piece/refunds']) {
      const response=await request(admin+suffix,403,'admin',{offline_reference:'offline'})
      assert.equal(response.code,'TRANSITION_MANAGED_BY_FLOW')
    }
  })
  await t.test('Retired card API handlers return 404 with valid credentials', async () => {
    for (const [method, path] of [['GET', admin + '/payment-cards'], ['GET', admin + '/payment-cards/old'],
      ['POST', admin + '/payment-cards/old/cancel'], ['GET', store + '/payment-cards/old'],
      ['POST', store + '/payment-cards/old/payment-intents'], ['POST', store + '/payment-cards/old/pay']]) {
      const response = await fetch(base + path, { method, headers: { 'x-publishable-api-key': 'pk_test',
        authorization: 'Bearer ' + sign(path.startsWith('/admin/') ? { actor_type: 'user', actor_id: 'admin' }
          : { actor_type: 'customer', actor_id: 'cus_a' }, secret) } })
      assert.equal(response.status, 404, method + ' ' + path)
      await response.body?.cancel()
    }
  })
  const invalidFields = { code: 'INVALID_FIELDS', message: 'Unsupported Store fields' }
  for (const path of ['/store/orders', '/store/orders/test-order', '/store/customers/me']) {
    for (const fields of ['*d4u_custom_order', '*custom_orders', 'customer.custom_order.spec_json']) {
      assert.deepEqual(await request(path + '?fields=' + fields, 400, 'cus_a'), invalidFields)
    }
  }
  for (const [method, path] of [
    ['GET', '/store/carts/test-cart?fields=*customer.custom_order'],
    ['GET', '/store/carts/test-cart?fields=*customer.custom_order.spec_json,customer.custom_order.staff_id'],
    ['POST', '/store/carts/test-cart/complete?fields=*custom_order'],
    ['POST', '/store/returns?fields=*order.custom_order'],
    ['POST', '/store/payment-collections?fields=*custom_order'],
    ['PUT', '/store/carts/test-cart?fields[]=id&fields[]=*customer.custom_orders'],
    ['PATCH', '/store/carts/test-cart?fields=id,%20*customer.CUSTOM_ORDER%20'],
    ['DELETE', '/store/carts/test-cart/line-items/test-line?fields=*d4u_custom_order'],
  ]) {
    assert.deepEqual(await request(path, 400, 'cus_a', undefined, method), invalidFields)
  }
  const cart = await request('/store/carts/test-cart?fields=*customer.email', 200, 'cus_a')
  assert.equal(cart.cart.customer.email, 'a@example.test')
  await t.test('all native cart routes enforce registered ownership and key channel, including indirect lookups', async()=>{
    assert.equal((await request('/store/carts/test-cart/customer',409,'cus_b',{})).code,'CART_OWNERSHIP_CONFLICT')
    const active = await fetch(base+'/store/customers/me/active-cart',{headers:{'x-publishable-api-key':'pk_test'}})
    assert.equal(active.status,401)
    assert.match(active.headers.get('cache-control') ?? '',/private, no-store/)
    await active.body?.cancel()
    const endpoints: [string,string,Row?][] = [
      ['GET','/store/carts/test-cart'],['POST','/store/carts/test-cart',{}],
      ['POST','/store/carts/test-cart/line-items',{variant_id:'var',quantity:1}],
      ['POST','/store/carts/test-cart/line-items/line',{quantity:2}],['DELETE','/store/carts/test-cart/line-items/line'],
      ['POST','/store/carts/test-cart/promotions',{promo_codes:['sale']}],['DELETE','/store/carts/test-cart/promotions',{promo_codes:['sale']}],
      ['POST','/store/carts/test-cart/shipping-methods',{option_id:'ship'}],['POST','/store/carts/test-cart/refresh',{}],
      ['POST','/store/carts/test-cart/complete',{}],['GET','/store/shipping-options?cart_id=test-cart'],
      ['POST','/store/shipping-options/ship/calculate',{cart_id:'test-cart'}],['POST','/store/payment-collections',{cart_id:'test-cart'}],
      ['POST','/store/payment-collections/collection/payment-sessions',{provider_id:'pp_test'}],
    ]
    for (const [method,path,body] of endpoints) {
      assert.equal((await request(path,401,undefined,body,method)).code,'AUTHENTICATION_REQUIRED')
      assert.equal((await request(path,403,'cus_b',body,method)).code,'CART_OWNERSHIP_CONFLICT')
      const unscopedPath = path.replace('test-cart','unscoped-cart').replace('/collection/','/unscoped-collection/')
      const unscopedBody = body?.cart_id ? {...body,cart_id:'unscoped-cart'} : body
      assert.deepEqual(await request(unscopedPath,404,undefined,unscopedBody,method),{code:'CART_NOT_FOUND'})
    }
    for (const id of ['guest-cart','anonymous-cart']) await request('/store/carts/'+id,200)
    assert.equal((await request('/store/carts/foreign-cart',404)).code,'CART_NOT_FOUND')
    assert.equal((await request('/store/carts/test-cart',409,'cus_a',{sales_channel_id:'sc_foreign'})).code,'CART_SALES_CHANNEL_MISMATCH')
  })
  await t.test('native payment initiation and completion reject quote, deposit and unavailable imported stock',async t=>{
    await pg.exec(`CREATE TABLE product(id text,status text,metadata jsonb,deleted_at timestamptz,thumbnail text);
      CREATE TABLE product_variant(id text,title text,product_id text,metadata jsonb,deleted_at timestamptz,sku text,
        allow_backorder boolean DEFAULT false,manage_inventory boolean DEFAULT false);
      CREATE TABLE product_sales_channel(product_id text,sales_channel_id text,deleted_at timestamptz);
      CREATE TABLE cart_line_item(cart_id text,product_id text,variant_id text,deleted_at timestamptz,quantity int DEFAULT 1,unit_price numeric DEFAULT 10);
      CREATE TABLE product_category(id text,handle text,parent_category_id text,is_active boolean,deleted_at timestamptz);
      CREATE TABLE product_category_product(product_id text,product_category_id text);
      CREATE TABLE product_option_value(id text,value text,option_id text,deleted_at timestamptz);
      CREATE TABLE product_option(id text,title text,deleted_at timestamptz);
      CREATE TABLE product_variant_option(variant_id text,option_value_id text);
      CREATE TABLE payment_session(id text,payment_collection_id text,currency_code text,deleted_at timestamptz);
      INSERT INTO payment_session VALUES('native-session','collection','usd',null),('invoice-session','unlinked-invoice','usd',null);
      INSERT INTO product_category VALUES('hc','high-custom',null,true,null),('branch','chain','hc',true,null),('leaf','tennis','branch',true,null)`)
    const {productId,variantId,productMetadata,title,sku,price} = importedHighCustomSku
    await pg.query("INSERT INTO product VALUES($1,'published',$2,null)",[productId,productMetadata])
    await pg.query("INSERT INTO product_sales_channel VALUES($1,'sc_primary',null)",[productId])
    await pg.query("INSERT INTO product_variant VALUES($1,$2,$3,'{}',null,$4)",[variantId,title,productId,sku])
    await pg.query("INSERT INTO cart_line_item VALUES('test-cart',$1,$2,null,1,$3)",[productId,variantId,price])
    const lockUrl = new URL(url)
    lockUrl.searchParams.set('application_name','d4u_storefront_locks')
    t.mock.method(database(lockUrl.href),'connect',async()=>({query,release(){}}))
    // Graph supplies the Medusa cart/variant projections to both native and managed routes.
    // The active category lookup and advisory lock still use the same SQL fixture.
    const importedCart = {...saleCart('test-cart'),sales_channel_id:'sc_primary',customer_id:'cus_a',customer:{has_account:true},
      items:[{id:'line',quantity:1,product_id:productId,variant_id:variantId,unit_price:price,product:{status:'published',metadata:productMetadata}}]}
    const variant = {id:variantId,product_id:productId,title,sku,metadata:{},manage_inventory:false,allow_backorder:false,
      calculated_price:{calculated_amount:price},product:{sales_channels:[{id:importedCart.sales_channel_id}]}}
    const graph = services.query.graph.bind(services.query)
    t.mock.method(services.query,'graph',async input=>{
      if (input.entity==='cart') return {data:[importedCart]}
      if (input.entity==='variant') return {data:[variant]}
      if (input.entity==='order_cart') return {data:[]}
      return graph(input)
    })
    const rejectNative = async () => {
      await assert.rejects(assertCatalogSession(url,'native-session'),/ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT/)
      for (const [path,body] of [['/store/carts/test-cart/complete',{}],['/store/payment-collections/collection/payment-sessions',{provider_id:'pp_test'}]] as const)
        assert.equal((await request(path,409,'cus_a',body)).code,'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT')
    }
    await rejectNative()

    const specs = admin + '/product-specs'
    const path = specs + '/' + productId
    await t.test('product pricing routes check staff grants, product existence and public display',async()=>{
      await request(path,401)
      await request(path,403,'viewer')
      await request(specs+'/missing',404,'admin')
      await request(specs+'/missing',404,'admin',{pricing_mode:'standard'},'PUT')
      await request(specs,400,'employee')
      await request(specs+'?product_ids='+Array(101).fill('p').join(','),400,'employee')
      const legacy = await request(path,200,'employee')
      assert.equal(legacy.source,'legacy_heuristic')
      assert.equal(legacy.spec,null)
      assert.equal(legacy.display.kind,'quote_only')
      const body = {pricing_mode:'custom_quote',deposit_cents:5000,estimated_total_max_cents:120000,updated_by:'fake'}
      await request(path,403,'employee',body,'PUT')
      await request(path,400,'admin',{...body,deposit_cents:120001},'PUT')
      const result = await request(path,200,'admin',body,'PUT')
      assert.equal(result.spec.updated_by,'admin')
      assert.equal(result.spec.estimated_total_min_cents,120000)
      assert.equal(result.display.primary_label,'Est. $1,200')
      assert.deepEqual((await request(specs+'?product_ids=prod,missing,prod',200,'employee')).specs,{prod:result.spec})
      assert.equal((await request(path,200,'employee')).source,'spec')
      const retail = await request(path,200,'admin',{pricing_mode:'standard'},'PUT')
      assert.equal(retail.display,null)
      assert.equal(retail.spec.deposit_cents,null)
      assert.equal(await standardCartItemsEligible(pg,'test-cart','cart'),true)
      await assertCatalogSession(url,'native-session')
      await request(path,200,'admin',{pricing_mode:'custom_quote'},'PUT')
      await rejectNative()
      for (const [url,items] of [['/store/carts',{items:[{variant_id:variantId,quantity:1}]}],
        ['/store/carts/test-cart/line-items',{variant_id:variantId,quantity:1}]] as const)
        assert.equal((await request(url,409,'cus_a',items)).code,'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT')
      await pg.query('UPDATE d4u_custom_product_spec SET deleted_at=now()')
    })

    process.env.COOKIE_SECRET=secret
    process.env.CUSTOM_STOREFRONT_URL=origin
    t.after(()=>{
      if (original.COOKIE_SECRET===undefined) delete process.env.COOKIE_SECRET
      else process.env.COOKIE_SECRET=original.COOKIE_SECRET
      delete process.env.CUSTOM_STOREFRONT_URL
    })
    assert.deepEqual(await request('/store/checkout/attempts',409,'cus_a',{
      cart_id:importedCart.id,cart_revision:cartRevision(importedCart),provider_id:'pp_test',
    },'POST',false,{'idempotency-key':'imported-quote'}),{code:'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT'})
    await pg.query("INSERT INTO product_category_product VALUES($1,'leaf')",[productId])
    for (const change of [`UPDATE product SET metadata='{}'`,
      `UPDATE product SET metadata='{"requires_quote":true,"is_ready_to_ship":true}'`,
      `UPDATE product SET metadata='{"is_ready_to_ship":true}'; UPDATE product_variant SET metadata='{"requires_quote":true}'`,
      `UPDATE product_variant SET metadata='{"catalog_pricing":{"title":"ring / First Deposit"}}'`,
      `UPDATE product_variant SET metadata='{"catalog_pricing":{"options":{"Payment":"Deposit"}}}'`,
      `UPDATE product_variant SET metadata='{}',sku='RING-FIRST-DEPOSIT'`]) {
      await pg.exec(change)
      await rejectNative()
    }
    await pg.exec(`UPDATE product_variant SET metadata='{"source_stock_status":"outofstock"}',sku='RING-14K',allow_backorder=false`)
    await rejectNative()
    await pg.exec('UPDATE product_variant SET allow_backorder=true')
    assert.equal(await standardCartItemsEligible(pg,'collection','collection'),true)
    assert.equal(await standardCartItemsEligible(pg,'test-cart','cart'),true)
    await assertCatalogSession(url,'native-session')
    assert.equal(await standardCartItemsEligible(pg,'unlinked-invoice','collection'),true)
    await assertCatalogSession(url,'invoice-session')
    await pg.exec("UPDATE product_sales_channel SET sales_channel_id='sc_foreign'")
    assert.equal(await standardCartItemsEligible(pg,'collection','collection'),false)
    assert.equal((await request('/store/carts/test-cart/line-items',409,'cus_a',{variant_id:variantId,quantity:1})).code,'CART_SALES_CHANNEL_MISMATCH')
  })
  await request(admin,401)
  await request(admin,403,'viewer')
  await t.test('A custom order admin is not a staff super administrator and cannot allocate access', async () => {
    const path = '/admin/staff-access'
    const { grant } = await request(path + '/me', 200, 'order-admin')
    assert.equal(grant.custom_order_role, 'admin')
    assert.equal(grant.super_admin, false)
    await request(path + '/roles', 403, 'order-admin', { role: {}, revision: 'stale' })
  })
  const policies = await request(admin + '/policies',200,'employee')
  assert.deepEqual(policies.policies.map(p => p.code), ['policy_b_default','policy_a_cumulative'])
  await t.test('Workbench context follows the authenticated grant, active policies and current Ocean limit', async () => {
    const path = admin + '/context'
    await request(path, 401)
    await request(path, 403, 'viewer')
    let threshold = 517.25, enabled = true
    rt.oceanPolicy = async () => ({ enabled, threshold, currency: 'usd' })
    for (const [who, role, superadmin, early, final, exempt, finance, adminAccess] of [
      ['employee', 'staff', false, false, false, false, false, false],
      ['manager', 'supervisor', false, true, false, false, false, false],
      ['finance', 'finance', false, false, false, false, true, false],
      ['order-admin', 'admin', false, true, true, false, true, true],
      ['admin', 'admin', true, true, true, true, true, true],
      ['limit-manager', 'staff', false, false, false, true, false, false],
    ] as const) {
      const context = await request(path + '?role=admin&is_superadmin=true&can_exempt_ocean=true', 200, who)
      assert.deepEqual(context, {
        actor: { staff_id: who, role, is_superadmin: superadmin, can_override_stage_1_to_3: early,
          can_override_stage_4: final, can_exempt_ocean: exempt, can_finance: finance, can_admin: adminAccess },
        ocean_policy: { enabled: false, limit_cents: 51725, currency_code: 'usd' },
        policies: policies.policies, default_sku: 'CUSTOM-JEWELRY-GENERIC', storefront_origin: origin,
      })
    }
    threshold = 100.001
    enabled = false
    await pg.query("UPDATE d4u_custom_threshold_policy SET active=false WHERE code='policy_a_cumulative'")
    const changed = await request(path, 200, 'employee')
    assert.deepEqual(changed.ocean_policy, { enabled: false, limit_cents: 10001, currency_code: 'usd' })
    assert.deepEqual(changed.policies.map(p => p.code), ['policy_b_default'])
    assert.deepEqual(changed.policies, (await request(admin + '/policies', 200, 'employee')).policies)
    await pg.query("UPDATE d4u_custom_threshold_policy SET active=true WHERE code='policy_a_cumulative'")
    delete rt.oceanPolicy
  })
  await t.test('draft revisions reject pending proposals and accept confirmed replacements',async()=>{
    const order=await request(admin,201,'employee',{title:'Draft',product_total_cents:150000,
      customer_id:'cus_draft',customer_email:'draft@example.test'})
    const path=admin+'/'+order.id+'/quote-revisions'
    const proposal={new_product_total_cents:160000,revision_reason:'Size'}
    await request(path,409,'employee',proposal)
    await request(path,409,'employee',{...proposal,customer_acknowledged:true})
    const ack=await request(path,200,'employee',{...proposal,customer_acknowledged:true,crm_message_ref:'CRM-1'})
    assert.equal(ack.revision.revision_no,1)
  })
  const forged = { actor: { id:'admin', is_superadmin:true }, staff_id:'fake', is_superadmin:true }
  const draft = await request(admin,201,'employee',{ title:'Ring', product_total_cents:150000, shipping_fee_cents: 3500,
    customer_id:'cus_a',customer_email:'a@example.test', specs:{engraving_text:'For you', main_stone:'Ruby'}, note:'private-workshop-note', ...forged })
  assert.equal(draft.staff_id,'employee')
  const a = admin + '/' + draft.id, s = store + '/' + draft.id
  const byNumber = admin + '/' + draft.order_no
  await t.test('Only staff can use a business number to address an order', async () => {
    const expected = await request(a, 200, 'employee')
    assert.equal(expected.order.order_no, draft.order_no)
    assert.equal(expected.order.id, draft.id)
    for (const value of [draft.order_no, draft.order_no.toLowerCase()]) {
      assert.deepEqual(await request(admin + '/' + value, 200, 'employee'), expected)
      await request(store + '/' + value, 404, 'cus_a')
      await request(store + '/' + value + '/payments', 404, 'cus_a',
        { amount_cents: 100, idempotency_key: 'business-number', payment_provider: 'paypal_ppcp', receipt_reference: 'capture' })
    }
    const absent = 'CO_00000000-0000-0000-0000-000000000000'
    assert.equal((await request(admin + '/' + absent, 404, 'finance')).code, 'ORDER_NOT_FOUND')
    assert.equal((await request(admin + '/refunds?custom_order_id=' + absent, 404, 'finance')).code, 'ORDER_NOT_FOUND')
    const listed = (await request(admin, 200, 'employee')).orders[0]
    assert.deepEqual([listed.id, listed.order_no], [draft.id, draft.order_no])
  })
  await t.test('PATCH removes only explicitly cleared specs and notes', async () => {
    assert.equal(draft.spec_json.engraving_text, 'For you')
    const revised = await request(a, 200, 'employee', { expected_version: draft.version, bundle_group_no: 'BUNDLE',
      specs: { engraving_text: null, metal_type: 'Gold' } }, 'PATCH')
    assert.deepEqual((await request(a, 200, 'employee')).order.spec_json,
      { main_stone: 'Ruby', metal_type: 'Gold', note: 'private-workshop-note' })
    await request(a, 200, 'employee', { expected_version: revised.version, note: null }, 'PATCH')
    assert.deepEqual((await request(a, 200, 'employee')).order.spec_json, { main_stone: 'Ruby', metal_type: 'Gold' })
  })
  assert.equal((await request(admin + '?bundle_group_no=BUNDLE&status=draft&customer_email=a%40example.test&customer_id=cus_a&limit=1&offset=0',200,'employee')).count,1)
  await request(store,401)
  await request(store,401,undefined,undefined,'GET',true)
  assert.equal((await request(store,200,'cus_b')).count,0)
  await request(s,404,'cus_b')
  await request(s + '/payments',404,'cus_b',{amount_cents:100,idempotency_key:'cross'})
  assert.equal((await request(store + '?fields=*custom_order',200,'cus_a')).count,1)
  for (const fields of [{approved_refund_cents:10},{actor:forged},{ocean_exempt_by_staff_id:'staff'},{no_ocean_limit_waiver_granted:true}])
    await request(s + '/payments',400,'cus_a',{amount_cents:100,idempotency_key:'forged',...fields})
  const gateway = rt.gateway
  rt.gateway = undefined
  await request(s + '/payments',503,'cus_a',{amount_cents:100,idempotency_key:'no-capture',payment_provider:'paypal_ppcp'})
  rt.gateway = gateway
  const paid = await request(s + '/payments',200,'cus_a',{amount_cents:40000,idempotency_key:'first',payment_provider:'paypal_ppcp',receipt_reference:'capture-1'})
  assert.equal(paid.order.paid_total_cents,40000)
  assert.equal(paid.events,undefined)
  const stage = (target: number, who = 'employee', extra: Row = {}) =>
    request(a + '/advance-stage',200,who,{target_stage:target,...extra})
  for (const [number,kind] of [[1,'concept_sketch'],[2,'cad_3d'],[3,'production_photo']] as const) {
    await request(a + '/artifacts',201,'employee',{stage:number,kind,url:'https://example.test/media',
      notes:'private-artifact-note',review:{decision:'approved',evidence_note:'private-proof'}})
    if(number===1) await stage(2)
    if(number===2) await stage(3,'manager',{override_reason:'private-manager-override'})
  }
  await request(a + '/advance-stage',403,'manager',{target_stage:4,override_reason:'Final release',approval_ref:'private-approval',...forged})
  await stage(4,'order-admin',{override_reason:'Final release',approval_ref:'private-approval'})
  await request(a + '/quote-revisions',200,'employee',{ new_product_total_cents:160000, revision_reason:'New stone' })
  await request(a + '/payments',403,'employee',{ amount_cents:100,idempotency_key:'manual',note:'Cash',actor:forged })
  const payment = { amount_cents: 100, idempotency_key: 'manual', note: 'Cash' }
  const manual = await request(byNumber + '/payments', 200, 'finance', payment)
  assert.deepEqual(await request(a + '/payments', 200, 'finance', payment), manual)
  const detail = await request(a,200,'employee')
  assert.equal(detail.stage_overrides[1].actor_staff_id,'order-admin')
  assert.equal(detail.quote_revisions.length,1)
  assert.equal(detail.payments.length, 2)
  assert.equal(detail.payments[1].actor_id,'finance')
  assert.equal(detail.payments[1].refundable_cents, 100)
  const safe = await request(s + '?fields=*customer.custom_order',200,'cus_a')
  assert.equal(safe.artifacts.length,3)
  assert.doesNotMatch(JSON.stringify(safe), /private-|staff_id|stage_overrides|spec_json|metadata_json|customer_email|approval_ref/)

  const newCard = () => request('/admin/payment-cards',201,'employee',{items:[{custom_order_id:draft.id,amount_cents:500,label:'Ruby ring installment'}]})
  const waived = { request_ocean_limit_exemption: true, ocean_exempt_by_staff_id: 'forged', items: [{ custom_order_id: draft.id, amount_cents: 100000 }] }
  await request('/admin/payment-cards',403,'employee',waived)
  const approved = await request('/admin/payment-cards',201,'admin',waived)
  assert.equal(approved.ocean_exempt_by_staff_id,'admin')
  const publicApproved = await request('/store/payment-cards/' + approved.access_token,200)
  assert.equal(publicApproved.ocean_exempt,true)
  assert.doesNotMatch(JSON.stringify(publicApproved), /staff_id|"admin"/)
  const customOrigin = 'https://custom.example.test'
  process.env.CUSTOM_STOREFRONT_URL = '  ' + customOrigin + '///  '
  const card = await newCard()
  assert.equal(card.share_path, '/pay/' + card.access_token)
  assert.equal(card.payment_url, customOrigin + card.share_path)
  const issued = (await request('/admin/payment-cards',200,'employee')).payment_cards.find(c => c.id === card.id)
  assert.equal(issued.card_no,card.card_no)
  assert.equal(issued.payment_url,card.payment_url)
  delete process.env.CUSTOM_STOREFRONT_URL
  const cancelledCard = await request('/admin/payment-cards/' + card.id + '/cancel',200,'employee',{})
  assert.doesNotMatch(JSON.stringify(cancelledCard), /access_token|share_path|payment_url/)
  const cardPsp = protocolFixture()
  rt.intentGateway = cardPsp.gateway
  const closed = await request('/store/payment-cards/' + card.access_token + '/payment-intents',409,undefined,
    {idempotency_key:'closed',payment_provider:'paypal_ppcp'})
  assert.deepEqual(closed.conflicts, [{ reason: 'CARD_NOT_PAYABLE' }])
  const expired = await newCard()
  await pg.query("UPDATE d4u_custom_payment_card SET expires_at=now()-interval '1 second' WHERE id=$1", [expired.id])
  const expiredPath = '/store/payment-cards/' + expired.access_token
  assert.equal((await request(expiredPath,200)).effective_status, 'expired')
  await t.test('Cancelling an expired open card returns CARD_EXPIRED and preserves its stored status', async () => {
    const result = await request('/admin/payment-cards/' + expired.id + '/cancel', 409, 'employee', {})
    assert.equal(result.code, 'CARD_EXPIRED')
    const { rows } = await pg.query('SELECT status FROM d4u_custom_payment_card WHERE id=$1', [expired.id])
    assert.deepEqual(rows, [{ status: 'open' }])
  })
  const expiredResponse = await request(expiredPath + '/payment-intents',409,undefined,
    {idempotency_key:'expiry',payment_provider:'paypal_ppcp'})
  assert.deepEqual(expiredResponse.conflicts, [{ reason: 'CARD_EXPIRED' }])
  const stale = await newCard()
  const open = await newCard()
  const tokenPath = '/store/payment-cards/' + open.access_token
  assert.equal(open.items_json[0].allow_amount_edit, false)
  assert.deepEqual((await pg.query('SELECT items_json FROM d4u_custom_payment_card WHERE id=$1', [open.id])).rows,
    [{ items_json: open.items_json }])
  // A pre-upgrade card may still have the retired permission in storage.
  await pg.query(`UPDATE d4u_custom_payment_card SET items_json=jsonb_set(items_json,'{0,allow_amount_edit}','true') WHERE id=$1`, [open.id])
  const legacy = (await request('/admin/payment-cards', 200, 'employee')).payment_cards.find(c => c.id === open.id)
  assert.deepEqual([legacy.allow_amount_edit, legacy.items[0].allow_amount_edit], [false,false])
  await request('/store/payment-cards/missing',404)
  const preview = await request(tokenPath,200)
  assert.equal(preview.ocean_exempt,false)
  assert.deepEqual(preview.items, [{ label: 'Ruby ring installment', item_kind: 'active_order_installment', target_type: 'custom_order',
    custom_order_no: draft.order_no, custom_order_id: draft.id, amount_cents: 500, suggested_amount_cents: 500,
    allow_amount_edit: false, allow_customer_deselect: true }])
  assert.doesNotMatch(JSON.stringify(preview), /"customer_email"|actor|access_token|staff_id|spec_json|cancellation_summary_json|notes?|physical_anchor|private-/)
  await request(tokenPath + '/payment-intents',400,undefined,{approved_refund_cents:10})
  const contact = { contact_version:1,email:'proxy@example.test',shipping_address:{first_name:'Receiver',last_name:'Test',
    address_1:'43 Private Street',city:'Seattle',province:'WA',postal_code:'98101',country_code:'US',phone:'2065550100'} }
  const cardPay = {idempotency_key:'card-pay',payment_provider:'paypal_ppcp',...contact}
  for (const patch of [{ip:'192.0.2.3'},{customer_email:'other@example.test'},{customer_id:'x'},{expected_version:1},
    {billing_address:{...contact.shipping_address,email:'x@example.test'}}])
    await request(tokenPath+'/payment-intents',400,undefined,{...cardPay,...patch})
  for (const amount of [1,500,999]) {
    const err = await request(tokenPath + '/payment-intents',400,undefined,{...cardPay,amount_overrides_cents:{[draft.id]:amount}})
    assert.equal(err.code,'COMBINED_CARD_ITEM_INVALID')
    assert.match(err.message,/amount editing is disabled/)
  }
  await request(tokenPath + '/payment-intents',400,undefined,{...cardPay,amount_cents:1})
  const checkout = await request(tokenPath + '/payment-intents',201,undefined,{...cardPay,amount_overrides_cents:{}})
  assert.equal(checkout.amount_cents,500)
  const settle = await request(tokenPath + '/payment-intents/' + checkout.id + '/capture',200,'cus_b',{})
  assert.equal(settle.receipt.amount_cents,500)
  assert.equal(settle.status,'settled')
  assert.doesNotMatch(JSON.stringify(settle),/events|private-|staff_id|"customer_email"/)
  const staleResponse = await request('/store/payment-cards/' + stale.access_token + '/payment-intents',409,undefined,
    {idempotency_key:'stale',payment_provider:'paypal_ppcp'})
  assert.deepEqual(staleResponse.conflicts, [{ custom_order_id: draft.id, reason: 'REMAINING_BALANCE_CHANGED' }])
  const missingKey = await request(tokenPath + '/payment-intents',400,undefined,{payment_provider:'paypal_ppcp'})
  assert.equal(missingKey.code, 'IDEMPOTENCY_KEY_REQUIRED')
  const settledView = await request(tokenPath,200)
  assert.deepEqual(settledView.receipt, settle.receipt)
  assert.equal(settledView.settled_items[0].allocated_amount_cents,500)
  assert.doesNotMatch(JSON.stringify([settle,settledView]), /proxy@example|Receiver|Private Street|2065550100|submitted_contact/)
  const submitted = (await request(a,200,'employee')).payments.find(p=>p.payment_card_id===open.id).submitted_contact
  assert.equal(submitted.source,'payment_card_frozen')
  assert.equal(submitted.email,contact.email)
  assert.equal(submitted.shipping_address.address_1,contact.shipping_address.address_1)
  assert.doesNotMatch(JSON.stringify(submitted), /return_ref|signValue|gateway_session|billing_ip/)
  assert.doesNotMatch(JSON.stringify(settledView), /fingerprint|receipt_reference|staff_id/)
  await t.test('Payment card lists filter live state and share only open cards', async t => {
    const cards = '/admin/payment-cards'
    await request(cards, 401)
    await request(cards, 403, 'viewer')
    const savedExpired = await newCard()
    await pg.query("UPDATE d4u_custom_payment_card SET status='expired' WHERE id=$1", [savedExpired.id])
    const anotherCustomer = await request(admin, 201, 'employee', { customer_id: 'cus_b', customer_email: 'b@example.test', product_total_cents: 10000 })
    delete process.env.STOREFRONT_URL
    const invalid = await request(cards, 400, 'employee', { items: [{ custom_order_id: anotherCustomer.id, amount_cents: 500,
      allow_customer_deselect: false, allow_amount_edit: true }] })
    assert.equal(invalid.code,'COMBINED_CARD_ITEM_INVALID')
    assert.match(invalid.message,/amount editing is disabled/)
    const otherCard = await request(cards, 201, 'employee', { items: [{ custom_order_id: anotherCustomer.id, amount_cents: 500,
      allow_customer_deselect: false, allow_amount_edit: false }] })
    assert.equal(otherCard.share_path, '/pay/' + otherCard.access_token)
    assert.ok(!('payment_url' in otherCard))
    assert.equal((await request(admin + '/context', 200, 'employee')).storefront_origin, null)
    const other = await request(cards + '?customer_id=cus_b', 200, 'manager')
    assert.equal(other.count, 1)
    assert.equal(other.payment_cards[0].share_path, otherCard.share_path)
    assert.ok(!('payment_url' in other.payment_cards[0]))
    assert.equal(other.payment_cards[0].allow_item_deselect, false)
    assert.equal(other.payment_cards[0].allow_amount_edit, false)
    process.env.STOREFRONT_URL = origin
    const path = cards + '?customer_email=A%40EXAMPLE.TEST'
    const { payment_cards: rows, count, limit, offset } = await request(path, 200, 'employee')
    assert.equal(count, 6)
    assert.equal(rows.length, count)
    assert.equal(limit, 20)
    assert.equal(offset, 0)
    const byId = new Map(rows.map((row: Row) => [row.id, row] as const))
    for (const [id, status] of [[card.id, 'cancelled'], [open.id, 'paid'], [expired.id, 'expired'], [savedExpired.id, 'expired']]) {
      const row = byId.get(id) as Row
      assert.equal(row.effective_status, status)
      assert.doesNotMatch(JSON.stringify(row), /access_token|share_path|payment_url|request_fingerprint/)
    }
    const paidCard = byId.get(open.id) as Row
    assert.deepEqual(paidCard.settled_items, settledView.settled_items)
    assert.deepEqual(paidCard.deselected_order_ids, [])
    assert.equal(paidCard.settled_total_cents, 500)
    assert.ok(paidCard.paid_at)
    const payable = (await request(path + '&status=open', 200, 'finance')).payment_cards
    assert.equal(payable.length, 2)
    const available = payable.find(c => c.id === stale.id)
    assert.deepEqual(available, { masked_customer_email: 'a***@example.test', receipt: null, crm_contact_id: null, crm_conversation_id: null,
      crm_channel: null, crm_agent_id: null, source: 'admin_workbench', id: stale.id, card_no: stale.card_no, customer_id: 'cus_a', customer_email: 'a@example.test',
      status: 'open', effective_status: 'open', total_amount_cents: 500, suggested_total_cents: 500, currency_code: 'usd',
      items: stale.items, paid_at: null, expires_at: null, created_at: stale.created_at,
      allow_item_deselect: true, allow_amount_edit: false, ocean_over_limit: false, ocean_exempt: false, ocean_exempt_by_staff_id: null,
      settled_total_cents: null, settled_items: [], deselected_order_ids: [], share_path: stale.share_path, payment_url: origin + stale.share_path })
    assert.equal((await request(path + '&status=expired&limit=1&offset=1', 200, 'employee')).count, 2)
    assert.deepEqual((await request(path + '&status=expired', 200, 'employee')).payment_cards.map(c => c.id).sort(), [expired.id, savedExpired.id].sort())
    assert.deepEqual((await request(path + '&status=paid', 200, 'employee')).payment_cards.map(c => c.id), [open.id])
    assert.deepEqual((await request(path + '&status=cancelled', 200, 'employee')).payment_cards.map(c => c.id), [card.id])
    assert.deepEqual(await request(path + '&offset=100', 200, 'employee'), { payment_cards: [], count, limit: 20, offset: 100 })
    await request(path + '&status=invalid', 400, 'employee')
    await request(path + '&limit=101', 400, 'employee')
    assert.equal((await request(a, 200, 'employee')).order.id, draft.id)
    await t.test('A card expiring at serialization stays in its snapshot page and loses its share fields', async t => {
      const expiry = Date.now() + 60_000
      await pg.query('UPDATE d4u_custom_payment_card SET expires_at=$1 WHERE id=$2', [new Date(expiry), otherCard.id])
      const snapshot = rt.reader.snapshot.bind(rt.reader)
      t.mock.method(rt.reader, 'snapshot', async run => {
        const page = await snapshot(run)
        t.mock.method(Date, 'now', () => expiry)
        return page
      })
      const page = await request(cards + '?customer_id=cus_b&status=open', 200, 'employee')
      assert.equal(page.count, 1)
      assert.deepEqual(page.payment_cards.map(card => card.id), [otherCard.id])
      const preview = await request('/store/payment-cards/' + otherCard.access_token, 200)
      for (const view of [page.payment_cards[0], preview]) {
        assert.equal(view.effective_status, 'expired')
        assert.doesNotMatch(JSON.stringify(view), /access_token|share_path|payment_url/)
      }
    })
  })
  await request(a + '/cancel',403,'employee',{reason:'Cancellation',approved_refund_cents:1,...forged})
  await request(byNumber + '/cancel',200,'admin',{reason:'Cancellation',approved_refund_cents:1,refund_decision_note:'Expense review'})
  await request(a + '/payments',409,'admin',{amount_cents:100,idempotency_key:'cancelled',note:'Cash'})
  const psp = protocolFixture()
  rt.intentGateway = psp.gateway
  delete rt.gateway
  const draft2 = await request(admin,201,'employee',{ product_total_cents:150000,customer_id:'cus_a',customer_email:'a@example.test' })
  const newSession = store + '/' + draft2.id + '/payment-intents'
  const sessionBody = {payment_provider:'paypal_ppcp',amount_cents:100,idempotency_key:'api'}
  await request(newSession,400,'cus_a',{...sessionBody,...contact})
  await request(newSession,401,undefined,sessionBody)
  await request(newSession,401,undefined,sessionBody,'POST',true)
  await request(newSession,404,'cus_b',sessionBody)
  const session = await request(newSession,201,'cus_a',sessionBody)
  const capture = store+'/payment-intents/'+session.id+'/capture'
  await request(capture,401,undefined,{})
  await request(capture,404,'cus_b',{})
  await request(capture,400,'cus_a',{payment_status:'1'})
  await request(capture,404,'cus_a',{order_id:'different-order'})
  const webhook = psp.paypalNotice(session.session.order_id)
  const postHook = (body:Row, headers:Record<string,string>) => fetch(base+'/hooks/payment/paypal_paypal',{
    method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)})
  const unverified = await postHook(webhook.body,{})
  assert.equal(unverified.status,422)
  const missing = await postHook({...webhook.body,resource:{...webhook.body.resource,custom_id:'d4u_ci_00000000-0000-0000-0000-000000000000'}},{})
  assert.equal(missing.status,422)
  assert.deepEqual(await missing.json(),await unverified.json())
  const transaction = rt.transaction
  rt.transaction = async () => { throw new Error('temporary database outage') }
  try { assert.equal((await postHook(webhook.body,webhook.headers)).status,503) }
  finally { rt.transaction = transaction }
  assert.equal((await postHook(webhook.body,webhook.headers)).status,200)
  const receipt = await request(capture,200,'cus_a',{})
  assert.deepEqual(await request(capture,200,'cus_a',{order_id:draft2.id}),receipt)
  assert.equal(receipt.order.paid_total_cents,100)
  assert.doesNotMatch(JSON.stringify(receipt),/metadata_json|events|customer_email/)
  const intents = admin+'/payment-intents'
  await request(intents,403,'viewer')
  await request(intents,403,'employee')
  for (const identifier of [draft2.id, draft2.order_no]) {
    const page = await request(intents+'?custom_order_id='+identifier+'&status=settled&limit=1',200,'finance')
    assert.deepEqual(page.payment_intents.map(i=>i.id),[session.id])
    assert.deepEqual([page.count, page.limit, page.offset], [1, 1, 0])
  }
  const rf = {idempotency_key:'refund',amount_cents:50,reason:'Adjustment',tranche_id:receipt.tranche_id}
  await request(admin+'/'+draft2.id+'/refunds',403,'employee',{...rf,...forged})
  const succeeded = await request(admin+'/'+draft2.order_no+'/refunds',200,'finance',rf)
  assert.deepEqual(await request(admin+'/'+draft2.id+'/refunds',200,'finance',rf), succeeded)
  assert.equal(succeeded.status,'succeeded')
  const otherPayment = await request(admin+'/'+draft2.id+'/payments', 200, 'finance',
    { amount_cents: 75, idempotency_key: 'separate-tranche', note: 'Cash' })

  psp.calls.refundHttpStatus = 503
  const held = await request(admin+'/'+draft2.id+'/refunds',200,'finance',{...rf,amount_cents:20,idempotency_key:'uncertain'})
  assert.equal(held.status,'pending')
  const trancheAmounts = async () => {
    const detail = await request(admin+'/'+draft2.order_no,200,'finance')
    const rows = detail.payments
    assert.equal(rows.length, 2)
    const other = rows.find(t => t.id === otherPayment.tranche_id)
    assert.deepEqual([other.refunded_cents, other.pending_refund_cents, other.refundable_cents], [0, 0, 75])
    const tranche = rows.find(t => t.id === receipt.tranche_id)
    assert.equal(detail.order_refundable_cents, 125 - tranche.pending_refund_cents)
    for (const row of rows) assert.equal(row.effective_refundable_cents, Math.min(detail.order_refundable_cents, row.refundable_cents))
    return [tranche.refunded_cents, tranche.pending_refund_cents, tranche.refundable_cents]
  }
  assert.deepEqual(await trancheAmounts(), [50, 20, 30])
  await pg.query('UPDATE d4u_custom_refund SET deleted_at=now() WHERE id=$1', [held.id])
  assert.deepEqual(await trancheAmounts(), [50, 20, 30])
  await request(admin+'/'+draft2.id+'/refunds', 409, 'finance', { ...rf, idempotency_key: 'reserved-headroom', amount_cents: 31 })
  await pg.query('UPDATE d4u_custom_refund SET deleted_at=NULL WHERE id=$1', [held.id])
  const close = admin+'/refunds/'+held.id+'/close'
  await t.test('Finance refund pages expose audit fields and the same closure eligibility as the command', async () => {
    const refunds = admin + '/refunds'
    for (const who of ['viewer', 'employee', 'manager']) await request(refunds + '?role=admin', 403, who)
    await request(refunds, 401)
    const pending = refunds + '?status=pending&custom_order_id=' + draft2.id + '&payment_intent_id=' + session.id
    assert.deepEqual(await request(pending.replace(draft2.id, draft2.order_no), 200, 'finance'),
      await request(pending, 200, 'finance'))
    for (const who of ['finance','order-admin','admin']) {
      const { refunds: rows, count, limit, offset } = await request(pending, 200, who)
      assert.deepEqual([count, limit, offset], [1, 20, 0])
      assert.equal(rows.length, 1)
      assert.ok(rows[0].created_at)
      assert.deepEqual(rows[0], { ...held, provider_family: 'paypal', actor_staff_id: 'finance', reason: 'Adjustment',
        created_at: rows[0].created_at, can_admin_close: false, closed_by: null, closed_at: null, closure_reason: null })
    }
    assert.deepEqual((await request(refunds + '?status=succeeded', 200, 'finance')).refunds.map(r => r.id), [succeeded.id])
    assert.equal((await request(pending.replace(draft2.id, draft.id), 200, 'finance')).count, 0)
    assert.equal((await request(pending + '-absent', 200, 'finance')).count, 0)
    assert.deepEqual(await request(refunds + '?limit=1&offset=2', 200, 'finance'), { refunds: [], count: 2, limit: 1, offset: 2 })
    await request(refunds + '?offset=-1', 400, 'finance')
    await request(refunds + '?status=refunded', 400, 'finance')
    await request(close, 409, 'order-admin', {reason: 'Merchant evidence'})
    await pg.query("UPDATE d4u_custom_refund SET created_at=now()-interval '6 hours', provider_refund_id='reference' WHERE id=$1", [held.id])
    const eligible = async () => (await request(pending, 200, 'finance')).refunds[0].can_admin_close
    assert.equal(await eligible(), false)
    await pg.query(`UPDATE d4u_custom_refund SET provider_refund_id=NULL,
      metadata_json=jsonb_build_object('lease_until',now()+interval '1 minute','lease_token','private-lease') WHERE id=$1`, [held.id])
    assert.equal(await eligible(), false)
    await pg.query("UPDATE d4u_custom_refund SET metadata_json='{}' WHERE id=$1", [held.id])
    assert.equal(await eligible(), true)
    await request(close,403,'employee',{reason:'Merchant evidence'})
    await request(close,403,'finance',{reason:'Merchant evidence'})
    await request(close,400,'admin',{reason:' '})
    const reason = 'Merchant confirmed refund was never executed'
    assert.equal((await request(close,200,'order-admin',{reason})).status,'failed')
    assert.deepEqual(await trancheAmounts(), [50, 0, 50])
    const closed = await request(refunds + '?status=failed', 200, 'finance')
    assert.equal(closed.count, 1)
    const [row] = closed.refunds
    assert.deepEqual([row.id, row.can_admin_close, row.closed_by, row.closure_reason], [held.id, false, 'order-admin', reason])
    assert.equal(Date.parse(row.closed_at), Date.parse(row.completed_at))
    assert.doesNotMatch(JSON.stringify(row), /metadata_json|lease_token|lease_until|idempotency_key/)
  })
  psp.calls.refundHttpStatus = 0

  const tokenCard = await request('/admin/payment-cards',201,'employee',{items:[{custom_order_id:draft2.id,amount_cents:200}]})
  const tokenSession = '/store/payment-cards/'+tokenCard.access_token+'/payment-intents'
  assert.equal(redactWooUrl(tokenSession),'/store/payment-cards/[REDACTED]/payment-intents')
  await request(tokenSession,400,undefined,{...sessionBody,approved_refund_cents:100})
  const cardRequest = {payment_provider:'ocean_applepay',idempotency_key:'ocean',return_path:'/pay/callback?target=card&ref=ref_456'}
  for (const invalidAddress of [{...billing,province:''}, {...billing,last_name:'x'.repeat(51)}]) {
    const response = await request(tokenSession,400,undefined,{...cardRequest,billing_address:invalidAddress})
    assert.equal(response.code, 'INVALID_INTENT')
  }
  const cardIntent = await request(tokenSession,201,undefined,{...cardRequest,billing_address:billing})
  assert.equal(cardIntent.session.fields.backUrl, origin + '/pay/callback?target=card&ref=' + cardIntent.return_ref)
  assert.ok(!JSON.stringify(cardIntent).includes(tokenCard.access_token))
  const cardCapture = tokenSession + '/' + cardIntent.id + '/capture'
  await request(store+'/payment-intents/'+cardIntent.id+'/capture',401,undefined,{})
  await request(store+'/payment-intents/'+cardIntent.id+'/capture',404,'cus_a',{})
  await request(cardCapture.replace(tokenCard.access_token,'wrong'),404,undefined,{})
  await request('/admin/payment-cards/'+tokenCard.id+'/cancel',200,'employee',{})
  const oceanEvent = psp.oceanNotice(cardIntent.session.fields,'OP-http')
  const oceanHook = (body:Row) => fetch(base+'/webhooks/oceanpayment',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  const invalidHook = async (body:Row) => {
    const response = await oceanHook(body)
    assert.equal(response.status,400)
    return response.text()
  }
  const unknown = await invalidHook({...oceanEvent.body,order_number:'d4u_ci_00000000-0000-0000-0000-000000000000'})
  assert.deepEqual(await invalidHook({...oceanEvent.body,order_number:session.intent_no}),unknown)
  assert.deepEqual(await invalidHook({...oceanEvent.body,signValue:'bad'}),unknown)
  await pg.query("UPDATE d4u_custom_payment_intent SET provider_session_id=NULL WHERE id=$1",[cardIntent.id])
  assert.deepEqual(await invalidHook({...oceanEvent.body,signValue:'bad'}),unknown)
  const ack = async (body:Row) => {
    const response = await oceanHook(body)
    assert.equal(response.status,200)
    assert.equal(await response.text(),'receive-ok')
  }
  await ack(psp.oceanNotice(cardIntent.session.fields,'OP-http',{payment_status:'0'}).body)
  await ack(psp.oceanNotice(cardIntent.session.fields,'OP-http',{notice_type:'non_transaction',payment_status:'',payment_id:''}).body)
  assert.equal((await pg.query<Row>('SELECT provider_payment_id FROM d4u_custom_payment_intent WHERE id=$1',[cardIntent.id])).rows[0].provider_payment_id,null)
  await ack(oceanEvent.body)
  await ack(oceanEvent.body)
  assert.equal((await request(cardCapture,409,undefined ,{})).code,'UNALLOCATED_NEEDS_REFUND')
  const exceptions = await request(intents+'?status=unallocated_needs_refund&payment_card_id='+tokenCard.id,200,'finance')
  assert.deepEqual(exceptions.payment_intents.map(i=>i.id),[cardIntent.id])
  const correction = {idempotency_key:'correct',amount_cents:200,reason:'Card cancelled'}
  await request(intents+'/'+cardIntent.id+'/refund',403,'employee',correction)
  assert.equal((await request(intents+'/'+cardIntent.id+'/refund',200,'finance',correction)).status,'pending')
  assert.equal((await request(intents+'/'+cardIntent.id+'/refund',200,'finance',correction)).status,'succeeded')
  await ack(oceanEvent.body)
  assert.equal((await request(cardCapture,409,undefined ,{})).code,'CAPTURE_REFUNDED')
  const outbox = admin+'/outbox'
  const events = await request(outbox+'?delivery_channel=webhook&aggregate_id='+cardIntent.id+'&event_type=custom_payment_intent.unallocated_needs_refund&status=pending',200,'finance')
  assert.equal(events.events.length,1)
  await t.test('Finance pagination retains filtered snapshot counts past the last row', async t => {
    const snapshot = t.mock.method(rt.reader, 'snapshot')
    t.mock.method(rt.reader, 'query', () => assert.fail('Unscoped read outside the page snapshot'))
    for (const [path, field, count] of [[intents, 'payment_intents', 3], [outbox + '?delivery_channel=webhook&aggregate_id=' + cardIntent.id +
      '&event_type=custom_payment_intent.unallocated_needs_refund', 'events', 1]] as const) {
      const query = path + (path.includes('?') ? '&' : '?') + 'limit=1&offset='
      const first = await request(query + '0', 200, 'finance')
      assert.deepEqual([first[field].length, first.count, first.limit, first.offset], [1, count, 1, 0])
      assert.deepEqual(await request(query + count, 200, 'finance'), { [field]: [], count, limit: 1, offset: count })
    }
    assert.equal(snapshot.mock.callCount(), 4)
  })
  const event = events.events[0].id
  await pg.query("UPDATE d4u_custom_outbox_event SET status='dead_letter' WHERE id=$1",[event])
  await request(outbox+'/'+event+'/retry',403,'finance',{})
  assert.equal((await request(outbox+'/'+event+'/retry',200,'admin',{})).status,'pending')
  await t.test('Customer and staff decisions release paid stages, and staff ship and complete by number or ID', async () => {
    const order = await request(admin, 201, 'employee', { title: 'Ring', product_total_cents: 10000,
      customer_id: 'cus_a', customer_email: 'a@example.test', note: 'private-note' })
    const byId = admin + '/' + order.id, byNumber = admin + '/' + order.order_no, customer = store + '/' + order.id
    const shipment = { shipping_carrier: ' Courier ', tracking_number: ' Track-1 ', tracking_url: 'https://tracking.example/1',
      shipping_note: 'private-shipping-note', shipped_by: 'forged' }
    const approved = { decision: 'approved' }
    const artifact = async (stage: number) => (await request(byNumber + '/artifacts', 201, 'employee', {
      stage, kind: 'other', title: 'Design', url: 'https://example.test/image', notes: 'private-artifact' })).id
    const reviewPath = (id: string) => '/artifacts/' + id + '/review'
    const first = reviewPath(await artifact(1))
    await request(byId + '/ship', 403, 'viewer', shipment)
    assert.equal((await request(byId + '/ship', 409, 'employee', shipment)).code, 'ORDER_NOT_READY_TO_SHIP')
    assert.equal((await request(byNumber + '/complete', 409, 'employee', {})).code, 'ORDER_NOT_SHIPPED')
    await request(customer + first, 409, 'cus_a', approved)
    await request(byNumber + '/payments', 200, 'finance', { note: 'private-payment', amount_cents: 10000, idempotency_key: 'full' })
    await request(customer + first, 401, undefined, approved, 'POST', true)
    await request(customer + first, 404, 'cus_other', approved)
    await request(store + '/' + order.order_no + first, 404, 'cus_a', approved)
    await request(customer + first, 400, 'cus_a', { ...approved, reviewed_by: 'forged', review_channel: 'staff_proxy' })
    await request(customer + reviewPath('missing'), 404, 'cus_a', approved)
    await request(customer + first, 400, 'cus_a', { decision: 'revision_requested' })
    const rejected = await request(customer + first, 200, 'cus_a', { decision: 'revision_requested', review_note: 'Resize' })
    assert.equal(rejected.artifact.review_status, 'revision_requested')
    assert.equal(rejected.order.current_stage, 1)
    assert.equal((await request(customer + first, 409, 'cus_a', approved)).code, 'ARTIFACT_ALREADY_REVIEWED')
    const replacement = reviewPath(await artifact(1))
    await request(byNumber + replacement, 422, 'employee', approved)
    const second = await request(byNumber + replacement, 200, 'employee', { ...approved, review_note: 'private-proof', reviewed_by: 'forged' })
    assert.equal(second.artifact.reviewed_by, 'employee')
    assert.equal(second.artifact.review_channel, 'staff_proxy')
    assert.equal(second.order.current_stage, 2)
    const third = await request(customer + reviewPath(await artifact(2)), 200, 'cus_a', approved)
    assert.equal(third.artifact.review_channel, 'customer_self')
    assert.equal(third.order.current_stage, 3)
    assert.doesNotMatch(JSON.stringify(third), /private-|staff_id|reviewed_by|review_json|spec_json/)
    const final = await request(customer + reviewPath(await artifact(3)), 200, 'cus_a', approved)
    assert.equal(final.order.current_stage, 4)
    assert.equal(final.can_ship, false) // production completed, address not yet verified
    await request(byId + '/quote-revisions', 200, 'employee', { new_product_total_cents: 10100, revision_reason: 'Upgrade',
      customer_acknowledged:true,crm_message_ref:'reviewed' })
    const blocked = await request(byId + '/ship', 409, 'employee', shipment)
    assert.equal(blocked.code, 'FINAL_PAYMENT_REQUIRED_BEFORE_SHIP')
    assert.deepEqual(blocked.details, { shortfall_cents: 100 })
    const detail = await request(byId, 200, 'employee')
    assert.equal(detail.order.current_stage, 4)
    for (const view of [detail, detail.progress, await request(customer, 200, 'cus_a')]) {
      assert.equal(view.can_ship, false)
      assert.equal(view.ship_blocked_reason, blocked.code)
    }
    await request(byId + '/payments', 200, 'finance', { note: 'Final balance', amount_cents: 100, idempotency_key: 'balance' })
    assert.equal((await request(byId, 200, 'employee')).progress.can_ship, false)
    const last = reviewPath(await artifact(4))
    await pg.query("UPDATE fixture_native_order SET verified=true WHERE id=$1",['order_'+order.id])
    const bills='/admin/shipping-fee-bills'
    const input={source_order_type:'custom_order',source_order_id:order.id,source_order_no:order.order_no,
      customer_email:'A@example.test',requested_shipping_method:'Express',amount_cents:1250}
    await request(bills,404,'employee',{...input,source_order_id:'missing'})
    const {bill}=await request(bills,201,'employee',input)
    const {bill:secondBill}=await request(bills,201,'employee',input)
    const warning=await request(byNumber+'/ship',409,'employee',shipment)
    assert.equal(warning.code,'UNPAID_SHIPPING_BILL_WARNING')
    assert.deepEqual(warning.unpaid_shipping_bills.map(b=>b.id),[bill.id,secondBill.id].sort())
    const override={...shipment,force_ship_with_unpaid_shipping_bill:true,force_ship_reason:'  Customer promise  '}
    for (const reason of ['', '  ', 'X'.repeat(501)]) await request(byId+'/ship',409,'employee',{...override,force_ship_reason:reason})
    await request(byId+'/ship',409,'employee',{...override,expected_version:1})
    assert.equal((await request(bills+'/'+bill.id,200,'employee')).bill.override_ship_audit_json,null)
    const shipped = (await request(byNumber + '/ship', 200, 'employee', override)).order
    for (const id of [bill.id,secondBill.id]) {
      const updated=(await request(bills+'/'+id,200,'employee')).bill
      assert.equal(updated.status,'unpaid')
      assert.deepEqual(updated.override_ship_audit_json.map(a=>[a.staff_id,a.action,a.reason]),[['employee','ship','Customer promise']])
    }
    assert.equal(shipped.shipped_by, 'employee')
    assert.equal(shipped.status, 'shipped')
    assert.equal(shipped.shipping_carrier, 'Courier')
    assert.equal((await request(byId + '/ship', 409, 'employee', { ...shipment, expected_version: 1 })).code, 'ORDER_ALREADY_SHIPPED')
    for (const status of ['shipped','completed']) {
      await request(byId + '/quote-revisions', 409, 'employee', { new_product_total_cents: 12000, revision_reason: 'Change' })
      await request(byId + '/advance-stage', 409, 'employee', { target_stage: 2 })
      await request(byId + '/cancel', 409, 'finance', { reason: 'Stop' })
      await request('/admin/payment-cards', 409, 'employee', { items: [{ custom_order_id: order.id, amount_cents: 1 }] })
      await request(customer + '/payment-intents', 409, 'cus_a', { payment_provider: 'paypal_ppcp', amount_cents: 1, idempotency_key: status })
      await request(customer + last, 409, 'cus_a', approved)
      const views = [(await request(byId, 200, 'employee')).order, (await request(customer, 200, 'cus_a')).order]
      for (const [path, who] of [[admin, 'employee'], [store, 'cus_a']]) {
        const list = (await request(path + '?limit=100', 200, who)).orders
        views.push(list.find(row => row.id === order.id))
      }
      for (const view of views) {
        assert.deepEqual([view.status, view.tracking_number, view.shipping_carrier, view.tracking_url, view.shipped_at],
          [status, 'Track-1', 'Courier', shipment.tracking_url, shipped.shipped_at])
        assert.equal(Boolean(view.completed_at), status === 'completed')
      }
      for (const view of [views[1], views[3]]) assert.doesNotMatch(JSON.stringify(view), /private-|shipped_by|completed_by|completion_note/)
      if (status === 'shipped') {
        const result = await request(byId + '/complete', 200, 'manager', { completion_note: 'private-completion' })
        assert.equal(result.order.completed_by, 'manager')
      }
    }
    assert.equal((await request(byNumber + '/ship', 409, 'employee', shipment)).code, 'ORDER_ALREADY_COMPLETED')
    assert.equal((await request(byNumber + '/complete', 409, 'manager', {})).code, 'ORDER_ALREADY_COMPLETED')
    for (const channel of ['webhook','amqp','customer_email']) {
      const tasks = await request(outbox + '?delivery_channel=' + channel + '&aggregate_id=' + order.id, 200, 'finance')
      assert.ok(tasks.count > 0)
      assert.ok(tasks.events.every(row => row.delivery_channel === channel && !row.payload_json))
      const id = tasks.events[0].id
      await pg.query("UPDATE d4u_custom_outbox_event SET status='dead_letter' WHERE id=$1", [id])
      await request(outbox + '/' + id + '/replay', 403, 'finance', {})
      assert.equal((await request(outbox + '/' + id + '/replay', 200, 'admin', {})).status, 'pending')
    }
  })

  await t.test('standalone shipping checkout, billing filters, refund roles and stale card selection',async()=>{
    const path='/admin/shipping-fee-bills', issue='/admin/payment-cards'
    const input={source_order_type:'legacy_order',source_order_no:' WC-930 ',customer_email:'Legacy@Example.test',
      original_shipping_method:'Free',requested_shipping_method:' Insured ',amount_cents:1750,note:'private-staff-note',
      shipping_address_json:{street:'private-address'}}
    await request(path,401)
    const {bill}=await request(path,201,'viewer',input)
    assert.equal(bill.customer_email,'legacy@example.test')
    assert.equal(bill.created_by_staff_id,'viewer')
    assert.equal(bill.source_order_id,null)
    const page=await request(path+'?q=wc-93&status=unpaid&source_order_type=legacy_order&source_order_no=WC-930&customer_email=LEGACY%40example.test&limit=1&offset=0',200,'employee')
    assert.deepEqual(page,{bills:[bill],count:1,limit:1,offset:0})
    await request(path+'?limit=101',400,'employee')
    const item={item_type:'shipping_fee_bill',shipping_fee_bill_id:bill.id}
    await request(issue,404,'employee',{items:[{shipping_fee_bill_id:'missing'}]})
    await request(issue,409,'employee',{items:[item],customer_email:'other@example.test'})
    for (const bad of [{items:[item,item]},{items:[{...item,custom_order_id:'x'}]},{items:[item],currency_code:'eur'},
      {items:[{...item,amount_cents:1}]},{items:[{...item,amount_cents:1750,suggested_amount_cents:123}]}])
      await request(issue,400,'employee',bad)
    const {bill:other}=await request(path,201,'employee',input)
    const card=await request(issue,201,'employee',{items:[item]})
    const mixed=await request(issue,201,'employee',{items:[item,{shipping_fee_bill_id:other.id}]})
    const store='/store/payment-cards/'+card.access_token
    const preview=await request(store,200)
    assert.equal(preview.items[0].source_order_no,'WC-930')
    assert.equal(preview.items[0].bill_no,bill.bill_no)
    assert.equal(preview.items[0].requested_shipping_method,'Insured')
    assert.equal(preview.items[0].amount_cents,1750)
    assert.doesNotMatch(JSON.stringify(preview),/private-|legacy@|customer_id|staff_id/)
    const start={payment_provider:'paypal_ppcp',idempotency_key:'pay-shipping'}
    const session=await request(store+'/payment-intents',201,undefined,start)
    const capture=await request(store+'/payment-intents/'+session.id+'/capture',200,undefined,{})
    assert.equal(capture.receipt.items[0].bill_no,bill.bill_no)
    assert.deepEqual((await request(store,200)).receipt,capture.receipt)
    const next='/store/payment-cards/'+mixed.access_token+'/payment-intents'
    assert.equal((await request(next,409,undefined,start)).code,'SHIPPING_BILL_NOT_PAYABLE')
    const optional=await request(next,201,undefined,{...start,selected_order_ids:[other.id]})
    assert.equal(optional.amount_cents,1750)
    const cancelled=await request(path+'/'+other.id+'/cancel',200,'employee',{reason:'Duplicate'})
    assert.equal(cancelled.bill.status,'cancelled')
    assert.equal((await request(next,409,undefined,{...start,selected_order_ids:[other.id]})).code,'SHIPPING_BILL_NOT_PAYABLE')
    // PayPal captured before the return, but its selected bill was cancelled.
    psp.paypalNotice(optional.session.order_id)
    const confirmLate=()=>request('/store/payment-cards/returns/confirm',200,undefined,{return_ref:optional.return_ref})
    assert.equal((await confirmLate()).status,'unallocated_needs_refund')
    assert.equal((await confirmLate()).status,'unallocated_needs_refund')
    await request(path+'/'+bill.id+'/cancel',409,'employee',{reason:'Paid'})
    const refund={amount_cents:500,idempotency_key:'partial',reason:'Discount'}
    const refundPath=path+'/'+bill.id+'/refund'
    await request(refundPath,403,'employee',refund)
    const paid=(await request(path+'/'+bill.id,200,'finance-only')).bill
    assert.equal(paid.status,'paid')
    assert.deepEqual((await request(path+'?q='+bill.bill_no,200,'finance-only')).bills,[paid])
    await request(path,403,'finance-only',input)
    await request(path+'/'+bill.id+'/cancel',403,'finance-only',{reason:'Test'})
    await request(issue,403,'finance-only',{items:[item]})
    const refunded=await request(refundPath,200,'finance-only',refund)
    assert.equal(refunded.bill.refunded_total_cents,500)
    assert.equal(refunded.bill.status,'paid')
    assert.deepEqual(await request(refundPath,200,'finance',refund),refunded)
    await request(refundPath,409,'finance',{...refund,amount_cents:1251,idempotency_key:'excess'})
    assert.equal((await request(refundPath,200,'finance',{...refund,amount_cents:1250,idempotency_key:'rest'})).bill.status,'refunded')
    await request(path+'/'+bill.id+'/cancel',409,'employee',{reason:'Refunded'})
  })

  await t.test('CRM Inbox scope, atomic identity binding, channel privacy and stateless PSP returns', async () => {
    await verifyCheckoutRoutes(request, pg, psp, rt, base)
  })

  await t.test('CRM key restricts signed invoice-staff JWTs and authenticated admin sessions', async () => {
    const key = { 'x-d4u-integration-key': 'mixed-credential-fixture' }
    process.env.CRM_INTEGRATION_SECRET = key['x-d4u-integration-key']
    const feishu = { tenant_key: 'test-tenant', open_id: 'test-staff', name: 'Invoice operator' }
    Object.assign(process.env, { FEISHU_ENABLED: 'true', FEISHU_TENANT_KEY: feishu.tenant_key, FEISHU_INVOICE_ACCESS: 'app' })
    const staff = { authorization: 'Bearer ' + sign({ actor_type: 'invoice_staff', actor_id: feishuIdentity(feishu),
      auth_provider: 'feishu', user_metadata: { feishu } }, secret) }
    const login = await fetch(base + '/fixture/staff-login', { method: 'POST',
      headers: { authorization: 'Bearer ' + sign({ actor_type: 'user', actor_id: 'admin' }, secret) } })
    assert.equal(login.status, 200)
    const session = { cookie: login.headers.get('set-cookie')!.split(';')[0] }
    const get = (path: string, status: number, headers: Record<string,string>) => request(path, status, undefined, undefined, 'GET', false, headers)
    assert.equal((await get('/store/staff/session', 200, staff)).user.name, feishu.name)
    assert.equal((await get('/admin/staff-access/me', 200, session)).grant.super_admin, true)
    for (const headers of [{ ...staff, ...key }, { ...session, ...key }])
      assert.equal((await get('/store/staff/invoices', 403, headers)).code, 'CRM_SCOPE_FORBIDDEN')
    for (const path of ['/admin/invoices', '/admin/custom-orders/refunds']) {
      assert.equal((await get(path, 403, { ...session, ...key })).code, 'CRM_SCOPE_FORBIDDEN')
      assert.equal((await request(path, 403, 'admin', undefined, 'GET', false, key)).code, 'CRM_SCOPE_FORBIDDEN')
    }
    for (const path of ['/admin/orders', '/admin/invoices', '/store/staff/invoices']) {
      const response = await fetch(base + path, { headers: key })
      assert.equal(response.status, 403)
      assert.equal((await response.json() as Row).code, 'CRM_SCOPE_FORBIDDEN')
    }
  })

  const commandOrder=await commandDraft({product_total_cents:200000,shipping_fee_cents:5000})
  const first=await commandDeposit(commandOrder.id,10000,'oc-first')
  await nativeReadFixture(pg)
  await linkPromotions(pg)
  await t.test('order actions require authenticated ownership and live staff capabilities, replay before version check',async()=>{
    const path='/order-center/orders/'+first.medusa_order_id
    const admin='/admin'+path,store='/store'+path
    const native=first.medusa_order_id!
    for (const url of ['/admin/orders/'+native+'/cancel','/admin/orders/'+native+'/fulfillments',
      '/admin/orders/'+native+'/credit-lines','/admin/orders/'+native,'/admin/orders/'+native+'/payment-sessions/authorize',
      '/admin/orders/batch','/admin/payment-collections','/admin/order-edits','/admin/returns','/admin/fulfillments']) {
      const result=await request(url,409,'admin',url.endsWith('batch')?{ids:['ordinary',native]}:{order_id:native})
      assert.equal(result.code,'ORDER_ACTION_CONFLICT')
    }
    await request('/store/orders/'+native+'/transfer/request',409,'cus_a',{})
    await request('/admin/orders/ordinary',409,'admin',{metadata:{custom_order_id:'co_1'}})
    const {order}=await request(admin,200,'employee')
    assert.equal(order.amounts.total_minor,205000)
    const payment={idempotency_key:'next',action:'record_payment',amount_minor:40000,currency_code:'usd',
      reference:'bank-2',reason:'deposit',version:order.version}
    await request(store+'/actions',401,undefined,payment)
    await request(store+'/actions',404,'cus_b',payment)
    await request(store+'/actions',403,'cus_a',payment)
    await request(admin+'/actions',403,'employee',payment)
    await request(admin+'/actions',403,'viewer',payment)
    await request(admin+'/actions',403,'admin',payment,'POST',false,{'x-d4u-integration-key':'mixed-credential-fixture'})
    await request(admin+'/actions',400,'finance',{...payment,approved:true})
    await request(admin+'/actions',409,'finance',{...payment,amount_minor:200000})
    delete process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED
    assert.equal((await request(admin+'/actions',403,'finance',payment)).code,'TRANSITION_MANAGED_BY_FLOW')
    assert.equal((await request(admin+'/actions',403,'employee',{action:'propose_quote',product_minor:220000,
      shipping_minor:5000,version:order.version,reason:'resize',idempotency_key:'offer'})).code,'TRANSITION_MANAGED_BY_FLOW')
    process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
    const applied=await request(admin+'/actions',200,'finance',payment)
    assert.deepEqual(await request(admin+'/actions',200,'finance',payment),applied)
    await request(admin+'/actions',409,'finance',{...payment,amount_minor:1})
    await request(admin+'/actions',409,'finance',{...payment,idempotency_key:'stale'})
    const paid=(await request(store,200,'cus_a')).order
    assert.equal(paid.amounts.net_minor,50000)
    await request(admin+'/actions',200,'employee',{action:'propose_quote',product_minor:220000,shipping_minor:5000,
      version:paid.version,reason:'resize',idempotency_key:'offer'})
    const pending=(await request(store,200,'cus_a')).order
    assert.equal(pending.amounts.total_minor,205000)
    assert.ok(!pending.allowed_actions.includes('pay'))
    assert.equal(pending.custom.pending_quote.product_minor,220000)
    const confirm={action:'confirm_quote',revision:1,idempotency_key:'confirm',version:pending.version}
    await request(store+'/actions',404,'cus_b',confirm)
    await request(admin+'/actions',409,'employee',confirm)
    const receipt=await request(store+'/actions',200,'cus_a',confirm)
    assert.deepEqual(await request(store+'/actions',200,'cus_a',confirm),receipt)
    assert.equal((await request(store,200,'cus_a')).order.amounts.total_minor,225000)
    assert.doesNotMatch(JSON.stringify(receipt),/example.test|bank-2|secret|address|finance/)
  })
  await t.test('order center router enforces bearer ownership and employee scopes before counting', async () => {
    const storePath = '/store/order-center/orders', adminPath = '/admin/order-center/orders'
    await request(storePath,401)
    await request(storePath,401,undefined,undefined,'GET',true)
    await request(storePath+'?customer_id=cus_b',400,'cus_a')
    for (const invalid of ['%00','%7F','%20','a%2Fb','a%5Cb','x'.repeat(129)]) {
      for (const [path,actor] of [[storePath,'cus_a'],[adminPath,'viewer']]) {
        const response = await request(path+'/'+invalid,400,actor)
        assert.equal(response.code,'INVALID_ORDER_QUERY')
      }
    }
    await request(storePath+'/bill',404,'cus_a')
    await request(storePath+'/ordinary',404,'cus_b')
    const own = await request(storePath+'?order_kind=standard',200,'cus_a')
    assert.equal(own.count,1)
    assert.equal(own.totals[0].net_minor,39900)
    const result = await request(storePath+'/ordinary',200,'cus_a')
    assert.equal(result.order.version,own.orders[0].version)
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|review_reasons|finance|aliases|example.test/)
    const viewer = await request(adminPath,200,'viewer')
    assert.equal(viewer.count,2)
    assert.equal(viewer.totals[0].captured_minor,39900)
    await request(adminPath+'/bill',404,'viewer')
    await request(adminPath+'/ordinary',404,'finance')
    const custom = await request(adminPath+'?limit=1',200,'employee')
    assert.ok(custom.count>0)
    const orderPath = adminPath+'/'+custom.orders[0].order_id
    await request(orderPath,404,'viewer')
    assert.equal((await request(orderPath,200,'employee')).order.finance,undefined)
    assert.ok((await request(orderPath,200,'finance')).order.aliases.length>1)
    assert.equal((await request(adminPath+'/bill',200,'admin')).order.finance.refundable_minor,15000)
    for (const path of [adminPath,storePath]) {
      const forbidden = await request(path,403,'admin',undefined,'GET',false,{ 'x-d4u-integration-key':'mixed-credential-fixture' })
      assert.equal(forbidden.code,'CRM_SCOPE_FORBIDDEN')
    }
    const report = await request('/admin/order-management?source=medusa',200,'viewer')
    assert.ok(report.orders.every(o=>!o.id.startsWith('order_co_')))
    await pg.exec('ALTER TABLE pg_temp.capture RENAME TO unavailable_capture')
    try {
      assert.deepEqual(await request(storePath,503,'cus_a'),{
        code:'ORDER_SOURCE_UNAVAILABLE',message:'Orders require reconciliation',
      })
    } finally {
      await pg.exec('ALTER TABLE pg_temp.unavailable_capture RENAME TO capture')
    }
  })

  await t.test('Headless customer account API', t => accountRoutes(t, pg, services, base, secret, account))

  await t.test('471 • wallet dispatch checks the return reference, limits JSON to 2 KiB and throttles anonymous requests',async t=>{
    process.env.OCEAN_APPLEPAY_MODE='embedded'
    const order=await commandDraft()
    const card=await commandCard([{custom_order_id:order.id,amount_cents:10000}])
    const path='/store/payment-cards/'+card.access_token+'/payment-intents'
    const wallet=await request(path,201,undefined,{
      payment_provider:'ocean_applepay',ocean_applepay_mode:'embedded',defer_wallet:true,terms_accepted:true,
      idempotency_key:'wallet-dispatch',contact_version:1,email:'payer@example.test',same_address:true,
      shipping_address:{first_name:'Casey',last_name:'Lee',address_1:'1 Main St',city:'Seattle',
        province:'WA',country_code:'us',postal_code:'98101',phone:'2065550100'},
    })
    assert.equal(wallet.session.deferred,true)
    assert.equal(wallet.session.fields.signValue,undefined)
    const dispatch=path+'/'+wallet.id+'/dispatch'
    const post=(body:string)=>fetch(base+dispatch,{method:'POST',body,
      headers:{'content-type':'application/json','x-publishable-api-key':'pk_test'}})
    const payload=JSON.stringify({return_ref:wallet.return_ref})
    // Other status/return tests share this IP budget. Start a deterministic fresh window.
    let now=Date.now()+61000
    t.mock.method(Date,'now',()=>now)
    const oversized=await post(payload.padEnd(2049))
    assert.equal(oversized.status,413)
    await oversized.body?.cancel()
    await request(dispatch,404,undefined,{return_ref:'x'+wallet.return_ref.slice(1)})
    const issued=await post(payload.padEnd(2048))
    assert.equal(issued.status,200)
    assert.equal(issued.headers.get('cache-control'),'no-store')
    assert.equal(issued.headers.get('referrer-policy'),'no-referrer')
    assert.match((await issued.json() as Row).signValue,/^[0-9a-f]{64}$/i)
    await request(dispatch,409,undefined,{return_ref:wallet.return_ref})

    // Three requests reached the limiter. The oversized JSON was rejected before dispatch.
    for (let n=3;n<30;n++) await request(dispatch,404,undefined,{return_ref:'wrong-'+n})
    const throttled=await post(payload)
    assert.equal(throttled.status,429)
    assert.equal(throttled.headers.get('retry-after'),'60')
    assert.equal((await throttled.json() as Row).code,'RATE_LIMITED')
    now+=60000
    await request(dispatch,409,undefined,{return_ref:wallet.return_ref})
  })

})

test('Staff card settlement replays the original receipt for empty and whitespace-only notes', async t => {
  const { rt, pg, draft, card } = await fixture()
  t.after(() => pg.close())
  const order = await draft()
  const issued = await card([{ custom_order_id: order.id, amount_cents: 500 }])
  const settle = (note?: string) => settleCombinedPaymentCard(rt, {
    id: issued.id, actor: finance, body: { idempotency_key: 'card-note', provider_transaction_id: 'transfer-1', note },
  })
  const receipt = await settle()
  for (const note of ['', '   ']) assert.deepEqual(await settle(note), receipt)
  await assert.rejects(settle('different note'), { httpStatus: 409 })
})

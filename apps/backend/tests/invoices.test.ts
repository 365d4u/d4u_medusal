import { test } from "node:test"
import assert from "node:assert/strict"
import { PGlite } from "@electric-sql/pglite"
import { Modules } from "@medusajs/framework/utils"
import { eventSchemaV8 } from '../src/modules/customization/schema-events-v8'
import { beginInvoicePayment, validateInvoice, cleanInvoiceAddress, invoiceShortKey, invoicePayPath, validInvoiceKey,
  invoicePaymentChoice, assertInvoiceChoice, currentInvoiceSession, validateInvoiceProvider, OCEAN_INVOICE_PROVIDERS,
  invoiceReturnToken, invoiceUnifiedToken, invoiceCompatKey, invoiceView, invoiceOrderSnapshot, invoiceStatus } from '../src/lib/invoices'
import { database, paymentReturnUrl } from "../src/modules/payment-shared/security"
import { redactWooUrl } from '../src/lib/woocommerce-logging'
import { legacyInstallments } from '../src/lib/payment-policy'
test('only archived Woo USD invoices in the legacy number range qualify for the installment exception', () => {
  const legacy = {created_by:'api:woo-bill',display_id:100123,currency_code:'usd'}
  assert.equal(legacyInstallments(legacy),true)
  for (const change of [{created_by:'staff'},{display_id:99999},{display_id:200000},{currency_code:'cad'}])
    assert.equal(legacyInstallments({...legacy,...change}),false)
})

test('Invoice amount is calculated from validated line items, ignoring supplied totals',()=>{
  const invoice=validateInvoice({items:[{title:'Custom deposit',quantity:3,unit_price:'0.10'},{title:'Delivery',quantity:1,unit_price:'0.20'}],amount:0.01})
  assert.equal(invoice.amount,.5)
  for(const item of [{title:'Bad',quantity:-1,unit_price:1},{title:'Bad',quantity:1.5,unit_price:1},{title:'Bad',quantity:1,unit_price:'0.001'},{title:'Bad',quantity:1,unit_price:0}])assert.throws(()=>validateInvoice({items:[item]}))
})
test('Invoice address validates required fields and normalizes country',()=>{
  assert.throws(()=>cleanInvoiceAddress({country_code:'US'}))
  const address={first_name:'Test',last_name:'Buyer',address_1:'1 Main St',city:'San Jose',country_code:'US',phone:'+12025552345'}
  assert.equal(cleanInvoiceAddress({...address,province:'CA',postal_code:'95110'}).country_code,'us')
  for (const country_code of ['US','ca']) {
    assert.throws(()=>cleanInvoiceAddress({...address,country_code,province:'  ',postal_code:'12345'}))
    assert.throws(()=>cleanInvoiceAddress({...address,country_code,province:'CA',postal_code:'  '}))
  }
  assert.equal(cleanInvoiceAddress({...address,country_code:'HK'}).country_code,'hk')
  assert.throws(()=>cleanInvoiceAddress({...address,country_code:'HK',phone:{}}))
})
test('Payment return paths remain on this store and cannot redirect to another origin',()=>{
  const base='https://store.example.invalid',path='/checkout/order-pay/200000/?pay_for_order=true&key='+'a'.repeat(64)+'&payment_return=1'
  assert.equal(paymentReturnUrl(base,path,'/checkout/'),base+path)
  const pay=invoicePayPath({display_id:200005,token:'b'.repeat(64)})
  assert.equal(paymentReturnUrl(base+'/',pay,'/checkout/'),base+pay)
  for(const path of [pay,pay+'?payment_return=1','/payit/200005/mo_abc1234?payment_return=1'])assert.equal(paymentReturnUrl(base,path,'/checkout/'),base+path)
  for(const path of ['https://attacker.invalid/','//attacker.invalid/','/\\attacker.invalid/','javascript:alert(1)',pay+'?redirect=https://attacker.invalid',pay+'\n',pay+'/../',pay.slice(0,-1),pay+'?payment_return=1&next=/','/pay/'+'A'.repeat(43)])assert.equal(paymentReturnUrl(base,path,'/checkout/'),base+'/checkout/')
})

test('Unified invoice token matches the v1 digest vector, binds both ID and secret and retains legacy access',()=>{
  const record={display_id:200005,token:'a'.repeat(64)},key=invoiceShortKey(record.token)
  assert.match(key,/^mo_[a-z0-9]{7}$/)
  assert.equal(key.length,10)
  const token='inv_4abp.dlltXvAz9fcGwy6rU7fxZTE-'
  assert.equal(invoiceUnifiedToken(record),token)
  assert.equal(invoiceUnifiedToken({...record,display_id:'200005'}),token)
  for (const display_id of ['0200005','0x10',0,-1,1.5,Number.MAX_SAFE_INTEGER+1])
    assert.throws(() => invoiceUnifiedToken({...record,display_id}), {type:'not_found'})
  assert.equal(invoicePayPath(record),'/pay/'+token)
  assert.ok(validInvoiceKey(record,token))
  assert.ok(validInvoiceKey(record,invoiceCompatKey(record.token)))
  assert.equal(validInvoiceKey({...record,display_id:200006},token),false)
  assert.equal(validInvoiceKey({...record,token:'b'.repeat(64)},token),false)
  assert.equal(validInvoiceKey(record,token.replace('4abp','04abp')),false)
  assert.equal(redactWooUrl('/store/invoices/by-token/'+token+'/payment'),'/store/invoices/by-token/[REDACTED]/payment')
  assert.equal(redactWooUrl('/pay/'+token),'/pay/[REDACTED]')
  assert.equal(invoiceShortKey(record.token),key)
  assert.ok(validInvoiceKey(record,key))
  assert.ok(validInvoiceKey(record,record.token))
  for(const other of ['',key.slice(1),key+'a','mo_abc_def','mo_abc-def','wc_order_32e234','!'.repeat(15),invoiceShortKey('b'.repeat(64)),'b'.repeat(64)])assert.equal(validInvoiceKey(record,other),false)
})

test('Admin and public invoice views share a canonical path without exposing the original invoice key',t=>{
  const record={display_id:200005,token:'a'.repeat(64),amount:30,currency_code:'usd'}
  const order={items:[],payment_collections:[]}
  const prior=process.env.STOREFRONT_URL
  t.after(()=>{if(prior===undefined) delete process.env.STOREFRONT_URL; else process.env.STOREFRONT_URL=prior})
  process.env.STOREFRONT_URL='https://store.example.test/'
  const view=invoiceView(record,order),admin=invoiceView(record,order,true)
  assert.equal(admin.payment_url,'https://store.example.test/payit/200005/'+invoiceCompatKey(record.token))
  assert.equal(view.payment_path,invoicePayPath(record))
  assert.equal(view.payment_path,admin.payment_path)
  assert.equal(view.payment_url,undefined)
  assert.equal(JSON.stringify(view).includes(record.token),false)
})


test('Switching invalidates old pages even when switching back to the same provider',()=>{
 const order={payment_collections:[{payment_sessions:[{provider_id:'pp_paypal_paypal',status:'pending'}]}]}
 const original=invoicePaymentChoice({},order)
 assert.deepEqual(original,{provider_id:'pp_paypal_paypal',version:0})
 assert.doesNotThrow(()=>assertInvoiceChoice(original,{provider_id:original.provider_id,payment_version:0}))
 const switched=invoicePaymentChoice({payment_provider:'pp_oceanpayment_oceanpayment',payment_version:1},order)
 assert.throws(()=>assertInvoiceChoice(switched,{provider_id:original.provider_id,payment_version:0}),/changed/)
 assert.throws(()=>assertInvoiceChoice(switched,{provider_id:switched.provider_id}),/changed/)
 const back=invoicePaymentChoice({payment_provider:'pp_paypal_paypal',payment_version:2},order)
 assert.throws(()=>assertInvoiceChoice(back,{provider_id:original.provider_id,payment_version:0}),/changed/)
 assert.doesNotThrow(()=>assertInvoiceChoice(back,{provider_id:back.provider_id,payment_version:2}))
})

test('Reselecting keeps old card attempts for notifications but cannot reuse them for new payment',()=>{
 const old={provider_id:'pp_oceanpayment_oceanpayment',data:{invoice_payment_version:1}}
 assert.equal(currentInvoiceSession({payment_provider:'pp_oceanpayment_oceanpayment',payment_version:1},old),true)
 assert.equal(currentInvoiceSession({payment_provider:'pp_paypal_paypal',payment_version:2},old),false)
 assert.equal(currentInvoiceSession({payment_provider:'pp_oceanpayment_oceanpayment',payment_version:3},old),false)
 assert.equal(currentInvoiceSession({payment_provider:'pp_oceanpayment_oceanpayment',payment_version:3},{...old,data:{invoice_payment_version:3}}),true)
})

test('Apple Pay invoices require enablement and retain the same version protection as cards',()=>{
 const provider='pp_oceanpayment-applepay_oceanpayment'
 assert.throws(()=>validateInvoiceProvider(provider,false),/not enabled/)
 assert.doesNotThrow(()=>validateInvoiceProvider(provider,true))
 assert.ok(OCEAN_INVOICE_PROVIDERS.includes(provider))
 assert.throws(()=>validateInvoiceProvider('pp_untrusted',true),/Choose/)
 assert.equal(currentInvoiceSession({payment_provider:provider,payment_version:2},{provider_id:provider,data:{invoice_payment_version:1}}),false)
})

test('beginInvoicePayment ignores soft-deleted Ocean failure receipts when inspecting open sessions', async t => {
  const url = 'postgres://invoice-soft-delete-receipt-fixture'
  const prev = { DATABASE_URL: process.env.DATABASE_URL, OCEAN_ENABLED: process.env.OCEAN_ENABLED, OCEAN_LIMIT_ENABLED: process.env.OCEAN_LIMIT_ENABLED }
  process.env.DATABASE_URL = url
  process.env.OCEAN_ENABLED = 'true'
  process.env.OCEAN_LIMIT_ENABLED = 'false'
  const pg = new PGlite(), pool = database(url)
  await pg.exec(eventSchemaV8[0])
  await pg.exec(`CREATE TABLE "order"(id text,metadata jsonb,deleted_at timestamptz);
    INSERT INTO "order" VALUES ('order_inv_sd_1','{}',NULL);
    CREATE TABLE d4u_custom_order(medusa_order_id text);
    CREATE TABLE d4u_order_action(order_id text,business_env text,state text,action text,result jsonb)`)
  await pg.exec(`CREATE TABLE d4u_payment_gateway_evidence(session_id text,target_type text,target_ref text,allocation_status text,business_env text);
    CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,created_at timestamptz,updated_at timestamptz,deleted_at timestamptz);`)
  t.mock.method(pool, 'query', (sql: string, args?: any[]) => pg.query(sql, args))
  try {
    const record = {
      order_id: 'order_inv_sd_1',
      display_id: 200777,
      token: 'c'.repeat(64),
      payment_collection_id: 'pay_col_sd_1',
      amount: 120,
      currency_code: 'usd',
      payment_provider: 'pp_oceanpayment_oceanpayment',
      payment_version: 1,
      created_at: '2026-06-01T00:00:00Z',
    }
    await pg.query(
      `INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at,deleted_at) VALUES($1,$2,$3,now(),now(),NULL)`,
      ['inv_sd_1', 'invoice:200777', JSON.stringify(record)]
    )
    // Soft-deleted failed receipt should NOT trigger session deletion
    await pg.query(
      `INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at,deleted_at) VALUES($1,$2,$3,now(),now(),now())`,
      ['rcpt_deleted', 'ocean-receipt:payses_sd_1', JSON.stringify({ payment_status: '0' })]
    )
    const billing = { first_name: 'Test', last_name: 'Buyer', address_1: '1 Main St', address_2: '', city: 'San Jose', province: 'CA', postal_code: '95110', country_code: 'us', phone: '+12025552345' }
    const existingSession = {
      id: 'payses_sd_1',
      provider_id: 'pp_oceanpayment_oceanpayment',
      status: 'pending',
      data: { invoice_payment_version: 1, billing_address: billing, email: 'buyer@example.invalid' },
    }
    const deletedSessions: string[] = []
    const createdSessions: any[] = []
    const scope = {
      resolve: (name: string) => {
        if (name === Modules.LOCKING) return { execute: async (_k: string, fn: any) => fn() }
        if (name === 'query') return {
          graph: async () => ({
            data: [{
              id: record.order_id,
              display_id: record.display_id,
              status: 'pending',
              created_at: record.created_at,
              email: 'buyer@example.invalid',
              currency_code: 'usd',
              total: 120,
              metadata: {},
              items: [{ title: 'Item', quantity: 1, unit_price: 120 }],
              payment_collections: [{ id: record.payment_collection_id, captured_amount: 0, payment_sessions: [existingSession], payments: [] }],
            }],
          }),
        }
        if (name === Modules.PAYMENT) return {
          listPaymentSessions: async () => [existingSession],
          deletePaymentSession: async (id: string) => { deletedSessions.push(id) },
          createPaymentSession: async (_col: string, input: any) => { createdSessions.push(input); return { id: 'payses_sd_2', provider_id: input.provider_id, data: input.data } },
        }
        if (name === Modules.ORDER) return { updateOrders: async () => ({}) }
        throw new Error('Unexpected resolve: ' + name)
      },
    }
    const input = {
      provider_id: 'pp_oceanpayment_oceanpayment',
      payment_version: 1,
      email: 'buyer@example.invalid',
      same_address: true,
      shipping_address: billing,
    }
    // Soft-deleted receipt is ignored -> existing open session is reused without deletion
    const reused = await beginInvoicePayment(scope, record, input, '192.0.2.10')
    assert.equal(reused.session.id, 'payses_sd_1')
    assert.deepEqual(deletedSessions, [])
    assert.equal(createdSessions.length, 0)

    // Never reissue a stale signed form. This fixture has no verifiable
    // provider binding, so retirement must fail closed without a second debit.
    const stale=invoiceReturnToken(record,Math.floor(Date.now()/1000)-1)
    for (const path of [invoicePayPath(record),'/pay/'+stale]) {
      Object.assign(existingSession.data,{fields:{backUrl:'https://shop.invalid'+path+'?payment_return=1'}})
      await assert.rejects(beginInvoicePayment(scope,record,input,'192.0.2.10'),/Cancellation has not been confirmed/)
      assert.equal(createdSessions.length,0)
    }
    // Non-deleted failed receipt IS honored -> failed session is deleted and a new session is created
    await pg.query(
      `INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at,deleted_at) VALUES($1,$2,$3,now(),now(),NULL)`,
      ['rcpt_active', 'ocean-receipt:payses_sd_1', JSON.stringify({ payment_status: '0' })]
    )
    const recreated = await beginInvoicePayment(scope, record, input, '192.0.2.10')
    assert.deepEqual(deletedSessions, ['payses_sd_1'])
    assert.equal(recreated.session.id, 'payses_sd_2')
    assert.notEqual(recreated.session.data.cancel_path, invoicePayPath(record))
    assert.match(recreated.session.data.return_path, /^\/pay\/irt_.*\?payment_return=1$/)
    assert.equal(recreated.session.data.back_path, recreated.session.data.return_path)
  } finally {
    for (const [k, v] of Object.entries(prev)) if (v === undefined) delete process.env[k]; else process.env[k] = v
    await pg.close()
    await pool.end()
  }
})

test('Invoice snapshots read both providers through the active transaction and tolerate a minimal schema', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  const record = {order_id:'bill',display_id:17,amount:20,currency_code:'usd',token:'a'.repeat(64),payment_collection_id:'pc'}
  const sessions = [
    {id:'card',provider_id:'pp_oceanpayment_oceanpayment',status:'pending',created_at:'2026-12-02'},
    {id:'paypal',provider_id:'pp_paypal_paypal',status:'pending',created_at:'2026-12-01'},
  ]
  const scope = {resolve:()=>({graph:async()=>({data:[{
    id:'bill',status:'pending',items:[],payment_collections:[{id:'pc',payment_sessions:sessions}],
  }]})})}
  await db.exec(`
    CREATE TABLE "order"(id text,metadata jsonb,deleted_at timestamptz);
    INSERT INTO "order" VALUES ('bill','{}',NULL);
    CREATE TABLE d4u_custom_order(medusa_order_id text);
    CREATE TABLE d4u_order_action(order_id text,business_env text,state text,action text,result jsonb);
  `)
  await db.transaction(async tx => {
    const snapshot = () => invoiceOrderSnapshot(scope,record,tx)
    assert.deepEqual((await snapshot()).invoice_receipts,{})
    await tx.exec(`
      CREATE TABLE d4u_content_record(key text,payload jsonb,deleted_at timestamptz);
      INSERT INTO d4u_content_record VALUES ('ocean-receipt:card','{"payment_status":"0"}',NULL),
        ('paypal-receipt:paypal','{"status":"pending","reason":"ECHECK"}',NULL);
    `)
    const held = await snapshot()
    assert.equal(invoiceStatus(record,held),'on_hold')
    assert.equal(invoiceView(record,held).payment_reason,'echeck')
    await tx.query("UPDATE d4u_content_record SET deleted_at=now() WHERE key='paypal-receipt:paypal'")
    const failed = await snapshot()
    assert.equal(invoiceStatus(record,failed),'failed')
    assert.equal(invoiceView(record,failed).status,invoiceStatus(record,failed))
  })
})

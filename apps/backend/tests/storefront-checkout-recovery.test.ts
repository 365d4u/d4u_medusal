import { container } from '@medusajs/framework'
import { eventSchemaV8 } from '../src/modules/customization/schema-events-v8'
import { MedusaError, Modules } from '@medusajs/framework/utils'
import { approvedPayPalWebhook } from '../src/lib/paypal-approval'
import { limitPaymentReturns } from '../src/lib/payment-return-limit'
import { POST as postReturn } from '../src/api/store/checkout/attempts/return-confirm/route'
import { Migration20261223110000 as ReturnMigration } from '../src/modules/storefront-checkout/migrations/Migration20261223110000'
import { pollOceanSessions } from '../src/modules/oceanpayment/reconcile'
import { recordNativeCapture } from '../src/modules/payment-shared/native-receipts'
import { claimRecoveries, recoverStorefrontCheckouts } from '../src/modules/storefront-checkout/recovery'
import recoverJob from '../src/jobs/storefront-checkout-recovery'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { POST as postComplete } from '../src/api/store/checkout/attempts/[ref]/complete/route'
import { GET } from '../src/api/store/checkout/attempts/[ref]/route'
import { POST as postCreate } from '../src/api/store/checkout/attempts/route'
import expire from '../src/jobs/storefront-checkout-expiry'
import PayPal from '../src/modules/paypal/service'
import Ocean, { OceanApplePayProvider } from '../src/modules/oceanpayment/service'
import { assertCatalogSession } from '../src/lib/catalog-checkout'
import { database, saveStorefrontAction, seal, storefrontReturnToken, sha256 } from '../src/modules/payment-shared/security'
import { environmentConnections, encryptConnections } from '../src/lib/payment-connections'
import { postingEvidence } from '../src/modules/storefront-checkout/posting'
import { cancelCheckoutAttempt, completeAttempt, createAttempt, readAttempt } from '../src/modules/storefront-checkout/attempts'
import { cartRevision, checkoutNative } from '../src/modules/storefront-checkout/cart'
import { lostSaleHold, saleHoldUsage } from '../src/modules/storefront-checkout/holds'
import { beginStorefrontCapture, recordCheckoutReceipt } from '../src/modules/storefront-checkout/receipts'
import { validateCheckoutHolds } from '../src/modules/storefront-checkout/validation'
import { checkoutFixture, saleCart } from './storefront-fixture'

const paypal = 'pp_paypal_paypal', ocean = 'pp_oceanpayment_oceanpayment'
const secret = 'fixture-checkout-secret'

async function checkout(t: TestContext) {
  const {pg,work} = await checkoutFixture()
  t.after(()=>pg.close())
  await pg.exec(`ALTER TABLE d4u_content_record ADD created_at timestamptz DEFAULT now(),ADD updated_at timestamptz DEFAULT now();
    CREATE UNIQUE INDEX fixture_records ON d4u_content_record(key) WHERE deleted_at IS NULL`)
  const url = 'postgres://fixture-'+randomUUID()
  process.env.DATABASE_URL = url
  process.env.COOKIE_SECRET = secret
  process.env.PAYPAL_CLIENT_ID = randomUUID()
  process.env.PAYPAL_WEBHOOK_ID = 'fixture-webhook'
  process.env.CUSTOM_STOREFRONT_URL = 'https://store.example.test'
  const sql = async (query: string,args?: any[]) => ({...await pg.query(query,args),command:query==='COMMIT' ? 'COMMIT' : undefined})
  for (const key of [url,new URL(url+'?application_name=d4u_storefront_locks').href]) {
    t.mock.method(database(key),'query',sql)
    t.mock.method(database(key),'connect',async()=>({query:sql,release(){}}))
  }
  await pg.query("INSERT INTO cart VALUES ('other','channel',null)")
  const carts = {cart:saleCart(),other:saleCart('other')}
  const orders = new Map<string,any>()
  const provider = new PayPal({}, {database_url:url,session_secret:secret,storefront_url:'',runtime_config:true,
    client_id:'',client_secret:'',webhook_id:'',environment:'sandbox'})
  const gateway = {decline:false,status:'CREATED',captures:0,oauth:0,unknown:false,reads:0,verified:0,amount:'10.00',customId:'',currency:'USD'}
  t.mock.method(globalThis,'fetch',async (input: string, init: RequestInit)=>{
    const endpoint = new URL(input)
    assert.equal(endpoint.origin,'https://api-m.sandbox.paypal.com')
    if (endpoint.pathname==='/v1/oauth2/token') {
      gateway.oauth++
      return Response.json({access_token:'fixture-token',expires_in:3600})
    }
    if (endpoint.pathname==='/v1/notifications/verify-webhook-signature') {
      const payload = JSON.parse(String(init.body))
      assert.equal(payload.webhook_id,'fixture-webhook')
      gateway.verified++
      return Response.json({verification_status:payload.transmission_sig==='valid'?'SUCCESS':'FAILURE'})
    }
    if (init.method==='GET') gateway.reads++
    const [,id] = /^\/v2\/checkout\/orders\/(payses_[\w-]+)(?:\/capture)?$/.exec(endpoint.pathname)!
    const amount = {value:gateway.amount,currency_code:gateway.currency}
    if (init.method==='POST') {
      gateway.captures++
      if (gateway.decline) return Response.json({details:[{issue:'INSTRUMENT_DECLINED'}]},{status:422})
      if (gateway.unknown) throw Error('Interrupted capture response')
      gateway.status = 'COMPLETED'
    }
    return Response.json({id,status:gateway.status,purchase_units:[{custom_id:gateway.customId || id,amount,
      payments:{captures:gateway.status==='COMPLETED' ? [{id:'capture',status:'COMPLETED',amount}] : []}}]})
  })
  const workflow = {calls:0,interruptOnce:false}
  const scope:any = {resolve(key) {
    if (key===Modules.PAYMENT) return {getWebhookActionAndData:({payload})=>provider.getWebhookActionAndData(payload)}
    if (key==='query') return {graph:async ({entity,filters})=>{
      if (entity==='cart') return {data:[carts[filters.id]]}
      if (entity==='variant') return {data:[{...carts.cart.items[0].variant,id:'var',product_id:'prod',product:{sales_channels:[{id:'channel'}]}}]}
      if (entity==='order_cart') return {data:orders.has(filters.cart_id) ? [{order_id:orders.get(filters.cart_id).id}] : []}
      if (entity==='order') return {data:[...orders.values()].filter(o=>o.id===filters.id)}
      throw Error('Unexpected query '+entity)
    }}
    if (key==='logger') return {error:assert.fail}
    return {run:async (_id,{input})=>{
      workflow.calls++
      const cart = carts[input.id]
      await validateCheckoutHolds(cart,scope)
      const session = cart.payment_collection.payment_sessions[0]
      if (session.provider_id===paypal) {
        const result = await provider.authorizePayment({data:session.data})
        assert.equal(result.status,'captured')
      }
      if (workflow.interruptOnce) {
        workflow.interruptOnce = false
        throw Error('Order creation interrupted after payment')
      }
      orders.set(cart.id,{id:'ord_'+cart.id,display_id:1,total:10,status:'pending',currency_code:'usd'})
      await pg.query('INSERT INTO payment VALUES ($1,now(),null)',[session.id])
      await pg.query('INSERT INTO order_cart VALUES ($1,$2,null)',[cart.id,orders.get(cart.id).id])
    }}
  }}
  const native = {...checkoutNative(scope),policy:async()=>{},collection:async cart=>'pc_'+cart.id,
    initiate:async (cart,attempt)=>{
      const id = 'payses_'+randomUUID(), provider_id = attempt.provider_id
      const binding = {session_id:id,attempt_ref:attempt.attempt_ref,order_id:id,amount:'10.00',currency:'USD'}
      const data = {binding,seal:seal(binding,secret)}
      await pg.query("INSERT INTO payment_session VALUES ($1,$2,$3,'pending',$4,null)",[id,attempt.payment_collection_id,provider_id,data])
      await pg.query('UPDATE d4u_storefront_checkout_attempt SET payment_session_id=$2 WHERE id=$1',[attempt.id,id])
      await saveStorefrontAction(url,secret,attempt.attempt_ref,id,provider_id===paypal ?
        {kind:'paypal_redirect',approval_url:'https://www.sandbox.paypal.com/approve'} :
        {kind:'ocean_embedded',method:'Credit Card',sandbox:true,fields:{order_number:id}})
      cart.payment_collection = {id:attempt.payment_collection_id,amount:cart.total,payment_sessions:[{id,provider_id,data}]}
    }}
  const caller = {channels:['channel'],ip:'127.0.0.1'}
  const input = (cart,provider_id)=>({cart_id:cart.id,cart_revision:cartRevision(cart),provider_id})
  const start = (providerId: string,key: string,cart=carts.cart,capability?: string)=>
    createAttempt(work,native,input(cart,providerId),key,{...caller,capability},secret)
  async function request(route: typeof GET, attempt, key='', body={}, expectedStatus?: number) {
    const req:any = {body,scope,params:{ref:attempt.attempt_ref},publishable_key_context:{sales_channel_ids:caller.channels},
      get:name=>name==='x-d4u-checkout-capability' ? attempt.capability_token : key}
    const res:any = {code:200,status(code){this.code=code;return this},setHeader(){},json(value){this.value=value}}
    await route(req,res)
    if (expectedStatus !== undefined) assert.equal(res.code,expectedStatus,JSON.stringify(res.value))
    else assert.ok(res.code<300,JSON.stringify(res.value))
    return res.value
  }
  const hold = async (ref:string) => (await pg.query<any>(`SELECT h.* FROM d4u_catalog_sale_hold h JOIN d4u_storefront_checkout_attempt a
    ON h.attempt_id=a.id WHERE a.attempt_ref=$1`,[ref])).rows[0]
  async function elapse(minutes:number) {
    for (const table of ['d4u_catalog_sale_hold','d4u_storefront_checkout_attempt'])
      await pg.query(`UPDATE ${table} SET expires_at=expires_at-$1*interval '1 minute',updated_at=updated_at-$1*interval '1 minute'`,[minutes])
  }
  return {pg,work,url,scope,carts,gateway,workflow,start,request,input,hold,elapse,native,provider}
}

test('only the verified registered cart and attempt owner can rotate a lost capability',async t=>{
  const f=await checkout(t)
  const cart=Object.assign(f.carts.cart,{customer:{has_account:true},customer_id:'cus_owner'})
  const input=f.input(cart,ocean)
  const caller={channels:['channel'],actor:'cus_owner',ip:'127.0.0.1',capability:'a'.repeat(43)}
  const first=await createAttempt(f.work,f.native,input,'first',caller,secret)
  const recovered={...caller,capability:'b'.repeat(43)}
  for (const [actor,code] of [[undefined,'AUTHENTICATION_REQUIRED'],['cus_else','CART_OWNERSHIP_CONFLICT']]) {
    await assert.rejects(createAttempt(f.work,f.native,input,'recovery',{...recovered,actor},secret),{code})
  }
  const again=await createAttempt(f.work,f.native,input,'recovery',recovered,secret)
  assert.equal(again.attempt_ref,first.attempt_ref)
  assert.equal(again.safe_to_retry,false)
  await assert.rejects(readAttempt(f.work,f.native,first.attempt_ref,caller,secret),{code:'ATTEMPT_NOT_FOUND'})
  assert.equal((await readAttempt(f.work,f.native,again.attempt_ref,recovered,secret)).state,'awaiting_provider')
  assert.equal((await completeAttempt(f.work,f.native,again.attempt_ref,recovered,secret)).state,'awaiting_provider')
  cart.total += 1
  await assert.rejects(createAttempt(f.work,f.native,input,'first',{...caller,capability:undefined},secret),
    {status:409,code:'CART_CHANGED',cart_revision:cartRevision(cart)})
  const changed = await readAttempt(f.work,f.native,first.attempt_ref,recovered,secret)
  assert.equal(changed.attempt_ref,first.attempt_ref)
  assert.equal(changed.state,'verifying')
  assert.equal(changed.action,undefined)
  assert.equal((await f.pg.query('SELECT id FROM d4u_storefront_checkout_attempt')).rows.length,1)
})

for (const phase of ['awaiting_provider','initiating with session','initiating without session','verifying','captured_order_pending']) {
  test('guest exact-key replay after a cart edit reconciles ' + phase,async t=>{
    const f = await checkout(t)
    const cart = f.carts.cart
    const input = f.input(cart,ocean)
    const key = 'initial-payment'
    const noSession = phase === 'initiating without session'
    if (noSession) t.mock.method(f.native,'initiate',async()=>{})
    const first = await f.start(ocean,key)
    assert.equal(first.state,noSession ? 'initiating' : 'awaiting_provider')
    const sessionId = cart.payment_collection?.payment_sessions[0].id
    if (phase === 'initiating with session') {
      await f.pg.query("UPDATE d4u_storefront_checkout_attempt SET state='initiating',action_ciphertext=null")
    } else if (phase === 'verifying') {
      await f.pg.query('UPDATE payment_session SET deleted_at=now() WHERE id=$1',[sessionId])
    } else if (phase === 'captured_order_pending') {
      await f.pg.query('INSERT INTO payment VALUES ($1,now(),null)',[sessionId])
    }
    cart.total += 1
    const current = f.input(cart,ocean)
    assert.notEqual(current.cart_revision,input.cart_revision)
    const create = (token: string | undefined,submitKey: string,body: typeof input,status: number) =>
      f.request(postCreate,{capability_token:token},submitKey,body,status)

    for (const token of [undefined,'x'.repeat(43)]) {
      assert.deepEqual(await create(token,key,input,404),{code:'ATTEMPT_NOT_FOUND'})
    }
    assert.deepEqual(await create(first.capability_token,'new-key',input,409),
      {code:'CART_CHANGED',cart_revision:current.cart_revision})
    assert.deepEqual(await create(first.capability_token,'new-key',current,409),{code:'CHECKOUT_ALREADY_IN_PROGRESS'})
    assert.deepEqual(await create(first.capability_token,key,current,409),{code:'IDEMPOTENCY_CONFLICT'})
    const stale = phase === 'awaiting_provider' || phase.startsWith('initiating')
    const response = await create(first.capability_token,key,input,stale ? 409 : 201)
    if (stale) assert.deepEqual(response,{code:'CART_CHANGED',cart_revision:current.cart_revision})
    const recovered = await f.request(GET,first)
    if (!stale) assert.deepEqual(response,recovered)
    assert.equal(recovered.attempt_ref,first.attempt_ref)
    assert.equal(recovered.cart_revision,input.cart_revision)
    assert.equal(recovered.state,phase === 'captured_order_pending' ? phase : 'verifying')
    assert.equal(recovered.safe_to_retry,false)
    assert.equal(recovered.action,undefined)
    assert.equal(recovered.capability_token,undefined)
    if (stale) assert.equal(recovered.failure_code,'CART_CHANGED')
    assert.equal((await f.pg.query('SELECT id FROM d4u_storefront_checkout_attempt')).rows.length,1)
    assert.equal((await f.pg.query('SELECT id FROM payment_session')).rows.length,noSession ? 0 : 1)
    assert.equal(f.workflow.calls,0)
  })
}

for (const method of [paypal,ocean]) test('unpaid '+method+' completion retains its action and releases the last unit at expiry',async t=>{
  const f = await checkout(t)
  const first = await f.start(method,'first'), ref = first.attempt_ref
  const pending = await f.request(postComplete,first)
  assert.equal(pending.state,'awaiting_provider')
  assert.equal(pending.safe_to_retry,false)
  assert.deepEqual(pending.action,first.action)
  assert.equal(f.workflow.calls,0)
  await assert.rejects(f.start(paypal,'competing',f.carts.other),{code:'SALE_QUOTA_EXHAUSTED'})
  await f.elapse(16)
  assert.deepEqual(await saleHoldUsage(f.work,['prod']),[])
  await expire(f.scope)
  assert.equal((await f.hold(ref)).status,'expired')
  const expired=await f.request(postComplete,first)
  assert.equal(expired.state,'expired')
  assert.equal(expired.safe_to_retry,method===paypal)
  if (method===paypal) {
    await assert.rejects(beginStorefrontCapture(f.url,ref,f.carts.cart.payment_collection.payment_sessions[0].id))
    const retry = await f.start(paypal,'retry')
    assert.notEqual(retry.attempt_ref,ref)
    assert.equal(retry.state,'awaiting_provider')
    f.gateway.status='VOIDED'
    const cancelled=await f.request(postComplete,retry)
    assert.equal(cancelled.state,'cancelled')
    assert.equal(cancelled.safe_to_retry,true)
  } else {
    const fenced = await f.start(ocean,'retry',f.carts.cart,first.capability_token)
    assert.equal(fenced.attempt_ref,ref)
    assert.equal(fenced.state,'expired')
  }
  f.gateway.status='CREATED'
  const other = await f.start(paypal,'competing',f.carts.other)
  f.gateway.status='APPROVED'
  assert.equal((await f.request(postComplete,other)).state,'completed')
  assert.equal(f.gateway.captures,1)
  assert.equal(f.gateway.oauth,1)
})

test('PayPal 422 with APPROVED but no captures releases verifying and the reservation',async t=>{
  const f=await checkout(t),first=await f.start(paypal,'decline')
  f.gateway.status='APPROVED'
  f.gateway.decline=true
  const result=await f.request(postComplete,first)
  assert.equal(result.state,'declined')
  assert.equal(result.safe_to_retry,true)
  assert.equal((await f.hold(first.attempt_ref)).status,'released')
  assert.equal((await f.start(ocean,'new')).state,'awaiting_provider')
  assert.equal(f.gateway.captures,1)
})

test('a PayPal approval reserves through the six hour clearing window without a second charge',async t=>{
  const f = await checkout(t), first = await f.start(paypal,'uncertain')
  f.gateway.status='APPROVED'
  f.gateway.unknown=true
  const verifying=await f.request(postComplete,first)
  assert.equal(verifying.state,'verifying')
  assert.equal(verifying.safe_to_retry,false)
  await f.elapse(240)
  await expire(f.scope)
  assert.equal((await f.hold(first.attempt_ref)).status,'held')
  assert.equal((await f.request(GET,first)).state,'verifying')
  assert.equal(f.gateway.captures,1)
  assert.equal(Number((await saleHoldUsage(f.work,['prod']))[0].variant_reserved),1)
  await f.elapse(126)
  assert.deepEqual(await saleHoldUsage(f.work,['prod']),[])
  await expire(f.scope)
  assert.equal((await f.hold(first.attempt_ref)).status,'expired')
  const expired=await f.request(GET,first)
  assert.equal(expired.state,'expired')
  assert.equal(expired.safe_to_retry,false)
})

test('expired attempt with no bound session explicitly permits a new checkout',async t=>{
  const f=await checkout(t)
  const first=await f.start(ocean,'unstarted')
  await f.pg.query("UPDATE d4u_storefront_checkout_attempt SET state='initiating',payment_session_id=null,action_ciphertext=null")
  await f.elapse(16)
  const expired=await f.request(GET,first)
  assert.equal(expired.state,'expired')
  assert.equal(expired.safe_to_retry,true)
})

test('a previously verifying PayPal attempt with an unapproved order resumes and can expire on complete',async t=>{
  const f = await checkout(t), first = await f.start(paypal,'unapproved')
  await f.pg.query("UPDATE d4u_storefront_checkout_attempt SET state='verifying'")
  const resumed = await f.request(postComplete,first)
  assert.equal(resumed.state,'awaiting_provider')
  assert.deepEqual(resumed.action,first.action)
  await f.elapse(16)
  assert.equal((await f.request(postComplete,first)).state,'expired')
  assert.equal((await f.hold(first.attempt_ref)).status,'expired')
  assert.equal(f.gateway.captures,0)
})

test('an old decline keeps its released hold after another session buys one of two variant units',async t=>{
  const f = await checkout(t), cart = f.carts.cart
  const item = cart.items[0]
  Object.assign(item.product.metadata.legacy.seckill,{total:null})
  Object.assign(item.variant.metadata.catalog_pricing,{sale:{enabled:true,price:10,total:2}})
  await f.pg.query('UPDATE product SET metadata=$1',[item.product.metadata])
  await f.pg.query('UPDATE product_variant SET metadata=$1',[item.variant.metadata])
  const first = await f.start(ocean,'first')
  const id = cart.payment_collection.payment_sessions[0].id
  await f.pg.query("INSERT INTO d4u_content_record VALUES ('decline',$1,$2,null)",['ocean-receipt:'+id,{payment_status:'0'}])
  assert.equal((await f.request(postComplete,first)).state,'declined')
  const second = await f.start(paypal,'second')
  f.gateway.status='APPROVED'
  assert.equal((await f.request(postComplete,second)).state,'completed')
  for (const route of [GET,postComplete,postCreate]) {
    const old = await f.request(route,first,'first',route===postCreate ? f.input(cart,ocean) : {})
    assert.equal(old.state,'declined')
    assert.equal(old.safe_to_retry,true)
    assert.equal(old.order,undefined)
    assert.equal((await f.hold(first.attempt_ref)).status,'released')
  }
  const {rows} = await f.pg.query("SELECT state,order_id FROM d4u_storefront_checkout_attempt ORDER BY created_at")
  assert.deepEqual(rows,[{state:'declined',order_id:null},{state:'completed',order_id:'ord_cart'}])
  assert.equal((await f.hold(second.attempt_ref)).status,'converted')
  assert.equal(2-Number((await saleHoldUsage(f.work,['prod']))[0].variant_reserved),1)
})

test('an on-time capture can finish after both deadlines without converting twice',async t=>{
  const f = await checkout(t), sale=f.carts.cart.items[0].product.metadata.legacy.seckill
  const end = Math.floor(Date.now()/1000)+600
  Object.assign(sale,{end_ts:end})
  await f.pg.query('UPDATE product SET metadata=$1',[f.carts.cart.items[0].product.metadata])
  const first = await f.start(paypal,'retry-order'), ref = first.attempt_ref
  assert.equal((await f.hold(ref)).expires_at.getTime(),end*1000)
  f.gateway.status='APPROVED'
  f.workflow.interruptOnce=true
  const pending=await f.request(postComplete,first)
  assert.equal(pending.state,'captured_order_pending')
  assert.equal(pending.safe_to_retry,false)
  assert.equal((await f.hold(ref)).status,'converted')
  await f.elapse(20)
  t.mock.method(Date,'now',()=> (end+300)*1000)
  const timely = await f.hold(ref)
  assert.ok(timely.updated_at<=timely.expires_at && timely.expires_at.getTime()>Date.now())
  await recordCheckoutReceipt(f.url,ref,f.carts.cart.payment_collection.payment_sessions[0].id,true)
  await expire(f.scope)
  const completed=await f.request(postComplete,first)
  assert.equal(completed.state,'completed')
  assert.equal(completed.safe_to_retry,false)
  assert.deepEqual(await f.hold(ref),timely)
  assert.equal(f.workflow.calls,2)
  assert.equal(f.gateway.captures,1)
})

test('a late captured receipt reclaims available quota and completes the original order',async t=>{
  const f=await checkout(t),first=await f.start(ocean,'late-available')
  await f.elapse(16)
  const id=f.carts.cart.payment_collection.payment_sessions[0].id
  assert.equal(await recordCheckoutReceipt(f.url,first.attempt_ref,id,true),true)
  assert.equal((await f.hold(first.attempt_ref)).status,'converted')
  assert.equal((await f.request(postComplete,first)).state,'completed')
})

test('a late captured receipt cannot take depleted quota',async t=>{
  const f = await checkout(t), first = await f.start(ocean,'late')
  await f.pg.query("UPDATE product SET metadata=jsonb_set(metadata,'{legacy,seckill,total}','0')")
  await f.elapse(16)
  const id = f.carts.cart.payment_collection.payment_sessions[0].id
  assert.equal(await recordCheckoutReceipt(f.url,first.attempt_ref,id,true),false)
  assert.equal((await f.hold(first.attempt_ref)).status,'expired')
  await assert.rejects(validateCheckoutHolds(f.carts.cart,f.scope),/SALE_QUOTA_EXHAUSTED/)
  const result = await f.request(postComplete,first)
  assert.equal(result.state,'captured_order_pending')
  assert.equal(result.failure_code,lostSaleHold)
  assert.equal(f.workflow.calls,0)
  assert.deepEqual(await saleHoldUsage(f.work,['prod']),[])
})

test('order validation requires all limited lines and rejects historical conversions recorded after expiry',async t=>{
  const f = await checkout(t), first = await f.start(ocean,'historical')
  const id = f.carts.cart.payment_collection.payment_sessions[0].id
  await recordCheckoutReceipt(f.url,first.attempt_ref,id,true)
  await f.pg.query("UPDATE d4u_catalog_sale_hold SET updated_at=expires_at+interval '1 microsecond'")
  await assert.rejects(validateCheckoutHolds(f.carts.cart,f.scope),/SALE_QUOTA_EXHAUSTED/)
  await f.pg.query('UPDATE d4u_catalog_sale_hold SET deleted_at=now()')
  await assert.rejects(validateCheckoutHolds(f.carts.cart,f.scope),/SALE_QUOTA_EXHAUSTED/)
})

async function detachedOcean(t:TestContext) {
  const f=await checkout(t)
  const attempt=await f.start(ocean,'old')
  const collection=f.carts.cart.payment_collection
  const session_id=collection.payment_sessions[0].id
  const binding={amount:'10.00',method:'Credit Card',currency:'USD',session_id,attempt_ref:attempt.attempt_ref,config_revision:'3'}
  const cfg=environmentConnections({OCEAN_ACCOUNT:'acc',OCEAN_TERMINAL:'term',OCEAN_SECURE_CODE:'fixture'} as NodeJS.ProcessEnv)
  cfg.revision=3
  await f.pg.query("INSERT INTO d4u_content_record(id,key,payload) VALUES('snap','settings:payment-connections:version:3',$1)",[encryptConnections(cfg,secret)])
  await f.pg.query(`UPDATE d4u_storefront_checkout_attempt SET state='expired',expires_at=now()-interval '1 day',
    created_at=now()-interval '1 day',failure_code=NULL,action_ciphertext=NULL,gateway_binding=$1`,[{binding,seal:seal(binding,secret)}])
  await f.pg.exec(`DELETE FROM payment_session; UPDATE d4u_catalog_sale_hold SET status='expired';
    ALTER TABLE payment_session ADD amount numeric DEFAULT 10, ADD currency_code text DEFAULT 'usd';
    INSERT INTO cart_payment_collection VALUES ('cart','pc_cart',NULL)`)
  collection.payment_sessions=[]
  const caller={channels:['channel'],ip:'127.0.0.1',capability:attempt.capability_token}
  const cancel=()=>cancelCheckoutAttempt(f.work,f.native,attempt.attempt_ref,caller,secret)
  const calls:string[]=[]
  const gateway={result:'2'}
  const paypalFetch=globalThis.fetch
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if (String(url).includes('paypal.com')) return paypalFetch(url,init)
    const params=new URLSearchParams(init.body)
    calls.push([new URL(url).pathname,params.get('terminal'),params.get('order_number')].join(' '))
    if (gateway.result==='timeout') throw Error('timeout')
    const row={account:'acc',terminal:'term',order_number:session_id,order_currency:'USD',order_amount:'10.00',
      order_sourceUrl:'',payment_id:gateway.result==='1'?'debit':'',payment_results:gateway.result,payment_dateTime:'',auth_status:'0'}
    const signValue=sha256(Object.values(row).join('')+'fixture')
    return new Response('<response><paymentInfo>'+Object.entries({...row,signValue})
      .map(([k,v])=>'<'+k+'>'+v+'</'+k+'>').join('')+'</paymentInfo></response>')
  })
  f.native.restoreCapturedSession=async row=>{
    const posting={attempt_ref:row.attempt_ref,session_id:row.payment_session_id}
    const data={session_id:'payses_post',posting,posting_proof:seal(posting,secret)}
    await f.pg.query("INSERT INTO payment_session VALUES ('payses_post',$1,$2,'pending',$3,null)",[row.payment_collection_id,ocean,data])
    const posted=await postingEvidence(f.url,secret,ocean,data,10,'usd')
    assert.equal(posted.ocean_payment_id,'debit')
    collection.payment_sessions=[{id:'payses_post',provider_id:ocean,data:posted}]
  }
  return {...f,attempt,cancel,collection,gatewayResult:gateway,calls,expected:'/service/check/normal term '+session_id}
}

test('Item 698 a live expired Ocean session also requires a signed lookup before switching',async t=>{
  const f=await detachedOcean(t)
  await f.pg.exec(`INSERT INTO payment_session(id,payment_collection_id,provider_id,status,data)
    SELECT payment_session_id,payment_collection_id,provider_id,'pending',gateway_binding FROM d4u_storefront_checkout_attempt`)
  assert.equal((await f.request(GET,f.attempt)).safe_to_retry,true)
  assert.equal((await f.start(paypal,'new')).state,'awaiting_provider')
  assert.deepEqual(f.calls,[f.expected,f.expected])
})

test('expired Ocean with deleted session uses the original terminal and session number to release a signed miss',async t=>{
  const f=await detachedOcean(t)
  assert.equal((await f.cancel()).safe_to_retry,true)
  const next=await f.start(paypal,'fresh')
  assert.notEqual(next.attempt_ref,f.attempt.attempt_ref)
  assert.equal(next.state,'awaiting_provider')
  assert.deepEqual(f.calls,[f.expected])
})

test('a signed unpaid Ocean order without a trade permits direct PayPal switch on an old cart',async t=>{
  const f=await detachedOcean(t)
  f.gatewayResult.result='14'
  assert.equal((await f.start(paypal,'fresh')).state,'awaiting_provider')
  assert.deepEqual(f.calls,[f.expected])
})

test('deleted expired Ocean session with a paid query posts the original debit once, even after collection replacement',async t=>{
  const f=await detachedOcean(t)
  f.gatewayResult.result='1'
  f.collection.id='pc_rebuilt'
  await f.pg.exec("UPDATE cart_payment_collection SET payment_collection_id='pc_rebuilt'")
  const result=await f.start(paypal,'fresh',f.carts.cart,f.attempt.capability_token)
  assert.equal(result.attempt_ref,f.attempt.attempt_ref)
  assert.equal(result.state,'completed')
  assert.equal(result.safe_to_retry,false)
  assert.equal((await f.cancel()).state,'completed')
  assert.equal(f.workflow.calls,1)
  assert.deepEqual(f.calls,[f.expected])
  assert.deepEqual((await f.pg.query('SELECT provider_id FROM d4u_storefront_checkout_attempt')).rows,[{provider_id:ocean}])
})

test('deleted expired Ocean session stays protected on timeout or tampered binding; a later paid cancellation posts',async t=>{
  const f=await detachedOcean(t)
  f.gatewayResult.result='timeout'
  await assert.rejects(f.start(paypal,'fresh'),{code:'CHECKOUT_ALREADY_IN_PROGRESS'})
  await assert.rejects(f.cancel(),{code:'CANCELLATION_UNCONFIRMED'})
  const original=(await f.pg.query<any>('SELECT gateway_binding FROM d4u_storefront_checkout_attempt')).rows[0].gateway_binding
  await f.pg.query('UPDATE d4u_storefront_checkout_attempt SET gateway_binding=$1',[{...original,seal:'invalid'}])
  await assert.rejects(f.cancel(),{code:'CANCELLATION_UNCONFIRMED'})
  assert.deepEqual(f.calls,[f.expected,f.expected])
  await f.pg.query('UPDATE d4u_storefront_checkout_attempt SET gateway_binding=$1',[original])
  f.gatewayResult.result='1'
  assert.equal((await f.cancel()).state,'completed')
  assert.equal(f.workflow.calls,1)
})

test('checkout poller recovers a paid Ocean attempt without a session or shopper return',async t=>{
  const f=await detachedOcean(t)
  f.gatewayResult.result='1'
  await pollOceanSessions('checkout')
  await pollOceanSessions('checkout')
  assert.deepEqual(f.calls,[f.expected])
  await recoverStorefrontCheckouts(f.work,f.native)
  assert.equal(f.workflow.calls,1)
})

test('checkout check/normal recovers a missing Ocean debit after the original hold elapsed',async t=>{
  const oldEnv={...process.env}
  t.after(()=>{process.env=oldEnv})
  const f=await checkout(t)
  const attempt=await f.start(ocean,'lost-hook')
  Object.assign(process.env,{OCEAN_ACCOUNT:'acc',OCEAN_TERMINAL:'term',OCEAN_SECURE_CODE:secret,OCEAN_ENVIRONMENT:'sandbox'})
  const session=f.carts.cart.payment_collection.payment_sessions[0]
  const binding={...session.data.binding,method:'Credit Card'}
  const data={binding,seal:seal(binding,secret)}
  await f.pg.query("UPDATE payment_session SET data=$1,created_at=now()-interval '3 hours'",[data])
  session.data=data
  await f.elapse(180)
  await f.pg.exec("UPDATE d4u_catalog_sale_hold SET status='expired'; UPDATE d4u_storefront_checkout_attempt SET state='expired'")
  let calls=0
  t.mock.method(globalThis,'fetch',async url=>{
    calls++
    assert.match(String(url),/test-query.*check\/normal$/)
    const row={account:'acc',terminal:'term',order_number:session.id,order_currency:'USD',order_amount:'10.00',
      order_sourceUrl:'',payment_id:'debit',payment_results:'1',payment_dateTime:'2026-12-25 06:00:00',auth_status:'0'}
    const signValue=sha256(Object.values(row).join('')+secret)
    return new Response('<response><paymentInfo>'+Object.entries({...row,signValue})
      .map(([k,v])=>'<'+k+'>'+v+'</'+k+'>').join('')+'</paymentInfo></response>')
  })
  await pollOceanSessions('checkout')
  await pollOceanSessions('checkout')
  assert.equal(calls,1)
  assert.equal((await f.hold(attempt.attempt_ref)).status,'converted')
  await recoverJob(f.scope)
  assert.equal((await f.request(GET,attempt)).state,'completed')
})

test('a replaced session posts the allocated debit once while a second debit goes to reconciliation',async t=>{
  const f=await checkout(t)
  const attempt=await f.start(paypal,'switched')
  f.gateway.status='APPROVED'
  f.workflow.interruptOnce=true
  assert.equal((await f.request(postComplete,attempt)).state,'captured_order_pending')
  const collection=f.carts.cart.payment_collection
  const old=collection.payment_sessions[0]
  await f.pg.query('UPDATE d4u_storefront_checkout_attempt SET gateway_binding=$1',[old.data])
  await f.pg.exec(`ALTER TABLE payment_session ADD amount numeric DEFAULT 10, ADD currency_code text DEFAULT 'usd';
    DELETE FROM payment_session;
    INSERT INTO payment_session VALUES ('payses_other','pc_cart','pp_oceanpayment_oceanpayment','pending','{}',NULL);
    INSERT INTO cart_payment_collection VALUES ('cart','pc_cart',NULL)`)
  collection.payment_sessions=[{id:'payses_other',provider_id:ocean,data:{}}]
  assert.equal(await recordNativeCapture(f.url,{session_id:'payses_other',amount:'10.00',currency:'USD'},'ocean','extra'),false)
  await recoverStorefrontCheckouts(f.work,{...f.native,restoreCapturedSession:async row=>{
    const posting={attempt_ref:row.attempt_ref,session_id:row.payment_session_id}
    const data={session_id:'payses_post',posting,posting_proof:seal(posting,secret)}
    await f.pg.query("INSERT INTO payment_session VALUES ('payses_post','pc_cart',$1,'pending',$2,null)",[paypal,data])
    const result=await f.provider.initiatePayment({amount:10,currency_code:'usd',data})
    collection.payment_sessions=[{id:'payses_post',provider_id:paypal,data:result.data}]
  }})
  const {rows}=await f.pg.query<any>('SELECT allocation_status FROM d4u_payment_gateway_evidence ORDER BY allocation_status')
  assert.deepEqual(rows.map(r=>r.allocation_status),['allocated','unallocated_extra_capture'])
  assert.equal((await f.pg.query<any>('SELECT state FROM d4u_storefront_checkout_attempt')).rows[0].state,'completed')
  assert.equal(f.gateway.captures,1)
})

test('two recovery workers can claim an interrupted browser payment only once and never capture again',async t=>{
  const f=await checkout(t)
  const attempt=await f.start(paypal,'disconnected')
  f.gateway.status='APPROVED'
  f.workflow.interruptOnce=true
  assert.equal((await f.request(postComplete,attempt)).state,'captured_order_pending')
  const claims=await Promise.all([claimRecoveries(f.work),claimRecoveries(f.work)])
  assert.equal(claims.flat().length,1)
  assert.equal(claims.flat()[0].recovery_attempts,0)
  await f.pg.query("UPDATE d4u_storefront_checkout_attempt SET recovery_lease_until=now()-interval '1 second'")
  await recoverJob(f.scope)
  await recoverJob(f.scope)
  assert.equal(f.gateway.captures,1)
  assert.equal(f.workflow.calls,2)
  assert.equal((await f.pg.query<{recovery_attempts:number}>('SELECT recovery_attempts FROM d4u_storefront_checkout_attempt')).rows[0].recovery_attempts,1)
  assert.equal((await f.hold(attempt.attempt_ref)).status,'converted')
  assert.deepEqual((await f.pg.query('SELECT state,recovery_status,order_id FROM d4u_storefront_checkout_attempt')).rows,
    [{state:'completed',recovery_status:'completed',order_id:'ord_cart'}])
})

for (const issue of ['cart','quota','sold-out','exhausted']) test('recovery records manual review and releases holds after '+issue,async t=>{
  const f=await checkout(t)
  const attempt=await f.start(paypal,'charged')
  f.gateway.status='APPROVED'
  f.workflow.interruptOnce=true
  await f.request(postComplete,attempt)
  if(issue==='cart') f.carts.cart.total=20
  if(issue==='sold-out') f.carts.cart.items[0].product.metadata.legacy.seckill.total=0
  if(issue==='quota') await f.pg.exec("UPDATE d4u_catalog_sale_hold SET status='expired'; UPDATE product SET metadata=jsonb_set(metadata,'{legacy,seckill,total}','0')")
  if(issue==='exhausted') {
    f.gateway.status='APPROVED'
    await recoverJob(f.scope)
    assert.equal((await claimRecoveries(f.work)).length,0)
    await f.pg.query('UPDATE d4u_storefront_checkout_attempt SET recovery_attempts=5,next_recovery_at=now()')
  }
  await recoverJob(f.scope)
  assert.equal(f.gateway.captures,1)
  assert.equal((await f.pg.query('SELECT * FROM order_cart')).rows.length,0)
  assert.deepEqual((await f.pg.query('SELECT recovery_status FROM d4u_storefront_checkout_attempt')).rows,
    [{recovery_status:'manual_resolution_required'}])
  assert.deepEqual((await f.pg.query('SELECT psp_transaction_id,amount_minor,allocation_status,note FROM d4u_payment_gateway_evidence')).rows,
    [{psp_transaction_id:'capture',amount_minor:1000,allocation_status:'manual_resolution_required',
      note:issue==='cart'?'CART_CHANGED':issue==='quota'?lostSaleHold:issue==='sold-out'?'SALE_QUOTA_EXHAUSTED':'RECOVERY_EXHAUSTED'}])
  assert.deepEqual(await saleHoldUsage(f.work,['prod']),[])
  await f.request(postComplete,attempt)
  assert.equal((await claimRecoveries(f.work)).length,0)
})

test('expiry scans bounded batches and preserves native and provider-confirmed payments including held quota',async t=>{
  const f=await checkout(t)
  const a=await f.start(paypal,'paid')
  const session=f.carts.cart.payment_collection.payment_sessions[0]
  await f.pg.query('INSERT INTO payment VALUES($1,now(),null)',[session.id])
  await f.elapse(30)
  await f.pg.query(`INSERT INTO d4u_storefront_checkout_attempt(id,attempt_ref,capability_hash,idempotency_key,fingerprint_hash,
    cart_id,cart_revision,provider_id,return_profile,amount_major,currency_code,state,expires_at)
    SELECT n::text,n::text,'h',n::text,'f','other','r','provider','profile','1.00','usd','awaiting_provider',now()-interval '1 hour'
    FROM generate_series(1,120) n`)
  await expire(f.scope)
  assert.equal((await f.pg.query("SELECT id FROM d4u_storefront_checkout_attempt WHERE state='expired'")).rows.length,100)
  await expire(f.scope)
  assert.equal((await f.pg.query("SELECT id FROM d4u_storefront_checkout_attempt WHERE state='expired'")).rows.length,120)
  assert.equal((await f.hold(a.attempt_ref)).status,'held')
  await f.pg.query("UPDATE d4u_storefront_checkout_attempt SET state='captured_order_pending' WHERE cart_id='cart'")
  await expire(f.scope)
  assert.equal((await f.hold(a.attempt_ref)).status,'held')
})


test('Item 499 return migration replays safely, restricts duplicate non-null hashes and has no destructive down', async t=>{
  const f=await checkout(t)
  const migration=new ReturnMigration(null!,null!)
  await migration.up()
  assert.equal(migration.getQueries().length,2)
  for (const statement of migration.getQueries()) await f.pg.exec(String(statement))
  const rollback=new ReturnMigration(null!,null!)
  await rollback.down()
  assert.equal(rollback.getQueries().length,0)
  const a=await f.start(paypal,'one')
  const rt=storefrontReturnToken(a.attempt_ref,secret)
  const {rows:[row]}=await f.pg.query<any>('SELECT * FROM d4u_storefront_checkout_attempt')
  assert.equal(row.return_token_hash,sha256(rt))
  assert.equal(JSON.stringify(row).includes(rt),false)
  await assert.rejects(f.pg.query(`INSERT INTO d4u_storefront_checkout_attempt
    (id,attempt_ref,capability_hash,idempotency_key,fingerprint_hash,cart_id,cart_revision,provider_id,
    return_profile,amount_major,currency_code,state,expires_at,return_token_hash)
    VALUES ('other','other','a','a','a','other','a','p','p','1.00','usd','expired',now(),$1)`,[row.return_token_hash]),{code:'23505'})
})

test('Item 499 no-cookie return requires the key and bound provider token, captures once and projects no identity',async t=>{
  const f=await checkout(t), a=await f.start(paypal,'cross-app')
  const rt=storefrontReturnToken(a.attempt_ref,secret), provider_token=f.carts.cart.payment_collection.payment_sessions[0].id
  f.gateway.status='APPROVED'
  await f.request(postReturn,{},'',{rt,provider_token},403)
  await f.request(postReturn,{},'pk',{rt:rt+'a'},400)
  await f.request(postReturn,{},'pk',{rt,cart_id:'cart'},400)
  await f.request(postReturn,{},'pk',{rt:'rt_'+'b'.repeat(43)},404)
  await f.request(postReturn,{},'pk',{rt,provider_token:'OTHER'},422)
  await f.request(postReturn,{},'pk',{rt})
  await f.request(postReturn,{},'pk',{rt,provider_token,cancelled:true})
  assert.equal(f.gateway.captures,0)
  for(let n=0;n<2;n++) assert.deepEqual(await f.request(postReturn,{},'pk',{rt,provider_token}),{
    state:'completed',safe_to_retry:false,amount:'10.00',currency_code:'usd',
    order:{display_id:'1',total:'10.00',currency_code:'usd',status:'pending'},
  })
  assert.equal(f.gateway.captures,1)
  assert.equal(f.workflow.calls,1)
})

test('Item 499 return-confirm cancellation retires an unpaid session and survives refresh and late approval',async t=>{
  const f=await checkout(t), a=await f.start(paypal,'cancel')
  const rt=storefrontReturnToken(a.attempt_ref,secret)
  const result=await f.request(postReturn,{},'pk',{rt,cancelled:true})
  assert.deepEqual(result,{state:'cancelled',safe_to_retry:true,amount:'10.00',currency_code:'usd'})
  f.gateway.status='APPROVED'
  assert.deepEqual(await f.request(postReturn,{},'pk',{rt}),result)
  assert.equal((await f.hold(a.attempt_ref)).status,'released')
  assert.equal(f.gateway.captures,0)
})

test('Item 499 return limit applies across IPs for a repeated token',()=>{
  const rt='rt_'+'z'.repeat(43)
  let allowed=0, code=0
  const res:any={setHeader(){},status(value){code=value;return this},json(){}}
  for (let i=0;i<=30;i++) limitPaymentReturns({ip:String(i),body:{rt}} as any,res,()=>{allowed++})
  assert.equal(allowed,30)
  assert.equal(code,429)
})

async function approvalFixture(t:TestContext) {
  const f=await checkout(t), a=await f.start(paypal,'approve')
  await f.pg.exec("ALTER TABLE payment_session ADD COLUMN amount numeric DEFAULT 10, ADD COLUMN currency_code text DEFAULT 'usd'")
  const id=f.carts.cart.payment_collection.payment_sessions[0].id
  const event={event_type:'CHECKOUT.ORDER.APPROVED',resource:{id,purchase_units:[{custom_id:id,amount:{value:'10.00',currency_code:'USD'}}]}}
  const send=async(sig='valid')=>{
    const res:any={code:200,setHeader(){},status(code){this.code=code;return this},json(){},type(){return this},send(){}}
    await approvedPayPalWebhook({scope:f.scope,headers:{'paypal-transmission-sig':sig,'paypal-transmission-id':'id',
      'paypal-transmission-time':'time','paypal-auth-algo':'algo','paypal-cert-url':'test'}} as any,res,event)
    return res.code
  }
  f.gateway.status='APPROVED'
  return {...f,a,send}
}

test('Item 499 native approval verifies signature before live order, rejects drift and finishes the bound cart once',async t=>{
  const f=await approvalFixture(t)
  const reads=f.gateway.reads
  assert.equal(await f.send(''),503)
  assert.equal(await f.send('forged'),503)
  assert.equal(f.gateway.reads,reads)
  assert.equal(f.gateway.verified,1)
  for(const [key,value] of [['amount','10.01'],['currency','EUR'],['customId','payses_other'],['status','CREATED']]){
    const old=f.gateway[key]
    f.gateway[key]=value
    assert.equal(await f.send(),503)
    f.gateway[key]=old
  }
  assert.equal(f.gateway.captures,0)
  assert.equal(await f.send(),200)
  assert.equal(await f.send(),200)
  assert.equal(f.gateway.captures,1)
  assert.equal(f.workflow.calls,1)
  assert.equal((await f.request(GET,f.a)).state,'completed')
})

test('Item 499 approval cannot capture a changed cart, a superseded payment or an explicitly cancelled attempt',async t=>{
  const f=await approvalFixture(t)
  f.carts.cart.total=11
  await f.send()
  f.carts.cart.total=10
  await f.pg.exec(`INSERT INTO d4u_storefront_checkout_attempt
    (id,attempt_ref,capability_hash,idempotency_key,fingerprint_hash,cart_id,cart_revision,provider_id,
    return_profile,amount_major,currency_code,state,expires_at,order_id)
    VALUES ('other','other','a','a','a','cart','a','p','p','1.00','usd','completed',now(),'ord_other')`)
  await f.send()
  await f.pg.exec("DELETE FROM d4u_storefront_checkout_attempt WHERE id='other'; UPDATE d4u_storefront_checkout_attempt SET state='cancelled'")
  await f.send()
  assert.equal(f.gateway.captures,0)
  assert.equal(f.workflow.calls,0)
})

test('Item 499 expiry verifies APPROVED while holding the cart lock and revalidates sale quota before capture',async t=>{
  const f=await checkout(t), a=await f.start(paypal,'expiry')
  await f.elapse(16)
  f.gateway.status='APPROVED'
  await expire(f.scope)
  assert.equal(f.gateway.captures,1)
  assert.equal((await f.hold(a.attempt_ref)).status,'converted')
  assert.equal((await f.request(GET,a)).state,'completed')
  await expire(f.scope)
  assert.equal(f.gateway.captures,1)
})


test('Item 499 COMPLETED evidence recovers an interrupted order without another capture',async t=>{
  const f=await approvalFixture(t)
  f.gateway.status='COMPLETED'
  f.workflow.interruptOnce=true
  assert.equal(await f.send(),200)
  const rt=storefrontReturnToken(f.a.attempt_ref,secret)
  const pending=await f.request(postReturn,{},'pk',{rt})
  assert.deepEqual(pending,{state:'captured_order_pending',amount:'10.00',currency_code:'usd',
    safe_to_retry:false,retry_after_seconds:3})
  assert.equal(await f.send(),200)
  assert.equal((await f.request(postReturn,{},'pk',{rt})).state,'completed')
  assert.equal(f.gateway.captures,0)
})

test('Item 698 a live expired Ocean session requires a signed lookup before switching',async t=>{
  const f=await checkout(t), attempt=await f.start(ocean,'old')
  const session_id=f.carts.cart.payment_collection.payment_sessions[0].id
  const binding={amount:'10.00',method:'Credit Card',currency:'USD',session_id,attempt_ref:attempt.attempt_ref,config_revision:'3'}
  const cfg=environmentConnections({OCEAN_ACCOUNT:'acc',OCEAN_TERMINAL:'term',OCEAN_SECURE_CODE:'fixture'} as NodeJS.ProcessEnv)
  cfg.revision=3
  await f.pg.query("INSERT INTO d4u_content_record(id,key,payload) VALUES('snap','settings:payment-connections:version:3',$1)",[encryptConnections(cfg,secret)])
  await f.pg.query('UPDATE payment_session SET data=$1',[{binding,seal:seal(binding,secret)}])
  await f.elapse(30)
  const paypalFetch=globalThis.fetch
  let verified=false, calls=0
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if (String(url).includes('paypal.com')) return paypalFetch(url,init)
    const params=new URLSearchParams(init.body)
    assert.equal(new URL(url).pathname,'/service/check/normal')
    assert.equal(params.get('terminal'),'term')
    assert.equal(params.get('order_number'),session_id)
    calls++
    const row={account:'acc',terminal:'term',order_number:session_id,order_currency:'USD',order_amount:'10.00',
      order_sourceUrl:'',payment_id:'',payment_results:'2',payment_dateTime:'',auth_status:'0'}
    const signValue=sha256(Object.values(row).join('')+(verified?'fixture':'wrong'))
    return new Response('<response><paymentInfo>'+Object.entries({...row,signValue})
      .map(([k,v])=>'<'+k+'>'+v+'</'+k+'>').join('')+'</paymentInfo></response>')
  })
  assert.equal((await f.request(GET,attempt)).safe_to_retry,false)
  await assert.rejects(f.start(paypal,'new'),{code:'CHECKOUT_ALREADY_IN_PROGRESS'})
  verified=true
  assert.equal((await f.request(GET,attempt)).safe_to_retry,true)
  assert.equal((await f.start(paypal,'new')).state,'awaiting_provider')
  assert.equal(calls,4)
})

async function expiredPayPal(t:TestContext) {
  const f=await checkout(t), first=await f.start(paypal,'old')
  const session=f.carts.cart.payment_collection.payment_sessions[0]
  const binding={...session.data.binding,order_id:'ORDER698'}
  const data={binding,seal:seal(binding,secret)}
  await f.pg.query('UPDATE payment_session SET data=$1',[data])
  await f.pg.query(`UPDATE d4u_storefront_checkout_attempt SET state='expired',expires_at=now()-interval '1 day',
    action_ciphertext=NULL,gateway_binding=$1`,[data])
  const replies={status:'CREATED',reads:0}
  const original=globalThis.fetch
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if (!String(url).endsWith('/orders/ORDER698')) return original(url,init)
    replies.reads++
    assert.equal(init.method,'GET')
    const status=replies.status
    if (status==='TIMEOUT') throw new DOMException('private details','TimeoutError')
    if (status==='RESOURCE_NOT_FOUND' || status==='NOT_AUTHORIZED') return Response.json({name:status},{status:404})
    const amount={value:'10.00',currency_code:'USD'}
    const captures=status==='COMPLETED' ? [{id:'CAP698',status,amount}] : []
    return Response.json({id:'ORDER698',status,purchase_units:[{custom_id:session.id,amount,payments:{captures}}]})
  })
  const detach=async()=>{
    await f.pg.exec('DELETE FROM payment_session')
    f.carts.cart.payment_collection.payment_sessions=[]
  }
  return {...f,first,session,replies,detach}
}

for (const status of ['CREATED','PAYER_ACTION_REQUIRED','VOIDED','EXPIRED','RESOURCE_NOT_FOUND','UNISSUED']) {
  test('Item 698 expired PayPal '+status+' allows a fresh order and fences stale capture',async t=>{
    const f=await expiredPayPal(t)
    f.replies.status=status
    if (status==='UNISSUED') await f.pg.exec(`UPDATE payment_session SET data='{}';
      UPDATE d4u_storefront_checkout_attempt SET gateway_binding=NULL`)
    if (status==='PAYER_ACTION_REQUIRED' || status==='RESOURCE_NOT_FOUND') {
      await f.detach()
      f.carts.cart.shipping_address.address_1='New address'
    }
    assert.equal((await f.request(GET,f.first)).safe_to_retry,true)
    const retry=await f.start(paypal,'fresh')
    assert.equal(retry.state,'awaiting_provider')
    assert.equal(retry.action?.kind,'paypal_redirect')
    assert.notEqual(retry.attempt_ref,f.first.attempt_ref)
    assert.equal(f.replies.reads,status==='UNISSUED'?0:2)
    assert.equal((await f.start(paypal,'fresh',f.carts.cart,retry.capability_token)).attempt_ref,retry.attempt_ref)
    await assert.rejects(beginStorefrontCapture(f.url,f.first.attempt_ref,f.session.id))
    assert.equal(f.gateway.captures,0)
  })
}

test('Item 698 detached PayPal lookup blocks timeout and ambiguous 404, then permits a verified switch with a changed amount',async t=>{
  const f=await expiredPayPal(t)
  await f.detach()
  const caller={channels:['channel'],ip:'127.0.0.1',capability:f.first.capability_token}
  for (const status of ['TIMEOUT','NOT_AUTHORIZED','UNRECOGNIZED']) {
    f.replies.status=status
    assert.deepEqual(await f.request(GET,f.first,'',{},503),{code:'PAYPAL_EVIDENCE_UNAVAILABLE'})
    await assert.rejects(f.start(ocean,'switch'),{status:503,code:'PAYPAL_EVIDENCE_UNAVAILABLE'})
    await assert.rejects(cancelCheckoutAttempt(f.work,f.native,f.first.attempt_ref,caller,secret),{status:503})
  }
  assert.deepEqual((await f.pg.query('SELECT state FROM d4u_storefront_checkout_attempt')).rows,[{state:'expired'}])
  f.replies.status='CREATED'
  f.carts.cart.total=11
  f.carts.cart.payment_collection.amount=11
  assert.equal((await f.start(ocean,'switch')).state,'awaiting_provider')
  assert.equal(f.gateway.captures,0)
})

test('Item 698 completed PayPal after expiry records the debit and blocks all replacement sessions',async t=>{
  const f=await expiredPayPal(t)
  f.replies.status='COMPLETED'
  await assert.rejects(f.start(paypal,'retry'),{code:'CHECKOUT_ALREADY_IN_PROGRESS'})
  assert.equal((await f.request(GET,f.first)).state,'captured_order_pending')
  await assert.rejects(f.start(ocean,'switch'),{code:'CHECKOUT_ALREADY_IN_PROGRESS'})
  assert.deepEqual((await f.pg.query('SELECT psp_transaction_id FROM d4u_payment_gateway_evidence')).rows,[{psp_transaction_id:'CAP698'}])
  assert.equal((await f.pg.query('SELECT id FROM d4u_storefront_checkout_attempt')).rows.length,1)
  assert.equal(f.gateway.captures,0)
})

test('Item 698 checkout reports a detached PayPal capture to the original capability without a new debit',async t=>{
  const f=await expiredPayPal(t)
  await f.detach()
  f.replies.status='COMPLETED'
  const result=await f.start(paypal,'retry',f.carts.cart,f.first.capability_token)
  assert.equal(result.state,'captured_order_pending')
  assert.equal(result.safe_to_retry,false)
  assert.equal(result.attempt_ref,f.first.attempt_ref)
  assert.equal(f.gateway.captures,0)
})

test('Item 698 a local debit arriving during the PayPal GET takes priority over an unpaid response',async t=>{
  const f=await expiredPayPal(t)
  f.native.paypalEvidence=async()=>{
    await f.pg.query('INSERT INTO payment VALUES ($1,now(),null)',[f.session.id])
    return 'pending'
  }
  await assert.rejects(f.start(paypal,'retry'),{code:'CHECKOUT_ALREADY_IN_PROGRESS'})
  assert.equal((await f.pg.query('SELECT id FROM d4u_storefront_checkout_attempt')).rows.length,1)
})

test('Item 698 local capture or a bad seal cannot be overridden by a PayPal 404',async t=>{
  const f=await expiredPayPal(t)
  f.replies.status='RESOURCE_NOT_FOUND'
  await f.detach()
  await f.pg.exec("UPDATE d4u_storefront_checkout_attempt SET gateway_binding=gateway_binding || '{\"seal\":\"invalid\"}'")
  await assert.rejects(f.start(paypal,'retry'),{code:'PAYPAL_EVIDENCE_UNAVAILABLE'})
  await f.pg.query('INSERT INTO payment VALUES ($1,now(),null)',[f.session.id])
  assert.equal((await f.request(GET,f.first)).state,'captured_order_pending')
  await assert.rejects(f.start(paypal,'retry'),{code:'CHECKOUT_ALREADY_IN_PROGRESS'})
  assert.equal(f.replies.reads,0)
})

test('Item 698 concurrent submission cannot replace a PayPal capture in progress',async t=>{
  const f=await checkout(t),first=await f.start(paypal,'active')
  f.gateway.status='APPROVED'
  await beginStorefrontCapture(f.url,first.attempt_ref,f.carts.cart.payment_collection.payment_sessions[0].id)
  await assert.rejects(f.start(ocean,'second-tab'),{code:'CHECKOUT_ALREADY_IN_PROGRESS'})
  assert.equal((await f.pg.query('SELECT id FROM d4u_storefront_checkout_attempt')).rows.length,1)
  assert.equal(f.gateway.captures,0)
})

test('Item 499 expiry releases unapproved PayPal and its stateless status remains safe on reload',async t=>{
  const f=await checkout(t),a=await f.start(paypal,'expired')
  const rt=storefrontReturnToken(a.attempt_ref,secret)
  const reads=f.gateway.reads
  f.gateway.status='PAYER_ACTION_REQUIRED'
  await f.elapse(21) // Even a delayed expiry sweep must query the provider first.
  await expire(f.scope)
  assert.ok(f.gateway.reads>reads)
  for(let n=0;n<2;n++) assert.deepEqual(await f.request(postReturn,{},'pk',{rt}),{
    state:'expired',amount:'10.00',currency_code:'usd',safe_to_retry:true})
  assert.equal(f.gateway.captures,0)
  assert.equal((await f.hold(a.attempt_ref)).status,'expired')
})

// Exercise the actual storefront provider, including the catalog and contact
// queries. Mirror Medusa's cleanup when the provider rejects createSession.
async function providerInitialization(t: TestContext, method=paypal) {
  const f=await checkout(t)
  await f.pg.query(eventSchemaV8[0])
  await f.pg.exec(`
    ALTER TABLE cart ADD COLUMN metadata jsonb, ADD COLUMN completed_at timestamptz,
      ADD COLUMN updated_at timestamptz DEFAULT now(), ADD COLUMN email text, ADD COLUMN customer_id text,
      ADD COLUMN shipping_address_id text, ADD COLUMN billing_address_id text;
    ALTER TABLE product_variant ADD COLUMN allow_backorder boolean DEFAULT false, ADD COLUMN manage_inventory boolean DEFAULT false;
    ALTER TABLE payment_session ADD COLUMN amount numeric DEFAULT 10, ADD COLUMN currency_code text DEFAULT 'usd';
    CREATE TABLE product_sales_channel(product_id text,sales_channel_id text,deleted_at timestamptz);
    CREATE TABLE cart_address(id text,deleted_at timestamptz);
    CREATE TABLE d4u_attribution_record(entity_type text,entity_id text,first_touch_json jsonb,last_touch_json jsonb);
    INSERT INTO product_sales_channel VALUES ('prod','channel',null);
    INSERT INTO cart_line_item VALUES ('cart','prod','var',null,1,10);
    UPDATE cart_payment_collection SET payment_collection_id='pc_cart'`)
  t.mock.method(container,'resolve',(key:string)=>{
    assert.equal(key,Modules.CART)
    return {updateCarts:async(selector,patch)=>{
      assert.deepEqual(selector,{id:'cart',completed_at:null})
      await f.pg.query(`UPDATE cart SET metadata=coalesce(metadata,'{}') || $2::jsonb,updated_at=now()
        WHERE id=$1 AND completed_at IS NULL`,[selector.id,JSON.stringify(patch.metadata)])
    }}
  })
  const Provider=method===paypal ? PayPal : method===ocean ? Ocean : OceanApplePayProvider
  const provider=new Provider({}, {database_url:f.url,session_secret:secret,
    account:'fixture',terminal:'fixture',secure_code:'fixture',backend_url:'https://backend.example.test',storefront_url:'https://store.example.test',
    client_id:randomUUID(),client_secret:'fixture',webhook_id:'fixture',environment:'sandbox'})
  const calls={creates:0,currency:'usd',cleanup:true,failAfterSave:false,respond:async()=>Response.json({id:'ORDER698',
    links:[{rel:'payer-action',href:'https://www.sandbox.paypal.com/approve'}]})}
  t.mock.method(globalThis,'fetch',async (url:string,init:RequestInit)=>{
    if (url.endsWith('/v1/oauth2/token')) return Response.json({access_token:'fixture-token',expires_in:3600})
    if (init.method==='GET') return Response.json({id:'ORDER698',status:'CREATED',purchase_units:[{
      custom_id:session,amount:{value:f.carts.cart.total.toFixed(2),currency_code:'USD'}}]})
    calls.creates++
    assert.equal(new URL(url).pathname,'/v2/checkout/orders')
    assert.equal(init.headers!['PayPal-Request-Id'],session)
    const body=JSON.parse(String(init.body))
    assert.equal(body.purchase_units[0].custom_id,session)
    assert.equal(body.purchase_units[0].amount.value,f.carts.cart.total.toFixed(2))
    assert.equal(body.purchase_units[0].shipping.address.country_code,'US')
    assert.equal(body.payment_source.paypal.experience_context.shipping_preference,'SET_PROVIDED_ADDRESS')
    assert.equal(body.purchase_units[0].amount.currency_code,'USD')
    assert.equal(body.payment_source.paypal.experience_context.user_action,'PAY_NOW')
    return calls.respond()
  })
  let session=''
  f.native.initiate=async (cart,row)=>{
    session='payses_'+randomUUID()
    const profile={attempt_ref:row.attempt_ref,payment_collection_id:row.payment_collection_id,provider_id:method}
    await f.pg.query("INSERT INTO payment_session (id,payment_collection_id,provider_id,status,data,amount) VALUES ($1,$2,$3,'pending','{}',$4)",
      [session,row.payment_collection_id,method,cart.total])
    try {
      const result=await provider.initiatePayment({amount:cart.total,currency_code:calls.currency,data:{...profile,
        billing_address:cart.billing_address,email:cart.email,ip_address:'8.8.8.8',session_id:session,return_profile:'next_storefront',profile_proof:seal(profile,secret),shipping_address:cart.shipping_address}})
      if (calls.failAfterSave) throw Error('workflow failed after save')
      await f.pg.query('UPDATE payment_session SET data=$2 WHERE id=$1',[session,result.data])
    } catch (error) {
      if(calls.cleanup) await f.pg.query('DELETE FROM payment_session WHERE id=$1',[session])
      throw error
    }
  }
  return {...f,calls}
}

test('Item 698 storefront PayPal creates an actionable order through catalog and contact preflight',async t=>{
  const f=await providerInitialization(t)
  const result=await f.start(paypal,'first')
  assert.equal(result.action?.kind,'paypal_redirect')
  assert.equal(f.calls.creates,1)
})

test('Item 698 pre-dispatch failure retires only the compensated PayPal session and preserves the failure on replay',async t=>{
  const f=await providerInitialization(t)
  const logs:string[]=[]
  t.mock.method(console,'error',(line:string)=>logs.push(line))
  f.calls.currency='invalid'
  const first=await f.start(paypal,'first')
  assert.equal(first.state,'declined')
  assert.equal(first.safe_to_retry,true)
  assert.equal(first.failure_code,'SESSION_INITIALIZATION_FAILED')
  assert.equal(f.calls.creates,0)
  assert.equal((await f.hold(first.attempt_ref)).status,'released')
  assert.equal(JSON.parse(logs[0]).stage,'payload')
  assert.equal(JSON.parse(logs[0]).message,'Invalid payment currency')
  const replay=await f.start(paypal,'first',f.carts.cart,first.capability_token)
  assert.equal(replay.failure_code,first.failure_code)
  assert.equal((await f.pg.query<any>('SELECT failure_code FROM d4u_storefront_checkout_attempt')).rows[0].failure_code,first.failure_code)
  f.calls.currency='usd'
  assert.equal((await f.start(paypal,'retry')).action?.kind,'paypal_redirect')
  assert.equal(f.calls.creates,1)
})

test('Item 698 rejected Orders create logs only safe fields and permits the next submit',async t=>{
  const f=await providerInitialization(t)
  const logs:string[]=[]
  t.mock.method(console,'error',(line:string)=>logs.push(line))
  const success=f.calls.respond
  f.calls.respond=async()=>Response.json({name:'INVALID_REQUEST',debug_id:'abc123def4567',
    message:'customer@example.test Bearer secret-token 4111111111111111',
    details:[{issue:'INVALID_PARAMETER_SYNTAX',field:'/purchase_units/0/shipping/address/postal_code',value:'PII'}]},{status:400})
  const first=await f.start(paypal,'first')
  assert.equal(first.safe_to_retry,true)
  assert.deepEqual(logs.map(line=>JSON.parse(line)),[{event:'storefront_checkout_initialization_failed',
    provider_id:paypal,attempt_ref:first.attempt_ref,stage:'create_order',http_status:400,
    error_name:'PayPalRequestError',paypal_name:'INVALID_REQUEST',debug_id:'abc123def4567',
    issue:'INVALID_PARAMETER_SYNTAX',field:'/purchase_units/0/shipping/address/postal_code',message:'Payment session initialization failed'}])
  f.calls.respond=success
  assert.equal((await f.start(paypal,'retry')).action?.kind,'paypal_redirect')
  assert.equal(f.calls.creates,2)
})

for (const scenario of ['timeout','malformed rejection','approval missing','session remains','payment remains','binding remains','gateway receipt']) {
  test('Item 698 never releases uncertain PayPal initialization after '+scenario,async t=>{
    const f=await providerInitialization(t)
    const logs:string[]=[]
    t.mock.method(console,'error',(line:string)=>logs.push(line))
    f.calls.respond=async()=>{
      if(scenario==='timeout') throw new Error('customer@example.test secret-token')
      if(scenario==='malformed rejection') return Response.json({name:'INVALID_REQUEST',id:'ORDER698',
        details:[{issue:'INVALID_PARAMETER_SYNTAX'}],debug_id:'secret-token'},{status:400})
      if(scenario==='approval missing') return Response.json({id:'ORDER698'})
      if(scenario==='session remains') f.calls.cleanup=false
      if(scenario==='gateway receipt') await f.pg.exec(`INSERT INTO d4u_payment_gateway_evidence
        (business_env,gateway_family,psp_transaction_id,target_type,target_ref,session_id,amount_minor,currency_code,allocation_status)
        SELECT 'test','paypal','CAP698','storefront_checkout','cart',id,1000,'usd','allocated' FROM payment_session`)
      if(scenario==='payment remains') await f.pg.exec('INSERT INTO payment(payment_session_id) SELECT id FROM payment_session')
      if(scenario==='binding remains') await f.pg.exec(`UPDATE d4u_storefront_checkout_attempt SET gateway_binding='{"clearing":true}'`)
      return Response.json({name:'UNPROCESSABLE_ENTITY',details:[{issue:'INVALID_PARAMETER_VALUE'}]},{status:422})
    }
    const first=await f.start(paypal,'first')
    assert.equal(first.state,'verifying')
    assert.equal(first.safe_to_retry,false)
    assert.equal(first.failure_code,'SESSION_INITIALIZATION_FAILED')
    assert.equal(logs.length,1)
    assert.doesNotMatch(logs[0],/secret-token|customer@example/)
    assert.equal(JSON.parse(logs[0]).stage,scenario==='approval missing'?'approval_url':'create_order')
    const replay=await f.start(paypal,'first',f.carts.cart,first.capability_token)
    assert.equal(replay.failure_code,first.failure_code)
    assert.equal(replay.safe_to_retry,false)
    await assert.rejects(f.start(paypal,'other'),{code:'CHECKOUT_ALREADY_IN_PROGRESS'})
    await assert.rejects(cancelCheckoutAttempt(f.work,f.native,first.attempt_ref,
      {channels:['channel'],ip:'127.0.0.1',capability:first.capability_token},secret),{code:'CANCELLATION_UNCONFIRMED'})
    await f.pg.exec("UPDATE d4u_storefront_checkout_attempt SET state='expired'")
    await assert.rejects(f.start(paypal,'after-expiry'),{code:scenario==='gateway receipt'?'CHECKOUT_ALREADY_IN_PROGRESS':'PAYPAL_EVIDENCE_UNAVAILABLE'})
    assert.equal(f.calls.creates,1)
  })
}

test('Item 698 workflow rollback after saving an external order never issues a second order',async t=>{
  const f=await providerInitialization(t)
  f.calls.failAfterSave=true
  const logs:string[]=[]
  t.mock.method(console,'error',(line:string)=>logs.push(line))
  const first=await f.start(paypal,'first')
  assert.equal(first.state,'verifying')
  assert.equal(first.safe_to_retry,false)
  assert.equal(first.action,undefined)
  assert.equal(JSON.parse(logs[0]).stage,'workflow')
  const replay=await f.start(paypal,'first',f.carts.cart,first.capability_token)
  assert.equal(replay.safe_to_retry,false)
  await assert.rejects(f.start(paypal,'retry'),{code:'CHECKOUT_ALREADY_IN_PROGRESS'})
  assert.equal(f.calls.creates,1)
})

async function legacyRing(t: TestContext, method: string) {
  const f=await providerInitialization(t,method)
  const cart=f.carts.cart, item=cart.items[0]
  cart.total=item.unit_price=item.variant.calculated_price.calculated_amount=299
  item.variant.calculated_price.original_amount=299
  Object.assign(item.product.metadata,{legacy:{id:698,parity_version:1}})
  Object.assign(item.variant.metadata,{catalog_pricing:{regular_price:399}})
  await f.pg.query('UPDATE product SET metadata=$1',[item.product.metadata])
  await f.pg.query('UPDATE product_variant SET metadata=$1',[item.variant.metadata])
  await f.pg.exec('UPDATE cart_line_item SET unit_price=299')
  return {...f,cart,item}
}

for (const method of [paypal,ocean,'pp_oceanpayment-applepay_oceanpayment']) {
  test('Item 698 managed '+method+' uses the live $299 despite the imported $399 price',async t=>{
    const f=await legacyRing(t,method)
    const first=await f.start(method,'ring')
    assert.equal(first.state,'awaiting_provider')
    assert.equal(first.amount,'299.00')
    if (method===paypal) assert.equal(first.action?.kind,'paypal_redirect')
    else {
      assert.ok(first.action?.kind==='ocean_embedded' || first.action?.kind==='ocean_hosted')
      assert.equal(first.action.fields.order_amount,'299.00')
    }
    assert.equal(f.calls.creates,method===paypal?1:0)
    assert.equal((await f.pg.query('SELECT session_id FROM d4u_payment_contact')).rows.length,1)
    assert.equal((await f.pg.query<any>("SELECT metadata FROM cart WHERE id='cart'")).rows[0].metadata._wc_order_attribution_source_type,'typein')
    const sessions=(await f.pg.query('SELECT id,provider_id FROM payment_session')).rows
    f.cart.payment_collection={id:'pc_cart',payment_sessions:sessions}
    await validateCheckoutHolds(f.cart,f.scope)
    f.item.variant.calculated_price.calculated_amount=329
    await assert.rejects(validateCheckoutHolds(f.cart,f.scope),/CART_CHANGED/)
  })
}

test('Item 698 stale Medusa line returns HTTP 409 CART_CHANGED before any order or hold',async t=>{
  const f=await legacyRing(t,paypal)
  f.item.variant.calculated_price.calculated_amount=329
  for (const method of [paypal,ocean]) {
    const result=await f.request(postCreate,{},'ring-'+method,f.input(f.cart,method),409)
    assert.equal(result.code,'CART_CHANGED')
  }
  assert.equal(f.calls.creates,0)
  assert.equal((await f.pg.query('SELECT id FROM d4u_storefront_checkout_attempt')).rows.length,0)
  assert.equal((await f.pg.query('SELECT id FROM d4u_catalog_sale_hold')).rows.length,0)
})

test('Item 698 native sessions use Medusa pricing and managed sessions still reject unpublished items',async t=>{
  const f=await legacyRing(t,paypal)
  await f.pg.query("INSERT INTO payment_session VALUES ('native','pc_cart',$1,'pending','{}',null)",[paypal])
  await assertCatalogSession(f.url,'native',false,false,f.scope)
  f.item.variant.calculated_price.calculated_amount=329
  await assert.rejects(assertCatalogSession(f.url,'native',false,false,f.scope),/CART_CHANGED/)
  await f.pg.exec("UPDATE product SET status='draft'")
  await assert.rejects(assertCatalogSession(f.url,'native',true,true),/ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT/)
})

test('native sessions reserve active sale quota and reject quantities beyond the current limit',async t=>{
  const f=await providerInitialization(t,paypal)
  await f.pg.query("INSERT INTO payment_session VALUES ('native','pc_cart',$1,'pending','{}',null)",[paypal])
  await f.pg.exec('UPDATE cart_line_item SET quantity=2')
  await assert.rejects(assertCatalogSession(f.url,'native',false,false,f.scope),/SALE_QUOTA_EXHAUSTED/)
  await f.pg.exec('UPDATE cart_line_item SET quantity=1')
  await assertCatalogSession(f.url,'native',false,false,f.scope)
  await assertCatalogSession(f.url,'native',false,false,f.scope)
  assert.deepEqual((await f.pg.query('SELECT attempt_id,quantity FROM d4u_catalog_sale_hold')).rows,
    [{attempt_id:'native:native',quantity:1}])
})

test('Item 698 a typed CART_CHANGED during initialization releases the unpaid attempt and reaches the caller',async t=>{
  const f=await checkout(t)
  const initiate=f.native.initiate
  f.native.initiate=async()=>{throw new MedusaError(MedusaError.Types.CONFLICT,'CART_CHANGED')}
  await assert.rejects(f.start(paypal,'old'),{status:409,code:'CART_CHANGED'})
  const first=(await f.pg.query<any>('SELECT * FROM d4u_storefront_checkout_attempt')).rows[0]
  assert.equal(first.state,'declined')
  assert.equal(first.failure_code,'CART_CHANGED')
  assert.equal((await f.hold(first.attempt_ref)).status,'released')
  f.native.initiate=initiate
  assert.equal((await f.start(paypal,'fresh')).action?.kind,'paypal_redirect')
})

test('Item 698 CART_CHANGED after dispatch cannot release an uncertain PayPal payment',async t=>{
  const f=await providerInitialization(t)
  f.calls.respond=async()=>{throw new MedusaError(MedusaError.Types.CONFLICT,'CART_CHANGED')}
  const result=await f.start(paypal,'sent')
  assert.equal(result.state,'verifying')
  assert.equal(result.safe_to_retry,false)
  await assert.rejects(f.start(paypal,'again'),{code:'CHECKOUT_ALREADY_IN_PROGRESS'})
  assert.equal(f.calls.creates,1)
})

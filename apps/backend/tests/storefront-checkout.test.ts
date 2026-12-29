import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { saleCart,checkoutFixture } from './storefront-fixture'
import { requirePaymentDetails } from '../src/modules/storefront-checkout/payment-details'
import { confirmStorefrontReturn,readAttempt,readPreparedAttempt,createAttempt,completeAttempt,cancelInstallmentAttempt } from '../src/modules/storefront-checkout/attempts'
import { cartRevision, checkoutNative } from '../src/modules/storefront-checkout/cart'
import { checkStandardItem } from '../src/modules/storefront-checkout/holds'
import { database,sha256,bindStorefrontProfile,paymentReturnUrl,storefrontReturnUrls,saveStorefrontAction,seal } from '../src/modules/payment-shared/security'
import OceanPaymentProvider, { OceanApplePayProvider } from '../src/modules/oceanpayment/service'
import { PAYMENT_METHODS } from '../src/lib/store-management'
import { GET } from '../src/api/store/checkout/attempts/[ref]/route'
import { POST as complete } from '../src/api/store/checkout/attempts/[ref]/complete/route'
import { GET as recover, POST as create } from '../src/api/store/checkout/attempts/route'
import { recordCheckoutReceipt } from '../src/modules/storefront-checkout/receipts'
import expire from '../src/jobs/storefront-checkout-expiry'

test('provider callbacks use an authenticated profile, fixed origin and legacy path fallbacks',()=>{
  const ref='chk_'+randomBytes(32).toString('base64url')
  assert.equal(storefrontReturnUrls(ref,'http://localhost:3001').success,'http://localhost:3001/checkout/callback?target=storefront&ref='+ref)
  assert.equal(storefrontReturnUrls(ref,'https://shop.test').cancel,'https://shop.test/checkout?cancelled=1')
  for (const origin of ['http://shop.test','https://a@shop.test','https://shop.test/fake','https://shop.test?q=1'])
    assert.throws(()=>storefrontReturnUrls(ref,origin))
  const old='https://old.test'
  for(const path of ['/payit/1/mo_abc1234','/checkout/order-pay/123/?pay_for_order=true&key='+'a'.repeat(64)])
    assert.equal(paymentReturnUrl(old,path,'/checkout/'),old+path)
  assert.equal(paymentReturnUrl(old,'https://foreign.test','/payment/return/'),old+'/payment/return/')
})

test('standard checkout rejects Deposit, quote, missing price, expired activity and depleted quota',()=>{
  const item:any=saleCart().items[0]
  for (const change of [{title:'Ring / Deposit'},{metadata:{requires_quote:true}},{calculated_price:{calculated_amount:null}}])
    assert.throws(()=>checkStandardItem({...item,variant:{...item.variant,...change}},'usd'),{code:'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT'})
  item.product.metadata.legacy.seckill.end_ts=1
  assert.throws(()=>checkStandardItem(item,'usd'),{code:'SALE_EXPIRED'})
  Object.assign(item.product.metadata.legacy.seckill,{end_ts:0,total:0})
  assert.throws(()=>checkStandardItem(item,'usd'),{code:'SALE_QUOTA_EXHAUSTED'})
})

test('standard checkout prepares and initiates card and Apple Pay at and above the old limit', async t => {
  const url = 'postgres://storefront-limit-fixture'
  const storefront = 'https://store.example.test'
  const previous = process.env
  process.env = { ...previous, DATABASE_URL: url, CUSTOM_STOREFRONT_URL: storefront,
    OCEAN_ENABLED: 'true', APPLEPAY_ENABLED: 'true', OCEAN_APPLEPAY_MODE: 'hosted' }
  t.after(() => { process.env = previous })

  const methods = PAYMENT_METHODS.map(method => ({ ...method, enabled: true }))
  const paymentSettings = { methods, ocean: { enabled: true, threshold: 1000, currency: 'usd' } }
  t.mock.method(database(url), 'query', async (sql: string, values: unknown[]) => {
    if (values[0] === 'settings:payments') return { rows: [{ payload: paymentSettings }] }
    if (sql.startsWith('UPDATE d4u_storefront_checkout_attempt')) return { rows: [{ id: 'attempt' }] }
    if (values[0] === 'settings:payment-connections' || sql.startsWith('WITH RECURSIVE') || sql.startsWith('SELECT o.metadata'))
      return { rows: [] }
    assert.fail(`Unexpected payment query: ${sql}`)
  })
  const scope = { resolve: () => ({ graph: async () => ({
    data: methods.map(method => ({ payment_provider: { id: method.id, is_enabled: true } })),
  }) }) }
  const native = checkoutNative(scope as any)
  const cart = saleCart()
  const billing = { ...cart.shipping_address, phone: '+12125552345', province: 'CA', postal_code: '10000' }
  const secret = 'checkout-fixture'
  for (const [id, Provider] of [
    ['pp_oceanpayment_oceanpayment', OceanPaymentProvider],
    ['pp_oceanpayment-applepay_oceanpayment', OceanApplePayProvider],
  ] as const) {
    const provider = new Provider({}, { account: 'fixture', terminal: 'fixture', secure_code: 'fixture',
      session_secret: secret, database_url: url, storefront_url: storefront, backend_url: storefront, environment: 'sandbox' })
    const binding = { attempt_ref: 'chk_' + randomBytes(32).toString('base64url'), payment_collection_id: 'pc', provider_id: id }
    const data = { session_id: 'payses_fixture', billing_address: billing, email: cart.email, ip_address: '127.0.0.1' }
    for (const total of [1000, 2500]) {
      await native.policy({ ...cart, total, billing_address: billing }, id, data.ip_address)
      const input = { amount: total, currency_code: cart.currency_code, data }
      const result = await provider.initiatePayment({ ...input, data: {
        ...data, ...binding, return_profile: 'next_storefront', profile_proof: seal(binding, secret),
      } })
      assert.equal(result.status, 'pending')
      assert.equal((result.data?.fields as Record<string, string>).order_amount, total.toFixed(2))
      const direct = await provider.initiatePayment({...input,currency_code:'eur'})
      const fields = direct.data?.fields as Record<string,string>
      assert.equal(fields.order_currency,'EUR')
      assert.equal(fields.billing_ip,'')
    }
  }
})

test('standard checkout resolves active leaf ancestry and rejects deposits while admitting full-payment or ready-to-ship SKUs',async t=>{
  const {pg} = await checkoutFixture()
  t.after(()=>pg.close())
  process.env.DATABASE_URL='postgres://category-fixture'
  t.mock.method(database(process.env.DATABASE_URL),'query',pg.query.bind(pg))
  await pg.exec(`INSERT INTO product_category VALUES ('hc',null,true,null,'high-custom'),('chain','hc',true,null,'chain'),('tennis','chain',true,null,'tennis');
    INSERT INTO product_category_product VALUES('prod','tennis')`)
  const cart:any=saleCart(),item=cart.items[0]
  item.product.metadata={legacy:{type:'simple',is_ready_to_ship:false}}
  item.product.categories=[{handle:'tennis'}]
  item.unit_price=50
  const v={...item.variant,title:'Default',id:item.variant_id,product_id:item.product_id,
    product:{sales_channels:[{id:cart.sales_channel_id}]},options:[] as any[],metadata:{} as any,
    calculated_price:{calculated_amount:50,original_amount:50}}
  const scope:any={resolve:()=>({graph:async ({entity,fields})=>{
    if (entity==='cart') {
      assert.ok(fields.includes('items.product.metadata'))
      return {data:[cart]}
    }
    assert.equal(entity,'variant')
    assert.ok(fields.includes('options.value'))
    return {data:[v]}
  }})}
  const native=checkoutNative(scope)
  const current=await native.cart(cart.id)
  const conflict={status:409,code:'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT'}
  await assert.rejects(native.validate(current),conflict)
  await pg.query("INSERT INTO d4u_custom_product_spec(id,product_id,pricing_mode) VALUES ('s','prod','standard')")
  await native.validate(current)
  item.product.metadata.is_ready_to_ship=true
  await pg.query("UPDATE d4u_custom_product_spec SET pricing_mode='custom_quote',self_serve_deposit_enabled=true")
  await assert.rejects(native.validate(current),conflict)
  await pg.query("UPDATE d4u_custom_product_spec SET deleted_at=now()")
  await native.validate(current)
  item.product.categories=[{handle:'semi-custom'}]
  await pg.exec("UPDATE product_category SET is_active=false WHERE id='chain'")
  item.product.metadata={legacy:{is_semi:true}}
  item.unit_price=v.calculated_price.calculated_amount=100
  v.title='no chain / 14k-gold-color / deposit / brassmoissanites'
  await assert.rejects(native.validate(current),conflict)
  v.title='10 / First Deposit / brassmoissanitescz / 14k-gold-color'
  await assert.rejects(native.validate(current),conflict)
  v.title='Custom'
  v.options=[{option_id:'unmapped-import',value:'first-deposit'}]
  await assert.rejects(native.validate(current),conflict)
  v.options=[]
  v.metadata={catalog_pricing:{options:{'Payment Type':'deposit'}}}
  await assert.rejects(native.validate(current),conflict)
  v.metadata={}
  v.title='no chain / 14k-gold-color / full-payment / brassmoissanites'
  await native.validate(current)
  v.title='10 / full-payment / brassmoissanitescz / 14k-gold-color'
  item.unit_price=v.calculated_price.calculated_amount=390
  await native.validate(current)
})

for (const method of ['Klarna','Afterpay'] as const) test('verified '+method+' approval stops cart payment and a later failure reopens it without a capture',async t=>{
  const {pg,work}=await checkoutFixture()
  t.after(()=>pg.close())
  const secret='fixture',ref='chk_'+randomBytes(32).toString('base64url')
  const cart=saleCart()
  const caller={channels:['channel'],ip:'127.0.0.1',capability:randomBytes(32).toString('base64url')}
  const provider=method==='Klarna'?'pp_oceanpayment-klarna_oceanpayment':'pp_oceanpayment-afterpay_oceanpayment'
  const binding={session_id:'payses_1',attempt_ref:ref,amount:'10.00',currency:'USD',trade_id:'12345',method}
  const receipt={payment_status:'-1',payment_authType:'1',payment_details:'80000:Transaction Approved',
    methods:method,payment_id:'12345',response_type:'1',notice_type:'transaction',
    order_number:binding.session_id,order_amount:binding.amount,order_currency:binding.currency}
  cart.payment_collection={id:'pc',payment_sessions:[{id:binding.session_id,provider_id:provider}]}
  await pg.query("INSERT INTO payment_session VALUES('payses_1','pc',$1,'pending',$2,null)",
    [provider,JSON.stringify({binding,seal:seal(binding,secret)})])
  await pg.query(`INSERT INTO d4u_storefront_checkout_attempt(id,attempt_ref,capability_hash,idempotency_key,
    fingerprint_hash,cart_id,cart_revision,provider_id,return_profile,payment_collection_id,payment_session_id,
    amount_major,currency_code,state,expires_at) VALUES('prior',$1,$2,'first','hash','cart',$3,$4,
    'next_storefront','pc','payses_1','10.00','usd','awaiting_provider',now()+interval '1 hour')`,
    [ref,sha256(caller.capability),cartRevision(cart),provider])
  await pg.query("INSERT INTO d4u_content_record VALUES('receipt','ocean-receipt:payses_1',$1,null)",[receipt])
  let calls=0
  const native:any={cart:async()=>cart,order:async()=>undefined,finish:async()=>{calls++}}
  const url='postgres://installment-'+method
  process.env.DATABASE_URL=url
  const rt='rt_'+randomBytes(32).toString('base64url')
  await pg.query('UPDATE d4u_storefront_checkout_attempt SET return_token_hash=$1',[sha256(rt)])
  const sql=async(q:string,args?:any[])=>({...await pg.query(q,args),command:q})
  t.mock.method(database(new URL(url+'?application_name=d4u_storefront_locks').href),'connect',async()=>({query:sql,release(){}}))
  const stateless=()=>confirmStorefrontReturn(work,native,{rt,cancelled:true},caller.channels,secret)
  assert.deepEqual(await stateless(),{state:'verifying',safe_to_retry:false,currency_code:'usd',amount:'10.00',
    [method==='Klarna'?'klarna_approved':'afterpay_approved']:true,retry_after_seconds:3})
  await assert.rejects(cancelInstallmentAttempt(work,native,ref,caller,secret),{code:'CANCELLATION_UNCONFIRMED'})
  const approved=await completeAttempt(work,native,ref,caller,secret)
  assert.equal(approved.klarna_approved,method==='Klarna'?true:undefined)
  assert.equal(approved.afterpay_approved,method==='Afterpay'?true:undefined)
  assert.equal(approved.safe_to_retry,false)
  assert.equal(approved.action,undefined)
  assert.equal(approved.state,'verifying')
  assert.equal(calls,0)
  await pg.query("UPDATE d4u_content_record SET payload=$1 WHERE id='receipt'",[{...receipt,payment_status:'0'}])
  const failure=await readAttempt(work,native,ref,caller,secret)
  assert.equal(failure.klarna_approved,undefined)
  for (let n=0;n<2;n++) assert.deepEqual(await stateless(),{state:'declined',safe_to_retry:true,currency_code:'usd',amount:'10.00'})
  assert.equal(failure.afterpay_approved,undefined)
  assert.equal(failure.safe_to_retry,true)
  await pg.query("UPDATE d4u_storefront_checkout_attempt SET state='declined'")
  for (const payment_details of ['50008:Transaction canceled by customer','80101:Customer canceled transaction','80010:Transaction Do Not Honour']) {
    await pg.query("UPDATE d4u_content_record SET payload=$1 WHERE id='receipt'",[{...receipt,payment_status:'0',payment_details}])
    const state = payment_details.startsWith('80010:') ? 'declined' : 'cancelled'
    assert.equal((await completeAttempt(work,native,ref,caller,secret)).state,state)
    assert.deepEqual(await stateless(),{state,safe_to_retry:true,currency_code:'usd',amount:'10.00'})
  }
})

test('expired installments require the original capability and confirmed remote close',async t=>{
  const {pg,work}=await checkoutFixture()
  t.after(()=>pg.close())
  const previous=process.env
  process.env={...previous,WOO_KLARNA_ACCOUNT:'001',WOO_KLARNA_TERMINAL:'002',WOO_KLARNA_SECURE_CODE:'fixture'}
  t.after(()=>{process.env=previous})
  const secret='fixture',ref='chk_'+randomBytes(32).toString('base64url')
  const cart=saleCart()
  const caller={channels:['channel'],ip:'127.0.0.1',capability:randomBytes(32).toString('base64url')}
  const provider='pp_oceanpayment-klarna_oceanpayment'
  const binding={session_id:'payses_1',attempt_ref:ref,amount:'10.00',currency:'USD',trade_id:'12345',method:'Klarna'}
  await pg.query("INSERT INTO payment_session VALUES('payses_1','pc',$1,'pending',$2,null)",
    [provider,JSON.stringify({binding,seal:seal(binding,secret)})])
  await pg.query(`INSERT INTO d4u_storefront_checkout_attempt(id,attempt_ref,capability_hash,idempotency_key,
    fingerprint_hash,cart_id,cart_revision,provider_id,return_profile,payment_collection_id,payment_session_id,
    amount_major,currency_code,state,expires_at) VALUES('prior',$1,$2,'first','hash','cart',$3,$4,
    'next_storefront','pc','payses_1','10.00','usd','expired',now()-interval '1 minute')`,
    [ref,sha256(caller.capability),cartRevision(cart),provider])
  const native:any={cart:async()=>cart,order:async()=>undefined}
  let calls=0
  t.mock.method(globalThis,'fetch',async(url)=>{
    calls++
    if (String(url).endsWith('/check/normal')) {
      const row={account:'001',terminal:'002',order_number:'payses_1',order_currency:'USD',order_amount:'10.00',
        order_sourceUrl:'',payment_id:'12345',payment_results:'-1',payment_dateTime:'',auth_status:'0'}
      const signValue=sha256(Object.values(row).join('')+'fixture')
      return new Response('<response><paymentInfo>'+Object.entries({...row,signValue}).map(([k,v])=>'<'+k+'>'+v+'</'+k+'>').join('')+'</paymentInfo></response>')
    }
    const details='80103:Order closed successfully'
    const signature=sha256('00100212345payses_11'+details+(calls === 2 ? 'bad' : 'fixture'))
    return new Response('<respon><account>001</account><terminal>002</terminal><order_number>payses_1</order_number>'+
      '<payment_id>12345</payment_id><payment_status>1</payment_status><payment_details>'+details+
      '</payment_details><signValue>'+signature+'</signValue></respon>')
  })
  const cancel=()=>cancelInstallmentAttempt(work,native,ref,caller,secret)
  await assert.rejects(cancelInstallmentAttempt(work,native,ref,{...caller,capability:'invalid'},secret),{code:'ATTEMPT_NOT_FOUND'})
  assert.equal(calls,0)
  await assert.rejects(cancel(),{code:'CANCELLATION_UNCONFIRMED'})
  // A subsequent retry must still perform both check and signed close when Medusa removes the session.
  await pg.exec(`UPDATE d4u_storefront_checkout_attempt SET gateway_binding=(SELECT data FROM payment_session WHERE id='payses_1');
    DELETE FROM payment_session WHERE id='payses_1'`)
  assert.equal((await cancel()).safe_to_retry,true)
  assert.equal((await cancel()).state,'cancelled')
  assert.equal((await readAttempt(work,native,ref,caller,secret)).safe_to_retry,true)
  assert.equal((await cancel()).state,'cancelled')
  assert.equal(calls,4)
  await pg.query("INSERT INTO payment VALUES ('payses_1',now(),null,'{}')")
  assert.equal((await cancel()).state,'captured_order_pending')
  assert.equal(calls,4)
})

test('durable checkout idempotency, capability, read-only status, signed profile, late captures and native order recovery',async t=>{
  const {pg,work}=await checkoutFixture()
  t.after(()=>pg.close())
  const url='postgres://storefront-checkout-fixture',secret='offline-secret'
  process.env.DATABASE_URL=url
  process.env.COOKIE_SECRET=secret
  process.env.CUSTOM_STOREFRONT_URL='https://store.example.test'
  const sql=async(q:string,args?:any[])=>({...await pg.query(q,args),command:q==='COMMIT'?'COMMIT':undefined})
  for(const key of [url,url+'/?application_name=d4u_storefront_locks',new URL(url+'?application_name=d4u_storefront_locks').href]) {
    const pool=database(key)
    t.mock.method(pool,'query',sql)
    t.mock.method(pool,'connect',async()=>({query:sql,release(){}}))
  }
  const cart=saleCart()
  const provider='pp_oceanpayment_oceanpayment'
  const caller={channels:['channel'],ip:'127.0.0.1',capability:randomBytes(32).toString('base64url')}
  let order:any,starts=0,finishes=0
  const native:any={cart:async()=>cart,validate:async()=>{},policy:async()=>{},order:async()=>order,
    collection:async()=>'pc',finish:async()=>{finishes++;throw Error('native creation interrupted')},
    initiate:async(_cart,a)=>{
      starts++
      await pg.query("INSERT INTO payment_session VALUES('payses_1','pc',$1,'pending',$2,null)",[provider,JSON.stringify({binding:{session_id:'payses_1'}})])
      const binding={attempt_ref:a.attempt_ref,payment_collection_id:'pc',provider_id:provider}
      const data={...binding,return_profile:'next_storefront',profile_proof:seal(binding,secret)}
      await assert.rejects(bindStorefrontProfile(url,secret,'payses_1',{...data,profile_proof:'bad'}))
      assert.equal((await bindStorefrontProfile(url,secret,'payses_1',data))!.ref,a.attempt_ref)
      await saveStorefrontAction(url,secret,a.attempt_ref,'payses_1',{kind:'ocean_embedded',method:'Credit Card',sandbox:true,fields:{order_number:'payses_1'}})
      cart.payment_collection={id:'pc',payment_sessions:[{id:'payses_1',provider_id:provider}]}
    }}
  const input={cart_id:cart.id,provider_id:provider,cart_revision:cartRevision(cart)}
  await assert.rejects(createAttempt(work,native,{...input,cart_revision:'stale'},'key',caller,secret),{code:'CART_CHANGED',cart_revision:input.cart_revision})
  const created=await createAttempt(work,native,input,'first',caller,secret)
  const ref=created.attempt_ref
  const lost = await createAttempt(work,native,input,'first',{...caller,capability:undefined},secret)
  assert.equal(lost.attempt_ref,ref);assert.equal(lost.capability_token,undefined);assert.equal(lost.action,undefined)
  assert.equal(created.state,'awaiting_provider'); assert.equal(created.capability_token,caller.capability)
  const [row]=(await pg.query<any>('SELECT * FROM d4u_storefront_checkout_attempt')).rows
  assert.notEqual(row.capability_hash,caller.capability); assert.ok(!row.action_ciphertext.includes('order_number'))
  assert.equal(created.action?.kind,'ocean_embedded')
  for(const key of ['first','second']) {
    const replay=await createAttempt(work,native,input,key,caller,secret)
    assert.equal(replay.attempt_ref,ref); assert.equal(replay.capability_token,undefined)
    assert.equal(replay.action,undefined)
    await assert.rejects(createAttempt(work,native,{...input,provider_id:'other'},key,caller,secret),{code:'IDEMPOTENCY_CONFLICT'})
  }
  assert.equal(starts,1)
  const recovered = await readPreparedAttempt(work,native,cart.id,caller,secret)
  assert.equal(recovered.attempt_ref,ref)
  assert.equal(recovered.capability_token,undefined)
  assert.equal(recovered.action,undefined)
  assert.equal(starts,1)
  for(const bad of [{...caller,capability:'wrong'},{...caller,capability:randomBytes(32).toString('base64url')},{...caller,channels:['other']}]) {
    await assert.rejects(readAttempt(work,native,ref,bad,secret),{code:'ATTEMPT_NOT_FOUND'})
    await assert.rejects(readPreparedAttempt(work,native,cart.id,bad,secret),{code:'ATTEMPT_NOT_FOUND'})
  }
  await assert.rejects(readPreparedAttempt(work,native,'another',caller,secret),{code:'ATTEMPT_NOT_FOUND'})
  const req:any={params:{ref},body:{},scope:{resolve:()=>({graph:async()=>({data:[]}),error(){}})},
    publishable_key_context:{sales_channel_ids:['channel']},get:(key)=>key==='x-d4u-checkout-capability'?caller.capability:'first'}
  const res:any={headers:{},status(code){this.code=code;return this},setHeader(k,v){this.headers[k]=v},json(data){this.body=data;return this}}
  await create({...req,body:{...input,amount:0}},res);assert.equal(res.code,400)
  await recover({...req,query:{cart_id:[cart.id]}},res);assert.equal(res.code,400)
  await recover({...req,query:{cart_id:cart.id},get:()=>''},res);assert.equal(res.code,404)
  await GET({...req,get:()=>''},res);assert.equal(res.code,404)
  await complete({...req,get:()=>''},res);assert.equal(res.code,404)
  await pg.query("INSERT INTO d4u_content_record VALUES ('receipt','ocean-receipt:payses_1',$1,null)",[JSON.stringify({payment_status:'1',payment_authType:'0'})])
  const before=(await pg.query('SELECT * FROM d4u_storefront_checkout_attempt')).rows
  await recover({...req,query:{cart_id:cart.id}},res)
  assert.equal(res.code,200);assert.equal(res.body.attempt_ref,ref);assert.equal(res.body.state,'captured_order_pending')
  await GET(req,res);assert.equal(res.body.state,'captured_order_pending')
  assert.deepEqual((await pg.query('SELECT * FROM d4u_storefront_checkout_attempt')).rows,before)
  assert.deepEqual(res.headers,{'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'})
  assert.equal(finishes,0)
  assert.equal((await completeAttempt(work,native,ref,caller,secret)).state,'captured_order_pending')
  assert.equal(finishes,1)
  assert.equal((await pg.query<any>('SELECT action_ciphertext FROM d4u_storefront_checkout_attempt')).rows[0].action_ciphertext,null)
  assert.equal((await pg.query<any>('SELECT status FROM d4u_catalog_sale_hold')).rows[0].status,'converted')
  await recordCheckoutReceipt(url,ref,'payses_1',false)
  assert.equal((await readAttempt(work,native,ref,caller,secret)).state,'captured_order_pending')
  await assert.rejects(createAttempt(work,native,{...input,provider_id:'other'},'new',caller,secret),{code:'CHECKOUT_ALREADY_IN_PROGRESS'})
  order={id:'ord',display_id:'9',total:'10.00',status:'pending',currency_code:'usd'}
  assert.deepEqual((await completeAttempt(work,native,ref,caller,secret)).order,order)
  assert.equal(finishes,1)
  req.scope.resolve=()=>({graph:async({entity})=>({data:entity==='order_cart'?[{order_id:order.id}]:[order]})})
  await complete(req,res)
  assert.deepEqual(res.body.order,order)
  await pg.exec('ALTER TABLE d4u_content_record ADD updated_at timestamptz DEFAULT now()')
  await expire({} as any)
})

test('requirePaymentDetails enforces unified contact contract on cart shipping and billing addresses', () => {
  const valid = saleCart()
  requirePaymentDetails(valid)
  requirePaymentDetails({
    ...valid,
    shipping_address: { ...valid.shipping_address, first_name: "O'Brien", last_name: 'Jean-Luc', country_code: 'HK', province: '', postal_code: '' },
    billing_address: { ...valid.billing_address, first_name: 'José', last_name: 'St. Claire Jr.' },
  })
  for (const patch of [
    { email: 'a'.repeat(90) + '@example.test' },
    { shipping_address: { ...valid.shipping_address, first_name: 'John123' } },
    { shipping_address: { ...valid.shipping_address, last_name: 'Smith 💍' } },
    { shipping_address: { ...valid.shipping_address, first_name: '<script>' } },
    { shipping_address: { ...valid.shipping_address, last_name: 'https://spam.test' } },
    { shipping_address: { ...valid.shipping_address, phone: '123' } },
    { shipping_address: { ...valid.shipping_address, city: 'C'.repeat(101) } },
    { shipping_address: { ...valid.shipping_address, city: '12345' } },
    { billing_address: { ...valid.billing_address, address_1: '1 Main\nApt 2' } },
    { billing_address: { ...valid.billing_address, province: '' } },
    { billing_address: { ...valid.billing_address, postal_code: '9000' } },
  ]) {
    assert.throws(() => requirePaymentDetails({ ...valid, ...patch }), { status: 400, code: 'CART_INCOMPLETE' })
  }
})

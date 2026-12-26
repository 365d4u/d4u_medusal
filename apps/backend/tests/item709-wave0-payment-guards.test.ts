import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dirname, join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { WorkflowManager } from '@medusajs/orchestration'
import { completeCartWorkflow, compensatePaymentIfNeededStepId } from '@medusajs/medusa/core-flows'
import PayPal from '../src/modules/paypal/service'
import Ocean, { OceanApplePayProvider, OceanKlarnaProvider, OceanAfterpayProvider } from '../src/modules/oceanpayment/service'
import { oceanOrderRequest } from '../src/modules/oceanpayment/order-api'
import { UnifiedPspGateway } from '../src/modules/unified-payment/gateway'
import { PayPalClient, PayPalDuplicateInvoice, webhookVerification } from '../src/modules/paypal/client'
import { environmentConnections } from '../src/lib/payment-connections'
import { createCustomPaymentGateway } from '../src/adapters/custom-payment-gateway'
import { guardedPayPalRefund } from '../src/modules/payment-shared/refund-guard'
import { database, seal, sha256 } from '../src/modules/payment-shared/security'
import { oceanHostedSessionFields, oceanSessionFields } from '../src/modules/oceanpayment/session'
import { installmentRequest } from '../src/modules/oceanpayment/installments'
import { verifyNotification } from '../src/modules/oceanpayment/protocol'
import { installmentApproved, oceanFinality, KLARNA_PROVIDER } from '../src/modules/payment-shared/ocean-finality'
import { applyNative, validateNative } from '../src/adapters/order-center-native'
import { executeOrderCommand } from '../src/workflows/order-center'
import { protectNativeOrders } from '../src/lib/native-order-boundary'
import { refundOrder, refundShippingFeeBill, refundUnallocatedIntent, closePendingRefund } from '../src/workflows/customization/refunds'
import { POST as order } from '../src/api/admin/custom-orders/[id]/refunds/route'
import { POST as intent } from '../src/api/admin/custom-orders/payment-intents/[id]/refund/route'
import { POST as shipping } from '../src/api/admin/shipping-fee-bills/[id]/refund/route'
import { POST as action } from '../src/api/admin/order-center/orders/[id]/actions/route'
import recovery from '../src/jobs/custom-order-payment-recovery'
import { recordManualRefund } from '../src/modules/customer-account/manual-refunds'
import { Migration20261223052301 } from '../src/modules/customer-account/migrations/Migration20261223052301'
import { Migration20261223052303 } from '../src/modules/customer-account/migrations/Migration20261223052303'
import { Migration20261224052304 } from '../src/modules/customer-account/migrations/Migration20261224052304'
import { disabledRefund } from './historical-refund-fixture'
import { finance } from './customization-fixture'

const address = {first_name:'Zoë',last_name:'Lee',address_1:'1 Main St',country_code:'us',province:'WA',city:'Seattle',postal_code:'98101',phone:'5550100'}
const session = {id:'payses_709',amount:'12.34',currency_code:'usd',email:'a@example.test',ip:'192.0.2.1',address,
  storefront:'https://shop.example.test',backUrl:'https://shop.example.test/return?a=1&b=2',noticeUrl:'https://api.example.test/webhooks/oceanpayment'}
const secret = 'fixture-709'
const headers = {'paypal-auth-algo':'SHA256withRSA','paypal-cert-url':'https://api-m.sandbox.paypal.com/cert',
  'paypal-transmission-id':'message','paypal-transmission-time':'2026-01-01T00:00:00Z','paypal-transmission-sig':'fixture-signature'}
const refund = {id:'WH-709',event_type:'PAYMENT.CAPTURE.REFUNDED',
  resource:{id:'RF-709',status:'COMPLETED',amount:{value:'2.34',currency_code:'USD'},
    supplementary_data:{related_ids:{capture_id:'CAP-709'}}}}

const options={client_id:'fixture',client_secret:secret,environment:'sandbox' as const,session_secret:secret,
  database_url:'postgres://wave0-fixture',webhook_id:'webhook-709',storefront_url:session.storefront,
  account:'acct',terminal:'card',secure_code:secret,backend_url:'https://api.example.test'}
const providers=[PayPal,Ocean,OceanApplePayProvider,OceanKlarnaProvider,OceanAfterpayProvider]

test('refund requests fail before OAuth, transport, config, ledger, Medusa or recovery writes',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async()=>assert.fail('Unexpected network request'))
  const client=new PayPalClient(fetch)
  for (const path of ['/v2/payments/captures/x/refund','/v2/payments/captures/x/ReFund/?a=1',
    '/v1/payments/sale/x/refund','/v2/payments/captures/x/%72efund','/v2/payments/refunds'])
    await assert.rejects(client.request(options,path,'POST'),disabledRefund)
  await assert.rejects(client.request(options,'/v2/payments/captures/x/refund'),disabledRefund)
  await assert.rejects(oceanOrderRequest('applyRefund',{}, {account:'acct',terminal:'card',code:secret},true,fetch,500),disabledRefund)
  await assert.rejects(guardedPayPalRefund('',{} as any,async()=>assert.fail('send')),disabledRefund)
  const gateway=createCustomPaymentGateway({transport:fetch,connections:async()=>assert.fail('config')})
  for(const Provider of providers)
    await assert.rejects(new Provider({},options).refundPayment({amount:1,data:{}}),disabledRefund)
  for (const payment_provider of ['paypal_ppcp','paypal_pay_in_4','ocean_card','ocean_applepay','klarna','afterpay'])
    for(const retry of [true,false])
      await assert.rejects(gateway.refund({payment_provider} as any,{retry} as any),disabledRefund)
  const rt:any={transaction:()=>assert.fail('reservation'),reader:{query:async(sql:string)=>{
    assert.match(sql,/^SELECT /)
    return {rows:sql.includes('FROM d4u_custom_refund')?[{id:'pending'}]:[]}
  }}}
  const warnings:string[]=[]
  const scope:any={resolve:(key:string)=>key==='customizationRuntime'?rt:key==='logger'?
    {warn:(line:string)=>warnings.push(line)}:assert.fail('Unexpected module '+key)}
  for (const run of [refundOrder,refundShippingFeeBill,refundUnallocatedIntent,closePendingRefund])
    await assert.rejects(run(rt,{actor:finance,id:'x',body:{}}),disabledRefund)
  await assert.rejects(executeOrderCommand(rt,scope,finance,{} as any,'ord',{action:'refund'}),disabledRefund)
  for (const cmd of [{action:'refund'},{action:'cancel'}] as any[]) {
    const paid={id:'ord',payment_status:'settled',captured:1234}
    await assert.rejects(validateNative(rt.reader,paid,cmd),disabledRefund)
    await assert.rejects(applyNative(scope,paid,cmd,'staff','key'),disabledRefund)
  }
  for (const [path,post] of [
    ['/admin/custom-orders/o/refunds',order],['/admin/custom-orders/payment-intents/i/refund',intent],
    ['/admin/shipping-fee-bills/b/refund',shipping],['/admin/order-center/orders/o/actions',action],
    ['/admin/payments/p/Refund/',protectNativeOrders],
  ] as const) {
    const req:any={scope,method:'POST',originalUrl:path,params:{id:'o'},body:{action:'refund'},query:{},headers:{},
      staff_grant:{enabled:true,super_admin:true,pages:[]},auth_context:{actor_type:'user',actor_id:'staff'}}
    const res:any={setHeader(){},status(n:number){this.code=n;return this},json(v:any){this.body=v}}
    await (post as any)(req,res,()=>assert.fail(path))
    assert.deepEqual([res.code,res.body.code],[403,disabledRefund.code],path)
  }
  await recovery(scope)
  assert.equal(warnings.length,1)
  assert.match(warnings[0],/pending/)
  assert.equal(fetch.mock.callCount(),0)
})

test('complete-cart compensation logs the refusal after capture without a refund or a replacement session',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async()=>assert.fail('unexpected refund'))
  // Exercise the installed Medusa compensation handler. Replace only the
  // nested workflow dispatcher to connect its payment to the real provider.
  const step=WorkflowManager.getWorkflow(completeCartWorkflow.getName()).handlers_.get(compensatePaymentIfNeededStepId)
  const nested=require(join(dirname(require.resolve('@medusajs/core-flows')),'cart/workflows/refund-payment-recreate-payment-session'))
  const errors:string[]=[]
  const container={resolve:(key:string)=>key==='logger'?{error:(e:string)=>errors.push(e)}:{graph:async({entity})=>({
    data:entity==='payment_session'?[{payment_collection_id:'pc',amount:12.34,payment:{id:'pay',captured_at:new Date()}}]:
      entity==='cart_payment_collection'?[{cart_id:'cart'}]:[],
  })}}
  let calls=0
  t.mock.method(nested,'refundPaymentAndRecreatePaymentSessionWorkflow',()=>({run:async({input})=>{
    assert.equal(input.payment_id,'pay')
    calls++
    return new PayPal({},options).refundPayment({amount:input.amount})
  }}))
  await step.compensate({container,metadata:{},context:{},transaction:{getFlow:()=>({})},step:{definition:{}},
    invoke:{[compensatePaymentIfNeededStepId]:{output:'payses_709'}}})
  assert.equal(calls,1)
  assert.equal(errors.length,1)
  assert.match(errors[0],/AUTOMATIC_PSP_REFUND_DISABLED/)
  assert.equal(fetch.mock.callCount(),0)
})

// Literal vectors frozen against origin/main 90959a08. The second digest
// covers the entire serialized form, including field order and escaping.
for(const [method,terminal,signature,wire,signValue] of [
  ['Credit Card','card','f4e65859cb840d9055ca0fa6e7a69e5ead406ab93fac69b033ee80aa5689e8cf',
    '9c4792427d3f0fb65fc32733c3272e2ebd91be2a8eee8472be5379c77be33689','5bbdaad38a21a0db4a42ef391e0c0082a77f2c2b40909818553aaa8041c801cd'],
  ['ApplePay','apple','b470b990ddaa035729f601b3120cff5146cb1737f16703b50f4864789f02ef34',
    '6e23c66d3491fc0f1a3d31a0682693c692cacf31faac49d284068aa83610e8dd','61f2fb6194239e2a2b92b9519789423322106de6ccf3dcd4cb40f56961ab932d'],
  ['Klarna','klarna','d81c44f91f7b4dd443e09a643e5923931d9ab18ef6a3d81d12a7c47d911b92b9',
    '89c4b00c66c15334023445d1271e91c7220fdd328d052e6152eccf9531c635da','7da44302b8a116bbfb528ad3ea7077950bafc7029770a96d260b238432e3f2fe'],
  ['Afterpay','afterpay','2a1f9b547e9be893d9a59f2f53e5a3051e624288db5dba9197e5a3558fb286b0',
    '86e224ace0a3a831ec345eca337b258dcaf44676ce83e48660ef653db7ac1e66','4a8131200b3afa228f76b9e057a213fda41606b79f5f302257dee123a90c5d1a'],
] as const) test(method+' request and signed callback bytes',()=>{
  const credentials={account:'acct',terminal,code:secret}
  const input={...session,method,publicKey:'public-709'}
  const fields=method==='Credit Card' ? oceanSessionFields(credentials,input) :
    method==='ApplePay' ? oceanHostedSessionFields(credentials,input) :
    installmentRequest(credentials,input,method,address,[{type:'1',title:'Ring',sku:'R-709',quantity:1,cents:1234,tax:0}])
  const notification={account:'acct',terminal,methods:method,order_number:session.id,order_currency:'USD',
    order_amount:'12.34',order_notes:'note',card_number:'****7090',payment_id:'sale-709',payment_authType:method==='Klarna'?'1':'0',
    payment_status:method==='Klarna'?'-1':'1',payment_details:method==='Klarna'?'80000:approved':'ok',payment_risk:'low',
    notice_type:'transaction',response_type:'1'}
  assert.equal(fields.signValue,signature)
  const serialized=sha256(new URLSearchParams(fields).toString())
  if (method==='Klarna' || method==='Afterpay') {
    // The payment waves changed only itemList from an indexed object to an array.
    // Pin the deployed form and check every other byte against the main vector.
    assert.ok('itemList' in fields)
    const lines=JSON.parse(fields.itemList)
    assert.ok(Array.isArray(lines))
    assert.equal(serialized,method==='Klarna' ?
      '73dce3a6d3196770f967ac83da72146ea57c84b5321031b60633232af92ff924' :
      'b630fb87f0d875603d6b2af0bd7a438b394f6e53f680e0a64104d469d3382094')
    assert.equal(sha256(new URLSearchParams({...fields,itemList:JSON.stringify({...lines})}).toString()),wire)
  } else assert.equal(serialized,wire)
  verifyNotification({...notification,signValue},credentials.account,terminal,secret)
  assert.throws(()=>verifyNotification({...notification,signValue,order_amount:'12.35'},credentials.account,terminal,secret))
  if(method==='Klarna') {
    const binding={session_id:session.id,method,trade_id:notification.payment_id,amount:session.amount,currency:'USD'}
    assert.ok(installmentApproved(session.id,KLARNA_PROVIDER,binding,notification))
    assert.equal(installmentApproved(session.id,KLARNA_PROVIDER,binding,{...notification,payment_details:'800001'}),false)
    assert.equal(oceanFinality('notification',notification,binding),'pending')
  }
})

test('PayPal checkout sends the frozen Orders v2 request and idempotency key',async()=>{
  const config=environmentConnections({})
  config.revision=1
  Object.assign(config.paypal,{environment:'sandbox',client_id:'fixture',client_secret:secret})
  const intent_no='d4u_ci_00000000-0000-4000-8000-000000000709'
  const gateway=createCustomPaymentGateway({storefront:session.storefront,connections:async()=>config,
    transport:async(url,init)=>{
      if(String(url).endsWith('/v1/oauth2/token')) return Response.json({access_token:'token',expires_in:300})
      assert.equal(String(url),'https://api-m.sandbox.paypal.com/v2/checkout/orders')
      assert.equal(init?.method,'POST')
      assert.equal(new Headers(init?.headers).get('PayPal-Request-Id'),'72222b346d94bb3c378f8bb9d94545e2')
      assert.equal(init?.body,'{"intent":"CAPTURE","purchase_units":[{"custom_id":"'+intent_no+
        '","amount":{"value":"12.34","currency_code":"USD"}}],"payment_source":{"paypal":{"experience_context":'+
        '{"brand_name":"365D4U","user_action":"PAY_NOW",'+
        '"return_url":"https://shop.example.test/pay/return?ref=709",'+
        '"cancel_url":"https://shop.example.test/pay/return?ref=709&cancelled=1"}}}}')
      return Response.json({id:'ORDER709',purchase_units:[{custom_id:intent_no,payee:{merchant_id:'MERCHANT'},
        amount:{value:'12.34',currency_code:'USD'}}]})
    }})
  const order=await gateway.createSession({intent_no,payment_config_version:1,payment_provider:'paypal_ppcp',
    currency_code:'usd',amount_cents:1234,return_path:'/pay/return?ref=709'} as any,{},undefined,undefined,
    {first_name:'Test',last_name:'Buyer',address_1:'123 Main St',country_code:'us'})
  assert.equal(order.id,'ORDER709')
})

test('PayPal signed envelope and Ocean notices are verified, deduplicated and held for reconciliation only',async t=>{
  assert.equal(sha256(JSON.stringify(webhookVerification(options.webhook_id,headers,refund))),
    '2202fbb9f7698c15be3d59fcc6833c54094b7a51352c1064f671a49b5f506ebe')
  assert.equal(seal({session_id:session.id,order_id:'ORDER709',amount:session.amount,currency:'USD'},secret),
    '5f6fee4f8c7d2e5cbb018873b62e36841ff676564b4a6367d1037797ba9d0f40')
  const pg=new PGlite()
  t.after(()=>pg.close())
  await pg.exec(`CREATE TABLE d4u_content_record(id text,key text,payload jsonb,created_at timestamptz,updated_at timestamptz,deleted_at timestamptz);
    CREATE UNIQUE INDEX alive ON d4u_content_record(key) WHERE deleted_at IS NULL;
    CREATE TABLE d4u_payment_gateway_evidence(session_id text,business_env text,gateway_family text,psp_transaction_id text);
    CREATE TABLE d4u_storefront_checkout_attempt(payment_session_id text,provider_id text,gateway_binding jsonb,deleted_at timestamptz);
    CREATE TABLE payment_session(id text,amount numeric,currency_code text,provider_id text,data jsonb)`)
  t.mock.method(database(options.database_url),'query',pg.query.bind(pg))
  const calls:string[]=[]
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const path=new URL(String(url)).pathname
    calls.push(path)
    if(path==='/v1/oauth2/token') return Response.json({access_token:'token',expires_in:300})
    assert.equal(path,'/v1/notifications/verify-webhook-signature')
    const body=JSON.parse(init.body)
    assert.equal(body.webhook_id,options.webhook_id)
    return Response.json({verification_status:body.transmission_sig==='fixture-signature'?'SUCCESS':'FAILURE'})
  })
  const paypal=new PayPal({},options)
  const dispute={id:'WH-8',event_type:'CUSTOMER.DISPUTE.CREATED',resource:{dispute_id:'D-709',
    disputed_transactions:[{seller_transaction_id:'CAP-709'}],dispute_amount:{currency_code:'USD',value:'10.00'}}}
  for (const data of [refund,dispute,{id:'WH-9',event_type:'PAYMENT.CAPTURE.REVERSED',resource:{id:'CAP-709'}}]) {
    await assert.rejects(paypal.getWebhookActionAndData({data,rawData:'',headers:{...headers,'paypal-transmission-sig':'forged'}}),/signature/)
    for(let i=0;i<2;i++) assert.equal((await paypal.getWebhookActionAndData({data,headers,rawData:''})).action,'not_supported')
  }
  const binding={session_id:session.id,amount:session.amount,currency:'USD',method:'Credit Card'}
  await pg.query("INSERT INTO payment_session VALUES($1,12.34,'usd','pp_oceanpayment_oceanpayment',$2)",
    [session.id,{binding,seal:seal(binding,secret)}])
  const ocean=new Ocean({},options)
  const fields={account:'acct',terminal:'card',order_number:session.id,order_currency:'USD',order_amount:'12.34',
    order_notes:'note',card_number:'****7090',payment_id:'sale-709',payment_authType:'0',payment_status:'1',
    payment_details:'ok',payment_risk:'low',notice_type:'chargeback',refund_amount:'9999',
    signValue:'5bbdaad38a21a0db4a42ef391e0c0082a77f2c2b40909818553aaa8041c801cd'}
  await assert.rejects(ocean.getWebhookActionAndData({data:{...fields,payment_id:'wrong'},headers:{},rawData:''}),/signature/)
  for(let i=0;i<2;i++) assert.equal((await ocean.getWebhookActionAndData({data:fields,headers:{},rawData:''})).action,'not_supported')
  const {rows}=await pg.query("SELECT payload->>'event' event,payload->>'amount_minor' amount,payload->>'capture' capture FROM d4u_content_record ORDER BY event")
  assert.deepEqual(rows,[
    {event:'CUSTOMER.DISPUTE.CREATED',amount:'1000',capture:'CAP-709'},
    {event:'PAYMENT.CAPTURE.REFUNDED',amount:'234',capture:'CAP-709'},
    {event:'PAYMENT.CAPTURE.REVERSED',amount:null,capture:'CAP-709'},
    {event:'ocean.chargeback',amount:null,capture:'sale-709'},
  ])
  assert.equal(calls.filter(path=>path.includes('verify-webhook')).length,9)
  assert.equal(calls.filter(path=>path.includes('refund')).length,0)
})

test('manual-refunds posts the finance record once without a PSP call',async t=>{
  const pg=new PGlite()
  t.after(()=>pg.close())
  const fetch=t.mock.method(globalThis,'fetch',async()=>assert.fail('Unexpected network request'))
  await pg.exec(`CREATE TABLE d4u_customer_profile(customer_no text PRIMARY KEY);
    CREATE TABLE d4u_shipping_fee_bill(id text PRIMARY KEY);
    CREATE TABLE payment(id text,payment_collection_id text);
    CREATE TABLE order_payment_collection(order_id text,payment_collection_id text,deleted_at timestamptz);
    CREATE TABLE "order"(id text,display_id int);
    CREATE TABLE d4u_custom_payment_intent(provider_payment_id text,payment_provider text,payment_method text,
      payment_card_id text,custom_order_id text,deleted_at timestamptz,status text);
    CREATE TABLE d4u_custom_payment_tranche(id text,custom_order_id text,payment_card_id text,provider_payment_id text)`)
  for (const Migration of [Migration20261223052301,Migration20261223052303,Migration20261224052304]) {
    const m=new Migration(null!,null!)
    await m.up()
    for(const sql of m.getQueries()) await pg.query(String(sql))
  }
  await pg.exec(`INSERT INTO d4u_order(id,order_no,origin,title,status,product_total_cents,grand_total_cents,total_paid_cents)
    VALUES('o','ORD709','legacy_flow','Ring','active',1234,1234,1234)`)
  const record=()=>recordManualRefund(pg as any,'o','finance',{amount_cents:234,reason:'Merchant portal',
    refund_channel:'paypal_manual',external_refund_ref:'RF-709',idempotency_key:'manual-709'})
  const posted=await record()
  assert.equal(posted.order.total_paid_cents,1000)
  assert.equal(posted.refunds[0].manual_refund?.external_refund_ref,'RF-709')
  assert.equal((await record()).refunds[0].id,posted.refunds[0].id)
  assert.equal(fetch.mock.callCount(),0)
})

test('Unified PayPal sends only server-bound invoice numbers, never delivery data',async()=>{
  const config=environmentConnections({})
  config.revision=1
  Object.assign(config.paypal,{environment:'sandbox',client_id:'fixture',client_secret:secret})
  const requests:any[]=[]
  const client=createCustomPaymentGateway({storefront:session.storefront,connections:async()=>config,
    transport:async(url,init)=>{
      if(String(url).endsWith('/token')) return Response.json({access_token:'fixture',expires_in:300})
      const body=JSON.parse(String(init?.body))
      requests.push(body)
      return Response.json({id:'ORDER709',links:[{rel:'approve',href:'https://www.sandbox.paypal.com/checkoutnow?token=ORDER709'}],
        purchase_units:[{...body.purchase_units[0],payee:{merchant_id:'MERCHANT'}}]})
    }})
  const gateway=new UnifiedPspGateway(undefined,client)
  const quote={contact:{email:session.email,billing_address:address,shipping_address:address}} as any
  // Both legacy and token invoices resolve to invoice. Deposits resolve to payment_card.
  for (const [kind,display] of [['invoice','200001'],['invoice','100001'],['invoice','1234567890123'],
    ['cart','200001'],['payment_card','100001'],['custom_order','200001'],['payment_card','deposit']]) {
    const intent_no='d4u_pi_'+String(requests.length).padStart(28,'0')
    const i={id:'upi_709',intent_no,target_type:kind,target_display_ref:display,channel:'paypal',platform:'web',
      payment_config_version:1,currency_code:'usd',amount_cents:1234,plan_json:{}} as any
    await gateway.start(i,quote,'urt_fixture')
    const body=requests.at(-1)
    assert.deepEqual(body.purchase_units,[{custom_id:intent_no,...(kind==='invoice' && {invoice_id:display}),
      amount:{currency_code:'USD',value:'12.34'}}])
    const ctx=body.payment_source.paypal.experience_context
    assert.equal(ctx.brand_name,'365D4U')
    assert.equal(ctx.user_action,'PAY_NOW')
    assert.ok(!('shipping_preference' in ctx))
  }
})

test('PayPal duplicate invoice is distinguishable on create and capture',async()=>{
  const client=new PayPalClient(async url=>String(url).endsWith('/token') ?
    Response.json({access_token:'fixture',expires_in:300}):
    Response.json({name:'UNPROCESSABLE_ENTITY',details:[{issue:'DUPLICATE_INVOICE_ID'}]},{status:422}))
  for (const path of ['/v2/checkout/orders','/v2/checkout/orders/ORDER709/capture'])
    await assert.rejects(client.request({environment:'sandbox',client_id:'fixture',client_secret:secret},path,'POST',{}),PayPalDuplicateInvoice)
})

test('Ocean hosted and embedded checkout use a single bounded shipping address and product summary',()=>{
  const credentials={account:'acct',terminal:'card',code:secret}
  for (const method of ['ApplePay','Credit Card']) {
    const build=method==='ApplePay'?oceanHostedSessionFields:oceanSessionFields
    const fields:Record<string,string>=build(credentials,{...session,method,shipping:{...address,first_name:'é'.repeat(51),
      address_1:'Road,\n'+'a'.repeat(550),city:'',province:' '.repeat(3),postal_code:'9'.repeat(51)},
      items:[{type:'1',title:'A,\n'+'B'.repeat(520),sku:' ,\t'}]})
    assert.ok(!('ship_address' in fields))
    assert.equal(fields.ship_addr.length,500)
    assert.equal(fields.ship_firstName.length,50)
    assert.equal(fields.ship_zip.length,50)
    assert.ok(!('ship_city' in fields || 'ship_state' in fields))
    assert.doesNotMatch(fields.ship_addr+fields.productName,/[,\n]/)
    assert.equal(fields.productName.length,500)
    assert.equal(fields.productSku,session.id)
    assert.equal(fields.signValue,build(credentials,{...session,method}).signValue)
  }
})

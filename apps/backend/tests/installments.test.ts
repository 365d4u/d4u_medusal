import { GET as policy } from '../src/api/store/payment-policy/route'
import { encryptConnections, environmentConnections } from '../src/lib/payment-connections'
import { createCustomPaymentGateway } from '../src/adapters/custom-payment-gateway'
import { UnifiedPaymentCore } from '../src/modules/unified-payment/core'
import { UnifiedPspGateway } from '../src/modules/unified-payment/gateway'
import type { Intent, Quote } from '../src/modules/unified-payment/types'
import assert from 'node:assert/strict'
import {test} from 'node:test'
import { availablePlans, closePendingInstallment, installmentItems, installmentRequest, planCredentials, plans, sendTrade, verifyRedirect, verifyPlanIdentity } from '../src/modules/oceanpayment/installments'
import { cancelOceanCheckout } from '../src/modules/oceanpayment/cancel-checkout'
import { database, seal, sha256 } from '../src/modules/payment-shared/security'
import { OceanAfterpayProvider, OceanKlarnaProvider } from '../src/modules/oceanpayment/service'
import { invoicePaymentState } from '../src/lib/invoice-payment-status'
import { verifyNotification, RESPONSE_FIELDS } from '../src/modules/oceanpayment/protocol'
import { oceanFinality } from '../src/modules/payment-shared/ocean-finality'
import { paidPayload } from '../src/lib/paid-notifications'
import { legacyInstallments } from '../src/lib/payment-policy'
import { beginInvoicePayment, changeInvoicePaymentMethod, invoiceView } from '../src/lib/invoices'

const credentials = {account:'001',terminal:'002',code:'fixture'}
test('only accepts a signed pending installment closure for the bound trade',async()=>{
  const order='payses_order',trade='12345'
  for(const [returnedOrder,returnedTrade,status,detail,badSignature,expected] of [
    [order,trade,'1','80103:Order closed successfully',false,true],
    ['',trade,'1','80103:Order closed successfully',false,true],
    [order,trade,'1','80103:Order closed successfully',true,false],
    [order,'56789','1','80103:Order closed successfully',false,false],
    ['other',trade,'1','80103:Order closed successfully',false,false],
    [order,trade,'0','40014:Cannot cancel',false,false],
    [order,trade,'1','10000:Other transaction',false,false],
  ] as const){
    const ok=await closePendingInstallment(credentials,order,trade,async(url,options)=>{
      assert.equal(url,'https://secure.oceanpayment.com/gateway/service/auth')
      assert.equal(options?.redirect,'error')
      const p=options?.body as URLSearchParams
      assert.equal(p.get('payment_authType'),'4')
      assert.equal(p.get('signValue'),sha256('001002'+trade+order+'4fixture'))
      const sign=sha256('001002'+returnedTrade+returnedOrder+status+detail+(badSignature?'bad':'fixture'))
      return new Response('<respon><account>001</account><terminal>002</terminal><order_number>'+returnedOrder+
        '</order_number><payment_id>'+returnedTrade+'</payment_id><payment_status>'+status+'</payment_status>'+
        '<payment_details>'+detail+'</payment_details><signValue>'+sign+'</signValue></respon>')
    })
    assert.equal(ok,expected)
  }
})
const address = {first_name:'Test',last_name:'Buyer',address_1:'1 Test',city:'NY',phone:'+12125552345',country_code:'us',province:'NY',postal_code:'10022'}
const input = {id:'payses_fixture',address,email:'test@example.invalid',ip:'192.0.2.1',amount:'21.01',currency_code:'usd',
  storefront:'https://shop.example.test',backUrl:'https://shop.example.test/pay/inv_fixture',noticeUrl:'https://shop.example.test/webhooks/oceanpayment'}
const cart = installmentItems({items:[{id:'line1',title:'Chain, Gold',quantity:3,total:'20.01',tax_total:1.01}],shipping_total:1},true)
const invoice = installmentItems({items:[{id:'inv',title:'Custom ring',quantity:1,unit_price:21.01}]})
test('all invoices ignore historical limits and retain Woo provenance',()=>{
  const bill={created_by:'api:woo-bill',display_id:195385,currency_code:'usd',amount:1000,token:'a'.repeat(64)}
  const policy={enabled:true,threshold:1000,currency:'usd'}
  const view=invoiceView(bill,{items:[],payment_collections:[],payment_settings:{ocean:policy},status:'pending'})
  assert.equal(view.ocean_allowed,true)
  assert.equal(view.payment_config.legacy_installments,true)
  assert.equal(legacyInstallments({...bill,created_by:'api:woocommerce-compat'}),false)
  assert.equal(legacyInstallments({...bill,currency_code:'cad'}),false)
  assert.equal(legacyInstallments({...bill,display_id:200001}),false)

})
const response = (overrides={}) => {
  const fields = {account:'001',terminal:'002',order_number:input.id,order_currency:'USD',order_amount:input.amount,
    order_notes:'',payment_id:'010242',pay_url:'https://secure.oceanpayment.com/go?x=1&y=2',pay_results:'1',pay_details:'0000:Success',...overrides}
  return '<?xml version="1.0"?><response>'+Object.entries(fields).map(([k,v])=>'<'+k+'><![CDATA['+v+']]></'+k+'>').join('')+
    '<signValue>'+sha256(Object.values(fields).join('')+credentials.code)+'</signValue></response>'
}
test('saved sandbox connections control policy and unified resolve even with production environment defaults',async t=>{
  const old=process.env
  t.after(()=>{process.env=old})
  process.env={...old,DATABASE_URL:'postgres://example.invalid/sandbox-policy',COOKIE_SECRET:'fixture',
    BUSINESS_ENVIRONMENT:'test',UNIFIED_PAYMENT_CART_ENABLED:'true',OCEAN_ENVIRONMENT:'production',
    OCEAN_ENABLED:'true',OCEAN_ACCOUNT:'card',OCEAN_TERMINAL:'fixture',OCEAN_SECURE_CODE:'fixture',OCEAN_PUBLIC_KEY:'fixture',
    APPLEPAY_ENABLED:'true',OCEAN_APPLEPAY_MODE:'hosted',OCEAN_APPLEPAY_TERMINAL:'apple',OCEAN_APPLEPAY_SECURE_CODE:'fixture',
    PAYPAL_ENABLED:'true',PAYPAL_ENVIRONMENT:'sandbox',PAYPAL_CLIENT_ID:'fixture',PAYPAL_CLIENT_SECRET:'fixture',PAYPAL_WEBHOOK_ID:'fixture'}
  for(const plan of plans) {
    const prefix='OCEAN_'+plan.method.toUpperCase()
    for(const suffix of ['ACCOUNT','TERMINAL','SECURE_CODE']) process.env[prefix+'_'+suffix]='fixture'
    process.env[prefix+'_ENABLED']='true'
  }
  const saved=environmentConnections({...process.env,OCEAN_ENVIRONMENT:'sandbox'})
  saved.revision=7
  const db=database(process.env.DATABASE_URL!)
  t.mock.method(db,'query',async(_sql:string,[key]:string[])=>{
    const payload=key==='settings:payment-connections'?{revision:7}:
      key==='settings:payment-connections:version:7'?encryptConnections(saved):null
    return {rows:payload?[{payload}]:[]}
  })
  let result:any
  await policy({} as any,{setHeader(){},json(value:unknown){result=value}} as any)
  assert.equal(result.ocean_sandbox,true)
  assert.equal(result.ocean_embedded.sandbox,true)
  assert.equal(result.applepay_hosted,true)
  assert.equal(result.ocean_embedded.applepay_enabled,false)
  const q:Quote={type:'cart',id:'cart_test',display:'Test',revision:'fixture',resources:[],plan:{},cents:2101,currency:'usd'}
  const urls:string[]=[]
  const gateway=new UnifiedPspGateway(input.ip,createCustomPaymentGateway({
    storefront:input.storefront,backend:input.storefront,transport:async(url,init)=>{
      urls.push(String(url))
      if(String(url).endsWith('/token')) return Response.json({access_token:'fixture',expires_in:600})
      const [unit]=JSON.parse(String(init?.body)).purchase_units
      return Response.json({id:'TEST',purchase_units:[{...unit,payee:{merchant_id:'fixture'}}],
        links:[{rel:'approve',href:'https://www.sandbox.paypal.com/checkoutnow?token=TEST'}]})
    },
  }))
  const core=new UnifiedPaymentCore({pool:db,secret:'fixture',gateway,
    adapter:()=>({resolve:async()=>q} as any),publish:async()=>{}})
  for(const [country,currency] of [['US','usd'],['CA','usd'],['US','eur']]){
    q.currency=currency
    q.market={shipping_country:country,billing_country:country}
    const response=await core.resolve({version:1,target:{kind:'cart',cart_id:q.id}})
    assert.deepEqual(response.channels,['paypal','ocean_card','applepay_hosted',
      ...(country==='US' && currency==='usd'?['klarna','afterpay']:[])])
  }
  q.currency='usd'
  q.contact={email:input.email,billing_address:address,shipping_address:address,same_address:true}
  for(const channel of ['paypal','ocean_card','applepay_hosted'] as const){
    const pinned=await gateway.config(channel)
    const i={channel,id:'upi_test',target_type:'cart',target_id:q.id,platform:'web',intent_no:input.id,
      amount_cents:'2101',currency_code:q.currency,plan_json:{},payment_config_version:pinned.version,
      environment_config_json:null} as Intent
    const {action}=await gateway.start(i,q,'token')
    if(channel==='paypal') assert.ok(action.type==='redirect_url' && new URL(action.url).host==='www.sandbox.paypal.com')
    if(channel==='ocean_card') assert.ok(action.type==='ocean_embedded' && action.environment==='sandbox')
    if(channel==='applepay_hosted') assert.ok(action.type==='ocean_hosted_post' &&
      action.url==='https://test-secure.oceanpayment.com/gateway/service/pay')
  }
  assert.deepEqual(urls,['https://api-m.sandbox.paypal.com/v1/oauth2/token','https://api-m.sandbox.paypal.com/v2/checkout/orders'])
})

test('live terminals require opt-in, complete credentials and production mode',()=>{
  const env:any = {}
  const ocean = {enabled:true,environment:'production'}
  for (const plan of plans) {
    env['OCEAN_'+plan.method.toUpperCase()+'_ENABLED']='true'
    assert(!availablePlans(ocean,env).some(p=>p.id===plan.id))
    for(const suffix of ['ACCOUNT','TERMINAL','SECURE_CODE']) env[plan.prefix+'_'+suffix]='fixture'
    assert(availablePlans(ocean,env).some(p=>p.id===plan.id))
  }
  assert.equal(availablePlans(ocean,env).length,2)
  assert.deepEqual(availablePlans({...ocean,environment:'sandbox'},env),[])
  env.OCEAN_KLARNA_ACCOUNT='fixture'
  env.OCEAN_KLARNA_TERMINAL='fixture'
  assert.deepEqual(availablePlans({...ocean,environment:'sandbox'},env),[])
  assert.deepEqual(availablePlans({...ocean,enabled:false},env),[])
})

test('production unified Klarna and Afterpay fall back to WOO_* credentials when OCEAN_* credentials are omitted, while sandbox forbids WOO_* fallback',async t=>{
  const old=process.env
  t.after(()=>{process.env=old})
  const baseEnv:Record<string,string>={
    COOKIE_SECRET:'fixture',
    DATABASE_URL:'postgres://example.invalid/prod-woo-fallback',
    BUSINESS_ENVIRONMENT:'production',
    UNIFIED_PAYMENT_CART_ENABLED:'true',
    OCEAN_ENABLED:'true',
    OCEAN_ENVIRONMENT:'production',
    OCEAN_ACCOUNT:'card-acct',
    OCEAN_TERMINAL:'card-term',
    OCEAN_SECURE_CODE:'card-secret',
    OCEAN_PUBLIC_KEY:'card-pubkey',
    APPLEPAY_ENABLED:'true',
    OCEAN_APPLEPAY_MODE:'hosted',
    OCEAN_APPLEPAY_TERMINAL:'apple-term',
    OCEAN_APPLEPAY_SECURE_CODE:'apple-secret',
    PAYPAL_ENABLED:'true',
    PAYPAL_ENVIRONMENT:'production',
    PAYPAL_CLIENT_ID:'pp-client',
    PAYPAL_CLIENT_SECRET:'pp-secret',
    PAYPAL_WEBHOOK_ID:'pp-webhook',
    OCEAN_KLARNA_ENABLED:'true',
    OCEAN_AFTERPAY_ENABLED:'true',
    WOO_KLARNA_ACCOUNT:'woo-klarna-acct',
    WOO_KLARNA_TERMINAL:'woo-klarna-term',
    WOO_KLARNA_SECURE_CODE:'woo-klarna-secret',
    WOO_AFTERPAY_ACCOUNT:'woo-afterpay-acct',
    WOO_AFTERPAY_TERMINAL:'woo-afterpay-term',
    WOO_AFTERPAY_SECURE_CODE:'woo-afterpay-secret',
  }
  // Explicitly omit OCEAN_KLARNA_{ACCOUNT,TERMINAL,SECURE_CODE} and OCEAN_AFTERPAY_{ACCOUNT,TERMINAL,SECURE_CODE}.
  const cleanEnv:Record<string,string|undefined>={...old,...baseEnv}
  for (const plan of plans) {
    for (const suffix of ['ACCOUNT','TERMINAL','SECURE_CODE']) {
      delete cleanEnv['OCEAN_'+plan.method.toUpperCase()+'_'+suffix]
    }
  }
  process.env=cleanEnv

  // 1. Direct planCredentials & availablePlans assertions
  assert.deepEqual(planCredentials(plans[0],process.env,'production'),{
    account:'woo-klarna-acct',terminal:'woo-klarna-term',code:'woo-klarna-secret',
  })
  assert.deepEqual(planCredentials(plans[1],process.env,'production'),{
    account:'woo-afterpay-acct',terminal:'woo-afterpay-term',code:'woo-afterpay-secret',
  })
  assert.deepEqual(availablePlans({enabled:true,environment:'production'},process.env).map(p=>p.id),plans.map(p=>p.id))

  // Sandbox MUST strictly reject WOO_* fallback
  assert.throws(()=>planCredentials(plans[0],process.env,'sandbox'),/Missing installment terminal/)
  assert.throws(()=>planCredentials(plans[1],process.env,'sandbox'),/Missing installment terminal/)
  assert.deepEqual(availablePlans({enabled:true,environment:'sandbox'},process.env),[])

  // 2. Full UnifiedPaymentCore.resolve + UnifiedPspGateway.start in production with WOO_* only
  const db=database(process.env.DATABASE_URL!)
  t.mock.method(db,'query',async()=>({rows:[]}))
  const calls:Array<{url:string;account:string|null;terminal:string|null;method:string|null;backUrl:string|null;sign:string|null}>=[]
  const gateway=new UnifiedPspGateway(input.ip,createCustomPaymentGateway({
    storefront:input.storefront,
    backend:input.storefront,
    assertEnabled:async()=>{},
    connections:async()=>environmentConnections(),
    transport:async(url,init)=>{
      const fields=init?.body as URLSearchParams
      const method=fields.get('methods')
      const secret=method==='Klarna'?'woo-klarna-secret':'woo-afterpay-secret'
      const acct=fields.get('account')!
      const term=fields.get('terminal')!
      calls.push({url:String(url),account:acct,terminal:term,method,backUrl:fields.get('backUrl'),sign:fields.get('signValue')})
      const replyFields={
        account:acct,terminal:term,order_number:fields.get('order_number')!,order_currency:'USD',
        order_amount:fields.get('order_amount')!,order_notes:'',payment_id:'prod_trade_'+method?.toLowerCase(),
        pay_url:'https://secure.oceanpayment.com/go?m='+method,pay_results:'1',pay_details:'0000:Success',
      }
      return new Response('<?xml version="1.0"?><response>'+
        Object.entries(replyFields).map(([k,v])=>'<'+k+'><![CDATA['+v+']]></'+k+'>').join('')+
        '<signValue>'+sha256(Object.values(replyFields).join('')+secret)+'</signValue></response>')
    },
  }))
  const q:Quote={
    type:'cart',id:'cart_prod_woo',display:'ProdWoo',revision:'rev_1',resources:[],plan:{},
    cents:2101,currency:'usd',market:{shipping_country:'US',billing_country:'US'},
    contact:{email:input.email,billing_address:address,shipping_address:address,same_address:true},
    items:invoice,
  }
  const core=new UnifiedPaymentCore({
    pool:db,secret:'fixture',gateway,
    adapter:()=>({resolve:async()=>q} as any),publish:async()=>{},
  })
  const resolvedProd=await core.resolve({version:1,target:{kind:'cart',cart_id:q.id}})
  assert.deepEqual(resolvedProd.channels,['paypal','ocean_card','applepay_hosted','klarna','afterpay'])

  for (const [channel,expectedAccount,expectedTerminal,expectedSecret,expectedMethod] of [
    ['klarna','woo-klarna-acct','woo-klarna-term','woo-klarna-secret','Klarna'],
    ['afterpay','woo-afterpay-acct','woo-afterpay-term','woo-afterpay-secret','Afterpay'],
  ] as const) {
    const pinned=await gateway.config(channel)
    const intent={
      channel,id:'upi_prod_'+channel,target_type:'cart',target_id:q.id,platform:'web',
      intent_no:input.id+'_'+channel,amount_cents:'2101',currency_code:'usd',plan_json:{},
      payment_config_version:pinned.version,environment_config_json:pinned.environmentSnapshot??null,
    } as unknown as Intent
    const {action}=await gateway.start(intent,q,'return_tok')
    assert.deepEqual(action,{
      type:'redirect_url',
      url:'https://secure.oceanpayment.com/go?m='+expectedMethod,
      provider_order_id:'prod_trade_'+channel,
    })
    const call=calls[calls.length-1]
    assert.equal(call.url,'https://secure.oceanpayment.com/gateway/service/sendTrade')
    assert.equal(call.account,expectedAccount)
    assert.equal(call.terminal,expectedTerminal)
    assert.equal(call.method,expectedMethod)
    assert.equal(call.backUrl,input.storefront+'/pay/callback?target=unified&ref='+intent.id+'&rt=return_tok&platform=web')
    assert.ok(call.sign && call.sign.length===64)
    assert.equal(
      call.sign,
      sha256(expectedAccount+expectedTerminal+call.backUrl+intent.intent_no+'USD21.01TestBuyertest@example.invalid'+expectedSecret)
    )
  }

  // 3. Switching OCEAN_ENVIRONMENT=sandbox with only WOO_* credentials MUST disable unified Klarna & Afterpay
  process.env={...cleanEnv,OCEAN_ENVIRONMENT:'sandbox'}
  const resolvedSandbox=await core.resolve({version:1,target:{kind:'cart',cart_id:q.id}})
  assert.deepEqual(resolvedSandbox.channels,['paypal','ocean_card','applepay_hosted'])
})
for (const plan of plans) {
  const {method}=plan
  for(const environment of ['sandbox','production'] as const) test(method+' pins '+environment+' for start, query and close',async t=>{
    const old=process.env
    t.after(()=>{process.env=old})
    const prefix='OCEAN_'+method.toUpperCase()
    process.env={...old,COOKIE_SECRET:'fixture',OCEAN_ENABLED:'true',OCEAN_ENVIRONMENT:environment,
      [prefix+'_ENABLED']:'true',[prefix+'_ACCOUNT']:credentials.account,[prefix+'_TERMINAL']:credentials.terminal,
      [prefix+'_SECURE_CODE']:credentials.code}
    const host=environment==='sandbox'?'https://test-secure.oceanpayment.com':'https://secure.oceanpayment.com'
    const query=environment==='sandbox'?'https://test-query.oceanpayment.com':'https://query.oceanpayment.com'
    const urls:string[]=[]
    const transport:typeof fetch=async(url,init)=>{
      urls.push(String(url))
      assert.equal(init?.redirect,'error')
      const fields=init?.body as URLSearchParams
      assert.equal(fields.get('terminal'),credentials.terminal)
      if(urls.length===1) return new Response(response({pay_url:host+'/redirect'}))
      const row=urls.length===2
        ? {account:credentials.account,terminal:credentials.terminal,order_number:input.id,order_currency:'USD',
          order_amount:input.amount,order_sourceUrl:'',payment_id:'010242',payment_results:'14',payment_dateTime:'',auth_status:'0'}
        : {account:credentials.account,terminal:credentials.terminal,payment_id:'010242',order_number:input.id,
          payment_status:'1',payment_details:'80103:Closed'}
      const xml=Object.entries(row).map(([k,v])=>'<'+k+'>'+v+'</'+k+'>').join('')+
        '<signValue>'+sha256(Object.values(row).join('')+credentials.code)+'</signValue>'
      return new Response('<response>'+(urls.length===2?'<paymentInfo>'+xml+'</paymentInfo>':xml)+'</response>')
    }
    const client=createCustomPaymentGateway({transport,storefront:input.storefront,backend:input.storefront,
      assertEnabled:async()=>{},connections:async()=>environmentConnections()})
    const gateway=new UnifiedPspGateway(input.ip,client)
    const channel=method==='Klarna'?'klarna':'afterpay'
    const pinned=await gateway.config(channel)
    process.env.OCEAN_ENVIRONMENT=environment==='sandbox'?'production':'sandbox'
    const i={channel,id:'upi_test',target_type:'cart',target_id:'cart_test',platform:'web',intent_no:input.id,
      amount_cents:'2101',currency_code:'usd',plan_json:{},payment_config_version:pinned.version,
      environment_config_json:pinned.environmentSnapshot??null} as unknown as Intent
    const {session,action}=await gateway.start(i,{type:'cart',id:i.target_id,display:'Test',revision:'fixture',
      resources:[],plan:{},cents:2101,currency:'usd',contact:{billing_address:address,shipping_address:address,email:input.email,
      same_address:true},items:invoice},'token')
    assert.deepEqual(action,{type:'redirect_url',url:host+'/redirect',provider_order_id:'010242'})
    i.provider_session_id=session.id
    i.gateway_session_json=session
    assert.deepEqual(await gateway.inspect(i,{close:true}),{kind:'unpaid'})
    assert.deepEqual(urls,[host+'/gateway/service/sendTrade',query+'/service/check/normal',host+'/gateway/service/auth'])
    urls.splice(1)
    t.mock.method(globalThis,'fetch',transport)
    const binding={session_id:input.id,method,trade_id:session.id,currency:'USD',amount:input.amount,
      ...(environment==='sandbox' && {environment})}
    assert.equal(await cancelOceanCheckout({binding,seal:seal(binding,'fixture')},'fixture'),'closed')
    assert.deepEqual(urls.slice(1),[query+'/service/check/normal',host+'/gateway/service/auth'])
    if(environment==='sandbox') assert.throws(()=>verifyRedirect(response(),installmentRequest(credentials,
      {...input,method},method,address,invoice),credentials.code,environment),/destination/)
  })
  for(const environment of ['production','sandbox'] as const) test(method+' '+environment+' migrated invoice switches and submits above the card limit with its original total',async t=>{
    const prefix=environment==='sandbox'?'OCEAN_'+method.toUpperCase():plan.prefix
    const host=environment==='sandbox'?'https://test-secure.oceanpayment.com':'https://secure.oceanpayment.com'
    const env:Record<string,string>={
      DATABASE_URL:'postgres://example.invalid/legacy-'+method.toLowerCase(),
      BUSINESS_ENVIRONMENT:'test',OCEAN_ENABLED:'true',OCEAN_ENVIRONMENT:environment,APPLEPAY_ENABLED:'true',
      OCEAN_LIMIT_ENABLED:'true',OCEAN_ORDER_LIMIT:'1000',
      ['OCEAN_'+method.toUpperCase()+'_ENABLED']:'true',
      [prefix+'_ACCOUNT']:credentials.account,[prefix+'_TERMINAL']:credentials.terminal,
      [prefix+'_SECURE_CODE']:credentials.code,
    }
    for(const [k,v] of Object.entries(env)){
      const old=process.env[k]
      t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old})
      process.env[k]=v
    }
    let saved:any={display_id:195385,created_by:'api:woo-bill',amount:1200,currency_code:'usd',
      order_id:'order_legacy',payment_collection_id:'pc_legacy',token:'a'.repeat(64)}
    const order={id:saved.order_id,display_id:saved.display_id,status:'pending',total:1200,
      metadata:{invoice_created_by:saved.created_by,woo_bill_number:'195385'},
      items:[{id:'fee',title:'Custom fee',quantity:1,unit_price:1200}],
      payment_collections:[{id:saved.payment_collection_id,payments:[],payment_sessions:[]}]}
    let contacts=0,requests=0
    t.mock.method(database(env.DATABASE_URL),'query',async(sql:string,args:any[])=>{
      if(sql.startsWith('SELECT payload FROM d4u_content_record')&&args[0]==='order:195385')
        return {rows:[{payload:{status:'wc-pending',total_amount:1200,currency:'USD'}}]}
      if(sql.startsWith('SELECT payload FROM d4u_content_record')&&args[0]==='invoice:195385')return {rows:[{payload:saved}]}
      if(sql.startsWith('UPDATE d4u_content_record'))saved=JSON.parse(args[1])
      if(sql.includes('d4u_order_action a'))return {rows:[order]}
      if(sql.includes('s.provider_id FROM payment_session'))return {rows:[{...order,provider_id:saved.payment_provider}]}
      if(sql.includes("AS sessions")) {
        assert.deepEqual(args,['ocean-invoice-refs:195385',input.id])
        return {rows:[{sessions:[input.id]}]}
      }
      if(sql.includes("AS issuer")){
        assert.deepEqual(args,[input.id,plan.id,'195385','1'])
        return {rows:[{issuer:saved.created_by}]}
      }
      if(sql.includes('INSERT INTO d4u_payment_contact')){contacts++;return {rows:[{session_id:input.id}]}}
      return {rows:[]}
    })
    const Provider=method==='Klarna'?OceanKlarnaProvider:OceanAfterpayProvider
    const provider=new Provider({},{
      account:'unused',terminal:'unused',secure_code:'unused',session_secret:'test-only',
      database_url:env.DATABASE_URL,storefront_url:input.storefront,backend_url:input.storefront,
      environment:'production',runtime_config:true,
    })
    t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
      requests++
      assert.equal(url,host+'/gateway/service/sendTrade')
      const fields=init.body as URLSearchParams
      assert.equal(fields.get('methods'),method)
      assert.equal(fields.get('order_amount'),'1200.00')
      assert.equal(fields.get('noticeUrl'),input.noticeUrl)
      assert.equal(JSON.parse(fields.get('itemList')!)[0].total_amount,'1200.00')
      assert.equal(fields.get('order_number'),'195385-01')
      return new Response(response({pay_url:host+'/redirect',order_number:'195385-01',order_amount:'1200.00'}))
    })
    const scope={resolve:()=>({
      execute:async(_k:string,fn:()=>unknown)=>fn(),graph:async()=>({data:[order]}),listPaymentSessions:async()=>[],
      createPaymentSession:async(_c:string,args:any)=>({
        ...(await provider.initiatePayment({...args,data:{...args.data,session_id:input.id}})),provider_id:args.provider_id,
      }),
    })}
    for(const id of ['pp_oceanpayment_oceanpayment','pp_oceanpayment-applepay_oceanpayment']){
      const initial = saved
      const changed = await changeInvoicePaymentMethod(scope,saved,{provider_id:id,payment_version:0})
      assert.equal(changed.invoice.payment_choice.provider_id,id)
      saved = initial
    }
    const {invoice:view}=await changeInvoicePaymentMethod(scope,saved,{provider_id:plan.id,payment_version:0})
    assert.equal(view.payment_choice.version,1)
    const {session}=await beginInvoicePayment(scope,saved,{provider_id:plan.id,payment_version:1,
      shipping_address:address,email:input.email},input.ip)
    assert.equal(session.data.sandbox,environment==='sandbox')
    assert.equal(session.data.binding.environment??'production',environment)
    assert.equal(session.data.method,method)
    assert.equal(session.data.kind,'ocean_redirect')
    assert.equal(contacts,1)
    assert.equal(requests,1)
  })
  test(method+' provider starts only a managed invoice and leaves it pending until confirmation',async t=>{
    const dbUrl='postgres://example.invalid/test'
    const env:Record<string,string>={
      OCEAN_ENABLED:'true',OCEAN_ENVIRONMENT:'production',
      ['OCEAN_'+method.toUpperCase()+'_ENABLED']:'true',
      [plan.prefix+'_ACCOUNT']:credentials.account,
      [plan.prefix+'_TERMINAL']:credentials.terminal,
      [plan.prefix+'_SECURE_CODE']:credentials.code,
    }
    for (const [key,value] of Object.entries(env)) {
      const old=process.env[key]
      t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old})
      process.env[key]=value
    }
    let managed=false,sends=0
    t.mock.method(database(dbUrl),'query',async(sql:string,values:unknown[])=>{
      if (sql.includes("AS sessions")) {
        assert.deepEqual(values,['ocean-invoice-refs:200123',input.id])
        return {rows:[{sessions:[input.id]}]}
      }
      if (sql.includes("AS issuer")) {
        assert.deepEqual(values,[input.id,plan.id,'200123','1'])
        if (managed) return {rows:[{issuer:'staff'}]}
      }
      return {rows:[]}
    })
    t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
      sends++
      assert.equal(url,'https://secure.oceanpayment.com/gateway/service/sendTrade')
      assert.equal((init.body as URLSearchParams).get('methods'),method)
      assert.equal((init.body as URLSearchParams).get('order_number'),'200123')
      return new Response(response({order_number:'200123'}))
    })
    const Provider=method==='Klarna'?OceanKlarnaProvider:OceanAfterpayProvider
    const provider=new Provider({},{
      account:'unused',terminal:'unused',secure_code:'unused',session_secret:'test-only',
      database_url:dbUrl,storefront_url:input.storefront,backend_url:input.storefront,
      environment:'production',runtime_config:true,
    })
    const request={currency_code:'usd',amount:21.01,data:{session_id:input.id,billing_address:address,
      shipping_address:address,invoice_number:200123,invoice_payment_version:1,installment_items:invoice,
      email:input.email,ip_address:input.ip}}
    await assert.rejects(provider.initiatePayment(request),/Managed invoice required/)
    assert.equal(sends,0)
    managed=true
    const result=await provider.initiatePayment(request)
    assert.equal(sends,1)
    assert.equal(result.status,'pending')
    assert.equal(result.data?.kind,'ocean_redirect')
    assert.equal((result.data?.binding as any).trade_id,'010242')
    assert.equal((result.data?.binding as any).method,method)
    assert(!JSON.stringify(result.data).includes('code=fixture'))
    assert(!Object.hasOwn(result.data!,'secure_code'))
  })
  const request = (items=cart, country='us',currency='usd'): Record<string,string> => installmentRequest(credentials,
    {...input,method,address:{...address,country_code:country},currency_code:currency},method,address,items)
  test(method+' binds the invoice and cart to a signed, exact, US/USD hosted checkout',async()=>{
    const fields=request()
    assert.equal(fields.methods,method)
    assert.equal(fields.signValue,sha256('001002'+input.backUrl+input.id+'USD21.01TestBuyertest@example.invalidfixture'))
    assert.equal(fields.billing_country,'US')
    assert.deepEqual(Object.keys(fields).filter(k=>k.startsWith('ship_')),[])
    assert.throws(()=>installmentRequest(credentials,{...input,method,address:{...address,first_name:" T'es<t> "}},method,address,cart),/billing details/)
    const apostrophe=installmentRequest(credentials,{...input,method,address:{...address,first_name:" O'Brien "}},method,address,cart)
    assert.equal(apostrophe.billing_firstName,"O'Brien")
    assert.equal(apostrophe.signValue,sha256('001002'+input.backUrl+input.id+"USD21.01O'BrienBuyertest@example.invalidfixture"))
    const special=request([{type:'1',title:'14K "Halo" 💍 <Ring> & Co; 100%|\\,\n\tGold',sku:'SKU-"1"💍<A>&%\r,X',quantity:1,cents:2001,tax:0},cart[1]])
    const specialLines=JSON.parse(special.itemList)
    assert.equal(Array.isArray(specialLines),false)
    assert.equal(specialLines[0].title,'14K Halo Ring Co 100 , Gold')
    assert.equal(specialLines[0].sku,'SKU- 1 A ,X')
    assert.doesNotMatch(special.itemList,/[\x00-\x1f\x7f<>\\&;|%\uD800-\uDFFF]/)
    assert.doesNotMatch(special.productName+special.productSku,/["'<>,\\&;|%\n\r\t\uD800-\uDFFF]/)
    const emojiOnly=request([{type:'1',title:'💍✨"""',sku:'<>&|',quantity:1,cents:2001,tax:0},cart[1]])
    assert.equal(JSON.parse(emojiOnly.itemList)[0].title,'365D4U Jewelry')
    assert.equal(JSON.parse(emojiOnly.itemList)[0].sku,'bundle')
    const longEmail="o'neil"+'a'.repeat(82)+'@example.io'
    assert.equal(longEmail.length,99)
    const longFields:Record<string,string>=installmentRequest(credentials,{...input,method,email:longEmail},method,address,cart)
    assert.equal(longFields.billing_email,longEmail)
    assert.deepEqual(Object.keys(longFields).filter(k=>k.startsWith('ship_')),[])
    assert.throws(()=>installmentRequest(credentials,{...input,method,email:'a'.repeat(94)+'@test.io'},method,address,cart),/email/)
    assert.throws(()=>installmentRequest(credentials,{...input,method,email:'bad\n@test.io'},method,address,cart),/email/)
    assert.throws(()=>installmentRequest(credentials,{...input,method,email:'bad<tag>@test.io'},method,address,cart),/email/)
    const approval='https://test-secure.oceanpayment.com:443/gateway/service/redirect?pay_id=test'
    const xml=response({pay_url:approval}).replaceAll('response>','respon>')
    assert.equal(verifyRedirect(xml,fields,credentials.code,'sandbox').approval_url,approval)
    assert.throws(()=>verifyRedirect(response({pay_results:'0',pay_details:'20013:Invalid signature',payment_id:'',pay_url:''}),
      fields,credentials.code),/initialization rejected/)
    assert.equal(JSON.parse(request(invoice).itemList)[0].title,'Custom ring')
    const lines=JSON.parse(fields.itemList)
    assert.equal(Array.isArray(lines),false)
    assert.equal(lines[0].total_amount,'20.01')
    assert.equal(lines[1].type,'4')
    const split = JSON.parse(request([{...cart[0],quantity:2},cart[1]]).itemList)
    assert.equal(split[0].price,'10.00')
    assert.equal(split[1].price,'10.01')
    assert.throws(()=>request(cart,'ca'))
    assert.throws(()=>request(cart,'us','eur'))
    assert.equal(JSON.parse(request([cart[0]]).itemList)[1].total_amount,'1.00')
    const result=await sendTrade(fields,credentials.code,async(url,init)=>{
      assert.equal(url,'https://secure.oceanpayment.com/gateway/service/sendTrade')
      assert.equal(init?.redirect,'error')
      assert.equal((init?.body as URLSearchParams).get('methods'),method)
      assert(!String(init?.body).includes('code=fixture'))
      return new Response(response())
    })
    assert.equal(result.paymentId,'010242')
    assert.equal(result.approval_url,'https://secure.oceanpayment.com/go?x=1&y=2')
    for (const invalid of [{order_amount:'21.02'},{order_number:'different'},{terminal:'001'},{order_currency:'EUR'},
      {payment_id:''},{pay_results:'0'},{pay_url:'https://secure.oceanpayment.com.evil.test'},{pay_url:'https://x@secure.oceanpayment.com/'}])
      assert.throws(()=>verifyRedirect(response(invalid),fields,credentials.code))
    assert.throws(()=>verifyRedirect(response().replace('010242','010243'),fields,credentials.code))
    assert.throws(()=>verifyRedirect(response().replace('</response>','<payment_id>010242</payment_id></response>'),fields,credentials.code))
    assert.throws(()=>verifyRedirect('<!DOCTYPE root>'+response(),fields,credentials.code))
  })
  test(method+' distinguishes a pending authorization from a verified final result on the same trade',()=>{
    const binding={method,trade_id:'010242',session_id:input.id}
    const receipt:any={methods:method,response_type:'1',notice_type:'transaction',account:'001',terminal:'002',order_number:input.id,order_currency:'USD',
      order_amount:'21.01',payment_id:'010242',payment_status:'1',payment_authType:'1'}
    const session={id:input.id,provider_id:plan.id,status:'pending',data:{mode:'installment',binding}}
    const state=()=>invoicePaymentState({amount:21.01},{status:'pending',payment_collections:[{payment_sessions:[session]}],
      invoice_receipts:{['ocean-receipt:'+input.id]:receipt}})
    assert.equal(state().status,'on_hold')
    assert.equal(oceanFinality('notification',receipt),'pending')
    for (const payment_authType of ['1','3']) {
      const pending={...receipt,payment_authType,payment_status:'-1'}
      assert.equal(oceanFinality('notification',pending,binding),'pending')
      assert.equal(oceanFinality('notification',{...pending,payment_status:'0'},binding),'declined')
      const success={...pending,payment_status:'1'}
      assert.equal(oceanFinality('notification',success,binding),'captured')
      for(const changed of [{response_type:'0'},{notice_type:'refund'},{payment_id:'different'},{order_number:'other'},{methods:'Credit Card'}])
        assert.equal(oceanFinality('notification',{...success,...changed},binding),'pending')
      assert.equal(oceanFinality('query',{...success,payment_results:'1',auth_status:'2'},binding),'pending')
      assert.equal(oceanFinality('query',{...success,payment_results:'-1',auth_status:'2',payment_details:'80000:Transaction Approved'},binding),'pending')
      assert.equal(oceanFinality('query',{...success,payment_results:'1',auth_status:'1'},binding),'declined')
      assert.equal(oceanFinality('query',{...success,payment_results:'1',auth_status:'1',payment_debitTime:'2026-12-20 14:00:17'},binding),'pending')
      assert.equal(oceanFinality('query',{...success,payment_results:'1',auth_status:'3'},binding),'captured')
    }
    assert.throws(()=>verifyPlanIdentity(method,binding,{...receipt,payment_id:'123'}))
    assert.throws(()=>verifyPlanIdentity(method,binding,{...receipt,response_type:'0'}))
    receipt.payment_authType='0'
    receipt.payment_status='0'
    assert.equal(state().status,'failed')
    receipt.payment_status='1'
    receipt.signValue=sha256(RESPONSE_FIELDS.map(k=>receipt[k]??'').join('')+credentials.code)
    verifyNotification(receipt,'001','002',credentials.code)
    verifyPlanIdentity(method,binding,receipt)
    assert.equal(oceanFinality('notification',receipt),'captured')
    const paid = paidPayload({display_id:1,created_at:new Date(),total:21.01},{provider_id:plan.id,captured_at:new Date(),data:{ocean_payment_id:receipt.payment_id}})
    assert.equal(paid?.method,plan.woo)
    assert.equal(paid?.transaction_id,'010242')
  })
}

test('sandbox sendTrade rejects only definitive failures, redacts diagnostics and releases only failed carts',async t=>{
  const old=process.env
  t.after(()=>{process.env=old})
  process.env={...old,COOKIE_SECRET:'secret-cookie',UNIFIED_PAYMENT_CART_ENABLED:'true',OCEAN_ENABLED:'true',
    OCEAN_ENVIRONMENT:'sandbox',OCEAN_KLARNA_ENABLED:'true',OCEAN_KLARNA_ACCOUNT:'secret-account',
    OCEAN_KLARNA_TERMINAL:'secret-terminal',OCEAN_KLARNA_SECURE_CODE:'secret-code'}
  const privateText='secret-code secret-terminal secret-account test@example.invalid +12125552345 1 Test'
  const logs:string[]=[]
  t.mock.method(console,'warn',(...args)=>logs.push(JSON.stringify(args)))
  const cases=[
    {name:'itemList rejected',xml:'<respon><error_code>20264</error_code><error_info>'+privateText+'</error_info></respon>',failed:true},
    {name:'bad request',status:400,xml:'Bad Request',failed:true},
    {name:'terminal',xml:'<respon><pay_results>0</pay_results><pay_details>30003:'+privateText+'</pay_details></respon>',failed:true},
    {name:'signature refused',xml:'<respon><payment_details>20013:'+privateText+'</payment_details></respon>',failed:true},
    {name:'ambiguous status',status:408,xml:''},
    {name:'duplicate',xml:'<respon><error_code>20061</error_code></respon>'},
    {name:'conflicting payment',xml:'<respon><payment_id>001234</payment_id><error_code>20264</error_code></respon>'},
    {name:'bad signature',xml:'<respon><signValue>bad</signValue><error_code>20013</error_code></respon>'},
    {name:'malformed',xml:'<respon><error_code>20264</error_code>'},
    {name:'timeout'},{name:'server error',status:503,xml:privateText},
    {name:'local',failed:true},
  ]
  for (const scenario of cases) {
    logs.length=0
    let row:any, released=false, sent=false
    const query=async(sql:string,p:any[]=[])=>{
      if (sql.startsWith('INSERT INTO d4u_payment_intent')) {
        row={id:p[0],intent_no:p[2],target_type:p[3],target_id:p[4],channel:p[12],provider_id:p[13],
          amount_cents:p[14],currency_code:p[15],payment_config_version:p[18],environment_config_json:JSON.parse(p[19]),
          plan_json:{},version:1,platform:'web',status:'created',expires_at:p[24],clearing_kind:null,settlement_receipt_json:null}
        return {rows:[row]}
      }
      if (sql.startsWith('INSERT INTO d4u_payment_contact')) return {rows:[{}]}
      if (sql.startsWith('UPDATE d4u_payment_intent SET status=')) {
        assert.equal(p[1],row.version)
        row={...row,status:p[2],failure_code:p[3]}
        return {rows:[row]}
      }
      if (sql.startsWith('UPDATE d4u_catalog_sale_hold')) released=p[1]==='released'
      if (sql.startsWith('SELECT * FROM d4u_payment_intent') && row) return {rows:[row]}
      return {rows:[],command:sql}
    }
    const gateway=new UnifiedPspGateway('8.8.8.8',createCustomPaymentGateway({
      storefront:input.storefront,backend:input.storefront,assertEnabled:async()=>{},
      connections:async()=>environmentConnections(),transport:async(url,init)=>{
        sent=true
        assert.equal(url,'https://test-secure.oceanpayment.com/gateway/service/sendTrade')
        assert.equal(new Headers(init?.headers).get('content-type'),'application/x-www-form-urlencoded')
        const body=init?.body as URLSearchParams
        assert.equal(body.get('methods'),'Klarna')
        assert.equal(body.get('order_amount'),'399.00')
        assert.ok(body.get('itemList')?.startsWith('{"0":'))
        if (scenario.name==='timeout') throw new DOMException(privateText,'TimeoutError')
        return new Response(scenario.xml,{status:scenario.status??200})
      }}))
    gateway.channels=async()=>['klarna']
    const q:Quote={id:'cart_test',type:'cart',display:'Cart',revision:'test',cents:39900,currency:'usd',
      resources:['cart:cart_test'],plan:{},items:scenario.name==='local'?[]:installmentItems({items:[
        {id:'line1',title:'Ring',quantity:1,total:399}]},true),
      contact:{billing_address:address,shipping_address:address,email:input.email,same_address:true}}
    const core=new UnifiedPaymentCore({pool:{query,connect:async()=>({query,release(){}})} as any,
      gateway,secret:'secret-cookie',adapter:()=>({resolve:async()=>q,validate:async()=>{}} as any),publish:async()=>{}})
    const view=await core.create({target:{kind:'cart',cart_id:q.id},channel:'klarna',platform:'web',
      target_revision:q.revision,amount_cents:q.cents,currency_code:'usd',version:1} as any,'key')
    assert.equal(sent,scenario.name!=='local')
    assert.equal(released,!!scenario.failed,scenario.name)
    assert.equal(view.status,scenario.failed?'failed':'created',scenario.name)
    assert.equal(view.next_action.type,'none')
    if (scenario.failed) {
      assert.equal(view.safe_to_retry,true)
      assert.equal(view.error?.code,scenario.name==='local'?'SESSION_LOCAL_FAILED':'PAYMENT_START_REJECTED')
    } else assert.equal(view.error,null)
    assert.equal(logs.length,1)
    assert.doesNotMatch(logs[0],/secret-|test@example|2125552345|1 Test|001234|urt_|upc_|d4u_pi_/)
    assert.ok(!logs[0].includes(row.id))
    const event=JSON.parse(JSON.parse(logs[0])[0])
    assert.equal(event.event,'unified_payment_start_failed')
    assert.equal(event.environment,'sandbox')
    assert.equal(event.channel,'klarna')
    if (scenario.name==='itemList rejected') assert.equal(event.upstream_code,'20264')
    if (scenario.name==='timeout') assert.equal(event.error_name,'TimeoutError')
    if (scenario.status) assert.equal(event.http_status,scenario.status)
  }
})

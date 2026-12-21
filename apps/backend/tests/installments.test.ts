import assert from 'node:assert/strict'
import {test} from 'node:test'
import { availablePlans, closePendingInstallment, installmentItems, installmentRequest, plans, sendTrade, verifyRedirect, verifyPlanIdentity } from '../src/modules/oceanpayment/installments'
import { database, sha256 } from '../src/modules/payment-shared/security'
import { OceanAfterpayProvider, OceanKlarnaProvider } from '../src/modules/oceanpayment/service'
import { invoicePaymentState } from '../src/lib/invoice-payment-status'
import { verifyNotification, RESPONSE_FIELDS } from '../src/modules/oceanpayment/protocol'
import { oceanFinality } from '../src/modules/payment-shared/ocean-finality'
import { paidPayload } from '../src/lib/paid-notifications'
import { assertOceanSessionAllowed, legacyInstallments } from '../src/lib/payment-policy'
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
const address = {first_name:'Test',last_name:'Buyer',address_1:'1 Test',city:'NY',phone:'2125550100',country_code:'us',province:'NY',postal_code:'10022'}
const input = {id:'payses_fixture',address,email:'test@example.invalid',ip:'192.0.2.1',amount:'21.01',currency_code:'usd',
  storefront:'https://shop.example.test',backUrl:'https://shop.example.test/pay/inv_fixture',noticeUrl:'https://shop.example.test/webhooks/oceanpayment'}
const cart = installmentItems({items:[{id:'line1',title:'Chain, Gold',quantity:3,total:'20.01',tax_total:1.01}],shipping_total:1},true)
const invoice = installmentItems({items:[{id:'inv',title:'Custom ring',quantity:1,unit_price:21.01}]})
test('only old Woo installment sessions can exceed the card threshold without a staff exemption',async t=>{
  const url='postgres://example.invalid/woo-limit'
  const bill={created_by:'api:woo-bill',display_id:195385,currency_code:'usd',amount:1000,token:'a'.repeat(64)}
  const session={display_id:bill.display_id,provider_id:'',metadata:{invoice_created_by:bill.created_by,woo_bill_number:'195385'}}
  const policy={enabled:true,threshold:1000,currency:'usd'}
  const view=invoiceView(bill,{items:[],payment_collections:[],payment_settings:{ocean:policy},status:'pending'})
  assert.equal(view.ocean_allowed,false)
  assert.equal(view.payment_config.legacy_installments,true)
  assert.equal(legacyInstallments({...bill,created_by:'api:woocommerce-compat'}),false)
  assert.equal(legacyInstallments({...bill,currency_code:'cad'}),false)
  assert.equal(legacyInstallments({...bill,display_id:200001}),false)
  t.mock.method(database(url),'query',async(sql:string)=>({
    rows:sql.includes('s.provider_id FROM payment_session')?[session]:[{payload:{ocean:policy}}],
  }))
  const check=()=>assertOceanSessionAllowed(url,'payses_fixture',1000,'usd')
  for(const plan of plans){
    session.provider_id=plan.id
    await check()
    session.metadata.invoice_created_by='staff'
    await assert.rejects(check)
    session.metadata.invoice_created_by=bill.created_by
    session.metadata.woo_bill_number='195386'
    await assert.rejects(check)
    session.metadata.woo_bill_number='195385'
  }
  for(const id of ['pp_oceanpayment_oceanpayment','pp_oceanpayment-applepay_oceanpayment']){
    session.provider_id=id
    await assert.rejects(check)
  }
})
const response = (overrides={}) => {
  const fields = {account:'001',terminal:'002',order_number:input.id,order_currency:'USD',order_amount:input.amount,
    order_notes:'',payment_id:'010242',pay_url:'https://secure.oceanpayment.com/go?x=1&y=2',pay_results:'1',pay_details:'0000:Success',...overrides}
  return '<?xml version="1.0"?><response>'+Object.entries(fields).map(([k,v])=>'<'+k+'><![CDATA['+v+']]></'+k+'>').join('')+
    '<signValue>'+sha256(Object.values(fields).join('')+credentials.code)+'</signValue></response>'
}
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
  assert.deepEqual(availablePlans({...ocean,enabled:false},env),[])
})
for (const plan of plans) {
  const {method}=plan
  test(method+' migrated invoice switches and submits above the card limit with its original total',async t=>{
    const env:Record<string,string>={
      DATABASE_URL:'postgres://example.invalid/legacy-'+method.toLowerCase(),
      BUSINESS_ENVIRONMENT:'test',OCEAN_ENABLED:'true',OCEAN_ENVIRONMENT:'production',APPLEPAY_ENABLED:'true',
      OCEAN_LIMIT_ENABLED:'true',OCEAN_ORDER_LIMIT:'1000',
      ['OCEAN_'+method.toUpperCase()+'_ENABLED']:'true',
      [plan.prefix+'_ACCOUNT']:credentials.account,[plan.prefix+'_TERMINAL']:credentials.terminal,
      [plan.prefix+'_SECURE_CODE']:credentials.code,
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
      assert.equal(url,'https://secure.oceanpayment.com/gateway/service/sendTrade')
      const fields=init.body as URLSearchParams
      assert.equal(fields.get('methods'),method)
      assert.equal(fields.get('order_amount'),'1200.00')
      assert.equal(fields.get('noticeUrl'),input.noticeUrl)
      assert.equal(JSON.parse(fields.get('itemList')!)[0].total_amount,'1200.00')
      assert.equal(fields.get('order_number'),'195385-01')
      return new Response(response({order_number:'195385-01',order_amount:'1200.00'}))
    })
    const scope={resolve:()=>({
      execute:async(_k:string,fn:()=>unknown)=>fn(),graph:async()=>({data:[order]}),listPaymentSessions:async()=>[],
      createPaymentSession:async(_c:string,args:any)=>({
        ...(await provider.initiatePayment({...args,data:{...args.data,session_id:input.id}})),provider_id:args.provider_id,
      }),
    })}
    for(const id of ['pp_oceanpayment_oceanpayment','pp_oceanpayment-applepay_oceanpayment']){
      await assert.rejects(changeInvoicePaymentMethod(scope,saved,{provider_id:id,payment_version:0}),/unavailable/)
    }
    const {invoice:view}=await changeInvoicePaymentMethod(scope,saved,{provider_id:plan.id,payment_version:0})
    assert.equal(view.payment_choice.version,1)
    const {session}=await beginInvoicePayment(scope,saved,{provider_id:plan.id,payment_version:1,
      shipping_address:address,email:input.email},input.ip)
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
    assert.equal(fields.ship_country,'US')
    assert.equal(JSON.parse(request(invoice).itemList)[0].title,'Custom ring')
    const lines=JSON.parse(fields.itemList)
    assert(!Array.isArray(lines))
    assert.equal(lines[0].total_amount,'20.01')
    assert.equal(lines[1].type,'4')
    const split = JSON.parse(request([{...cart[0],quantity:2},cart[1]]).itemList)
    assert.equal(split[0].price,'10.00')
    assert.equal(split[1].price,'10.01')
    assert.throws(()=>request(cart,'ca'))
    assert.throws(()=>request(cart,'us','eur'))
    assert.throws(()=>request([cart[0]]))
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

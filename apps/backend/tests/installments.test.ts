import assert from 'node:assert/strict'
import {test} from 'node:test'
import { availablePlans, installmentItems, installmentRequest, plans, sendTrade, verifyRedirect, verifyPlanIdentity } from '../src/modules/oceanpayment/installments'
import { database, sha256 } from '../src/modules/payment-shared/security'
import { OceanAfterpayProvider, OceanKlarnaProvider } from '../src/modules/oceanpayment/service'
import { invoicePaymentState } from '../src/lib/invoice-payment-status'
import { verifyNotification, RESPONSE_FIELDS } from '../src/modules/oceanpayment/protocol'
import { oceanFinality } from '../src/modules/payment-shared/ocean-finality'
import { paidPayload } from '../src/lib/paid-notifications'

const credentials = {account:'001',terminal:'002',code:'fixture'}
const address = {first_name:'Test',last_name:'Buyer',address_1:'1 Test',city:'NY',phone:'2125550100',country_code:'us',province:'NY',postal_code:'10022'}
const input = {id:'payses_fixture',address,email:'test@example.invalid',ip:'192.0.2.1',amount:'21.01',currency_code:'usd',
  storefront:'https://shop.example.test',backUrl:'https://shop.example.test/pay/inv_fixture',noticeUrl:'https://shop.example.test/webhooks/oceanpayment'}
const cart = installmentItems({items:[{id:'line1',title:'Chain, Gold',quantity:3,total:'20.01',tax_total:1.01}],shipping_total:1},true)
const invoice = installmentItems({items:[{id:'inv',title:'Custom ring',quantity:1,unit_price:21.01}]})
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
      if (sql.includes('SELECT 1 FROM payment_session s')) {
        assert.deepEqual(values,[input.id,plan.id,'invoice:200123','1'])
        if (managed) return {rows:[{exists:1}]}
      }
      return {rows:[]}
    })
    t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
      sends++
      assert.equal(url,'https://secure.oceanpayment.com/gateway/service/sendTrade')
      assert.equal((init.body as URLSearchParams).get('methods'),method)
      return new Response(response())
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
  const request = (items=cart, country='us',currency='usd')=>installmentRequest(credentials,
    {...input,method,address:{...address,country_code:country},currency_code:currency},method,address,items)
  test(method+' binds the invoice and cart to a signed, exact, US/USD hosted checkout',async()=>{
    const fields:any=request()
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
  test(method+' authorizations stay on hold, captures use the original CRM payment method',()=>{
    const binding={method,trade_id:'010242'}
    const receipt:any={methods:method,response_type:'1',notice_type:'transaction',account:'001',terminal:'002',order_number:input.id,order_currency:'USD',
      order_amount:'21.01',payment_id:'010242',payment_status:'1',payment_authType:'1'}
    const session={id:input.id,provider_id:plan.id,status:'pending',data:{mode:'installment'}}
    const state=()=>invoicePaymentState({amount:21.01},{status:'pending',payment_collections:[{payment_sessions:[session]}],
      invoice_receipts:{['ocean-receipt:'+input.id]:receipt}})
    assert.equal(state().status,'on_hold')
    assert.equal(oceanFinality('notification',receipt),'pending')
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

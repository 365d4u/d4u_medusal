import assert from 'node:assert/strict'
import { test } from 'node:test'
import { paypalShipping } from '../src/modules/paypal/shipping'
import { PayPalClient, webhookVerification } from '../src/modules/paypal/client'
import { cancelOceanOrder } from '../src/modules/oceanpayment/cancel-checkout'
import { installmentLines } from '../src/modules/oceanpayment/installments'
import { oceanOrderRequest } from '../src/modules/oceanpayment/order-api'
import { sha256 } from '../src/modules/payment-shared/security'
import { POST } from '../src/api/webhooks/oceanpayment/route'
import { invoicePaymentState } from '../src/lib/invoice-payment-status'

test('PayPal sends the exact incoming webhook event bytes in the verification envelope',async()=>{
  const raw='{ "b":  1.00, "a": [true, null] }'
  const event=JSON.parse(raw)
  const client=new PayPalClient(async(url,init)=>{
    if (String(url).endsWith('/token')) return Response.json({access_token:'fixture',expires_in:3600})
    assert.ok(String(init!.body).includes('"webhook_event":'+raw))
    return Response.json({verification_status:'SUCCESS'})
  })
  for (const value of [raw,Buffer.from(raw)]) {
    await client.request({environment:'sandbox',client_id:'id',client_secret:'secret'},'/v1/notifications/verify-webhook-signature',
      'POST',webhookVerification('fixture',{},event,value))
  }
  assert.throws(()=>webhookVerification('fixture',{},event,'{}'))
  assert.deepEqual((webhookVerification('fixture',{},event) as any).webhook_event,event)
})

test('PayPal physical addresses have bounded fields and optional postcodes',()=>{
  for (const code of ['hk','ae']) {
    const s=paypalShipping({country_code:code,first_name:' A\n',last_name:'B',city:'c'.repeat(200),
      address_1:'x'.repeat(501),postal_code:'  '})
    assert.equal(s.shipping_preference,'SET_PROVIDED_ADDRESS')
    const shipping=s.unit.shipping!
    assert.equal(shipping.name.full_name,'A B')
    assert.equal(shipping.address.country_code,code.toUpperCase())
    assert.equal(shipping.address.address_line_1.length,300)
    assert.ok(!('postal_code' in shipping.address))
  }
  assert.deepEqual(paypalShipping(undefined),{shipping_preference:'NO_SHIPPING',unit:{}})
})

test('long installment descriptions use bounded summary fields and preserve the exact charge',()=>{
  const items=Array.from({length:40},(_,n)=>({type:'1' as const,title:'a'.repeat(100),sku:'item-'+n,quantity:1,cents:50,tax:0}))
  const f=installmentLines(items,'19.99','Klarna')
  assert.equal(f.productNum,'1')
  assert.equal(f.productPrice,'19.99')
  const rows=JSON.parse(f.itemList)
  assert.ok(Array.isArray(rows))
  assert.equal(rows.reduce((sum,row)=>sum+Math.round(Number(row.total_amount)*100),0),1999)
})

const credentials={account:'acc',terminal:'term',code:'fixture'}
test('check/normal distinguishes all five results, binds totals, and caps streamed bodies',async()=>{
  const statuses=[
    ['1','0','paid'],['1','3','paid'],['1','1','pending_or_authorized'],['-1','0','pending_or_authorized'],
    ['0','0','closed'],['15','0','closed'],['2','0','not_found'],
  ]
  for (const [payment_results,auth_status,expected] of statuses) {
    const row={account:'acc',terminal:'term',order_number:'n',order_currency:'USD',order_amount:'1.00',
      order_sourceUrl:'',payment_id:payment_results==='2'?'':'tx',payment_results,payment_dateTime:'',auth_status}
    const signValue=sha256(Object.values(row).join('')+'fixture')
    const send:typeof fetch=async url=>{
      assert.match(String(url),/test-query.*check\/normal$/)
      return new Response('<response><paymentInfo>'+Object.entries({...row,signValue})
        .map(([k,v])=>'<'+k+'>'+v+'</'+k+'>').join('')+'</paymentInfo></response>')
    }
    let paid=0
    assert.equal(await cancelOceanOrder(credentials,'n','USD','1.00',false,{send,onPaid:async()=>{paid++}}),expected)
    assert.equal(paid,expected==='paid'?1:0)
    if (expected==='closed') assert.equal(await cancelOceanOrder(credentials,'n','USD','1.00',false,
      {send,pendingTrade:'other'}),'uncertain')
    if (payment_results!=='2') assert.equal(await cancelOceanOrder(credentials,'n','USD','1.01',false,{send}),'uncertain')
  }
  assert.equal(await cancelOceanOrder(credentials,'n','USD','1.00',false,{send:async()=>{throw Error()}}),'uncertain')
  let cancelled=false
  const stream=new ReadableStream({pull(c){c.enqueue(new Uint8Array(32769))},cancel(){cancelled=true}})
  await assert.rejects(oceanOrderRequest('check/normal',{order_number:'n'},credentials,false,async()=>new Response(stream),100),/Oversized/)
  assert.ok(cancelled)
})

test('Ocean route rejects malformed/signature failures and asks for retries on internal errors',async()=>{
  const call=async(body:string,error?:string)=>{
    const res:any={code:200,status(n:number){this.code=n;return this},send(text:string){return [this.code,text]},type(){return this}}
    const req:any={body:Buffer.from(body),scope:{resolve:()=>({getWebhookActionAndData:async()=>{
      if (error) throw new Error(error)
      return {action:'not_supported'}
    }})}}
    return POST(req,res)
  }
  assert.deepEqual(await call('{'),[400,'notification-rejected'])
  assert.deepEqual(await call('order_number=n','Invalid Oceanpayment signature'),[400,'notification-rejected'])
  assert.deepEqual(await call('order_number=n','Database unavailable'),[500,'confirmation-unavailable'])
  assert.deepEqual(await call('order_number=n&notice_type=refund'),[200,'receive-ok'])
})

test('a stale pending PayPal or Ocean receipt cannot freeze the new invoice version',()=>{
  for (const provider of ['paypal_paypal','oceanpayment_oceanpayment']) {
    const row={id:'s',status:'pending',provider_id:'pp_'+provider,data:{invoice_payment_version:1}}
    const paypal=provider.startsWith('paypal')
    const snapshot={status:'pending',payment_collections:[{payment_sessions:[row]}],
      invoice_receipts:{[paypal?'paypal-receipt:s':'ocean-receipt:s']:paypal?{status:'pending'}:{payment_status:'-1'}}}
    assert.equal(invoicePaymentState({amount:1,payment_version:1},snapshot).status,'on_hold')
    assert.equal(invoicePaymentState({amount:1,payment_version:2},snapshot).status,'unpaid')
  }
})

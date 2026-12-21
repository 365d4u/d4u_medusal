import { test } from 'node:test'
import assert from 'node:assert/strict'
import { oceanAllowed, oceanPolicy } from '../src/lib/payment-policy'
import { paidPayload, paidEmail, notificationTargets, notificationKey, deliverNotification } from '../src/lib/paid-notifications'
test('Ocean limit includes equality, rejects other currencies, and only explicit staff exemption bypasses it',()=>{
  const policy=oceanPolicy({OCEAN_ORDER_LIMIT:'1000',OCEAN_LIMIT_ENABLED:'true'})
  assert.equal(oceanAllowed('999.99','usd',false,policy),true)
  for(const amount of ['1000','1000.01','2000'])assert.equal(oceanAllowed(amount,'usd',false,policy),false)
  assert.equal(oceanAllowed('1000','usd',true,policy),true)
  assert.equal(oceanAllowed('1','eur',false,policy),false)
  assert.throws(()=>oceanPolicy({OCEAN_ORDER_LIMIT:'NaN'}))
})
test('Business environment, not NODE_ENV, isolates test email and queue',()=>{
  assert.deepEqual(notificationTargets({NODE_ENV:'production',BUSINESS_ENVIRONMENT:'test',STOREFRONT_URL:'https://testmedusa.365d4u.com'}),{environment:'test',email:'zsc@365d4u.com',queue:'order_paid_test'})
  assert.equal(notificationTargets({BUSINESS_ENVIRONMENT:'production',STOREFRONT_URL:'https://www.365d4u.com'}).queue,'order_paid')
  assert.equal(notificationTargets({BUSINESS_ENVIRONMENT:'production',STOREFRONT_URL:'https://medusa.365d4u.com'}).queue,'order_paid')
  assert.throws(()=>notificationTargets({BUSINESS_ENVIRONMENT:'production',STOREFRONT_URL:'https://testmedusa.365d4u.com'}))
  assert.throws(()=>notificationTargets({STOREFRONT_URL:'https://testmedusa.365d4u.com'}))
})
test('Paid notifications preserve the queue fields and render the legacy email layout',()=>{
  const order={display_id:200099,email:'test@example.invalid',total:'1.25',created_at:'2026-09-23T01:02:03Z',shipping_address:{first_name:'Ada',country_code:'us',province:'CA'},billing_address:{phone:'000'},metadata:{is_respond_order:true}}
  const payment={provider_id:'pp_paypal_paypal',captured_at:'2026-09-23T02:03:04Z',data:{capture_id:'capture-real',binding:{order_id:'not-a-capture'}}}
  const payload=paidPayload(order,payment)!
  assert.equal(payload.paypal_transaction_id,'capture-real');assert.equal(payload.ocean_transaction_id,'');assert.equal(payload.method,'ppcp-gateway');assert.equal(payload.pay_time,'2026-09-23 10:03:04');assert.equal(payload.order_date,'2026-09-23 09:02:03');assert.equal(payload.source_type,'Respond');assert.equal(payload.shipping.country,'US');assert.equal(payload.shipping.phone,'000')
  const apple=paidPayload(order,{...payment,provider_id:'pp_oceanpayment-applepay_oceanpayment',data:{ocean_payment_id:'ocean-real'}})!
  assert.equal(apple.method,'oceanapplepay');assert.equal(apple.ocean_transaction_id,'ocean-real');assert.equal(apple.paypal_transaction_id,'')
  assert.throws(()=>paidPayload(order,{...payment,data:{capture_id:''}}))
  assert.equal(paidPayload(order,{...payment,provider_id:'paypal'}),null)
  const { subject, html } = paidEmail({ ...payload, email: '<script>', shipping: {
    ...payload.shipping, lastName: 'Baker', address1: '1 Main & Oak', address2: '  ', city: 'Sacramento', postCode: '95814',
  } }, 'usd', 'https://testmedusa.365d4u.com', 'completed')
  assert.equal(subject, 'Order Pay Success#200099')
  assert.match(html, /Your Order 200099 had been paid, and changed to completed/)
  assert.match(html, /&lt;script&gt;<br>Ada Baker/)
  assert.match(html, /Ada Baker<br>1 Main &amp; Oak<br>Sacramento,CA,US<br>95814/)
  assert.match(html, />\$1\.25<\/td>/)
  assert.match(html, />paypal<\/td>/)
  assert.match(html, /<a href="https:\/\/testmedusa\.365d4u\.com\/">https:\/\/testmedusa\.365d4u\.com<\/a>/)
  assert.doesNotMatch(html, /<script>|transaction_id|address2|ppcp-gateway/)
  const withoutAddresses = paidPayload({ ...order, shipping_address: null, billing_address: null }, payment)!
  assert.doesNotMatch(paidEmail(withoutAddresses, 'usd', 'https://testmedusa.365d4u.com').html, /undefined|null/)
})
test('One stable notification key per order and channel regardless of repeated payment callbacks',()=>{
  assert.equal(notificationKey('test','order_1','email'),notificationKey('test','order_1','email'))
  assert.notEqual(notificationKey('test','order_1','email'),notificationKey('test','order_1','queue'))
  assert.notEqual(notificationKey('test','order_1','email'),notificationKey('production','order_1','email'))
})

test('production paid delivery requires the Aliyun relay to confirm the correct order_paid message', async t=>{
  const previous=process.env
  const endpoint='https://www.365d4u.com/v1/order-paid'
  process.env={...previous,BUSINESS_ENVIRONMENT:'production',STOREFRONT_URL:'https://www.365d4u.com',
    PAID_RABBIT_PUBLISH_URL:endpoint,PAID_RABBIT_USER:'fixture',PAID_RABBIT_PASSWORD:'fixture'}
  t.after(()=>{process.env=previous})
  const message_id='a'.repeat(64), targets=notificationTargets()
  assert.equal(targets.email,'salted_fish@qq.com')
  const envelope={...targets,channel:'queue',message_id,payload:{order_no:'17',transaction_id:'sale',method:'ppcp-gateway'}}
  const confirmations=[{routed:false,message_id},{routed:true,message_id:'other'},{routed:true,message_id}]
  const requests:string[]=[]
  t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
    assert.equal(url,endpoint)
    assert.equal(init.redirect,'error')
    const body=JSON.parse(String(init.body))
    assert.equal(body.routing_key,'order_paid')
    assert.deepEqual(body.properties,{message_id,delivery_mode:2,content_type:'application/json'})
    assert.deepEqual(JSON.parse(body.payload),envelope.payload)
    requests.push(String(init.body))
    return Response.json(confirmations.shift())
  })
  for(let i=0;i<2;i++) await assert.rejects(deliverNotification(envelope),/did not confirm/)
  assert.deepEqual(await deliverNotification(envelope),{routed:true,message_id})
  assert.equal(new Set(requests).size,1)
  process.env.PAID_RABBIT_PUBLISH_URL='https://medusa.365d4u.com/v1/order-paid-test'
  await assert.rejects(deliverNotification(envelope),/endpoint mismatch/)
  assert.equal(requests.length,3)
})

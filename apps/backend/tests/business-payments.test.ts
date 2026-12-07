import { test } from 'node:test'
import assert from 'node:assert/strict'
import { oceanAllowed, oceanPolicy } from '../src/lib/payment-policy'
import { paidPayload, paidEmail, notificationTargets, notificationKey } from '../src/lib/paid-notifications'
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
test('Paid payload preserves legacy consumer fields, real capture IDs and Shanghai timestamps',()=>{
  const order={display_id:200099,email:'test@example.invalid',total:'1.25',created_at:'2026-09-23T01:02:03Z',shipping_address:{first_name:'Ada',country_code:'us',province:'CA'},billing_address:{phone:'000'},metadata:{is_respond_order:true}}
  const payment={provider_id:'pp_paypal_paypal',captured_at:'2026-09-23T02:03:04Z',data:{capture_id:'capture-real',binding:{order_id:'not-a-capture'}}}
  const payload=paidPayload(order,payment)!
  assert.equal(payload.paypal_transaction_id,'capture-real');assert.equal(payload.ocean_transaction_id,'');assert.equal(payload.method,'ppcp-gateway');assert.equal(payload.pay_time,'2026-09-23 10:03:04');assert.equal(payload.order_date,'2026-09-23 09:02:03');assert.equal(payload.source_type,'Respond');assert.equal(payload.shipping.country,'US');assert.equal(payload.shipping.phone,'000')
  const apple=paidPayload(order,{...payment,provider_id:'pp_oceanpayment-applepay_oceanpayment',data:{ocean_payment_id:'ocean-real'}})!
  assert.equal(apple.method,'oceanapplepay');assert.equal(apple.ocean_transaction_id,'ocean-real');assert.equal(apple.paypal_transaction_id,'')
  assert.throws(()=>paidPayload(order,{...payment,data:{capture_id:''}}))
  assert.equal(paidPayload(order,{...payment,provider_id:'paypal'}),null)
  assert.equal(paidEmail({...payload,email:'<script>'},'usd','https://testmedusa.365d4u.com').html.includes('<script>'),false)
})
test('One stable notification key per order and channel regardless of repeated payment callbacks',()=>{
  assert.equal(notificationKey('test','order_1','email'),notificationKey('test','order_1','email'))
  assert.notEqual(notificationKey('test','order_1','email'),notificationKey('test','order_1','queue'))
  assert.notEqual(notificationKey('test','order_1','email'),notificationKey('production','order_1','email'))
})

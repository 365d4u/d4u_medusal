import { test } from 'node:test'
import assert from 'node:assert/strict'
import { paymentCancelPathSchema, paymentCentsSchema, paymentCurrencySchema, unifiedCreateSchema,
  unifiedPaymentChannelSchema, unifiedPaymentNextActionSchema, unifiedTargetLocatorSchema } from '../src/unified-payment'

test('integer cents, currency and same-origin cancellation for web and app',()=>{
  for (const v of [-1,0,1.5,NaN,Infinity,2**53,'1']) assert.equal(paymentCentsSchema.safeParse(v).success,false)
  assert.equal(paymentCentsSchema.parse(1),1)
  assert.equal(paymentCurrencySchema.parse(' USD '),'usd')
  assert.equal(paymentCurrencySchema.safeParse('us').success,false)
  for (const p of ['https://evil.test','//evil.test','javascript:alert(1)','/\\evil.test','/%5Cevil','/%252fhost','/..//evil','/%0d%0a','/%09/evil','/%zz'])
    assert.equal(paymentCancelPathSchema.safeParse(p).success,false,p)
  assert.equal(paymentCancelPathSchema.parse('/checkout?cancelled=1'),'/checkout?cancelled=1')
})
test('shared typed targets and actions reject injected ownership and gateway fields',()=>{
  for (const key of ['mo_123abcd','wc_order_'+'A'.repeat(13),'wc_order_'+'0'.repeat(32),'a'.repeat(64)])
    unifiedTargetLocatorSchema.parse({kind:'legacy_invoice',number:'100001',key})
  for (const token of ['inv_1.'+'a'.repeat(24),'irt_2.1800000000.'+'a'.repeat(24)])
    unifiedTargetLocatorSchema.parse({kind:'invoice',token})
  unifiedTargetLocatorSchema.parse({kind:'payment_card',token:'a'.repeat(43)})
  unifiedTargetLocatorSchema.parse({kind:'self_serve_deposit',handle:'ring',deposit_ref:'a'.repeat(43)})
  const r={version:1,amount_cents:5,target:{kind:'cart',cart_id:'cart_1'},currency_code:'usd',target_revision:'1'.repeat(64)}
  assert.deepEqual(unifiedPaymentChannelSchema.options,['paypal','ocean_card','applepay_hosted','klarna','afterpay'])
  for (const channel of unifiedPaymentChannelSchema.options) unifiedCreateSchema.parse({...r,channel})
  for (const field of ['provider_id','customer_id','payment_collection_id','payment_status'])
    assert.equal(unifiedCreateSchema.safeParse({...r,channel:'paypal',[field]:'x'}).success,false)
  assert.equal(unifiedPaymentNextActionSchema.safeParse({type:'redirect_url',provider_order_id:'id',url:'http://evil'}).success,false)
})

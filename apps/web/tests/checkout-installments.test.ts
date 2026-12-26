import assert from 'node:assert/strict'
import {test} from 'node:test'
import {parseStorefrontCheckoutAttemptView as parseGateway} from '../../../packages/contracts/src/storefront.ts'
import {parseStorefrontCheckoutAttemptView as parseProxy} from '../src/lib/cart-checkout-bff.ts'
import {resolveInvoicePaymentMethods, type PublicInvoiceView} from '../src/lib/invoice-api.ts'
import {installmentIds, installmentMethod} from '../src/lib/installments.ts'

for (const provider_id of installmentIds) {
  const method = installmentMethod(provider_id)
  test(method+' checkout requires a matching, trusted Oceanpayment redirect',()=>{
    const action = {kind:'ocean_redirect',method,sandbox:false,approval_url:'https://secure.oceanpayment.com/pay?token=fixture'}
    const attempt = {state:'awaiting_provider',action,provider_id,cart_id:'cart_fixture',cart_revision:'v1',
      attempt_ref:'chk_fixture',amount:'50.00',currency_code:'usd',safe_to_retry:false,expires_at:'2030-01-01T00:00:00Z'}
    for (const parse of [parseGateway,parseProxy]) {
      assert.deepEqual(parse(attempt).action,action)
      const flag=method==='Afterpay'?'afterpay_approved':'klarna_approved'
      const approved={...attempt,action:undefined,state:'verifying',[flag]:true}
      assert.equal(parse(approved)[flag],true)
      for (const patch of [{safe_to_retry:true},{provider_id:'pp_paypal_paypal'},{state:'declined'},{action},
        {klarna_approved:true,afterpay_approved:true},{order:{}}]) assert.throws(()=>parse({...approved,...patch}))
      for (const invalid of [{sandbox:true},{method:'Credit Card'},{approval_url:'https://secure.oceanpayment.com.example.test/'},
        {approval_url:'https://shop.example.test@secure.oceanpayment.com/'},{approval_url:'http://secure.oceanpayment.com/'}])
        assert.throws(()=>parse({...attempt,action:{...action,...invalid}}))
    }
  })
}
test('invoice plans depend only on market and hosted Apple Pay works without ApplePaySession while native requires device support',()=>{
  const methods=['pp_paypal_paypal','pp_oceanpayment_oceanpayment']
  const apple='pp_oceanpayment-applepay_oceanpayment'
  const invoice={currency_code:'usd',ocean_allowed:false,payment_config:{applepay_enabled:true,applepay_hosted:true},
    payment_methods:[...methods,apple,...installmentIds].map(id=>({id,enabled:true,label:id}))} as PublicInvoiceView
  const choices=(country:string,supported=false,target=invoice)=>resolveInvoicePaymentMethods(target,supported,country).filter(m=>m.available).map(m=>m.id)
  assert.deepEqual(choices('US'),[...methods,apple,...installmentIds])
  assert.deepEqual(choices('US',true),[...methods,apple,...installmentIds])
  assert.deepEqual(choices('CA'),[...methods,apple])
  const nativeOnly={...invoice,payment_config:{applepay_enabled:true,applepay_hosted:false}} as PublicInvoiceView
  assert.deepEqual(choices('US',false,nativeOnly),[...methods,...installmentIds])
  assert.deepEqual(choices('US',true,nativeOnly),[...methods,apple,...installmentIds])
  invoice.currency_code='cad'
  assert.deepEqual(choices('US'),[...methods,apple])
})

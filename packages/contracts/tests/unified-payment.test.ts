import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unifiedCardSummarySchema,unifiedInvoiceSummarySchema,unifiedResolveSchema,unifiedConfirmSchema,
  paymentCancelPathSchema, paymentCentsSchema, paymentCurrencySchema, unifiedCreateSchema,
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

test('invoice preview omits private fields, and country hints are not payment authority',()=>{
  const target={kind:'legacy_invoice',number:'100005',key:'wc_order_1234567890123'}
  const market={shipping_country:'US',billing_country:'CA'}
  assert.equal(unifiedResolveSchema.parse({version:1,target,market}).market?.billing_country,'ca')
  const req={version:1,target,market,amount_cents:150,currency_code:'usd',target_revision:'a'.repeat(64),channel:'klarna'}
  assert.equal(unifiedCreateSchema.safeParse(req).success,false)
  const summary=unifiedInvoiceSummarySchema.parse({id:'order',email:'test@example.test',status:'unpaid',
    created_at:'2026-01-02',ocean_sandbox:false,items:[],note:'private',shipping_address:{city:'Dallas',id:'secret'}})
  assert.deepEqual(summary.shipping_address,{city:'Dallas'})
  assert.ok(!('note' in summary))
  assert.equal(unifiedInvoiceSummarySchema.safeParse({...summary,payment_path:'//untrusted.example'}).success,false)
  const confirm={version:1,return_token:'urt_'+'a'.repeat(43)}
  assert.equal(unifiedConfirmSchema.safeParse({...confirm,intent_id:'upi_test'}).success,true)
  assert.equal(unifiedConfirmSchema.safeParse({...confirm,intent_id:'other'}).success,false)
})

test('card preview strips staff, capability and allocation data and accepts only the supported design brief',()=>{
  const target={kind:'self_serve_deposit',handle:'ring',deposit_ref:'b'.repeat(36),brief:{notes:'blue',size_note:'7'}}
  assert.deepEqual(unifiedTargetLocatorSchema.parse(target),target)
  for(const brief of [{notes:'x'.repeat(1001)},{customer_id:'other'},{product_id:'unsafe'}])
    assert.equal(unifiedTargetLocatorSchema.safeParse({...target,brief}).success,false)
  const card=unifiedCardSummarySchema.parse({
    status:'open',effective_status:'open',card_no:'CC1',total_amount_cents:5000,suggested_total_cents:5000,
    currency_code:'USD',expires_at:null,ocean_over_limit:false,ocean_exempt:false,ocean_sandbox:false,
    customer_email:'private@example.test',access_token:'hidden',receipt_json:{private:true},plan_json:{},
    items:[{label:'Custom piece',item_kind:'new_draft_deposit',target_type:'custom_draft',
      custom_order_id:'co_1',custom_order_no:'CD1',allow_amount_edit:false,allow_customer_deselect:false,
      amount_cents:5000,suggested_amount_cents:5000,staff_id:'hidden',spec_json:{notes:'hidden'}}],
  })
  assert.doesNotMatch(JSON.stringify(card),/hidden|private|plan_json|receipt_json|access_token/)
  assert.equal(card.currency_code,'usd')
})

test('unified contact enforces shared limits, strips optional company, accepts international names/postal, and rejects junk inputs',()=>{
  const base={version:1,amount_cents:500,target:{kind:'invoice',token:'inv_1.'+'a'.repeat(24)},
    currency_code:'usd',target_revision:'1'.repeat(64),channel:'paypal'}
  const parsed=unifiedCreateSchema.parse({...base,contact:{
    email:"o'neil@example.test",
    shipping_address:{first_name:"O'Brien",last_name:'Jean-Luc',company:'Acme Jewelry LLC',
      address_1:'10 High St',city:'Zürich',postal_code:'CH-8001',country_code:'CH',phone:'+41 44 555 01 23'},
  }})
  assert.equal(parsed.contact?.shipping_address.first_name,"O'Brien")
  assert.equal(parsed.contact?.shipping_address.postal_code,'CH-8001')
  assert.equal('company' in (parsed.contact?.shipping_address ?? {}),false)
  assert.equal(unifiedCreateSchema.parse({...base,order_notification_consent:true}).order_notification_consent,true)
  assert.equal(unifiedCreateSchema.parse({...base,order_notification_consent:false}).order_notification_consent,false)
  assert.equal(unifiedCreateSchema.parse(base).order_notification_consent,undefined)
  assert.equal(unifiedCreateSchema.safeParse({...base,order_notification_consent:'true'}).success,false)
  for (const badShipping of [
    {first_name:'A'.repeat(51),last_name:'B',address_1:'1 Rd',city:'NY',province:'NY',postal_code:'10001',country_code:'US',phone:'2125550194'},
    {first_name:'John123',last_name:'B',address_1:'1 Rd',city:'NY',province:'NY',postal_code:'10001',country_code:'US',phone:'2125550194'},
    {first_name:'A',last_name:'B',address_1:'1 Rd',city:'C'.repeat(101),province:'NY',postal_code:'10001',country_code:'US',phone:'2125550194'},
    {first_name:'A',last_name:'B',address_1:'1 Rd',city:'NY',province:'NY',postal_code:'10001',country_code:'US',phone:'123'},
    {first_name:'A',last_name:'B',address_1:'1 Rd',city:'NY',province:'NY',postal_code:'10001',country_code:'US',phone:'2125550194',ip:'1.2.3.4'},
  ]) {
    assert.equal(unifiedCreateSchema.safeParse({...base,contact:{email:'a@example.test',shipping_address:badShipping}}).success,false)
  }
})

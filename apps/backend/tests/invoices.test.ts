import { test } from "node:test"
import assert from "node:assert/strict"
import { validateInvoice,cleanInvoiceAddress,invoiceShortKey,invoicePayPath,validInvoiceKey,invoicePaymentChoice,assertInvoiceChoice,currentInvoiceSession,validateInvoiceProvider,OCEAN_INVOICE_PROVIDERS } from "../src/lib/invoices"
import { paymentReturnUrl } from "../src/modules/payment-shared/security"
test('Invoice amount is calculated from validated line items, ignoring supplied totals',()=>{
  const invoice=validateInvoice({items:[{title:'Custom deposit',quantity:3,unit_price:'0.10'},{title:'Delivery',quantity:1,unit_price:'0.20'}],amount:0.01})
  assert.equal(invoice.amount,.5)
  for(const item of [{title:'Bad',quantity:-1,unit_price:1},{title:'Bad',quantity:1.5,unit_price:1},{title:'Bad',quantity:1,unit_price:'0.001'},{title:'Bad',quantity:1,unit_price:0}])assert.throws(()=>validateInvoice({items:[item]}))
})
test('Invoice address validates required fields and normalizes country',()=>{
  assert.throws(()=>cleanInvoiceAddress({country_code:'US'}))
  assert.equal(cleanInvoiceAddress({first_name:'Test',last_name:'Buyer',address_1:'1 Main St',city:'San Jose',country_code:'US',phone:'2025550100'}).country_code,'us')
})
test('Payment return paths remain on this store and cannot redirect to another origin',()=>{
  const base='https://store.example.invalid',path='/checkout/order-pay/200000/?pay_for_order=true&key='+'a'.repeat(64)+'&payment_return=1'
  assert.equal(paymentReturnUrl(base,path,'/checkout/'),base+path)
  const short=invoicePayPath({display_id:200005,token:'b'.repeat(64)})
  for(const path of [short,short+'?payment_return=1'])assert.equal(paymentReturnUrl(base,path,'/checkout/'),base+path)
  for(const path of ['https://attacker.invalid/','//attacker.invalid/','/\\attacker.invalid/','javascript:alert(1)',short+'?redirect=https://attacker.invalid',short+'\n',short+'/../',short.slice(0,-1)])assert.equal(paymentReturnUrl(base,path,'/checkout/'),base+'/checkout/')
})

test('Short invoice keys are stable, URL safe, bound to the invoice secret, and retain legacy access',()=>{
  const record={display_id:200005,token:'a'.repeat(64)},key=invoiceShortKey(record.token)
  assert.match(key,/^mo_[a-z0-9]{7}$/)
  assert.equal(key.length,10)
  assert.equal(invoicePayPath(record),'/payit/200005/'+key)
  assert.equal(invoiceShortKey(record.token),key)
  assert.ok(validInvoiceKey(record,key))
  assert.ok(validInvoiceKey(record,record.token))
  for(const other of ['',key.slice(1),key+'a','mo_abc_def','mo_abc-def','wc_order_32e234','!'.repeat(15),invoiceShortKey('b'.repeat(64)),'b'.repeat(64)])assert.equal(validInvoiceKey(record,other),false)
})


test('Switching invalidates old pages even when switching back to the same provider',()=>{
 const order={payment_collections:[{payment_sessions:[{provider_id:'pp_paypal_paypal',status:'pending'}]}]}
 const original=invoicePaymentChoice({},order)
 assert.deepEqual(original,{provider_id:'pp_paypal_paypal',version:0})
 assert.doesNotThrow(()=>assertInvoiceChoice(original,{provider_id:original.provider_id,payment_version:0}))
 const switched=invoicePaymentChoice({payment_provider:'pp_oceanpayment_oceanpayment',payment_version:1},order)
 assert.throws(()=>assertInvoiceChoice(switched,{provider_id:original.provider_id,payment_version:0}),/changed/)
 assert.throws(()=>assertInvoiceChoice(switched,{provider_id:switched.provider_id}),/changed/)
 const back=invoicePaymentChoice({payment_provider:'pp_paypal_paypal',payment_version:2},order)
 assert.throws(()=>assertInvoiceChoice(back,{provider_id:original.provider_id,payment_version:0}),/changed/)
 assert.doesNotThrow(()=>assertInvoiceChoice(back,{provider_id:back.provider_id,payment_version:2}))
})

test('Reselecting keeps old card attempts for notifications but cannot reuse them for new payment',()=>{
 const old={provider_id:'pp_oceanpayment_oceanpayment',data:{invoice_payment_version:1}}
 assert.equal(currentInvoiceSession({payment_provider:'pp_oceanpayment_oceanpayment',payment_version:1},old),true)
 assert.equal(currentInvoiceSession({payment_provider:'pp_paypal_paypal',payment_version:2},old),false)
 assert.equal(currentInvoiceSession({payment_provider:'pp_oceanpayment_oceanpayment',payment_version:3},old),false)
 assert.equal(currentInvoiceSession({payment_provider:'pp_oceanpayment_oceanpayment',payment_version:3},{...old,data:{invoice_payment_version:3}}),true)
})

test('Apple Pay invoices require enablement and retain the same version protection as cards',()=>{
 const provider='pp_oceanpayment-applepay_oceanpayment'
 assert.throws(()=>validateInvoiceProvider(provider,false),/not enabled/)
 assert.doesNotThrow(()=>validateInvoiceProvider(provider,true))
 assert.ok(OCEAN_INVOICE_PROVIDERS.includes(provider))
 assert.throws(()=>validateInvoiceProvider('pp_untrusted',true),/Choose/)
 assert.equal(currentInvoiceSession({payment_provider:provider,payment_version:2},{provider_id:provider,data:{invoice_payment_version:1}}),false)
})

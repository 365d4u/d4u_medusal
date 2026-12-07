import { test } from 'node:test'
import assert from 'node:assert/strict'
import { invoiceReportDate,paymentDetails } from '../src/lib/invoice-reporting'
test('Invoice reporting uses Beijing calendar boundaries and rejects invalid dates',()=>{
 assert.equal(invoiceReportDate(undefined,new Date('2026-09-23T15:59:59Z')),'2026-09-23')
 assert.equal(invoiceReportDate(undefined,new Date('2026-09-23T16:00:00Z')),'2026-09-24')
 assert.throws(()=>invoiceReportDate('2026-02-30'))
 assert.throws(()=>invoiceReportDate('2026-9-24'))
})
test('Staff payment detail exposes transaction information without secrets or full card numbers',()=>{
 const fixture={id:'pay_1',provider_id:'pp_paypal_paypal',amount:'12.50',data:{binding:{order_id:'paypal_1',session_id:'payses_1'},seal:'secret-seal',capture_id:'capture_1',approval_url:'secret-url',fields:{signValue:'secret-signature'}}}
 const result=paymentDetails(fixture,{card_number:'4111111111111111',payment_id:'ocean_1',signValue:'secret-signature',payment_details:'number 4111111111111111 rejected'})
 assert.equal(result.transaction_id,'capture_1');assert.equal(result.provider_order_id,'paypal_1');assert.equal(result.receipt?.card_last_four,'1111')
 assert.doesNotMatch(JSON.stringify(result),/secret-|4111111111111111/)
})

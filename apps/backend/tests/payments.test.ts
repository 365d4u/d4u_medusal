import { test, beforeEach, afterEach, mock } from "node:test"
import assert from "node:assert/strict"
import { decimal, sha256, seal } from "../src/modules/payment-shared/security"
import { RESPONSE_FIELDS, signRequest, verifyNotification } from "../src/modules/oceanpayment/protocol"
import OceanPaymentProvider, { OceanApplePayProvider } from "../src/modules/oceanpayment/service"
import { protocolFixture } from './custom-gateway-fixture'
import { PayPalClient } from '../src/modules/paypal/client'
import PayPalProvider from "../src/modules/paypal/service"

import {database} from '../src/modules/payment-shared/security'
beforeEach(()=>{mock.method(database('postgres://invalid'),'query',async()=>({rows:[]}) as any)})
afterEach(()=>mock.restoreAll())
const secret = "sandbox-fixture-not-a-real-key"
test('Shared PayPal app ignores WooCommerce captures only after verifying the signature',async()=>{
  const provider=new PayPalProvider({}, {client_id:'fixture',client_secret:secret,webhook_id:'fixture',environment:'production',storefront_url:'https://store.example.invalid',database_url:'postgres://invalid',session_secret:secret})
  let calls=0
  ;(provider as any).request=async()=>{calls++;return {verification_status:'SUCCESS'}}
  const payload={headers:{},data:{event_type:'PAYMENT.CAPTURE.COMPLETED',resource:{custom_id:'woocommerce-order-123'}},rawData:''} as any
  assert.deepEqual(await provider.getWebhookActionAndData(payload),{action:'not_supported'})
  assert.equal(calls,1)
  ;(provider as any).request=async()=>({verification_status:'FAILURE'})
  await assert.rejects(()=>provider.getWebhookActionAndData(payload),/signature/)
})
test('PayPal invoice eCheck stays pending until verified settlement or denial', async t => {
  const binding = { session_id: 'payses_echeck', order_id: 'ORDER123', amount: '12.30', currency: 'USD' }
  const data = { binding, seal: seal(binding, secret), invoice_number: 200028 }
  const amount = { value: '12.30', currency_code: 'USD' }
  const capture = { id: 'CAPTURE1', status: 'PENDING', status_details: { reason: 'ECHECK' }, amount }
  const record = { id: binding.session_id, provider_id: 'pp_paypal_paypal', currency_code: 'usd', amount: '12.30', data }
  const receipts: Record<string, string>[] = []
  mock.method(database('postgres://invalid'), 'query', async (sql: string, params: string[]) => {
    if (sql.startsWith('INSERT')) {
      receipts.push(JSON.parse(params[2]))
      return { rows: [] }
    }
    return { rows: [record] }
  })
  t.mock.method(database('postgres://invalid'), 'connect', async () => ({
    release() {},
    async query(sql: string, params: string[]) {
      if (sql.includes('SELECT s.payment_collection_id'))
        return { rows: [{ invoice_id: 'order_fixture', payment_collection_id: 'paycol_fixture' }] }
      if (sql.includes('INSERT INTO d4u_payment_gateway_evidence')) {
        const [, gateway, captureId, target_type, target_ref, session_id, amount_minor, currency_code, allocation_status] = params
        assert.equal(gateway, 'paypal')
        assert.equal(captureId, capture.id)
        assert.equal(allocation_status, 'allocated')
        return { rows: [{ target_type, target_ref, session_id, amount_minor, currency_code, allocation_status }] }
      }
      return { rows: [], command: sql }
    },
  }))
  const provider = new PayPalProvider({}, { client_id: 'fixture', client_secret: secret, webhook_id: 'fixture', environment: 'sandbox', storefront_url: 'https://store.example.invalid', database_url: 'postgres://invalid', session_secret: secret })
  let validSignature = true
  ;(provider as any).request = async (path: string, method: string) => {
    if (path.includes('verify-webhook-signature')) return { verification_status: validSignature ? 'SUCCESS' : 'FAILURE' }
    assert.notEqual(method, 'POST', 'a pending capture must never be submitted a second time')
    return { status: 'COMPLETED', purchase_units: [{ custom_id: binding.session_id, amount, payments: { captures: [capture] } }] }
  }
  const pending = await provider.authorizePayment({ data })
  assert.equal(pending.status, 'pending_authorization')
  assert.deepEqual(receipts.pop(), { status: 'pending', reason: 'ECHECK' })
  await assert.rejects(provider.deletePayment({ data }), /awaiting confirmation/)

  const event = (event_type: string) => ({ headers: {}, rawData: '', data: { event_type, resource: {
    id: capture.id, amount, supplementary_data: { related_ids: { order_id: binding.order_id } },
  } } })
  assert.equal((await provider.getWebhookActionAndData(event('PAYMENT.CAPTURE.PENDING'))).action,'not_supported')
  assert.deepEqual(receipts.pop(),{status:'pending',reason:'ECHECK'})
  capture.status = 'DECLINED'
  validSignature = false
  await assert.rejects(provider.getWebhookActionAndData(event('PAYMENT.CAPTURE.DENIED')), /signature/)
  assert.deepEqual(receipts, [])
  validSignature = true
  assert.equal((await provider.getWebhookActionAndData(event('PAYMENT.CAPTURE.DENIED'))).action, 'not_supported')
  assert.deepEqual(receipts.pop(), { status: 'failed',safe_to_retry:true })

  capture.status = 'COMPLETED'
  assert.equal((await provider.getWebhookActionAndData(event('PAYMENT.CAPTURE.COMPLETED'))).action, 'captured')
  assert.deepEqual(receipts.pop(), { status: 'completed' })
})
test("Session signature survives PostgreSQL JSONB key reordering",()=>assert.equal(seal({session_id:"payses_test",amount:"1.00",currency:"USD"},secret),seal({amount:"1.00",currency:"USD",session_id:"payses_test"},secret)))
const fields: Record<string,string> = { account:"123456",terminal:"12345601",order_number:"payses_fixture",order_currency:"USD",order_amount:"12.30",order_notes:"",card_number:"411111***1111",payment_id:"fixture-payment",payment_authType:"0",payment_status:"1",payment_details:"Successful test transaction",payment_risk:"" }
fields.signValue=sha256(RESPONSE_FIELDS.map(key=>fields[key]).join("")+secret)
test("Oceanpayment accepts a correctly signed fixture",()=>assert.doesNotThrow(()=>verifyNotification(fields,"123456","12345601",secret)))
test("Changing amount without a new signature is rejected",()=>assert.throws(()=>verifyNotification({...fields,order_amount:"1.00"},"123456","12345601",secret)))
test("Another terminal cannot reuse a valid signature",()=>assert.throws(()=>verifyNotification(fields,"123456","12345602",secret)))
test("A failed transaction cannot be changed to successful",()=>assert.throws(()=>verifyNotification({...fields,payment_status:"0"},"123456","12345601",secret)))
test("Signature case is accepted, malformed lengths are rejected",()=>{assert.doesNotThrow(()=>verifyNotification({...fields,signValue:fields.signValue.toUpperCase()},"123456","12345601",secret));assert.throws(()=>verifyNotification({...fields,signValue:"x"},"123456","12345601",secret))})
test("Decimal conversion preserves cents without floating point rounding",()=>{assert.equal(decimal("0012.3"),"12.30");assert.equal(decimal("0.01"),"0.01");for(const bad of ["NaN","-1","1.001","1e3","",Infinity])assert.throws(()=>decimal(bad))})
test("Embedded request signing follows the documented field sequence",()=>{
  const input={account:"1",terminal:"2",order_number:"3",order_currency:"USD",order_amount:"4.00",billing_firstName:"Ada",billing_lastName:"Test",billing_email:"ada@example.invalid"}
  assert.equal(signRequest(input,secret),sha256("123USD4.00AdaTestada@example.invalid"+secret))
})
test("Oceanpayment never authorizes browser-supplied success flags",async()=>{
  const provider=new OceanPaymentProvider({}, {account:"123456",terminal:"12345601",secure_code:secret,environment:"sandbox",storefront_url:"https://store.example.invalid",backend_url:"https://api.example.invalid",database_url:"postgres://invalid",session_secret:secret})
  await assert.rejects(()=>provider.authorizePayment({data:{verified:true,status:"captured",payment_status:"1"}}),/binding/)
})
test("Session creation signs the server amount and excludes the secure code",async()=>{
  const provider=new OceanPaymentProvider({}, {account:"123456",terminal:"12345601",secure_code:secret,environment:"sandbox",storefront_url:"https://store.example.invalid",backend_url:"https://api.example.invalid",database_url:"postgres://invalid",session_secret:secret})
  const result=await provider.initiatePayment({amount:12.3,currency_code:"usd",data:{session_id:"payses_fixture",order_amount:"0.01",ip_address:"192.0.2.10",email:"ada@example.invalid",billing_address:{first_name:"Ada",last_name:"Test",address_1:"Example Street",city:"Seattle",province:"WA",postal_code:"98101",phone:"+12065552345",country_code:"us"}}})
  assert.equal((result.data!.fields as any).order_amount,"12.30")
  assert.equal((result.data!.fields as any).productPrice,"12.30")
  assert.equal((result.data!.fields as any).billing_ip,"192.0.2.10")
  assert.equal(result.data!.sandbox,true)
  assert.equal(JSON.stringify(result).includes(secret),false)
})

test('Apple Pay uses its method and terminal, server amount and same-origin return path',async()=>{
 const provider=new OceanApplePayProvider({}, {account:'123456',terminal:'12345601',secure_code:secret,applepay_terminal:'12345602',applepay_secure_code:'apple-test-secret',public_key:'card-only-public-key',environment:'sandbox',storefront_url:'https://store.example.invalid',backend_url:'https://api.example.invalid',database_url:'postgres://invalid',session_secret:secret})
 const result=await provider.initiatePayment({amount:1,currency_code:'usd',data:{session_id:'payses_apple_fixture',back_path:'/payit/200000/mo_abcdefg',ip_address:'192.0.2.10',email:'test@example.invalid',billing_address:{first_name:'Apple',last_name:'Test',address_1:'Test Street',city:'Seattle',province:'WA',postal_code:'98101',phone:'+12065552345',country_code:'us'}}})
 const fields=result.data!.fields as any
 assert.equal(fields.methods,'ApplePay');assert.equal(fields.terminal,'12345602');assert.equal(fields.order_amount,'1.00')
 assert.equal(fields.backUrl,'https://store.example.invalid/payit/200000/mo_abcdefg');assert.equal(fields.key,undefined)
 assert.equal(fields.signValue,signRequest(fields,'apple-test-secret'));assert.equal(result.data!.method,'ApplePay')
 await assert.rejects(()=>provider.authorizePayment({data:{verified:true,payment_status:'1'}}),/binding/)
})

test('PayPal default OAuth and API deadlines stay at 20s and 30s, while custom checkout explicitly uses 8s for both',async t=>{
  const timeouts:number[] = []
  const timeout = AbortSignal.timeout
  t.mock.method(AbortSignal,'timeout',(ms:number)=>{ timeouts.push(ms); return timeout(ms) })
  const stub:typeof fetch = async url => Response.json(String(url).endsWith('/token') ? {access_token:'fixture',expires_in:1800} : {})
  await new PayPalClient(stub).request({client_id:'fixture',client_secret:secret,environment:'sandbox'},'/v2/checkout/orders/example')
  assert.deepEqual(timeouts,[20_000,30_000])
  timeouts.length = 0
  const protocol = protocolFixture()
  await protocol.gateway.createSession({payment_config_version:1,payment_provider:'paypal_ppcp',amount_cents:100,
    intent_no:'fixture',currency_code:'usd',return_path:'/return'} as any, {})
  assert.deepEqual(timeouts,[8_000,8_000])
})

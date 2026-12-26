import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PayPalClient, unpaidPayPalOrder } from '../src/modules/paypal/client'
import { cancelOceanOrder, retiredOcean } from '../src/modules/oceanpayment/cancel-checkout'
import { sha256 } from '../src/modules/payment-shared/security'
import { eligibleLegacyIntent, needsProbe, proveUnpaid } from '../src/modules/unified-payment/legacy-retirement'
import { retireCartSessions } from '../src/modules/unified-payment/posting'
import type { PaymentIntent } from '../src/adapters/custom-payment-gateway'

const paypal={client_id:'client',client_secret:'fixture',environment:'sandbox'}
const unit={custom_id:'payses_old'}
const error={code:'LEGACY_PAYMENT_IN_PROGRESS',status:409}

test('cutover accepts only the four attested PayPal outcomes and never authorizes',async()=>{
  const check=(body:object,status=200)=>{
    const client=new PayPalClient(async(url,init)=>{
      if (String(url).endsWith('/token')) return Response.json({access_token:'fixture'})
      assert.equal(init?.method,'GET')
      assert.ok(String(url).endsWith('/v2/checkout/orders/OLD1'))
      return Response.json(body,{status})
    })
    return unpaidPayPalOrder(client,paypal,'OLD1',u=>u.custom_id===unit.custom_id)
  }
  for (const status of ['CREATED','PAYER_ACTION_REQUIRED','VOIDED','APPROVED','SAVED','PENDING','COMPLETED','EXPIRED','UNKNOWN']) {
    assert.equal(await check({id:'OLD1',status,purchase_units:[unit]}),['CREATED','PAYER_ACTION_REQUIRED','VOIDED'].includes(status))
  }
  for (const payments of [null,{authorizations:[{}]},{captures:[{status:'COMPLETED'}]},{captures:'invalid'}]) {
    assert.equal(await check({id:'OLD1',status:'CREATED',purchase_units:[{...unit,payments}]}),false)
  }
  assert.equal(await check({id:'OLD2',status:'CREATED',purchase_units:[unit]}),false)
  assert.equal(await check({id:'OLD1',status:'VOIDED',purchase_units:[{custom_id:'other'}]}),false)
  assert.equal(await check({name:'RESOURCE_NOT_FOUND'},404),true)
  assert.equal(await check({name:'RESOURCE_NOT_FOUND',details:[{issue:'OTHER'}]},404),false)
  assert.equal(await check({name:'NOT_AUTHORIZED'},404),false)
  assert.equal(await check({name:'RESOURCE_NOT_FOUND'},500),false)
})

test('only signed Ocean absence, failure or exact signed close can release a trade',async()=>{
  const credentials={account:'acct',terminal:'term',code:'test'}
  const signed=(fields:Record<string,string>,valid=true)=>{
    const signature=sha256(Object.values(fields).join('')+(valid?'test':'other'))
    return Object.entries({...fields,signValue:signature}).map(([k,v])=>'<'+k+'>'+v+'</'+k+'>').join('')
  }
  const check=async(result:string,auth='0',valid=true,close=false,details='')=>{
    let calls=0
    const send:typeof fetch=async(url,init)=>{
      calls++
      const {account,terminal}=credentials
      if (String(url).endsWith('/auth')) {
        assert.equal(new URLSearchParams(String(init!.body)).get('payment_authType'),'4')
        return new Response('<response>'+signed({account,terminal,payment_id:'T',order_number:'O',
          payment_status:'1',payment_details:'80103:closed'},close)+'</response>')
      }
      assert.ok(String(url).endsWith('/service/check/normal'))
      const body=signed({account,terminal,order_number:'O',order_currency:'USD',order_amount:'150.00',
        payment_id:result==='2'?'':'T',payment_results:result,auth_status:auth},valid)+
        (details?'<payment_details>'+details+'</payment_details>':'')
      return new Response('<response><paymentInfo>'+body+'</paymentInfo></response>')
    }
    const outcome=await cancelOceanOrder(credentials,'O','USD','150.00',true,{send,retirement:true})
    assert.equal(calls,['14','-1'].includes(result) && auth==='0' && valid && !details.startsWith('80000')?2:1)
    return retiredOcean(outcome)
  }
  for (const result of ['1','80000','unknown']) assert.equal(await check(result),false)
  assert.equal(await check('-1','0',true,false,'80000:Approved'),false)
  assert.equal(await check('-1','0',true,true),true)
  assert.equal(await check('-1','0',true,false),false)
  assert.equal(await check('-1','1',true,true),false)
  for (const result of ['0','15','2']) {
    assert.equal(await check(result),true)
    assert.equal(await check(result,'0',false),false)
    assert.equal(await check(result,'1'),false)
  }
  // Signed payment_results=17 (interface blocked) with payment_id present retires when auth_status is '' or '0',
  // and fails closed on authorized auth_status or invalid signature.
  assert.equal(await check('17','0',true),true)
  assert.equal(await check('17','',true),true)
  assert.equal(await check('17','0',false),false)
  assert.equal(await check('17','1',true),false)
  assert.equal(await check('17','3',true),false)
  assert.equal(await check('14','0',true,true),true)
  assert.equal(await check('14','1'),false)
  assert.equal(await check('14','0',true,false),false)
})

test('no lease expiry, receipt, approval, manual flag or changed row can masquerade as an orphan',async()=>{
  const row={status:'created',stale:true,provider_session_id:null,gateway_session_json:null} as unknown as PaymentIntent
  assert.equal(eligibleLegacyIntent(row),true)
  for (const patch of [{stale:false},{publishing:true},{capture_lease_until:new Date(0)},{captured_at:new Date()},{protected:true},
    {provider_payment_id:'trade'},{verified_capture_json:{}},{settlement_receipt_json:{}},
    {status:'pending_gateway'},{status:'cancelled'},{gateway_session_json:{recovery:{dispatched:true}}}])
    assert.equal(eligibleLegacyIntent({...row,...patch} as PaymentIntent),false)
  for (const recovery of [{authorized:true},{webhook_seen:true},{authorized_trades:['T']},{manual_review:true},{clearing_until:'future'}])
    assert.equal(eligibleLegacyIntent({...row,provider_session_id:'P',gateway_session_json:{recovery}} as PaymentIntent),false)
  // Unpaid failed intents, prior close_requested and explicitly non-success webhooks may be verified externally.
  assert.equal(eligibleLegacyIntent({...row,status:'failed'} as PaymentIntent),true)
  assert.equal(eligibleLegacyIntent({...row,status:'failed',provider_session_id:'P'} as PaymentIntent),true)
  assert.equal(eligibleLegacyIntent({...row,status:'expired',provider_session_id:'P',gateway_session_json:{recovery:{close_requested:true}}} as PaymentIntent),true)
  for (const classification of ['confirmed_failed_or_closed','signed_no_order','unapproved','paypal_not_found'])
    assert.equal(eligibleLegacyIntent({...row,status:'expired',provider_session_id:'P',gateway_session_json:{recovery:{webhook_seen:true,classification}}} as PaymentIntent),true)
  assert.equal(eligibleLegacyIntent({...row,status:'failed',provider_session_id:'P',gateway_session_json:{recovery:{webhook_seen:true}}} as PaymentIntent),true)
  assert.equal(eligibleLegacyIntent({...row,status:'failed',provider_session_id:'P',gateway_session_json:{recovery:{webhook_seen:true,classification:'captured'}}} as PaymentIntent),false)
  const snapshot={native:[],custom:[row]}
  assert.equal(needsProbe(snapshot,{started:0}),true)
  const proof=await proveUnpaid(snapshot)
  assert.equal(needsProbe(structuredClone(snapshot),{started:0,proof}),false)
  assert.throws(()=>needsProbe({native:[],custom:[]},{started:0,proof}),error)
  assert.throws(()=>needsProbe({native:[],custom:[{...row,version:3}]},{started:0,proof}),error)
  assert.throws(()=>needsProbe(snapshot),error)
})

test('a stale binding or changed second session prevents the entire native batch from being deleted',async()=>{
  const sessions=['one','two'].map(id=>({id,provider_id:'pp_paypal_paypal',status:'pending',probe:true,data:{binding:{session_id:id}}}))
  const scope={resolve:()=>({
    retrievePaymentSession:async(id:string)=>id==='one'?sessions[0]:{...sessions[1],data:{capture_id:'late'}},
    softDeletePaymentSessions:()=>assert.fail('partial retirement'),
    deletePaymentSession:()=>assert.fail('provider delete'),
  })} as any
  await assert.rejects(retireCartSessions(scope,sessions),error)
  await assert.rejects(proveUnpaid({native:[{...sessions[0],data:{approval_url:'https://www.paypal.com/'},stale:true}],custom:[]}),error)
})

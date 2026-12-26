import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unifiedIntentStatusSchema } from '../src/shared/contracts'
import { enabled, retryable, type Quote } from '../src/modules/unified-payment/types'
import { eligible, UnifiedPspGateway } from '../src/modules/unified-payment/gateway'
import { lockPaymentTargets, protectedCart } from '../src/modules/payment-shared/cart-protection'
import { protectedCard, customPaymentBlocked } from '../src/modules/payment-shared/custom-protection'
import { GET as capabilities } from '../src/api/store/payments/capabilities/route'
import { blockedByUnified, customKeys, lockTarget } from '../src/modules/payment-shared/target'
import type { Connection } from '../src/modules/customization/store'
import { localPosting, localRetirement, postLocally, retireCartSessions } from '../src/modules/unified-payment/posting'
import { paypalReference, unifiedReference } from '../src/modules/unified-payment/webhooks'

test('entry flags fail closed and installments require two US addresses and USD',()=>{
  for (const kind of ['invoice','legacy_invoice','cart','payment_card','custom_order','self_serve_deposit'] as const)
    assert.equal(enabled(kind,{}),false)
  for (const channel of ['klarna','afterpay'] as const) for (const shipping of ['us','ca'])
    for (const billing of ['us','gb']) for (const currency of ['usd','eur']) {
      const q={currency,contact:{billing_address:{country_code:billing},shipping_address:{country_code:shipping}}} as unknown as Quote
      assert.equal(eligible(q,channel),shipping==='us' && billing==='us' && currency==='usd')
    }
})
test('retry policy, webhook ownership and offline posting guards',async()=>{
  for (const status of unifiedIntentStatusSchema.options) assert.equal(retryable({status,capture_lease_until:new Date(Date.now()+60000)}),
    ['created','awaiting_customer','cancelled','expired','failed'].includes(status))
  assert.equal(retryable({status:'capturing',capture_lease_until:new Date(1)}),true)
  for (const id of ['200015','d4u_ci_x','payses_1','d4uXpiy']) assert.equal(unifiedReference(id),false)
  assert.equal(await paypalReference({resource:{custom_id:'d4u_pi_1'}}),'d4u_pi_1')
  await assert.rejects(localPosting({session_id:'payses_x',unified_posting:'upi_x'},'pp_paypal_paypal','authorize'),/INVALID_POSTING/)
  assert.throws(()=>new UnifiedPspGateway().refundPayment(),/AUTOMATIC_PSP_REFUND_DISABLED/)
})

test('legacy probes tolerate a missing migration only and acquire canonical keys in one order',async()=>{
  for (const missing of [false,true]) {
    const db={query:async(sql:string)=>{
      assert.match(sql,/to_regclass/)
      if (missing) throw Object.assign(new Error('undefined_table'),{code:'42P01'})
      return {rows:[{installed:false}]}
    }} as Connection
    assert.equal(await blockedByUnified(db,['cart:1'],undefined,true),false)
  }
  await assert.rejects(blockedByUnified({query:async()=>{throw new Error('offline')}},['cart:1']),/offline/)
  const keys=customKeys('c',['b','a','a'])
  assert.deepEqual(keys,['card:c','custom:a','custom:b'])
  await lockTarget({query:async(sql,params)=>{
    assert.match(sql,/pg_advisory_xact_lock/)
    assert.deepEqual(params?.[1],keys)
    return {rows:[]}
  }},['custom:a','custom:b','card:c','custom:a'])
})

test('local retirement is limited to a matching server-selected provider, binding and payload',async()=>{
  const provider_id='pp_paypal_paypal',id='payses_1',data={binding:{session_id:id}}
  assert.equal(localRetirement(provider_id,data),false)
  let calls=0
  const scope={resolve:()=>({async deletePaymentSession(session:string){
    calls++
    assert.equal(session,id)
    assert.throws(()=>localRetirement(provider_id,{...data,capture_id:'paid'}),/LEGACY_PAYMENT_IN_PROGRESS/)
    assert.throws(()=>localRetirement('other',data),/LEGACY_PAYMENT_IN_PROGRESS/)
    assert.equal(localRetirement(provider_id,data),true)
  }})} as any
  await assert.rejects(retireCartSessions(scope,[{provider_id:'other',id,data}]),/LEGACY_PAYMENT_IN_PROGRESS/)
  await retireCartSessions(scope,[{provider_id,id,data}])
  assert.equal(calls,1)
  assert.equal(localRetirement(provider_id,data),false)
})

test('an alien session cannot enter posting or create a replacement after a debit',async()=>{
  for (const target_type of ['cart','invoice']) for (const status of ['pending','pending_authorization','authorized','captured','error']) {
    const row={id:'upi_owner',target_type,provider_id:'pp_paypal_paypal'} as any
    const alien={id:'payses_other',provider_id:row.provider_id,status,data:status==='error'?{capture_id:'prior'}:{}}
    const scope={resolve:()=>({listPaymentSessions:async()=>[alien]})} as any
    await assert.rejects(postLocally(scope,null!,row,'pc',async()=>assert.fail('posted')),/POSTING_SESSION_CONFLICT/)
  }
})

test('invoice capability and market preview cannot bypass the disabled flag or verified checkout address',()=>{
  for (const flag of [undefined,'false','TRUE','1','true']) {
    const env={UNIFIED_PAYMENT_INVOICE_ENABLED:flag}
    for (const kind of ['invoice','legacy_invoice'] as const) assert.equal(enabled(kind,env),flag==='true')
    for (const kind of ['cart','payment_card'] as const) assert.equal(enabled(kind,env),false)
  }
  const preview={currency:'usd',market:{shipping_country:'us',billing_country:'us'}} as Quote
  assert.equal(eligible(preview,'klarna'),true)
  const contact={email:'test@example.test',same_address:false,shipping_address:{country_code:'us'},billing_address:{country_code:'gb'}}
  assert.equal(eligible({...preview,contact} as Quote,'klarna'),false)
  assert.equal(eligible({...preview,contact} as Quote,'afterpay'),false)
})

test('cart, card and guest deposit rollout use strict independent backend flags',()=>{
  const cart=process.env.UNIFIED_PAYMENT_CART_ENABLED
  const before=process.env.UNIFIED_PAYMENT_CARD_ENABLED
  try {
    for (const flag of ['false','1','TRUE','true']) {
      process.env.UNIFIED_PAYMENT_CARD_ENABLED=flag
      process.env.UNIFIED_PAYMENT_CART_ENABLED=flag==='false'?'true':'TRUE'
      let body:Record<string,unknown>={}
      capabilities({} as never,{setHeader(){},json(data:Record<string,unknown>){body=data}} as never)
      assert.equal(body.card,flag==='true')
      assert.equal(enabled('self_serve_deposit'),body.card)
      assert.equal(enabled('custom_order'),body.card)
      assert.equal(body.cart,flag==='false')
    }
  } finally {
    if (cart===undefined) delete process.env.UNIFIED_PAYMENT_CART_ENABLED
    else process.env.UNIFIED_PAYMENT_CART_ENABLED=cart
    if (before===undefined) delete process.env.UNIFIED_PAYMENT_CARD_ENABLED
    else process.env.UNIFIED_PAYMENT_CARD_ENABLED=before
  }
})

test('no unified table or 42P01 still protects manual evidence, no other errors suppressed',async()=>{
  for (const mode of ['uninstalled','42P01','server']) {
    const calls:string[]=[]
    const db={query:async(sql:string)=>{
      calls.push(sql)
      if (sql.includes('pg_advisory_xact_lock')) return {rows:[]}
      if (sql.includes("to_regclass('d4u_payment_intent')")) {
        if (mode==='uninstalled') return {rows:[{installed:false}]}
        throw Object.assign(new Error('lookup failed'),{code:mode})
      }
      if (sql.includes('to_regclass')) return {rows:[{installed:true}]}
      assert.match(sql,/manual_resolution_required/)
      assert.doesNotMatch(sql,/FROM d4u_payment_intent/)
      return {rows:[{held:true}]}
    }} as Connection
    const writes=()=>customPaymentBlocked(db,'card1',['co_1'])
    if (mode==='server') {
      await assert.rejects(writes(),/lookup failed/)
      await assert.rejects(protectedCard(db,'card1'),/lookup failed/)
    } else {
      assert.equal(await writes(),true)
      assert.match(calls[0],/pg_advisory_xact_lock/)
      assert.equal(await protectedCard(db,'card1'),true)
    }
  }
})

test('cart edits take the edit barrier before the target and still protect evidence without a v2 table',async()=>{
  const calls:unknown[]=[]
  await lockPaymentTargets({query:async(_sql,values)=>{
    calls.push(values)
    return {rows:[]}
  }} as Connection,['cart:b','cart:a','cart:b'])
  assert.deepEqual(calls.slice(0,2),[['d4u-account:storefront-cart:a'],['d4u-account:storefront-cart:b']])
  assert.deepEqual((calls[2] as unknown[])[1],['cart:a','cart:b'])
  for (const present of [true,false]) {
    const db={query:async(sql:string)=>{
      if (sql.includes('pg_advisory_xact_lock')) return {rows:[]}
      if (sql.includes("to_regclass('d4u_payment_intent')")) throw Object.assign(new Error(),{code:'42P01'})
      if (sql.includes('to_regclass')) return {rows:[{installed:true}]}
      assert.match(sql,/FROM d4u_payment_gateway_evidence/)
      assert.match(sql,/manual_resolution_required/)
      return {rows:present?[{}]:[]}
    }} as Connection
    assert.equal(await protectedCart(db,'cart_709'),present)
  }
})

test('PayPal invoice approval and capture stop at the unified webhook before native handlers',async t=>{
  const middleware=require('../src/api/middlewares').default
  const route=middleware.routes.find((r:any)=>r.matcher==='/hooks/payment/paypal_paypal')
  const seen:string[]=[]
  const previous=process.env.COOKIE_SECRET
  process.env.COOKIE_SECRET='test-only'
  t.after(()=>{if (previous===undefined) delete process.env.COOKIE_SECRET
    else process.env.COOKIE_SECRET=previous})
  t.mock.method(require('../src/modules/unified-payment/core').UnifiedPaymentCore.prototype,
    'handlePayPalWebhook',async(no:string)=>seen.push(no))
  const unit={custom_id:'d4u_pi_709',invoice_id:'100709'}
  const res={type:()=>res,send:(value:string)=>assert.equal(value,'OK')}
  for (const body of [{event_type:'CHECKOUT.ORDER.APPROVED',resource:{purchase_units:[unit]}},
    {event_type:'PAYMENT.CAPTURE.COMPLETED',resource:unit}])
    await route.middlewares[0]({body,headers:{}},res,()=>assert.fail('legacy handler reached'))
  assert.deepEqual(seen,[unit.custom_id,unit.custom_id])
  const legacy=require('../src/lib/woo-legacy-notices')
  const resource={...unit,supplementary_data:{related_ids:{order_id:'ORDER709'}}}
  for (const event_type of ['PAYMENT.CAPTURE.COMPLETED','PAYMENT.CAPTURE.REFUNDED'])
    assert.equal(await legacy.legacyGatewayResult({params:{gateway:'paypal'},headers:{},
      body:Buffer.from(JSON.stringify({event_type,resource}))}),null)
})

test('a duplicate PayPal invoice stops capture recovery and exposes a non-retryable review',async()=>{
  const {UnifiedPaymentCore}=require('../src/modules/unified-payment/core')
  const {PayPalDuplicateInvoice}=require('../src/modules/paypal/client')
  const row={id:'upi_709',intent_no:'d4u_pi_709',target_type:'invoice',target_display_ref:'200709',
    version:2,status:'capturing',capture_lease_until:new Date(0),platform:'web',channel:'paypal',
    amount_cents:'1234',currency_code:'usd',expires_at:new Date(),clearing_kind:null,settlement_receipt_json:null}
  let attempts=0
  const query=async(sql:string,params:unknown[])=>{
    if (sql.includes("SET status='manual_review_required'")) {
      assert.match(sql,/next_recovery_at=NULL/)
      Object.assign(row,{status:'manual_review_required',failure_code:params[1]})
    }
    return {rows:[row],command:sql}
  }
  const core=new UnifiedPaymentCore({secret:'test',pool:{query,connect:async()=>({query,release(){}})},
    gateway:{inspect:async()=>{attempts++;throw new PayPalDuplicateInvoice(422)}}})
  for (let n=0;n<2;n++) {
    const view=await core.confirm({platform:'web',return_token:'urt_fixture'})
    assert.equal(view.status,'manual_review_required')
    assert.equal(view.error.code,'DUPLICATE_INVOICE_ID')
    assert.equal(view.safe_to_retry,false)
    assert.equal(view.next_action.type,'none')
  }
  assert.equal(attempts,1)
})

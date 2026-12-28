import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { checkCustomOrder } from '../src/modules/customization/order-authority'
import { linkPromotions, nativeReadFixture } from './order-center-fixture'
import { test, type TestContext } from 'node:test'
import { cardPendingView, probeId, recovery } from '../src/modules/customization/card-recovery'
import { getCard, getOrder, type Row } from '../src/modules/customization/store'
import { capturePaymentIntent, checkCardIntent, confirmCustomWebhook, createPaymentIntent, dispatchWallet,
  getIntent, recoverCapturedIntents } from '../src/workflows/customization/intents'
import { billing, protocolFixture } from './custom-gateway-fixture'
import { settleCombinedPaymentCard } from '../src/workflows/customization/cards'
import { finance, fixture } from './customization-fixture'

const actor = {type:'card' as const,id:'token-holder'}
const contact = {contact_version:1,email:'payer@example.test',same_address:true,
  shipping_address:{first_name:'Casey',last_name:'Lee',address_1:'1 Main St',city:'Seattle',
    province:'WA',country_code:'us',postal_code:'98101',phone:'+12065552345'}}
async function setup(t:TestContext) {
  const {rt,pg,draft,card} = await fixture()
  t.after(()=>pg.close())
  const psp = protocolFixture()
  rt.intentGateway = psp.gateway
  const issue = async () => {
    const order = await draft()
    const items = [{custom_order_id:order.id,amount_cents:10000}]
    const issued = await card(items)
    const cardToken = issued.access_token
    const start = (key:string,provider='paypal_ppcp',patch:Row={},id=cardToken) =>
      createPaymentIntent(rt,{actor,id,ip:'192.0.2.1',body:{idempotency_key:key,payment_provider:provider,
        ...(provider.startsWith('ocean_') ? {billing_address:billing} : {}),...patch}})
    const check = (id:string,body:Row={})=>checkCardIntent(rt,{actor,cardToken,id,body})
    const pending = async ()=>cardPendingView(pg,await getCard(pg,issued.id))
    return {start,check,pending,cardToken,items,order}
  }
  return {rt,pg,issue,psp,card}
}

test('471 • 2130ms card callback, no paymentInfo, expired lookup backoff and late webhook',async t=>{
  const {rt,pg,issue,psp} = await setup(t)
  const {start,check,pending} = await issue()
  const intent = await start('fast','ocean_card',{...contact,billing_address:undefined,ocean_card_mode:'embedded',terms_accepted:true})
  const logs:string[]=[]
  const info=console.info, warn=console.warn
  t.after(()=>{console.info=info;console.warn=warn})
  console.info=console.warn=(s:string)=>{logs.push(s)}
  psp.calls.missingPaymentInfo=true
  const result=await check(intent.id,{sdk_event:'validation',elapsed_ms:2130})
  assert.equal(result.status_classification,'incomplete_or_empty')
  assert.equal(result.safe_to_retry,false)
  assert.equal(result.can_request_cancel,false)
  const replay=await start('fast','ocean_card',{...contact,billing_address:undefined,ocean_card_mode:'embedded',terms_accepted:true})
  assert.equal(replay.session,undefined)
  assert.equal(replay.id,intent.id)
  await pg.query("UPDATE d4u_custom_payment_intent SET expires_at=now()-interval '93 minutes' WHERE id=$1",[intent.id])
  const run=()=>recoverCapturedIntents(rt)
  await run()
  const r=async()=>recovery(await getIntent(pg,intent.id))
  assert.equal((await r()).rounds,1)
  const calls=psp.operations.length
  await run()
  assert.equal(psp.operations.length,calls)
  await pg.query("UPDATE d4u_custom_payment_intent SET gateway_session_json=gateway_session_json #- '{recovery,next_recovery_at}'")
  await run()
  assert.equal((await r()).rounds,2)
  assert.ok(Date.parse((await r()).next_recovery_at!)>Date.now()+200_000)
  await pg.query(`UPDATE d4u_custom_payment_intent SET expires_at=now()-interval '25 hours',
    gateway_session_json=gateway_session_json #- '{recovery,next_recovery_at}'`)
  await run()
  await run()
  assert.equal((await pending())!.manual_review,true)
  assert.equal(logs.filter(s=>s.includes('card_payment_manual_review')).length,1)
  assert.ok(logs.some(s=>s.includes('"elapsed_ms":2130')))
  for (const field of [intent.id,intent.intent_no,intent.return_ref!,contact.email,'signValue','<paymentInfo>'])
    assert.ok(!logs.join('').includes(field))
  await assert.rejects(start('other'),{code:'PAYMENT_PENDING'})
  await confirmCustomWebhook(rt,'ocean',intent.intent_no,psp.oceanNotice(intent.session!.fields,'late'))
  assert.equal((await check(intent.id)).status,'settled')
  assert.equal((await pg.query('SELECT id FROM d4u_custom_payment_tranche WHERE payment_card_id=(SELECT payment_card_id FROM d4u_custom_payment_intent WHERE id=$1)',[intent.id])).rows.length,1)
})

test('471 • Draft across devices, signed miss vs malformed, 3DS, confirmed closure and preauthorization',async t=>{
  const {psp,issue,card,pg}=await setup(t)
  const {start,check,pending,items,order}=await issue()
  assert.equal(order.status,'draft')
  assert.ok(!order.medusa_order_id)
  const other=await card(items)
  const raced=await Promise.allSettled([start('card','ocean_card'),start('tab','ocean_applepay')])
  assert.equal(raced.filter(r=>r.status==='fulfilled').length,1)
  const winner=raced.find(r=>r.status==='fulfilled')!.value
  assert.equal((await pending())?.intent_id,winner.id)
  assert.doesNotMatch(JSON.stringify(await pending()),/return_ref|signValue|email|checkout|payer|address|terminal/)
  await assert.rejects(start('key','paypal_ppcp',{},other.access_token),{code:'PAYMENT_PENDING'})
  const {account,terminal,order_number,order_amount,order_currency}=winner.session!.fields
  const row={account,terminal,order_number,order_amount,order_currency,payment_id:'op',auth_status:'0'}
  const query=async (result:string,patch:Row={})=>{
    psp.oceanOrders.set(order_number,{...row,payment_results:result,...patch})
    return check(winner.id,{cancelled:true})
  }
  // Item 492 Wave B: signed_no_order with zero authorization/funds safely retires on cancel/expiry
  // (fixing production pi_5068e668 deadlock), while bad signature, in-flight codes, and auth_status='1' stay blocked.
  const signedMiss = await query('2',{payment_id:''})
  assert.equal(signedMiss.status_classification,'signed_no_order')
  assert.equal(signedMiss.safe_to_retry,true)
  const unpaid=await start('unpaid','ocean_card')
  psp.oceanOrders.set(unpaid.intent_no,{...unpaid.session!.fields,payment_results:'14',auth_status:'0',payment_id:''})
  assert.equal((await check(unpaid.id,{cancelled:true})).safe_to_retry,true)
  const active = await start('active-ocean','ocean_card')
  const activeRow = {...active.session!.fields,payment_id:'op2',auth_status:'0'}
  const queryActive = async (result:string,patch:Row={})=>{
    psp.oceanOrders.set(active.intent_no,{...activeRow,payment_results:result,...patch})
    return check(active.id,{cancelled:true})
  }
  assert.equal((await queryActive('0',{querySignature:'fake'})).status_classification,'gateway_or_sig_error')
  for (const code of ['14','-1']) assert.equal((await queryActive(code)).safe_to_retry,false)
  psp.oceanOrders.set(active.intent_no,['0','15'].map(payment_results=>({...activeRow,payment_results})))
  assert.equal((await check(active.id)).safe_to_retry,true)
  const next=await start('next','ocean_card')
  psp.oceanOrders.set(next.intent_no,{...next.session!.fields,payment_id:'hold',payment_results:'1',auth_status:'1'})
  assert.equal((await check(next.id)).status_classification,'in_flight_or_authorized')
  psp.oceanOrders.set(next.intent_no,{...next.session!.fields,payment_id:'x',payment_results:'0',auth_status:'0'})
  assert.equal((await check(next.id,{cancelled:true})).safe_to_retry,false)
  psp.oceanOrders.set(next.intent_no,{...next.session!.fields,payment_id:'hold',payment_results:'0',auth_status:'0'})
  assert.equal((await check(next.id,{cancelled:true})).safe_to_retry,true)
})

test('471 • Apple Pay preview can be revoked before signing, never after dispatch',async t=>{
  const env=process.env
  process.env={...env,OCEAN_APPLEPAY_MODE:'embedded'}
  t.after(()=>{process.env=env})
  const {rt,issue}=await setup(t)
  const {start,check,cardToken}=await issue()
  const wallet=(key:string)=>start(key,'ocean_applepay',{...contact,billing_address:undefined,
    ocean_applepay_mode:'embedded',terms_accepted:true,defer_wallet:true})
  const dispatch=(i:Row)=>dispatchWallet(rt,{actor,cardToken,id:i.id,body:{return_ref:i.return_ref}})
  const first=await wallet('one')
  assert.equal(first.session!.fields.signValue,undefined)
  assert.equal(first.session!.deferred,true)
  const second=await wallet('two')
  await assert.rejects(dispatch(first))
  const missing = {httpStatus:404,code:'NOT_FOUND'}
  // A probe is not a dispatch credential, even with the correct return reference.
  await assert.rejects(dispatch({...second,id:probeId(second.id)}),missing)
  const ref = second.return_ref!
  const compare = t.mock.method(crypto,'timingSafeEqual')
  for (const invalid of [undefined,{},'wrong','é'+ref.slice(1)])
    await assert.rejects(dispatch({...second,return_ref:invalid}),missing)
  assert.equal(compare.mock.callCount(),0)
  await assert.rejects(dispatch({...second,return_ref:'x'+ref.slice(1)}),missing)
  assert.equal(compare.mock.callCount(),1)
  assert.ok((await dispatch(second)).signValue)
  assert.equal(compare.mock.callCount(),2)
  assert.ok(compare.mock.calls.every(c=>c.arguments.every(a=>Buffer.isBuffer(a) && a.length===Buffer.byteLength(ref))))
  compare.mock.restore()
  await assert.rejects(dispatch(second))
  assert.equal((await wallet('two')).session,undefined)
  assert.equal((await check(second.id,{cancelled:true})).safe_to_retry,false)
  await assert.rejects(start('other'),{code:'PAYMENT_PENDING'})
})

test('471 • PayPal observation is never capture, hides capture ID, fences uncertain leases and requires exact 404',async t=>{
  const {rt,pg,issue,psp}=await setup(t)
  const {start,check,cardToken,pending}=await issue()
  for (const status of ['CREATED','SAVED','PAYER_ACTION_REQUIRED','VOIDED','EXPIRED']) {
    const each=await start(status)
    psp.orders.get(each.session!.order_id)!.status=status
    assert.equal((await check(each.id,{cancelled:true})).safe_to_retry,true)
  }
  const intent=await start('approved')
  const probe=(await pending())!.intent_id!
  assert.match(probe,/^probe_/)
  await assert.rejects(capturePaymentIntent(rt,{actor,id:probe,cardToken,body:{}}),{httpStatus:404})
  assert.equal((await check(probe)).intent_id,probe)
  assert.equal((await check(probe,{cancelled:true})).safe_to_retry,false)
  assert.ok(!psp.operations.some(s=>s.endsWith('/capture')))
  const another=await issue()
  const missing=await another.start('missing')
  const id=missing.id
  const original=await getIntent(pg,id)
  const session={...original.gateway_session_json!,id:'ABC123',checkout:{...original.gateway_session_json!.checkout,order_id:'ABC123'}}
  await pg.query("UPDATE d4u_custom_payment_intent SET provider_session_id='ABC123',gateway_session_json=$2 WHERE id=$1",[id,JSON.stringify(session)])
  psp.calls.paypal404='RESOURCE_NOT_FOUND'
  const cancel=()=>another.check(id,{cancelled:true})
  assert.equal((await cancel()).status_classification,'paypal_not_found')
  assert.equal((await cancel()).safe_to_retry,false)
  await pg.query("UPDATE d4u_custom_payment_intent SET created_at=now()-interval '4 hours' WHERE id=$1",[id])
  await pg.query("UPDATE d4u_custom_payment_intent SET gateway_session_json=$2 WHERE id=$1",
    [id,JSON.stringify({...session,paypal_environment:'production'})])
  assert.equal((await cancel()).status_classification,'gateway_or_sig_error')
  await pg.query("UPDATE d4u_custom_payment_intent SET gateway_session_json=$2 WHERE id=$1",[id,JSON.stringify(session)])
  psp.calls.paypal404='NOT_AUTHORIZED'
  assert.equal((await cancel()).status_classification,'gateway_or_sig_error')
  psp.calls.paypal404='RESOURCE_NOT_FOUND'
  await pg.query("UPDATE d4u_custom_payment_intent SET capture_lease_until=now()-interval '1 hour' WHERE id=$1",[id])
  assert.equal((await cancel()).safe_to_retry,false)
  await pg.query("UPDATE d4u_custom_payment_intent SET capture_lease_until=NULL WHERE id=$1",[id])
  await pg.query("UPDATE d4u_custom_payment_intent SET settlement_receipt_json='{}' WHERE id=$1",[id])
  assert.equal((await cancel()).safe_to_retry,false)
  await pg.query("UPDATE d4u_custom_payment_intent SET settlement_receipt_json=NULL WHERE id=$1",[id])
  assert.equal((await cancel()).safe_to_retry,true)

  // Direct resubmission must use the same verified-missing retirement as cancel.
  const stale=await another.start('stale')
  const saved=(await getIntent(pg,stale.id)).gateway_session_json!
  await pg.query(`UPDATE d4u_custom_payment_intent SET provider_session_id='ABC698',created_at=now()-interval '4 hours',
    gateway_session_json=$2 WHERE id=$1`,[stale.id,{...saved,id:'ABC698',checkout:{...saved.checkout,order_id:'ABC698'}}])
  const retry=await another.start('replacement')
  assert.notEqual(retry.id,stale.id)
  assert.equal(recovery(await getIntent(pg,stale.id)).retired,true)
  assert.equal((await another.check(stale.id,{cancelled:true})).safe_to_retry,false,'the replacement is now active')
  assert.ok(!psp.operations.some(s=>s.endsWith('/capture')))
})

test('471 • active custom orders block new charges and staff payments until unresolved sessions retire',async t=>{
  const {rt,pg,draft,pay,card}=await fixture()
  t.after(()=>pg.close())
  await nativeReadFixture(pg)
  const transaction=rt.transaction
  rt.transaction=run=>transaction(tx=>run({...tx,checkOrder:(o,a,n,i)=>checkCustomOrder(tx,o,a,n,i)}))
  const order=await draft({product_total_cents:50000,shipping_fee_cents:0})
  await pay(order.id,10000,'deposit')
  await linkPromotions(pg)
  const active=await getOrder(pg,order.id)
  assert.equal(active.status,'active')
  assert.ok(active.medusa_order_id)
  const psp=protocolFixture()
  rt.intentGateway=psp.gateway
  const items=[{custom_order_id:order.id,amount_cents:5000}]
  const issued=await card(items)
  const prior=await createPaymentIntent(rt,{actor,id:issued.access_token,body:{
    payment_provider:'paypal_ppcp',idempotency_key:'original'}})
  const direct=()=>createPaymentIntent(rt,{actor:{type:'customer',id:active.customer_id},id:active.id,
    body:{payment_provider:'paypal_ppcp',amount_cents:5000,idempotency_key:'direct'}})
  const blocked={code:'PAYMENT_PENDING',httpStatus:409}
  for (const status of ['created','failed','expired']) {
    await pg.query(`UPDATE d4u_custom_payment_intent SET status=$2,
      failure_code=CASE WHEN $2='failed' THEN 'SESSION_FAILED' ELSE NULL END,
      provider_session_id=CASE WHEN $2='expired' THEN $3::text ELSE NULL END,
      gateway_session_json=CASE WHEN $2='expired' THEN $4::jsonb ELSE NULL END,
      expires_at=now()-interval '1 minute' WHERE id=$1`,
      [prior.id,status,prior.session!.order_id,JSON.stringify({id:prior.session!.order_id,checkout:prior.session})])
    await assert.rejects(direct(),blocked)
    await assert.rejects(pay(active.id,5000,'offline'),blocked)
    await assert.rejects(settleCombinedPaymentCard(rt,{id:issued.id,actor:finance,body:{
      payment_provider:'manual_recorded',payment_method:'cash',note:'Cash register',idempotency_key:'offline-card',
    }}),blocked)
    await assert.rejects(card(items),blocked)
    await assert.rejects(checkCustomOrder(pg,active,'capture',5000,'other'),blocked)
    await checkCustomOrder(pg,active,'capture',5000,prior.id)
    await checkCustomOrder(pg,active,'post_capture',5000)
  }
  assert.equal(psp.orders.size,1)
  assert.equal((await getOrder(pg,order.id)).paid_total_cents,10000)
  await pg.query(`UPDATE d4u_custom_payment_intent SET gateway_session_json=gateway_session_json ||
    '{"recovery":{"retired":true}}'::jsonb WHERE id=$1`,[prior.id])
  await pay(active.id,5000,'offline')
  const next=await direct()
  assert.equal(next.status,'pending_gateway')
  assert.equal(psp.orders.size,2)
})

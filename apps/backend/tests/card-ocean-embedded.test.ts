import { disabledRefund } from './historical-refund-fixture'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { createCustomPaymentGateway } from '../src/adapters/custom-payment-gateway'
import { environmentConnections } from '../src/lib/payment-connections'
import { getOrder, type Row } from '../src/modules/customization/store'
import { oceanHostedSessionFields, oceanSessionFields } from '../src/modules/oceanpayment/session'
import { capturePaymentIntent, confirmCustomWebhook, confirmPaymentReturn, createPaymentIntent,
  getIntent, recoverCapturedIntents } from '../src/workflows/customization/intents'
import { refundOrder } from '../src/workflows/customization/refunds'
import { protocolFixture } from './custom-gateway-fixture'
import { finance, fixture } from './customization-fixture'

const actor = {type:'card' as const,id:'holder'}
const shipping = {first_name:'Recipient',last_name:'Lee',address_1:'1 Ship St',city:'Seattle',province:'WA',
  country_code:'us',postal_code:'98101',phone:'+12065552345'}
const billing = {...shipping,first_name:'Payer',address_1:'2 Bill St',city:'Toronto',province:'ON',country_code:'ca',postal_code:'M5V 1A1'}
const contact = {contact_version:1,email:'payer@example.test',shipping_address:shipping,same_address:false,billing_address:billing}
const ip = '192.0.2.12'
const storefront = 'https://store.example.test', backend = 'https://api.example.test'
const optIn = {payment_provider:'ocean_card',ocean_card_mode:'embedded',terms_accepted:true,...contact}
async function setup(t:TestContext) {
  const f = await fixture()
  t.after(()=>f.pg.close())
  const psp = protocolFixture()
  f.rt.intentGateway = psp.gateway
  const order = await f.draft()
  const issue = (amount=7500) => f.card([{custom_order_id:order.id,amount_cents:amount}])
  const issued = await issue()
  const start = (key:string,patch:Row={},id=issued.access_token)=>createPaymentIntent(f.rt,{actor,id,ip,
    body:{...optIn,idempotency_key:key,...patch}})
  const capture = (id:string,cardToken=issued.access_token)=>capturePaymentIntent(f.rt,{actor,id,cardToken,body:{}})
  return {...f,psp,order,issued,issue,start,capture}
}

test('card embedded fields are identical to invoice fields, with distinct billing, immutable snapshot and no secret',async t=>{
  const {pg,start,psp,issue,order} = await setup(t)
  const i = await start('first')
  const input = {id:i.intent_no,method:'Credit Card',amount:'75.00',currency_code:'usd',email:contact.email,ip,address:billing,
    storefront,backUrl:storefront+'/pay/callback?target=card&ref='+i.return_ref,noticeUrl:backend+'/webhooks/oceanpayment',
    publicKey:'embedded-card-key',shipping,items:[{type:'1',sku:order.order_no,title:order.order_no}]}
  const credentials = {account:'100000',terminal:'card-1',code:'c-1'}
  const fields = oceanSessionFields(credentials,input)
  assert.deepEqual(i.session,{mode:'embedded',method:'Credit Card',sandbox:true,fields})
  assert.equal(fields.signValue,createHash('sha256').update('100000card-1'+i.intent_no+'USD75.00PayerLeepayer@example.testc-1').digest('hex'))
  assert.equal(fields.key,input.publicKey)
  assert.equal(fields.billing_address,billing.address_1)
  assert.ok(!JSON.stringify(i).includes('"c-1"'))
  assert.ok(!JSON.stringify(await getIntent(pg,i.id)).includes(i.return_ref!))
  const frozen = (await pg.query<Row>('SELECT contact_json FROM d4u_payment_contact WHERE session_id=$1',[i.intent_no])).rows[0].contact_json
  assert.equal(frozen.shipping_address.address_1,shipping.address_1)
  assert.equal(frozen.billing_address.address_1,billing.address_1)
  assert.equal(frozen.same_address,false)
  psp.rotate()
  assert.deepEqual(await start('first'),i)
  for (const patch of [{ocean_card_mode:'hosted'},{shipping_address:{...shipping,city:'Renton'}},{selected_order_ids:['different']}])
    await assert.rejects(start('first',patch),{httpStatus:409})
  await assert.rejects(start('changed',{shipping_address:{...shipping,city:'Renton'}}),{code:'PAYMENT_PENDING'})
  await assert.rejects(start('same-order',{},(await issue(100000)).access_token),{code:'PAYMENT_PENDING'})
})

test('omitted, explicit hosted and missing-key modes preserve the signed hosted checkout. Apple Pay follows the invoice switch',async t=>{
  const {rt,start:original,draft,card} = await setup(t)
  const tokens = new Map<string,string>()
  const start = async (key:string,patch:Row) => {
    if (!tokens.has(key)) tokens.set(key,(await card([{custom_order_id:(await draft()).id,amount_cents:7500}])).access_token)
    return original(key,patch,tokens.get(key))
  }
  const env = process.env
  t.after(()=>{process.env=env})
  process.env = {...env,OCEAN_APPLEPAY_MODE:'embedded',COOKIE_SECRET:'sandbox-test'}
  const config = environmentConnections({OCEAN_ENABLED:'true',OCEAN_ACCOUNT:'acct',OCEAN_TERMINAL:'card',OCEAN_SECURE_CODE:'card-secret',
    APPLEPAY_ENABLED:'true',OCEAN_APPLEPAY_TERMINAL:'apple',OCEAN_APPLEPAY_SECURE_CODE:'apple-secret',OCEAN_PUBLIC_KEY:'public'})
  rt.intentGateway = createCustomPaymentGateway({connections:async()=>config,assertEnabled:async()=>{},storefront,backend})
  for (const mode of [undefined,'hosted','embedded']) {
    if (mode==='embedded') config.ocean.public_key = ' '
    const i = await start(String(mode),{ocean_card_mode:mode,terms_accepted:mode==='embedded'?true:undefined})
    const fields = oceanHostedSessionFields({account:'acct',terminal:'card',code:'card-secret'},{id:i.intent_no,method:'Credit Card',
      amount:'75.00',currency_code:'usd',email:contact.email,ip,address:billing,storefront,
      backUrl:storefront+'/pay/return?ref='+i.return_ref,noticeUrl:backend+'/webhooks/oceanpayment'})
    assert.deepEqual(Object.keys(fields).filter(k=>k.startsWith('ship_')),[])
    assert.equal(fields.productName,'365D4U Jewelry')
    assert.deepEqual(i.session,{mode:'hosted',action_url:'https://test-secure.oceanpayment.com/gateway/service/pay',fields,sandbox:true,method:'Credit Card'})
  }
  const wallet = {payment_provider:'ocean_applepay',ocean_card_mode:undefined}
  assert.equal((await start('old-wallet',wallet)).session!.mode,'hosted')
  const opt = {...wallet,ocean_applepay_mode:'embedded'}
  const apple = await start('apple',opt)
  const {fields,method,mode} = apple.session!
  assert.deepEqual([mode,method,fields.methods,fields.terminal,fields.key],['embedded','ApplePay','ApplePay','apple',undefined])
  assert.equal(fields.signValue,createHash('sha256').update('acctapple'+apple.intent_no+'USD75.00PayerLeepayer@example.testapple-secret').digest('hex'))
  process.env.OCEAN_APPLEPAY_MODE = 'hosted'
  assert.deepEqual(await start('apple',opt),apple)
  assert.equal((await start('hosted-wallet',opt)).session!.mode,'hosted')
})

test('only a signed sale for the pinned card, intent, amount and currency settles through the empty-body capture endpoint',async t=>{
  const {rt,pg,order,psp,start,issue,capture} = await setup(t)
  const i = await start('verify')
  await assert.rejects(start('other'),{code:'PAYMENT_PENDING'})
  const other = {intent_no:'another-order'}
  const {account,terminal,order_number,order_currency,order_amount} = i.session!.fields
  const sale = {account,terminal,order_number,order_currency,order_amount,payment_results:'1',auth_status:'0',payment_id:'approved'}
  psp.rotate()
  const opsBeforeWrongCard = psp.operations.length
  await assert.rejects(capture(i.id,(await issue()).access_token),{httpStatus:404})
  assert.equal(psp.operations.length,opsBeforeWrongCard)
  await assert.rejects(capture(i.id),{code:'PAYMENT_PENDING'})
  for (const patch of [{order_number:other.intent_no},{order_currency:'EUR'},{order_amount:'75.001'},
    {terminal:'card-2'},{querySignature:'f'.repeat(64)},{payment_results:'0',order_amount:'74.00'}]) {
    psp.oceanOrders.set(order_number,{...sale,...patch})
    await assert.rejects(capture(i.id),{code:'UNVERIFIED_PAYMENT'})
  }
  for (const patch of [{order_number:other.intent_no},{order_amount:'74.99',payment_status:'0'},{order_currency:'EUR'}])
    await assert.rejects(confirmCustomWebhook(rt,'ocean',order_number,psp.oceanNotice(i.session!.fields,'wrong',patch)),{code:'UNVERIFIED_PAYMENT'})
  psp.oceanOrders.set(order_number,{...sale,auth_status:'2'})
  await assert.rejects(capture(i.id),{code:'PAYMENT_PENDING'})
  assert.equal((await getOrder(pg,order.id)).paid_total_cents,0)
  assert.equal((await getIntent(pg,i.id)).status,'pending_gateway')
  psp.oceanOrders.set(order_number,sale)
  const receipt = await capture(i.id)
  assert.equal((await getIntent(pg,i.id)).provider_payment_id,'approved')
  assert.equal((await getOrder(pg,order.id)).paid_total_cents,7500)
  await confirmCustomWebhook(rt,'ocean',order_number,psp.oceanNotice(i.session!.fields,'approved',{payment_status:'0'}))
  assert.equal((await getIntent(pg,i.id)).status,'settled')
  assert.equal((await pg.query('SELECT 1 FROM d4u_custom_payment_tranche')).rows.length,1)
  await assert.rejects(refundOrder(rt,{actor:finance,id:order.id,body:{idempotency_key:'refund',reason:'Adjustment',
    tranche_id:receipt.receipts[0].tranche_id,amount_cents:100}}),disabledRefund)
  assert.equal(psp.operations.filter(path=>/refund/i.test(path)).length,0)
})

test('embedded Apple Pay uses its own credentials on a stateless 3DS return and ignores a duplicate webhook',async t=>{
  const env = process.env
  process.env = {...env,OCEAN_APPLEPAY_MODE:'embedded'}
  t.after(()=>{process.env=env})
  const {rt,psp,pg,start} = await setup(t)
  const i = await start('wallet',{payment_provider:'ocean_applepay',ocean_card_mode:undefined,ocean_applepay_mode:'embedded'})
  const {account,terminal,order_number,order_currency,order_amount} = i.session!.fields
  assert.equal(terminal,'apple-1')
  const verify = () => confirmPaymentReturn(rt,{actor,body:{return_ref:i.return_ref}})
  psp.rotate()
  const row = {account,terminal,order_number,order_currency,order_amount,payment_id:'wallet-id',payment_results:'1',auth_status:'0'}
  psp.oceanOrders.set(order_number,{...row,terminal:'card-1'})
  assert.equal((await verify()).status_classification,'gateway_or_sig_error')
  psp.oceanOrders.set(order_number,row)
  const receipt = await verify()
  assert.equal(receipt.status,'settled')
  assert.equal((await getIntent(pg,i.id)).payment_method,'apple_pay')
  await confirmCustomWebhook(rt,'ocean',order_number,psp.oceanNotice(i.session!.fields,'wallet-id'))
  assert.deepEqual(await verify(),receipt)
  assert.equal((await pg.query('SELECT 1 FROM d4u_custom_payment_tranche')).rows.length,1)
})

test('verified declines retire the form from webhook, return and recovery. Cancellation never trusts a browser flag',async t=>{
  const {rt,pg,psp,start,capture} = await setup(t)
  const numbers = new Set<string>()
  for (const source of ['webhook','return','job']) {
    const i = await start(source)
    const verify = (cancelled=false)=>confirmPaymentReturn(rt,{actor,body:{return_ref:i.return_ref,cancelled}})
    assert.equal((await verify(true)).safe_to_retry,false)
    assert.equal((await start(source)).intent_no,i.intent_no)
    numbers.add(i.intent_no)
    if (source==='webhook') {
      const decline = psp.oceanNotice(i.session!.fields,'declined',{payment_status:'0',payment_details:'private-message'})
      await confirmCustomWebhook(rt,'ocean',i.intent_no,decline)
      await confirmCustomWebhook(rt,'ocean',i.intent_no,decline)
    } else {
      const {account,terminal,order_number,order_currency,order_amount} = i.session!.fields
      psp.oceanOrders.set(order_number,{account,terminal,order_number,order_currency,order_amount,
        payment_results:'0',auth_status:'0',payment_id:source})
      if (source==='job') {
        await pg.query("UPDATE d4u_custom_payment_intent SET updated_at=now()-interval '3 minutes' WHERE id=$1",[i.id])
        await recoverCapturedIntents(rt)
      } else assert.equal((await verify()).safe_to_retry,true)
    }
    await assert.rejects(capture(i.id),{code:'PAYMENT_FAILED',httpStatus:409,message:'Payment was declined. Please check your details or try another payment method.'})
    assert.equal((await verify()).safe_to_retry,true)
    const replay = await start(source)
    assert.equal(replay.status,'failed')
    assert.equal(replay.session,undefined)
    assert.equal((await getIntent(pg,i.id)).failure_code,'PAYMENT_FAILED')
  }
  assert.equal(numbers.size,3)
  assert.equal((await pg.query('SELECT 1 FROM d4u_custom_payment_tranche')).rows.length,0)
})

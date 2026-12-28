import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import type { ExecArgs } from '@medusajs/framework/types'
import { retireBeforeCartEdit } from '../src/modules/unified-payment/cart-edit'
import { withCartLock, withMemberCartLock } from '../src/modules/storefront-checkout/database'
import { memberCarts } from '../src/modules/storefront-checkout/member-cart'
import { createAttempt } from '../src/modules/storefront-checkout/attempts'
import { beginStorefrontCapture } from '../src/modules/storefront-checkout/receipts'
import { checkoutNative,cartRevision } from '../src/modules/storefront-checkout/cart'
import { managedCheckoutError } from '../src/lib/storefront-cart-access'
import PayPalProvider from '../src/modules/paypal/service'
import { assertNativeSessionAvailable, blockedByUnified } from '../src/modules/payment-shared/target'
import { issueProgressLink, confirmProgressLinkItems, revokeProgressLink } from '../src/modules/customer-account/order-progress'
import { cancelPaymentCard, createCombinedPaymentCard } from '../src/workflows/customization/cards'
import { createShippingFeeBill, cancelShippingFeeBill } from '../src/workflows/customization/shipping-bills'
import { cancelCustomOrder, createCustomDraft, reviseCustomQuote } from '../src/workflows/customization/orders'
import { cardDetail } from '../src/lib/customization-http'
import { listPaymentCards } from '../src/modules/customization/workbench-queries'
import { customCaptureChannel, actualCardProvider } from '../src/modules/unified-payment/payment-fact'
import { pendingIntent } from '../src/modules/customization/card-recovery'
import { Modules,PaymentSessionStatus } from '@medusajs/framework/utils'
import { cancelOrderWorkflow, capturePaymentWorkflow, addToCartWorkflow, updateProductVariantsWorkflow, createCartWorkflow, createProductsWorkflow, createRegionsWorkflow, createSalesChannelsWorkflow,
  createStoresWorkflow, addShippingMethodToCartWorkflow } from '@medusajs/medusa/core-flows'
import legacyExpiry from '../src/jobs/storefront-checkout-expiry'
import expiry from '../src/jobs/unified-payment-expiry'
import recovery from '../src/jobs/unified-payment-recovery'
import { customizationRuntime } from '../src/adapters/medusa-customization-acl'
import { createPaymentIntent, confirmCustomWebhook } from '../src/workflows/customization/intents'
import { drainPaidNotifications } from '../src/lib/paid-notifications'
import { prepareCustomerRetry } from '../src/lib/klarna-notifications'
import configure from '../src/scripts/configure-store'
import { POST as changePolicy } from '../src/api/admin/invoices/[number]/payment-policy/route'
import { invoiceAction } from '../src/lib/invoice-actions'
import { invoiceStaffDetail } from '../src/lib/invoice-reporting'
import { selectedBills } from '../src/lib/payment-bills-query'
import { storeInvoiceEndpoint } from '../src/lib/store-invoice-http'
import { WooRepository } from '../src/lib/woocommerce-repository'
import { listOptions } from '../src/lib/woocommerce-contract'
import { allocatedInvoice,updateInvoiceContact,invoiceStaffWrite,beginInvoicePayment,changeInvoicePaymentMethod,createInvoice, invoiceRecord, invoiceRecordByToken, invoiceCompatKey, invoiceReturnToken, invoiceUnifiedToken } from '../src/lib/invoices'
import { database, sha256 } from '../src/modules/payment-shared/security'
import { RESPONSE_FIELDS } from '../src/modules/oceanpayment/protocol'
import { CustomCardAdapter } from '../src/modules/unified-payment/adapters/custom-card'
import { paymentCore } from '../src/modules/unified-payment/runtime'
import { Migration20261225070901 } from '../src/modules/unified-payment/migrations/Migration20261225070901'
import { intent, transaction } from '../src/modules/unified-payment/store'
import { recordEvidence } from '../src/modules/payment-shared/evidence'
import { paypalReference } from '../src/modules/unified-payment/webhooks'
import type { UnifiedPaymentChannel, UnifiedTargetLocator } from '../src/shared/contracts'
import type { Row } from '../src/modules/customization/store'

const address={first_name:'Test',last_name:'Checkout',address_1:'1 Main St',city:'Seattle',phone:'+12065552345',
  country_code:'us',postal_code:'98101',province:'WA'}
const contact={email:'payer@example.test',shipping_address:address}
const env={
  CUSTOM_STOREFRONT_URL:'https://localhost',
  UNIFIED_PAYMENT_INVOICE_ENABLED:'true',UNIFIED_PAYMENT_CART_ENABLED:'true',UNIFIED_PAYMENT_CARD_ENABLED:'true',
  OCEAN_ENABLED:'true',OCEAN_ACCOUNT:'fixture',OCEAN_TERMINAL:'card',OCEAN_SECURE_CODE:'test-key',OCEAN_PUBLIC_KEY:'test-public',
  OCEAN_APPLEPAY_TERMINAL:'apple',OCEAN_APPLEPAY_SECURE_CODE:'test-key',APPLEPAY_ENABLED:'true',
  OCEAN_ENVIRONMENT:'production',OCEAN_APPLEPAY_MODE:'hosted',
  PAYPAL_ENABLED:'true',PAYPAL_CLIENT_ID:'test-client',PAYPAL_CLIENT_SECRET:'fixture-secret',PAYPAL_WEBHOOK_ID:'test-hook',
  PAID_NOTIFICATIONS_ENABLED:'true',PAID_NOTIFICATIONS_START_AT:'2020-01-01T00:00:00Z',PAID_ORDER_PROJECTION_ENABLED:'true',CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED:'true',
  PAYMENT_ALERT_FEISHU_ENABLED:'true',PAYMENT_ALERT_FEISHU_CHAT_ID:'oc_6d9814702b4728581dfaec1745d1726a',
  PAYMENT_ALERT_FEISHU_WEBHOOK_URL:'https://alerts.invalid/test',
  PAID_RABBIT_USER:'fixture',PAID_RABBIT_PASSWORD:'fixture',PAID_RABBIT_PUBLISH_URL:'https://medusa.365d4u.com/v1/order-paid-test',
  PAID_SMTP_HOST:'smtp.invalid',PAID_SMTP_USER:'fixture',PAID_SMTP_PASSWORD:'fixture',PAID_SMTP_FROM:'fixture@example.test',
}
const signature=(fields:Row,keys:string[])=>sha256(keys.map(k=>fields[k]??'').join('')+'test-key')
const reply=(fields:Row)=>Object.entries(fields).map(([k,v])=>'<'+k+'>'+v+'</'+k+'>').join('')
function transport(assertUnlocked:(ref:string)=>Promise<void>) {
  const orders=new Map<string,Row>(),requests:string[]=[],captures:string[]=[],alerts:Row[]=[]
  const queue:Row[]=[]
  const ocean=new Map<string,Row>()
  const probes=new Map<string,()=>Promise<void>>()
  let approved=false, pending=false
  const mock:typeof fetch=async(input,init)=>{
    const url=String(input)
    requests.push(url)
    if (url===env.PAID_RABBIT_PUBLISH_URL) {
      const job=JSON.parse(String(init!.body))
      queue.push({...job,payload:JSON.parse(job.payload)})
      return Response.json({routed:true,message_id:job.properties.message_id})
    }
    if (url===env.PAYMENT_ALERT_FEISHU_WEBHOOK_URL) {
      alerts.push(JSON.parse(String(init!.body)))
      return Response.json({code:0})
    }
    if (url.endsWith('/v1/oauth2/token')) return Response.json({access_token:'fixture',expires_in:3600})
    if (url.endsWith('/verify-webhook-signature')) return Response.json({verification_status:'SUCCESS'})
    if (url.endsWith('/v2/checkout/orders')) {
      const body=JSON.parse(String(init!.body))
      await assertUnlocked(body.purchase_units[0].custom_id)
      const id='PAYPAL'+orders.size
      const order={id,status:'CREATED',purchase_units:[{...body.purchase_units[0],payee:{merchant_id:'fixture'}}],
        links:[{rel:'approve',href:'https://www.paypal.com/checkoutnow?token='+id}]}
      orders.set(id,order)
      return Response.json(order)
    }
    const match=/\/v2\/checkout\/orders\/(PAYPAL\d+)(\/capture)?$/.exec(url)
    if (match) {
      const order=orders.get(match[1])!
      if (!match[2] && probes.has(order.id)) {
        await assertUnlocked(order.purchase_units[0].custom_id)
        await probes.get(order.id)!()
      }
      if (order.failure==='timeout') throw new DOMException('fixture','TimeoutError')
      if (order.failure==='500') return Response.json({}, {status:500})
      if (order.missing) return Response.json({name:'RESOURCE_NOT_FOUND'},{status:404})
      if (approved && order.status==='CREATED') order.status='APPROVED'
      if (match[2]) {
        await assertUnlocked(order.purchase_units[0].custom_id)
        captures.push(new Headers(init?.headers).get('PayPal-Request-Id')!)
        await new Promise(resolve=>setTimeout(resolve,35))
        const unit=order.purchase_units[0]
        unit.payments={captures:[{id:'TX'+order.id,status:pending?'PENDING':'COMPLETED',amount:unit.amount,create_time:new Date().toISOString()}]}
        order.status='COMPLETED'
      }
      return Response.json(order)
    }
    const fields=Object.fromEntries(new URLSearchParams(String(init?.body)))
    if (fields.order_number?.startsWith('d4u_pi_')) await assertUnlocked(fields.order_number)
    if (url.endsWith('/gateway/service/sendTrade')) {
      const data={account:fields.account,terminal:fields.terminal,order_number:fields.order_number,order_currency:'USD',
        order_amount:fields.order_amount,order_notes:'',payment_id:'OT'+fields.order_number,
        pay_url:'https://secure.oceanpayment.com/fixture',pay_results:'1',pay_details:'ok'}
      return new Response('<response>'+reply({...data,signValue:signature(data,Object.keys(data))})+'</response>')
    }
    if (url.endsWith('/service/check/normal')) {
      const custom=ocean.get(fields.order_number)
      if (custom) {
        await assertUnlocked(custom.ref??fields.order_number)
        if (custom.timeout) throw new DOMException('fixture','TimeoutError')
      }
      const data={account:fields.account,terminal:fields.terminal,order_number:fields.order_number,...(custom?.fields??{payment_results:'2'})}
      return new Response('<response><paymentInfo>'+reply({...data,signValue:signature(data,Object.keys(data))})+'</paymentInfo></response>')
    }
    throw new Error('Unexpected external I/O '+new URL(url).pathname)
  }
  return {mock,orders,captures,requests,alerts,queue,probes,ocean,approve(value=true){approved=value},pending(value=true){pending=value}}
}

// Execute via medusa exec only on an empty, migrated, local PG17 database.
// Native fixtures are built through Medusa APIs. All external traffic is stubbed.
export default async function run(args:ExecArgs) {
  const {container}=args
  const url=new URL(process.env.DATABASE_URL!)
  assert.ok(url.hostname==='127.0.0.1' && +url.port>10000 && url.pathname==='/payments_709' && !url.search)
  assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
  const db=database(url.href)
  const one=async(sql:string,params:unknown[]=[])=>(await db.query(sql,params)).rows[0]
  const info=await one("SELECT current_setting('data_directory') dir,current_setting('server_version_num') ver")
  assert.equal(Math.floor(+info.ver/10000),17)
  assert.equal(await realpath(info.dir),await realpath(process.env.UNIFIED_PAYMENT_TEST_PG_DIR!))
  assert.equal((await one('SELECT count(*) n FROM d4u_payment_intent')).n,'0')
  const migration=async(direction:'up'|'down')=>{
    const m=new Migration20261225070901(null!,null!)
    await m[direction]()
    for (const sql of m.getQueries()) await db.query(String(sql))
  }
  await migration('up')
  await migration('down')
  assert.equal(await blockedByUnified(db,['cart:unmigrated'],undefined,true),false)
  await migration('up')
  console.info('PASS migration up/down/up')
  // The production operations audit sink is provisioned independently of Medusa migrations.
  await db.query(`CREATE TABLE IF NOT EXISTS d4u_invoice_audit(id bigserial PRIMARY KEY,invoice_number text,
    actor_name_snapshot text,provenance text,actor text,source text,operation text,before_value jsonb,
    after_value jsonb,occurred_at timestamptz DEFAULT now())`)
  const original=global.fetch
  const smtp=require('nodemailer')
  const createTransport=smtp.createTransport
  const messages:Row[]=[]
  smtp.createTransport=()=>({close(){},async sendMail(mail:Row){
    messages.push(mail)
    return {accepted:[mail.to],response:'250 OK'}
  }})
  const held:string[]=[]
  const psp=transport(async no=>{
    // A second connection can immediately acquire every target lock while
    // the actual protocol client is waiting for its HTTP response.
    if (no.startsWith('payses_')) {
      const probe=await one(`SELECT pg_try_advisory_xact_lock(hashtextextended(
        'd4u:pay-target:test:'||COALESCE('cart:'||l.cart_id,'invoice:'||o.order_id),0))
        AND (l.cart_id IS NULL OR pg_try_advisory_xact_lock(hashtextextended(
        'd4u-account:storefront-cart:'||l.cart_id,0))) unlocked FROM payment_session s
        LEFT JOIN cart_payment_collection l ON l.payment_collection_id=s.payment_collection_id
        LEFT JOIN order_payment_collection o ON o.payment_collection_id=s.payment_collection_id WHERE s.id=$1`,[no])
      if (probe?.unlocked!==true) held.push(no)
      return
    }
    if (no.startsWith('d4u_ci_')) {
      const probe=await one(`SELECT bool_and(pg_try_advisory_xact_lock(hashtextextended(
        'd4u:pay-target:test:'||key,0))) unlocked FROM d4u_custom_payment_intent i,
        LATERAL unnest(ARRAY['card:'||payment_card_id] || ARRAY(SELECT 'custom:'||id
          FROM jsonb_array_elements_text(i.selected_order_ids_json) ids(id))) key WHERE intent_no=$1`,[no])
      if (probe?.unlocked!==true) held.push(no)
      return
    }
    // A sibling in the ten-click race can still be finishing its short
    // reservation. Keep the HTTP response suspended until both locks are
    // independently available. A lock spanning this request cannot pass.
    const inspect=()=>one(`SELECT bool_and(pg_try_advisory_xact_lock(hashtextextended(
      'd4u:pay-target:'||business_env||':'||resource,0)) AND
      (target_type<>'cart' OR pg_try_advisory_xact_lock(hashtextextended(
        'd4u-account:storefront-cart:'||target_id,0)))) unlocked FROM d4u_payment_intent,
      LATERAL unnest(resource_keys) resource WHERE intent_no=$1`,[no])
    for (let attempt=0;attempt<25;attempt++) {
      if ((await inspect()).unlocked===true) return
      await new Promise(resolve=>setTimeout(resolve,20))
    }
    held.push(no)
  })
  global.fetch=psp.mock
  try {
    Object.assign(process.env,env)
    for (const plan of ['KLARNA','AFTERPAY']) for (const [key,value] of Object.entries({
      ENABLED:'true',ACCOUNT:'fixture',TERMINAL:plan.toLowerCase(),SECURE_CODE:'test-key',
    })) process.env['OCEAN_'+plan+'_'+key]=value
    const channel=(await createSalesChannelsWorkflow(container).run({input:{
      salesChannelsData:[{name:'365D4U Storefront'}]}})).result[0]
    await createStoresWorkflow(container).run({input:{stores:[{name:'Test',default_sales_channel_id:channel.id,
      supported_currencies:[{currency_code:'usd',is_default:true}]}]}})
    const region=(await createRegionsWorkflow(container).run({input:{regions:[
      {name:'365D4U International',currency_code:'usd',countries:['us'],payment_providers:[]}]}})).result[0]
    await configure(args)
    const fulfillment=container.resolve(Modules.FULFILLMENT)
    const [profile]=await fulfillment.listShippingProfiles({type:'default'})
    const [shipping]=await fulfillment.listShippingOptions({service_zone:{name:'United States'}})
    await db.query(`INSERT INTO d4u_content_record(id,key,payload) VALUES ('test-store','store',$1)`,
      [{region_id:region.id,sales_channel_id:channel.id}])
    const product=(await createProductsWorkflow(container).run({input:{products:[{
      title:'Ring',handle:'test-ring',status:'published',options:[{title:'Size',values:['7']}],
      sales_channels:[{id:channel.id}],shipping_profile_id:profile.id,variants:[{title:'Size 7',sku:'RING7',
        options:{Size:'7'},manage_inventory:false,prices:[{currency_code:'usd',amount:150}]}],
    }]}})).result[0]
    const variant=product.variants[0]
    async function cart(buyer?:{id:string;email?:string|null}):Promise<Extract<UnifiedTargetLocator,{kind:"cart"}>> {
      const result=(await createCartWorkflow(container).run({input:{currency_code:'usd',region_id:region.id,
        sales_channel_id:channel.id,email:buyer?.email??contact.email,...(buyer&&{customer_id:buyer.id}),shipping_address:address,billing_address:address,
        items:[{variant_id:variant.id,quantity:1}]}})).result
      await addShippingMethodToCartWorkflow(container).run({input:{cart_id:result.id,options:[{id:shipping.id}]}})
      return {kind:'cart',cart_id:result.id}
    }
    async function invoice():Promise<UnifiedTargetLocator> {
      const view=await createInvoice(container,{email:contact.email,items:[{title:'Ring',quantity:1,unit_price:150}]},
        'test',randomUUID(),{suppressEmail:true})
      return {kind:'invoice',token:invoiceUnifiedToken(await invoiceRecord(String(view.display_id)))}
    }
    const core=paymentCore(container,{headers:{'user-agent':'Browser/709','x-real-ip':'1.1.1.1'},socket:{},publishable_key_context:{sales_channel_ids:[channel.id]},
      method:'POST',body:{},originalUrl:'/store/payments/resolve'} as any)
    const create=async(target:UnifiedTargetLocator,channel:UnifiedPaymentChannel,key:string=randomUUID())=>{
      const r={version:1 as const,target,contact}
      const {target_revision,amount_cents,currency_code,channels}=await core.resolve(r)
      assert.ok(channels.includes(channel),JSON.stringify(channels))
      const view=await core.create({...r,target_revision,amount_cents,currency_code,channel,platform:'web'},key)
      assert.equal(view.status,'awaiting_customer',JSON.stringify(view.error))
      return view
    }
    async function notice(id:string,status='1',tx?:string,amount?:string,invalid=false) {
      const i=await intent(db,id)
      const plan=i.channel==='klarna'||i.channel==='afterpay'
      const body:Row={account:'fixture',terminal:plan?i.channel:i.channel==='applepay_hosted'?'apple':'card',
        methods:plan?i.channel==='klarna'?'Klarna':'Afterpay':i.channel==='applepay_hosted'?'ApplePay':'Credit Card',
        order_number:i.intent_no,order_currency:'USD',order_amount:amount??(Number(i.amount_cents)/100).toFixed(2),
        payment_id:tx??(plan?i.provider_session_id:'TX'+i.id),notice_type:'transaction',response_type:'1',
        payment_authType:plan?'1':'0',payment_status:status,payment_details:status==='-1'?'80000:Approved':'result'}
      body.signValue=invalid?'invalid':signature(body,RESPONSE_FIELDS)
      return core.handleOceanWebhook({body,headers:{}})
    }
    const confirm=(return_token:string)=>core.confirm({version:1,platform:'web',return_token})
    const target=await cart()
    process.env.UNIFIED_PAYMENT_CART_ENABLED='false'
    await assert.rejects(core.resolve({version:1,target,contact}),{code:'PAYMENT_NOT_FOUND'})
    process.env.UNIFIED_PAYMENT_CART_ENABLED='true'
    const r={version:1 as const,target,contact}
    const {target_revision,amount_cents,currency_code}=await core.resolve(r)
    const createInput={...r,target_revision,amount_cents,currency_code,channel:'paypal' as const,platform:'web' as const}
    const clicks=await Promise.all(Array.from({length:10},()=>core.create(createInput,'one-click')))
    assert.equal(new Set(clicks.map(i=>i.ref)).size,1)
    assert.equal(psp.orders.size,1)
    await assert.rejects(core.create({...createInput,cancel_path:'/elsewhere'},'one-click'),{code:'IDEMPOTENCY_CONFLICT'})
    assert.equal((await one('SELECT count(*) n FROM payment_session')).n,'0')
    const i=await intent(db,clicks[0].ref)
    assert.equal(i.status,'awaiting_customer')
    const body={event_type:'CHECKOUT.ORDER.APPROVED',resource:psp.orders.get(i.provider_session_id!)}
    const headers=Object.fromEntries(['auth-algo','cert-url','transmission-id','transmission-sig','transmission-time'].map(k=>['paypal-'+k,'test']))
    assert.equal(await paypalReference({event_type:body.event_type,resource:{id:i.provider_session_id}},db),i.intent_no)
    psp.approve()
    await Promise.all([confirm(clicks[0].return_token!),core.handlePayPalWebhook(i.intent_no,{headers,body})])
    assert.deepEqual(psp.captures,[i.intent_no+':cap:1'])
    await assert.rejects(core.read(i.id,'invalid'),{code:'PAYMENT_NOT_FOUND'})
    await assert.rejects(core.confirm({version:1,return_token:clicks[0].return_token!,platform:'ios'}),{code:'PAYMENT_NOT_FOUND'})
    const paid=await core.read(i.id,clicks[0].capability_token!)
    assert.equal(paid.status,'settled',JSON.stringify(paid))
    assert.equal((await one('SELECT count(*) n FROM d4u_order_payment_link')).n,'1')
    assert.equal((await one("SELECT count(*) n FROM d4u_content_record WHERE key LIKE 'paid-notification:%:queue'")).n,'1')
    console.info('PASS concurrent clicks, PayPal race, actual Medusa order and paid projection')
    const bill=await create(await invoice(),'klarna')
    assert.equal((await notice(bill.ref,'-1')).status,'awaiting_clearing')
    assert.equal((await notice(bill.ref)).status,'settled')
    console.info('PASS invoice settlement')
    const sessions=async()=>Number((await one('SELECT count(*) n FROM payment_session')).n)
    const start=await sessions()
    const switched=await cart()
    const ocean=await create(switched,'ocean_card')
    const apple=await create(switched,'applepay_hosted')
    assert.equal((await intent(db,ocean.ref)).status,'cancelled')
    assert.equal((await core.cancel(apple.ref,apple.capability_token!)).safe_to_retry,true)
    assert.equal((await intent(db,apple.ref)).status,'cancelled')
    assert.equal(await sessions(),start)
    const winner=await create(switched,'paypal')
    assert.equal((await confirm(winner.return_token!)).status,'settled')
    const loser=await notice(ocean.ref)
    assert.equal(loser.status,'manual_review_required')
    assert.equal(loser.error?.code,'unallocated_extra_capture')
    assert.equal((await one("SELECT allocation_status FROM d4u_payment_gateway_evidence WHERE session_id=$1",
      [(await intent(db,ocean.ref)).intent_no])).allocation_status,'unallocated_extra_capture')
    assert.equal(await sessions(),start+1)
    console.info('PASS switch, zero live sessions and late extra debit arbitration')

    for (const method of ['paypal','ocean_card'] as const) {
      const t=await cart()
      const old=await create(t,method)
      const calls=psp.captures.length
      await addToCartWorkflow(container).run({input:{cart_id:t.cart_id,items:[{variant_id:variant.id,quantity:1}]}})
      const result=method==='paypal'?await confirm(old.return_token!):await notice(old.ref)
      assert.equal(result.error?.code,'TARGET_AMOUNT_CHANGED',JSON.stringify(result))
      assert.equal(result.safe_to_retry,method==='paypal')
      assert.equal(result.status,method==='paypal'?'cancelled':'manual_review_required')
      assert.equal(psp.captures.length,calls)
      assert.equal((await one('SELECT count(*) n FROM order_cart WHERE cart_id=$1',[t.cart_id])).n,'0')
    }
    console.info('PASS changed cart, zero PayPal debit, Ocean manual review')

    const failing=await cart()
    const pending=await create(failing,'ocean_card')
    const payment=container.resolve(Modules.PAYMENT)
    const retrieve=payment.retrievePaymentSession
    const refund=payment.refundPayment
    let faults=0,refunds=0
    payment.refundPayment=async()=>{refunds++;throw new Error('Unexpected refund')}
    // Fail inside the real workflow after authorization has committed. Medusa
    // runs compensatePaymentIfNeededStep on the persisted session.
    payment.retrievePaymentSession=async function(id,config,context) {
      const value=await retrieve.call(this,id,config,context)
      if (!faults && value.payment && value.data?.unified_posting===pending.ref) {
        assert.equal(value.payment.captured_at,null)
        faults++
        throw new Error('Test completeCartWorkflow fault')
      }
      return value
    }
    try {
      assert.equal((await notice(pending.ref)).status,'captured_pending_fulfillment')
      assert.equal(faults,1)
      const bound=(await intent(db,pending.ref)).posting_session_id
      assert.ok(bound)
      process.env.UNIFIED_PAYMENT_CART_ENABLED='false'
      await db.query('UPDATE d4u_payment_intent SET next_recovery_at=now() WHERE id=$1',[pending.ref])
      await Promise.all([recovery(container),recovery(container)])
      const settled=await intent(db,pending.ref)
      assert.equal(settled.status,'settled')
      assert.equal(settled.posting_session_id,bound)
      assert.equal((await one('SELECT count(*) n FROM order_cart c JOIN "order" o ON o.id=c.order_id WHERE c.cart_id=$1 AND c.deleted_at IS NULL AND o.deleted_at IS NULL',[failing.cart_id])).n,'1')
      assert.equal((await one('SELECT count(*) n FROM d4u_order_payment_link WHERE external_tx_id=$1',[settled.provider_payment_id])).n,'1')
      assert.equal((await one('SELECT count(*) n FROM d4u_content_record WHERE key=$1',
        ['paid-notification:test:'+settled.fulfilled_order_id+':queue'])).n,'1')
      await drainPaidNotifications(container)
      const sent=psp.queue.filter(job=>job.payload.transaction_id===settled.provider_payment_id)
      assert.equal(sent.length,1)
      assert.equal(sent[0].routing_key,'order_paid_test')
      assert.equal(refunds,0)
    } finally {
      payment.retrievePaymentSession=retrieve
      payment.refundPayment=refund
      process.env.UNIFIED_PAYMENT_CART_ENABLED='true'
    }
    console.info('PASS failed completeCartWorkflow, disabled-entry recovery and zero refunds')
    const mismatched=await create(await cart(),'ocean_card')
    await assert.rejects(notice(mismatched.ref,'1',undefined,'151.00',true),{code:'UNVERIFIED_PAYMENT'})
    assert.equal((await intent(db,mismatched.ref)).status,'awaiting_customer')
    const mismatch=await notice(mismatched.ref,'1',undefined,'151.00')
    assert.equal(mismatch.status,'manual_review_required')
    assert.equal(mismatch.error?.code,'CAPTURE_MISMATCH')
    const afterpay=await create(await cart(),'afterpay')
    assert.equal((await notice(afterpay.ref,'-1')).status,'awaiting_clearing')
    assert.equal((await notice(afterpay.ref)).status,'settled')
    console.info('PASS invalid signature rejected, authenticated amount mismatch isolated, Afterpay settlement')
    const echeck=await create(await cart(),'paypal')
    psp.pending()
    const reads=psp.captures.length
    const probe=await core.verify(echeck.ref,echeck.capability_token!)
    assert.equal(probe.verification,'approved')
    assert.equal(psp.captures.length,reads)
    const processing=await confirm(echeck.return_token!)
    assert.equal(processing.status,'awaiting_clearing')
    assert.equal(processing.clearing_kind,'paypal_pending')
    assert.equal(processing.safe_to_retry,false)
    await core.cancel(echeck.ref,echeck.capability_token!)
    assert.equal((await intent(db,echeck.ref)).status,'awaiting_clearing')
    psp.pending(false)
    const order=psp.orders.get((await intent(db,echeck.ref)).provider_session_id!)!
    order.purchase_units[0].payments.captures[0].status='COMPLETED'
    await db.query('UPDATE d4u_payment_intent SET next_recovery_at=now() WHERE id=$1',[echeck.ref])
    await recovery(container)
    assert.equal((await intent(db,echeck.ref)).status,'settled')
    assert.equal(psp.captures.length,reads+1)
    console.info('PASS read-only probe, PayPal pending, clearing poll with one capture')

    const nativeBill=await createInvoice(container,{email:contact.email,items:[{title:'Ring',quantity:1,unit_price:150}]},
      'test',randomUUID(),{suppressEmail:true})
    const record=await invoiceRecord(String(nativeBill.display_id))
    const oldRequest={version:1 as const,contact,target:{kind:'invoice' as const,token:invoiceReturnToken(record)}}
    const oldQuote=await core.resolve(oldRequest)
    assert.equal(oldQuote.invoice?.payment_path,undefined,'short token never upgrades to a share link')
    assert.equal(oldQuote.invoice?.items[0].title,'Ring')
    assert.equal(oldQuote.invoice?.email,contact.email)
    const nativeSession=await payment.createPaymentSession(record.payment_collection_id,{
      provider_id:'pp_system_default',amount:150,currency_code:'usd',data:{}})
    await db.query("INSERT INTO d4u_content_record(id,key,payload) VALUES ('legacy-auth',$1,$2)",
      ['klarna-approval:'+nativeSession.id,{environment:'test'}])
    await assert.rejects(core.create({...oldRequest,...oldQuote,channel:'paypal',platform:'web'},randomUUID()),
      {code:'LEGACY_PAYMENT_IN_PROGRESS'})
    await db.query("DELETE FROM d4u_content_record WHERE id='legacy-auth'")
    await payment.authorizePaymentSession(nativeSession.id,{})
    await assert.rejects(core.create({...oldRequest,...oldQuote,channel:'paypal',platform:'web'},randomUUID()),
      {code:'LEGACY_PAYMENT_IN_PROGRESS'})
    console.info('PASS irt lookup, previous-generation approval and native authorization guard')

    async function invoiceEntry() {
      const native=await invoice()
      const nativeQuote=await core.resolve({version:1,target:native})
      assert.deepEqual(nativeQuote.channels.sort(),['afterpay','applepay_hosted','klarna','ocean_card','paypal'])
      const foreign=await core.resolve({version:1,target:native,market:{shipping_country:'us',billing_country:'ca'}})
      assert.deepEqual(foreign.channels.sort(),['applepay_hosted','ocean_card','paypal'])
      const nativeRecord=await invoiceRecord(nativeQuote.display_ref)
      const alias={kind:'legacy_invoice' as const,number:nativeQuote.display_ref,key:invoiceCompatKey(nativeRecord.token)}
      const byKey=await core.resolve({version:1,target:alias})
      assert.equal(byKey.invoice?.payment_path,'/pay/'+invoiceUnifiedToken(nativeRecord))
      assert.equal(byKey.target_revision,nativeQuote.target_revision)
      await assert.rejects(core.resolve({version:1,target:{...alias,number:String(record.display_id)}}))
      const missingPaypal=await create(alias,'paypal')
      const paypalOrder=psp.orders.get((await intent(db,missingPaypal.ref)).provider_session_id!)!
      paypalOrder.missing=true
      const missingResult=await confirm(missingPaypal.return_token!)
      assert.equal(missingResult.status,'cancelled')
      assert.equal(missingResult.safe_to_retry,true)
      const edited={email:'new-payer@example.test',shipping_address:{...address,address_1:'2 Main St'},
        billing_address:{...address,address_1:'3 Main St'}}
      const {target_revision,amount_cents,currency_code}=nativeQuote
      const editedCard=await core.create({version:1,target:native,channel:'ocean_card',contact:edited,platform:'web',
        target_revision,amount_cents,currency_code},randomUUID())
      assert.ok(editedCard.next_action.type==='ocean_embedded')
      assert.equal(editedCard.next_action.fields.billing_email,edited.email)
      assert.equal(editedCard.next_action.fields.billing_address,'3 Main St')
      assert.equal(editedCard.next_action.fields.terminal,'card')
      const frozen=await one('SELECT contact_json FROM d4u_payment_contact WHERE session_id=$1',
        [editedCard.next_action.fields.order_number])
      assert.equal(frozen.contact_json.payer_client.client_user_agent,'Browser/709')
      const callback=new URL(editedCard.next_action.fields.backUrl)
      assert.equal(callback.pathname,'/pay/callback')
      assert.equal(callback.searchParams.get('ref'),editedCard.ref)
      assert.equal(callback.searchParams.get('rt'),editedCard.return_token)
      await assert.rejects(core.confirm({version:1,platform:'web',intent_id:missingPaypal.ref,
        return_token:editedCard.return_token!}),{code:'PAYMENT_NOT_FOUND'})
      process.env.UNIFIED_PAYMENT_INVOICE_ENABLED='false'
      await assert.rejects(core.resolve({version:1,target:alias}),{code:'PAYMENT_NOT_FOUND'})
      assert.equal((await notice(editedCard.ref)).status,'settled')
      assert.equal((await confirm(editedCard.return_token!)).status,'settled')
      process.env.UNIFIED_PAYMENT_INVOICE_ENABLED='true'
      const receipt=await core.resolve({version:1,target:alias})
      assert.equal(receipt.current?.status,'settled')
      assert.equal(receipt.invoice?.status,'paid')
      assert.equal(receipt.invoice?.email,edited.email)
      assert.equal(receipt.invoice?.shipping_address?.address_1,'2 Main St')
      assert.equal(receipt.invoice?.billing_address?.address_1,'3 Main St')
      assert.ok(receipt.invoice?.receipt_payment?.paid_at)
      assert.equal(receipt.channels.length,0)
      console.info('PASS Wave 2 native + payit, regions, PayPal 404, edited addresses, return binding, rollback receipt')
    }
    await invoiceEntry()
    const patchBill=async(record:Row,patch:Row)=>db.query(
      "UPDATE d4u_content_record SET payload=payload||$2::jsonb WHERE key=$1",['invoice:'+record.display_id,patch])
    const billFor=async(ref:string)=>invoiceRecord((await intent(db,ref)).target_display_ref)
    const edit={contact_version:0,email:'recipient@example.test',note:'New note'}
    async function rollbackInvoice(record:Row & {display_id:number;token:string},status:string,blocked=true) {
      const number=String(record.display_id)
      const before=process.env.UNIFIED_PAYMENT_INVOICE_ENABLED
      process.env.UNIFIED_PAYMENT_INVOICE_ENABLED='false'
      try {
        const staff=await invoiceStaffDetail(container,number)
        assert.equal(staff.invoice.status,status)
        assert.ok(staff.attempts.length,'show the headless attempt before a native session exists')
        const [bill]=await selectedBills({sources:['medusa_invoice'],grant:{super_admin:true} as any},
          [{source:'medusa_invoice',ref:number}])
        assert.equal(bill.status,status)
        for (const link of ['token','number'] as const) {
          const req={scope:container,params:{number,token:invoiceUnifiedToken(record)},
            headers:{'x-invoice-key':invoiceCompatKey(record.token)}}
          let view:Row|undefined
          await storeInvoiceEndpoint(link,'view')(req as any,{setHeader(){},json(result:Row){view=result.invoice}} as any)
          assert.equal(view?.status,status)
          if (status==='approved') assert.equal(view?.payment_choice.provider_id,'pp_oceanpayment-klarna_oceanpayment')
          assert.doesNotMatch(JSON.stringify(view),/upi_|upc_|d4u_pi_/)
        }
        if (!blocked) return
        const conflict={code:'INVOICE_ON_HOLD'}
        await assert.rejects(updateInvoiceContact(container,record,edit,'staff'),conflict)
        await assert.rejects(invoiceAction(container,number,'staff','void'),conflict)
        await assert.rejects(invoiceAction(container,number,'staff','resend',randomUUID()),conflict)
        let response=0
        await changePolicy({scope:container,params:{number},body:{no_ocean_limit:true},auth_context:{actor_id:'staff'}} as any,
          {status(code:number){response=code;return {json(){}}}} as any)
        assert.equal(response,409)
        assert.deepEqual(await invoiceRecord(number),record)
        const native=await container.resolve(Modules.ORDER).retrieveOrder(record.order_id)
        assert.equal(native.status,'pending')
        assert.equal(native.email,contact.email)
        assert.notEqual(native.metadata?.no_ocean_limit,true)
        assert.equal((await one("SELECT count(*) n FROM d4u_content_record WHERE key LIKE 'invoice-mail:%' AND payload->>'order_id'=$1",
          [record.order_id])).n,'0')
      } finally { process.env.UNIFIED_PAYMENT_INVOICE_ENABLED=before }
    }
    async function staffFences() {
      const fresh=await invoice()
      const request={version:1 as const,target:fresh,contact}
      const {target_revision,amount_cents,currency_code,display_ref}=await core.resolve(request)
      const original=await invoiceRecord(display_ref)
      await invoiceStaffWrite(container,original,async()=>{
        await assert.rejects(core.create({...request,target_revision,amount_cents,currency_code,
          channel:'ocean_card',platform:'web'},randomUUID()),{code:'LEGACY_PAYMENT_IN_PROGRESS'})
      })
      const pristine=await updateInvoiceContact(container,original,edit,'staff')
      assert.equal(pristine.invoice.email,edit.email)
      const plan=await create(await invoice(),'klarna')
      const bill=await billFor(plan.ref)
      await rollbackInvoice(bill,'unpaid',false)
      // Unpaid awaiting_customer invoice permits staff email/note edits; subsequent PayPal capture still checks target_revision.
      const editableBill=await create(await invoice(),'ocean_card')
      const editableRecord=await billFor(editableBill.ref)
      const editedStaff=await updateInvoiceContact(container,editableRecord,edit,'staff')
      assert.equal(editedStaff.invoice.contact_version,1)
      assert.equal(editedStaff.invoice.invoice_email,edit.email)
      await core.cancel(editableBill.ref,editableBill.capability_token!)
      assert.equal((await notice(plan.ref,'-1')).status,'awaiting_clearing')
      await rollbackInvoice(bill,'approved')
      await db.query("UPDATE d4u_payment_intent SET recovery_lease_until=now()+interval '1 minute' WHERE id=$1",[plan.ref])
      assert.equal((await notice(plan.ref)).status,'captured_pending_fulfillment')
      await rollbackInvoice(bill,'on_hold')
      // Reproduce a pre-fix plan without a separate allocation target snapshot.
      await db.query("UPDATE d4u_payment_intent SET plan_json=plan_json-'targetOrderId' WHERE id=$1",[plan.ref])
      await patchBill(bill,{contact_version:1,note:'Historical note edit'})
      const resume=async()=>{
        await db.query(`UPDATE d4u_payment_intent SET status='captured_pending_fulfillment',
          next_recovery_at=now(),recovery_lease_until=NULL WHERE id=$1`,[plan.ref])
        await recovery(container)
        assert.equal((await intent(db,plan.ref)).status,'settled')
      }
      await resume()
      await resume() // crash between native capture and final intent update
      await rollbackInvoice(await billFor(plan.ref),'paid')
      assert.equal((await one('SELECT count(*) n FROM payment WHERE payment_collection_id=$1 AND captured_at IS NOT NULL',
        [bill.payment_collection_id])).n,'1')
      const pending=await create(await invoice(),'paypal')
      psp.pending()
      try {assert.equal((await confirm(pending.return_token!)).clearing_kind,'paypal_pending')}
      finally {psp.pending(false)}
      await rollbackInvoice(await billFor(pending.ref),'on_hold')
      console.info('PASS Wave 2 staff fences and rollback reads, signed 80000, PayPal pending, note drift and native posting replay')

      const before=await create(await invoice(),'paypal')
      const calls=psp.captures.length
      await patchBill(await billFor(before.ref),{contact_version:1,note:'Changed before approval'})
      assert.equal((await confirm(before.return_token!)).error?.code,'TARGET_AMOUNT_CHANGED')
      assert.equal(psp.captures.length,calls)
      for (const change of ['amount','currency','paid','cancel']) {
        const started=await create(await invoice(),'ocean_card')
        const record=await billFor(started.ref)
        if (change==='cancel') await cancelOrderWorkflow(container).run({input:{order_id:record.order_id,no_notification:true}})
        else if (change==='paid') {
          const other=await payment.createPaymentSession(record.payment_collection_id,{
            provider_id:'pp_system_default',amount:150,currency_code:'usd',data:{}})
          const auth=await payment.authorizePaymentSession(other.id,{})
          assert.ok(auth)
          await capturePaymentWorkflow(container).run({input:{payment_id:auth.id}})
        } else await patchBill(record,change==='amount'?{amount:151}:{currency_code:'eur'})
        const result=await notice(started.ref)
        assert.equal(result.status,'manual_review_required')
        assert.equal(result.error?.code,'TARGET_AMOUNT_CHANGED')
        assert.equal((await intent(db,started.ref)).posting_session_id,null)
      }
      console.info('PASS Wave 2 strict pre-capture version and post-capture paid, cancellation, amount and currency conflicts')

      for (const status of ['cancelled','expired','failed']) {
        const target=await invoice()
        const first=await create(target,'klarna')
        if (status==='failed') await notice(first.ref,'0')
        else if (status==='expired') {
          await db.query('UPDATE d4u_payment_intent SET expires_at=now() WHERE id=$1',[first.ref])
          await expiry(container)
        } else await core.cancel(first.ref,first.capability_token!)
        assert.equal((await intent(db,first.ref)).status,status)
        const record=await billFor(first.ref)
        await rollbackInvoice(record,'unpaid',false)
        const saved=await updateInvoiceContact(container,record,edit,'staff')
        assert.equal(saved.invoice.contact_version,1)
        assert.equal(saved.invoice.invoice_email,edit.email)
        assert.equal((await container.resolve(Modules.ORDER).retrieveOrder(record.order_id)).email,contact.email)
        const retry=await create(target,'ocean_card')
        await core.cancel(retry.ref,retry.capability_token!)
        const voided=await invoiceAction(container,String(record.display_id),'staff','void')
        assert.equal(voided.invoice.status,'canceled')
      }
      console.info('PASS Wave 2 terminal attempts permit edits, retry and void while preserving the native payer email')
    }
    await staffFences()
    const woo={kind:'legacy_invoice' as const,number:'100709',key:'wc_order_1234567890123'}
    await db.query(`CREATE TABLE IF NOT EXISTS d4u_woo_payment_link
      (order_number bigint PRIMARY KEY,key_hash text,alias_hash text,token text,amount numeric)`)
    await db.query(`INSERT INTO d4u_woo_payment_link(order_number,key_hash,token,amount) VALUES ($1,$2,$3,150)`,
      [woo.number,sha256(woo.number+':'+woo.key),sha256('legacy-test')])
    await db.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$2,$3)',
      ['legacy-woo','order:'+woo.number,{id:woo.number,total_amount:'150',status:'wc-pending',type:'shop_order',currency:'USD',
        billing_email:'woo@example.test',addresses:[{address_type:'billing',address_1:'55 Test St',country:'US'}],
        date_created_gmt:'2026-01-01 00:00:00'}])
    process.env.WOO_INVOICE_LINKS_ENABLED='true'
    const wooQuote=await core.resolve({target:woo,contact,version:1})
    assert.equal(wooQuote.amount_cents,15000)
    assert.equal(wooQuote.invoice?.items[0].unit_price,150)
    assert.equal(wooQuote.invoice?.email,'woo@example.test')
    assert.equal(wooQuote.invoice?.shipping_address?.address_1,'55 Test St')
    assert.ok(wooQuote.invoice?.payment_path && wooQuote.invoice.payment_path.startsWith('/pay/inv_'))
    const wooToken={kind:'invoice' as const,token:wooQuote.invoice.payment_path.slice(5)}
    assert.equal((await core.resolve({version:1,target:wooToken})).target_revision,wooQuote.target_revision)
    assert.equal((await one('SELECT count(*) n FROM "order" WHERE display_id=100709')).n,'0')
    const lazy=await create(wooToken,'ocean_card')
    assert.equal((await notice(lazy.ref)).status,'settled')
    assert.equal((await one('SELECT count(*) n FROM "order" WHERE display_id=100709')).n,'1')
    assert.equal((await core.resolve({version:1,target:woo})).invoice?.status,'paid')
    const wooPaid=await intent(db,lazy.ref)
    assert.equal((await one('SELECT count(*) n FROM d4u_order_payment_link WHERE external_tx_id=$1',
      [wooPaid.provider_payment_id])).n,'1')
    await drainPaidNotifications(container)
    const sentWoo=psp.queue.filter(job=>job.payload.transaction_id===wooPaid.provider_payment_id)
    assert.equal(sentWoo.length,1)
    assert.equal(String(sentWoo[0].payload.order_no),woo.number)
    assert.equal(sentWoo[0].routing_key,'order_paid_test')
    console.info('PASS legacy payit capability read, lazy Woo invoice posting, paid projection and order_paid')
    const legacy=await cart()
    const legacyRequest={version:1 as const,target:legacy,contact}
    const quote=await core.resolve(legacyRequest)
    await db.query(`INSERT INTO d4u_storefront_checkout_attempt
        (id,attempt_ref,capability_hash,idempotency_key,fingerprint_hash,cart_id,cart_revision,provider_id,return_profile,
          amount_major,currency_code,state,expires_at)
      VALUES('old','old','unused','old','old',$1,$2,'pp_paypal_paypal','web','150.00','usd','captured_order_pending',now())`,
      [legacy.cart_id,quote.target_revision])
    await assert.rejects(core.create({...legacyRequest,...quote,platform:'web',channel:'paypal'},randomUUID()),
      {code:'LEGACY_PAYMENT_IN_PROGRESS'})
    console.info('PASS legacy captured checkout prevents second generation debit')

    const native=checkoutNative(container)
    const legacyCart=async(cart_id:string,provider_id='pp_paypal_paypal')=>{
      const cart_revision=cartRevision(await native.cart(cart_id))
      return withCartLock(cart_id,work=>createAttempt(work,native,{cart_id,cart_revision,provider_id},
        randomUUID(),{channels:[channel.id],ip:'8.8.8.8'},process.env.COOKIE_SECRET!))
    }
    const startUnpaid=async()=>{
      const target=await cart()
      await legacyCart(target.cart_id)
      const attempt=await one('SELECT * FROM d4u_storefront_checkout_attempt WHERE cart_id=$1',[target.cart_id])
      assert.equal(attempt.state,'awaiting_provider',attempt.failure_code)
      assert.ok(attempt.payment_session_id)
      return {target,attempt}
    }
    psp.approve(false)
    for (const state of ['cancelled','expired','declined','canceled','error']) {
      const target=await cart()
      const coll=await native.collection(await native.cart(target.cart_id))
      if (state==='canceled' || state==='error') {
        const input={provider_id:'pp_system_default',amount:150,currency_code:'usd',data:{}}
        const s=await payment.createPaymentSession(coll,input)
        await payment.updatePaymentSession({...input,id:s.id,status:state==='error'?PaymentSessionStatus.ERROR:PaymentSessionStatus.CANCELED})
      } else {
        await legacyCart(target.cart_id,state==='declined'?'pp_oceanpayment_oceanpayment':'pp_paypal_paypal')
        const old=await one('SELECT * FROM d4u_storefront_checkout_attempt WHERE cart_id=$1',[target.cart_id])
        assert.equal(old.state,'awaiting_provider',old.failure_code)
        await db.query('UPDATE d4u_storefront_checkout_attempt SET state=$1 WHERE id=$2',[state,old.id])
      }
      const calls=psp.requests.length
      const started=await create(target,'ocean_card')
      assert.equal(psp.requests.length,calls,'retirement must be offline')
      assert.equal((await payment.listPaymentSessions({payment_collection_id:coll})).length,0)
      const posted=await notice(started.ref)
      assert.equal(posted.status,'settled',JSON.stringify(posted.error))
      assert.equal((await one('SELECT count(*) n FROM order_cart WHERE cart_id=$1',[target.cart_id])).n,'1')
      assert.equal((await payment.listPaymentSessions({payment_collection_id:coll})).length,1)
    }
    console.info('PASS P0-1 offline native retirement, five terminal states, five real completeCartWorkflow orders')
    const waiting=await startUnpaid()
    const blockLegacy=async(target:UnifiedTargetLocator)=>{
      const input={version:1 as const,contact,target}
      const quote=await core.resolve(input)
      const before=psp.requests.length
      await assert.rejects(core.create({...input,...quote,channel:'paypal',platform:'web'},randomUUID()),
        {code:'LEGACY_PAYMENT_IN_PROGRESS'})
      assert.equal(psp.requests.length,before)
    }
    const waitingOrder=psp.orders.get(waiting.attempt.gateway_binding.binding.order_id)!
    waitingOrder.status='APPROVED'
    await assert.rejects(create(waiting.target,'paypal'),{code:'LEGACY_PAYMENT_IN_PROGRESS',status:409})
    await db.query("UPDATE d4u_storefront_checkout_attempt SET state='initiating' WHERE id=$1",[waiting.attempt.id])
    await blockLegacy(waiting.target)
    await db.query("UPDATE d4u_storefront_checkout_attempt SET state='declined' WHERE id=$1",[waiting.attempt.id])
    await db.query("INSERT INTO d4u_content_record(id,key,payload) VALUES ('pending-approval',$1,'{}')",
      ['klarna-approval:'+waiting.attempt.payment_session_id])
    await blockLegacy(waiting.target)
    await db.query("DELETE FROM d4u_content_record WHERE id='pending-approval'")
    await db.query("UPDATE d4u_storefront_checkout_attempt SET deleted_at=now() WHERE id=$1",[waiting.attempt.id])
    await blockLegacy(waiting.target)
    const authorized=await cart()
    const coll=await native.collection(await native.cart(authorized.cart_id))
    const paidSession=await payment.createPaymentSession(coll,{provider_id:'pp_system_default',amount:150,currency_code:'usd',data:{}})
    await payment.authorizePaymentSession(paidSession.id,{})
    await blockLegacy(authorized)
    console.info('PASS P0-1 initiating, awaiting_provider, orphan pending, installment marker and authorized blocked before PSP')
    const waitingInvoice=await createInvoice(container,{email:contact.email,items:[{title:'Ring',quantity:1,unit_price:150}]},
      'test',randomUUID(),{suppressEmail:true})
    const waitingBill=await invoiceRecord(String(waitingInvoice.display_id))
    await beginInvoicePayment(container,waitingBill,{...contact,provider_id:'pp_paypal_paypal'},'8.8.8.8')
    const waitingToken={kind:'invoice' as const,token:invoiceUnifiedToken(waitingBill)}
    const waitingSession=(await payment.listPaymentSessions({payment_collection_id:waitingBill.payment_collection_id}))[0]
    const firstOrder=psp.orders.get((waitingSession.data as Row).binding.order_id)!
    firstOrder.status='APPROVED'
    await assert.rejects(create(waitingToken,'paypal'),{code:'LEGACY_PAYMENT_IN_PROGRESS',status:409})
    async function cutoverInvoices() {
      const paypal=new PayPalProvider({},{database_url:url.href,session_secret:process.env.COOKIE_SECRET!,
        runtime_config:true,environment:'sandbox',client_id:'',client_secret:'',webhook_id:'',storefront_url:'https://localhost'})
      // Native timestamps are owned by Medusa. Let the one-second v1
      // publication window elapse without rewriting a native table.
      const published=()=>new Promise(resolve=>setTimeout(resolve,1100))
      const legacyInvoice=async(provider_id='pp_paypal_paypal')=>{
        const target=await invoice()
        assert.ok(target.kind==='invoice')
        const bill=await invoiceRecordByToken(target.token)
        const start=async(email:string)=>beginInvoicePayment(container,bill,{...contact,email,provider_id},'8.8.8.8')
        await start(contact.email)
        if (provider_id==='pp_paypal_paypal') await start('edited@example.test')
        const all=await payment.listPaymentSessions({payment_collection_id:bill.payment_collection_id})
        assert.equal(all.length,provider_id==='pp_paypal_paypal'?2:1)
        const orders=all.map(s=>{
          assert.equal(s.status,'pending')
          if (provider_id==='pp_paypal_paypal') assert.ok(s.data.approval_url)
          const order=psp.orders.get((s.data.binding as Row).order_id)!
          if (order) psp.probes.set(order.id,async()=>{})
          return order
        })
        await published()
        return {target,bill,all,orders}
      }
      for (const status of ['CREATED','PAYER_ACTION_REQUIRED','VOIDED','404']) {
        const {target,bill,all,orders}=await legacyInvoice()
        for (const order of orders) Object.assign(order,{status,missing:status==='404'})
        const start=psp.requests.length
        const next=await create(target,'paypal')
        const requests=psp.requests.slice(start).filter(u=>!u.endsWith('oauth2/token'))
        assert.equal(requests.length,3,JSON.stringify(requests))
        assert.ok(requests[2].endsWith('/v2/checkout/orders'))
        assert.equal((await one(`SELECT count(*) n FROM payment_session WHERE payment_collection_id=$1
          AND deleted_at IS NOT NULL`,[bill.payment_collection_id])).n,'2')
        assert.equal((await payment.listPaymentSessions({payment_collection_id:bill.payment_collection_id})).length,0)
        const count=psp.captures.length
        Object.assign(orders[0],{status:'APPROVED',missing:false})
        const event={event_type:'CHECKOUT.ORDER.APPROVED',resource:orders[0]}
        const late=await paypal.getWebhookActionAndData({data:event,rawData:JSON.stringify(event),headers} as any)
        assert.equal(late.action,'not_supported')
        assert.equal((await paypal.authorizePayment({data:all[0].data})).status,PaymentSessionStatus.ERROR)
        await assert.rejects(assertNativeSessionAvailable(db,all[0].id),/retired/)
        assert.equal(psp.captures.length,count)
        psp.approve()
        assert.equal((await confirm(next.return_token!)).status,'settled')
        assert.equal(psp.captures.length,count+1)
        psp.approve(false)
      }
      console.info('PASS 200036 two live pending PayPal sessions, CREATED/PAYER_ACTION_REQUIRED/VOIDED/404, soft retirement, late approval and one settlement')
      const {target,orders,bill,all}=await legacyInvoice()
      const refuse=async()=>{
        const count=psp.captures.length
        await assert.rejects(create(target,'paypal'),{code:'LEGACY_PAYMENT_IN_PROGRESS',status:409})
        assert.equal((await payment.listPaymentSessions({payment_collection_id:bill.payment_collection_id})).length,2)
        assert.equal(psp.captures.length,count)
        assert.equal((await one('SELECT count(*) n FROM d4u_payment_intent WHERE target_id=$1',[bill.order_id])).n,'0')
      }
      for (const status of ['APPROVED','COMPLETED','PENDING','SAVED','EXPIRED','UNKNOWN','timeout','500']) {
        Object.assign(orders[1],{status,failure:status})
        await refuse()
      }
      Object.assign(orders[1],{status:'CREATED',failure:null})
      psp.probes.set(orders[1].id,async()=>{
        await db.query("INSERT INTO d4u_content_record(id,key,payload) VALUES ('race-approval',$1,'{}')",
          ['paypal-receipt:'+all[0].id])
      })
      await refuse()
      await db.query("DELETE FROM d4u_content_record WHERE id='race-approval'")
      psp.probes.set(orders[1].id,async()=>{
        await transaction(db,tx=>recordEvidence(tx,{family:'paypal',id:'RACE-709',session:all[0].id,
          targetType:'invoice',targetRef:bill.order_id,amount:15000n,currency:'usd'}))
      })
      await refuse()
      assert.equal((await one("DELETE FROM d4u_payment_gateway_evidence WHERE psp_transaction_id='RACE-709' RETURNING session_id")).session_id,all[0].id)
      const updateSession=async(status:PaymentSessionStatus)=>{
        await payment.updatePaymentSession({id:all[0].id,currency_code:'usd',amount:150,data:all[0].data,status})
      }
      psp.probes.set(orders[1].id,()=>updateSession(PaymentSessionStatus.PENDING_AUTHORIZATION))
      await refuse()
      assert.equal((await payment.retrievePaymentSession(all[0].id)).status,'pending_authorization')
      await updateSession(PaymentSessionStatus.PENDING)
      psp.probes.set(orders[1].id,()=>assertNativeSessionAvailable(db,all[0].id))
      await refuse()
      console.info('PASS native fail closed, receipt, evidence, authorization and old capture reservation written during unlocked lookup')
      const ocean=await legacyInvoice('pp_oceanpayment_oceanpayment')
      const session=ocean.all[0]
      const binding=session.data.binding as Row
      const oceanResult=(result:string)=>({ref:session.id,timeout:result==='timeout',fields:{order_currency:'USD',
        order_amount:'150.00',payment_id:'OCEAN1',payment_results:result,auth_status:'0'}})
      for (const result of ['1','80000','-1','timeout']) {
        psp.ocean.set(binding.order_number,oceanResult(result))
        await assert.rejects(create(ocean.target,'paypal'),{code:'LEGACY_PAYMENT_IN_PROGRESS',status:409})
        assert.equal((await payment.listPaymentSessions({payment_collection_id:ocean.bill.payment_collection_id})).length,1)
      }
      psp.ocean.set(binding.order_number,oceanResult('0'))
      const oceanNext=await create(ocean.target,'ocean_card')
      assert.equal((await notice(oceanNext.ref)).status,'settled')
      const editing=await startUnpaid()
      psp.probes.set(editing.attempt.gateway_binding.binding.order_id,async()=>{})
      await published()
      await retireBeforeCartEdit(db,container,editing.target.cart_id)
      assert.equal((await one('SELECT state FROM d4u_storefront_checkout_attempt WHERE id=$1',[editing.attempt.id])).state,'cancelled')
      assert.equal((await payment.listPaymentSessions({payment_collection_id:editing.attempt.payment_collection_id})).length,0)
      await withCartLock(editing.target.cart_id,async()=>{
        const probe=await one("SELECT pg_try_advisory_xact_lock(hashtextextended('d4u-account:storefront-cart:'||$1,0)) unlocked",
          [editing.target.cart_id])
        assert.equal(probe.unlocked,false)
      },false)
      const upgraded=await create(editing.target,'ocean_card')
      assert.equal((await notice(upgraded.ref)).status,'settled')
      console.info('PASS Wave 4 unlocked pre-edit retirement before the edit barrier and offline posting')
      const cartLegacy=await startUnpaid()
      const old=cartLegacy.attempt
      psp.probes.set(old.gateway_binding.binding.order_id,async()=>{})
      await published()
      const cartNext=await create(cartLegacy.target,'ocean_card')
      assert.equal((await one('SELECT state FROM d4u_storefront_checkout_attempt WHERE id=$1',[old.id])).state,'cancelled')
      await assert.rejects(beginStorefrontCapture(url.href,old.attempt_ref,old.payment_session_id))
      assert.equal((await notice(cartNext.ref)).status,'settled')
      const oceanCart=await cart()
      await legacyCart(oceanCart.cart_id,'pp_oceanpayment_oceanpayment')
      const attempt=await one('SELECT * FROM d4u_storefront_checkout_attempt WHERE cart_id=$1',[oceanCart.cart_id])
      const nativeSession=await payment.retrievePaymentSession(attempt.payment_session_id)
      const reference=(nativeSession.data.binding as Row).order_number??nativeSession.id
      psp.ocean.set(reference,{...oceanResult('0'),ref:nativeSession.id})
      await published()
      const oceanCartNext=await create(oceanCart,'ocean_card')
      assert.equal((await one('SELECT state FROM d4u_storefront_checkout_attempt WHERE id=$1',[attempt.id])).state,'cancelled')
      assert.equal((await notice(oceanCartNext.ref)).status,'settled')
      console.info('PASS native Ocean paid/80000/pending/timeout blocked, declined cleared, v1 awaiting_provider PayPal and Ocean carts retired')
    }
    await cutoverInvoices()
    const lastMoment=await cart()
    const approved=await create(lastMoment,'paypal')
    await payment.createPaymentSession(await native.collection(await native.cart(lastMoment.cart_id)),{
      provider_id:'pp_system_default',amount:150,currency_code:'usd',data:{}})
    psp.approve()
    const oldCount=psp.captures.length
    assert.equal((await confirm(approved.return_token!)).error?.code,'LEGACY_PAYMENT_IN_PROGRESS')
    assert.equal(psp.captures.length,oldCount)
    console.info('PASS P0-2 pending invoice PayPal and last-moment native cart session, zero captures')
    psp.approve(false)
    for (let n=0;n<3;n++) {
      const shared=await cart()
      const competing=await Promise.allSettled([legacyCart(shared.cart_id),create(shared,'ocean_card')])
      assert.equal(competing.filter(r=>r.status==='fulfilled').length,1)
      const failed=competing.find(r=>r.status==='rejected')
      assert.ok(failed && ['LEGACY_PAYMENT_IN_PROGRESS','PAYMENT_IN_PROGRESS'].includes(failed.reason.code))
      assert.equal((await one(`SELECT count(*) n FROM (
        SELECT id FROM d4u_storefront_checkout_attempt WHERE cart_id=$1 AND state='awaiting_provider'
        UNION ALL SELECT id FROM d4u_payment_intent WHERE target_id=$1 AND status='awaiting_customer') s`,[shared.cart_id])).n,'1')
    }
    psp.approve()
    console.info('PASS P0-2 three concurrent v1/v2 cart creation races, one winner each')

    async function klarna(target:UnifiedTargetLocator) {
      const bare=await create(target,'klarna')
      const back=await confirm(bare.return_token!)
      assert.equal(back.safe_to_retry,true)
      assert.equal(back.status,'cancelled')
      const declined=await create(target,'klarna')
      const approved=await notice(declined.ref,'-1')
      assert.equal(approved.status,'awaiting_clearing')
      if (target.kind==='invoice') {
        const clearing=await core.resolve({target,version:1})
        assert.equal(clearing.current?.clearing_kind,'ocean_80000')
        assert.deepEqual(clearing.channels,[])
      }
      assert.equal(approved.safe_to_retry,false)
      assert.equal((await confirm(declined.return_token!)).safe_to_retry,false)
      const row=await intent(db,declined.ref)
      const jobs=async(channel:string)=>Number((await one('SELECT count(*) n FROM d4u_content_record WHERE key=$1',
        ['paid-notification:test:'+row.target_id+':'+channel+':'+row.intent_no])).n)
      assert.equal(await jobs('klarna_approved_email'),1,'approval '+target.kind)
      const delivered=async(channel:string)=>{
        await drainPaidNotifications(container)
        const job=await one("SELECT payload FROM d4u_content_record WHERE key=$1",
          ['paid-notification:test:'+row.target_id+':'+channel+':'+row.intent_no])
        return messages.filter(m=>m.messageId?.includes(job.payload.message_id)).length
      }
      assert.equal(await delivered('klarna_approved_email'),1,'approval send '+target.kind)
      const failed=await notice(declined.ref,'0')
      assert.equal(failed.status,'failed')
      assert.equal(failed.safe_to_retry,true)
      assert.equal(await jobs('customer_installment_failed'),1,'customer retry '+target.kind)
      assert.equal(await delivered('customer_installment_failed'),1,'retry send '+target.kind)
      assert.equal((await notice(declined.ref,'-1')).status,'failed')
      const retry=await create(target,'klarna')
      assert.equal((await notice(retry.ref,'-1')).status,'awaiting_clearing')
      const result=await notice(retry.ref)
      assert.equal(result.status,'settled',JSON.stringify(result))
      const final=await intent(db,retry.ref)
      assert.equal((await one('SELECT count(*) n FROM d4u_order_payment_link WHERE external_tx_id=$1',
        [final.provider_payment_id])).n,'1')
      console.info('PASS Klarna bare return / verified approval / decline / retry mail / paid projection',target.kind)
      return final
    }
    await klarna(await cart())
    await klarna(await invoice())
    const depositProduct=(await createProductsWorkflow(container).run({input:{products:[{
      title:'Custom Ring',handle:'custom-ring',status:'published',options:[{title:'Size',values:['7']}],
      sales_channels:[{id:channel.id}],shipping_profile_id:profile.id,variants:[{title:'Size 7',sku:'CUSTOM7',
        options:{Size:'7'},manage_inventory:false,prices:[{currency_code:'usd',amount:150}]}],
    }]}})).result[0]
    await db.query(`INSERT INTO d4u_custom_product_spec
      (id,product_id,pricing_mode,currency_code,deposit_cents,estimated_total_min_cents,self_serve_deposit_enabled)
      VALUES ('spec',$1,'custom_quote','usd',15000,50000,true)`,[depositProduct.id])
    const deposit=():UnifiedTargetLocator=>({kind:'self_serve_deposit',handle:'custom-ring',deposit_ref:randomUUID()})
    await klarna(deposit())
    const editTarget=deposit()
    const before=await create(editTarget,'ocean_card')
    const originalCard=await intent(db,before.ref)
    const editInput={target:editTarget,version:1 as const,contact:{...contact,email:'corrected@example.test'}}
    const edited=await core.create({...editInput,...await core.resolve(editInput),channel:'applepay_hosted',platform:'ios'},randomUUID())
    assert.equal(edited.status,'awaiting_customer',JSON.stringify(edited))
    const editedRow=await intent(db,edited.ref)
    assert.equal(editedRow.target_id,originalCard.target_id)
    assert.equal(editedRow.customer_id,originalCard.target_id)
    assert.equal((await one('SELECT customer_email FROM d4u_custom_payment_card WHERE id=$1',[editedRow.target_id])).customer_email,
      editInput.contact.email)
    assert.equal((await notice(edited.ref)).status,'settled')
    console.info('PASS in-place guest deposit address correction and Apple Pay posting')

    const oldCard=deposit()
    const legacyCard=await create(oldCard,'ocean_card')
    await core.cancel(legacyCard.ref,legacyCard.capability_token!)
    const legacyRow=await intent(db,legacyCard.ref)
    const oldCardInput={version:1 as const,contact,target:oldCard}
    const oldCardQuote=await core.resolve(oldCardInput)
    await db.query(`INSERT INTO d4u_custom_payment_intent(id,intent_no,target_type,payment_card_id,customer_id,customer_email,
      currency_code,amount_cents,payment_provider,payment_mode,payment_method,selected_order_ids_json,amount_overrides_json,
      order_versions_json,return_path,request_fingerprint,idempotency_key,payment_config_version,expires_at,raw_amount_cents,
      provider_session_id,gateway_session_json,status)
      SELECT 'legacy','d4u_ci_guard','payment_card',target_id,customer_id,owner_email,currency_code,amount_cents,'ocean_card',
        'installment','klarna',plan_json->'selected','{}',plan_json->'versions','/','test','legacy',0,expires_at,
        '{"value":"15000","precision":20}','TRADE','{"id":"TRADE","recovery":{"authorized":true}}','pending_gateway'
      FROM d4u_payment_intent WHERE id=$1`,[legacyRow.id])
    await assert.rejects(core.create({...oldCardInput,...oldCardQuote,platform:'web',channel:'paypal'},randomUUID()),
      {code:'LEGACY_PAYMENT_IN_PROGRESS'})
    await db.query("UPDATE d4u_custom_payment_intent SET status='created',provider_session_id=NULL,gateway_session_json=NULL WHERE id='legacy'")
    await blockLegacy(oldCard)
    console.info('PASS previous-generation payment card authorization and unpublished created guard')
    const v1Target=deposit()
    const initial=await create(v1Target,'ocean_card')
    await core.cancel(initial.ref,initial.capability_token!)
    const {target_id}=await intent(db,initial.ref)
    const {access_token}=await one('SELECT access_token FROM d4u_custom_payment_card WHERE id=$1',[target_id])
    const rt=customizationRuntime(container)
    await createPaymentIntent(rt,{actor:{type:'card',id:target_id},id:access_token,ip:'8.8.8.8',
      body:{...contact,contact_version:1,same_address:true,payment_provider:'klarna',idempotency_key:randomUUID()}})
    const saved=await one('SELECT * FROM d4u_custom_payment_intent WHERE payment_card_id=$1',[target_id])
    const legacyNotice=async(status:string,legacy=saved)=>{
      const saved=legacy
      const body:Row={account:'fixture',terminal:'klarna',methods:'Klarna',order_number:saved.intent_no,order_currency:'USD',
        order_amount:(Number(saved.amount_cents)/100).toFixed(2),payment_id:saved.provider_session_id,notice_type:'transaction',response_type:'1',
        payment_authType:'1',payment_status:status,payment_details:status==='-1'?'80000:Approved':'decline'}
      body.signValue=signature(body,RESPONSE_FIELDS)
      await confirmCustomWebhook(rt,'ocean',saved.intent_no,{body,headers:{}})
    }
    const v1Job=async(type:string)=>(await one('SELECT payload FROM d4u_content_record WHERE key=$1',
      ['paid-notification:test:'+target_id+':'+type+':'+saved.intent_no]))?.payload
    await assert.rejects(legacyNotice('-1'),{code:'PAYMENT_PENDING'})
    assert.ok(await v1Job('klarna_approved_email'))
    await legacyNotice('0')
    const retry=await v1Job('customer_installment_failed')
    assert.ok(retry)
    assert.equal(await prepareCustomerRetry(db,retry),null)
    assert.ok(retry.email_body.text.includes('/pay/'+access_token))
    console.info('PASS legacy signed Klarna approval and revalidated customer retry link')
    const member=await container.resolve(Modules.CUSTOMER).createCustomers({email:'member@example.test',has_account:true})
    const memberCore=paymentCore(container,{headers:{authorization:'Bearer test'},socket:{},
      auth_context:{actor_type:'customer',actor_id:member.id},publishable_key_context:{sales_channel_ids:[channel.id]},
      method:'POST',body:{},originalUrl:'/store/payments/resolve'} as any)
    // Real Medusa bags, including zero-price shipping. Cart checkout submits
    // no parallel contact payload and must never allocate a collection early.
    const mutation=async(id:string)=>withCartLock(id,async()=>true,false)
    for(const buyer of [undefined,member]) {
      const api=buyer?memberCore:core
      for(const mode of ['paypal','ocean_card','applepay_hosted','klarna','afterpay'] as const) {
        const target=await cart(buyer)
        const input={version:1 as const,target}
        if (buyer) {
          await assert.rejects(core.resolve(input))
          await assert.rejects(core.cartStatus(target.cart_id))
        }
        const before=await sessions()
        const q=await api.resolve(input)
        assert.ok(q.channels.includes(mode))
        const view=await api.create({...input,target_revision:q.target_revision,amount_cents:q.amount_cents,
          currency_code:q.currency_code,channel:mode,platform:'web'},randomUUID())
        assert.equal(view.status,'awaiting_customer',JSON.stringify(view))
        assert.equal(await sessions(),before)
        assert.equal(Number((await one('SELECT count(*) n FROM cart_payment_collection WHERE cart_id=$1',[target.cart_id])).n),0)
        assert.equal(await mutation(target.cart_id),true)
        process.env.UNIFIED_PAYMENT_CART_ENABLED='false'
        assert.equal((await api.cartStatus(target.cart_id))?.status,'awaiting_customer')
        if(mode==='paypal') psp.approve()
        const result=mode==='paypal'?await confirm(view.return_token!):await notice(view.ref)
        assert.equal(result.status,'settled',JSON.stringify(result))
        assert.equal(Number((await one('SELECT count(*) n FROM order_cart WHERE cart_id=$1',[target.cart_id])).n),1)
        assert.equal((await api.cartStatus(target.cart_id))?.status,'settled')
        await assert.rejects(mutation(target.cart_id),{code:'PAYMENT_IN_PROGRESS'})
        process.env.UNIFIED_PAYMENT_CART_ENABLED='true'
      }
    }
    const editable=await cart()
    const active=await create(editable,'klarna')
    process.env.UNIFIED_PAYMENT_CART_ENABLED='false'
    for(const state of ['capturing','awaiting_clearing','captured_pending_fulfillment','manual_review_required','failed','expired','cancelled']) {
      await db.query(`UPDATE d4u_payment_intent SET status=$2,
        captured_at=CASE WHEN $2='captured_pending_fulfillment' THEN now() END,
        provider_payment_id=CASE WHEN $2='captured_pending_fulfillment' THEN 'mock-'||id END,
        verified_capture_json=CASE WHEN $2='captured_pending_fulfillment' THEN '{}'::jsonb END
        WHERE id=$1`,[active.ref,state])
      const status=await core.cartStatus(editable.cart_id)
      if (['failed','expired','cancelled'].includes(state)) {
        assert.equal(status,null)
        assert.equal(await mutation(editable.cart_id),true)
      } else {
        assert.equal(status?.status,state)
        await assert.rejects(mutation(editable.cart_id),{code:'PAYMENT_IN_PROGRESS'})
      }
    }
    process.env.UNIFIED_PAYMENT_CART_ENABLED='true'
    console.info('PASS Wave 4 guest/member x five channels, no pre-capture collection or session, edit barrier and rollback completion')
    const memberPay=async(target:UnifiedTargetLocator,channel:UnifiedPaymentChannel)=>{
      const input={version:1 as const,target,contact:{...contact,email:member.email!}}
      const view=await memberCore.resolve(input)
      const req={...input,target_revision:view.target_revision,amount_cents:view.amount_cents,currency_code:view.currency_code,
        channel,platform:'android' as const}
      const started=await memberCore.create(req,randomUUID())
      assert.equal(started.status,'awaiting_customer',JSON.stringify(started))
      const result=await notice(started.ref)
      assert.equal(result.status,'settled',JSON.stringify(result))
      return intent(db,started.ref)
    }
    const forMember=await memberPay(deposit(),'ocean_card')
    const orderId=forMember.plan_json.selected[0]
    const direct={kind:'custom_order' as const,custom_order_id:orderId,amount_cents:5000}
    await assert.rejects(core.resolve({version:1,target:direct,contact}),{code:'PAYMENT_NOT_FOUND'})
    const additional=await memberPay(direct,'ocean_card')
    assert.equal(additional.target_id,orderId)
    assert.equal(Number((await one('SELECT paid_total_cents FROM d4u_custom_order WHERE id=$1',[orderId])).paid_total_cents),20000)
    assert.equal((await one('SELECT count(*) n FROM d4u_order_payment_link WHERE external_tx_id=$1',[additional.provider_payment_id])).n,'1')
    console.info('PASS authenticated direct custom tranche after deposit and guest refusal')
    assert.match(JSON.stringify(psp.alerts),/重复扣款/)

    async function wave3Cards() {
      const staff={type:'staff' as const,id:'staff_admin',role:'admin' as const,is_superadmin:true}
      const previewTarget=deposit()
      const beforePreview=await one('SELECT count(*) FROM d4u_custom_payment_card')
      const preview=await core.resolve({version:1,target:previewTarget})
      assert.equal(preview.card?.unissued,true)
      assert.equal(preview.channels.length,5)
      assert.deepEqual(await one('SELECT count(*) FROM d4u_custom_payment_card'),beforePreview)
      const adapter=new CustomCardAdapter(rt,undefined,[channel.id])
      const initial={target:previewTarget,contact,version:1 as const,platform:'web' as const,channel:'klarna' as const,
        target_revision:preview.target_revision,currency_code:preview.currency_code,amount_cents:preview.amount_cents}
      const quote=await adapter.resolve(initial,initial)
      const beforeDrafts=await one('SELECT count(*) FROM d4u_custom_order')
      await assert.rejects(adapter.claimDeposit(initial,quote,async tx=>{
        assert.equal((await tx.query('SELECT id FROM d4u_custom_payment_card WHERE id=$1',[quote.id])).rows.length,1)
        throw new Error('simulated intent insert failure')
      }),/simulated intent insert failure/)
      assert.deepEqual(await one('SELECT count(*) FROM d4u_custom_order'),beforeDrafts)
      assert.deepEqual(await one('SELECT count(*) FROM d4u_custom_payment_card'),beforePreview)
      const depositHold=await create(previewTarget,'klarna')
      assert.match(depositHold.deposit_card_token!,/^[\w-]{43}$/)
      const blockedRow=await intent(db,depositHold.ref)
      const command={actor:staff,id:blockedRow.target_id,body:{}}
      process.env.UNIFIED_PAYMENT_CARD_ENABLED='false'
      for (const status of ['created','awaiting_customer']) {
        await db.query("UPDATE d4u_payment_intent SET status=$1,captured_at=NULL,provider_payment_id=NULL,verified_capture_json=NULL WHERE id=$2",[status,depositHold.ref])
        const detail=await cardDetail(rt,command) as Row
        assert.equal(detail.status,'open')
        assert.ok(detail.access_token && detail.share_path)
        const anonymous=await cardDetail(rt,{id:depositHold.deposit_card_token,actor:{type:'card',id:'holder'},body:{}})
        assert.equal(anonymous.effective_status,'open')
        const list=await listPaymentCards(rt,{actor:staff,body:{status:'open'}})
        assert.ok(list.payment_cards.some(c=>c.id===blockedRow.target_id && c.status==='open' && !!c.share_path))
      }
      for (const status of ['capturing','awaiting_clearing','captured_pending_fulfillment','manual_review_required']) {
        await db.query(`UPDATE d4u_payment_intent SET status=$1,captured_at=now(),provider_payment_id='mock-'||id,
          verified_capture_json='{}' WHERE id=$2`,[status,depositHold.ref])
        await assert.rejects(cancelPaymentCard(rt,command),{code:'PAYMENT_PENDING'})
        await assert.rejects(cancelCustomOrder(rt,{...command,id:blockedRow.plan_json.selected[0]}),{code:'PAYMENT_PENDING'})
        await assert.rejects(reviseCustomQuote(rt,{...command,id:blockedRow.plan_json.selected[0]}),{code:'PAYMENT_PENDING'})
        const detail=await cardDetail(rt,command)
        assert.equal(detail.status,'processing')
        for (const key of ['payment_url','share_path','access_token']) assert.equal(key in detail,false)
        const anonymous=await cardDetail(rt,{id:depositHold.deposit_card_token,actor:{type:'card',id:'holder'},body:{}})
        assert.equal(anonymous.effective_status,'processing')
        assert.doesNotMatch(JSON.stringify(anonymous),/intent_no|provider_session_id|plan_json|access_token|payer@example/)
        const list=await listPaymentCards(rt,{actor:staff,body:{status:'processing'}})
        assert.ok(list.payment_cards.some(c=>c.id===blockedRow.target_id && c.status==='processing' && !c.share_path))
      }
      await db.query("UPDATE d4u_payment_intent SET status='awaiting_customer',captured_at=NULL,provider_payment_id=NULL,verified_capture_json=NULL WHERE id=$1",[depositHold.ref])
      assert.equal((await notice(depositHold.ref,'-1')).status,'awaiting_clearing')
      assert.equal((await notice(depositHold.ref)).status,'settled')
      process.env.UNIFIED_PAYMENT_CARD_ENABLED='true'
      assert.equal((await core.resolve({version:1,target:previewTarget})).card?.receipt?.amount_cents,15000)
      console.info('PASS Wave 3 read-only deposit preview, 6 staff fences, masked legacy reads and rollback settlement')

      const retryTarget=deposit()
      const planAttempt=await create(retryTarget,'afterpay')
      const planIntent=await intent(db,planAttempt.ref)
      const planJob=async(type:string)=>(await one('SELECT payload FROM d4u_content_record WHERE key=$1',
        ['paid-notification:test:'+planIntent.target_id+':'+type+':'+planIntent.intent_no])).payload
      assert.equal((await notice(planAttempt.ref,'-1')).status,'awaiting_clearing')
      assert.ok(await planJob('afterpay_approved_email'))
      assert.equal((await notice(planAttempt.ref,'0')).safe_to_retry,true)
      const retryJob=await planJob('customer_installment_failed')
      assert.equal(await prepareCustomerRetry(db,retryJob),null)
      assert.ok(retryJob.email_body.text.includes('/pay/'+planAttempt.deposit_card_token))
      const retryCommand={...command,id:planIntent.target_id}
      assert.equal((await cardDetail(rt,retryCommand)).status,'open')
      for (const status of ['allocated','manual_resolution_required']) {
        await db.query(`INSERT INTO d4u_payment_gateway_evidence(business_env,gateway_family,psp_transaction_id,target_type,
          target_ref,session_id,amount_minor,currency_code,allocation_status)
          VALUES ('test','ocean',$1,'custom_order',$2,'external',15000,'usd',$3)`,[status,planIntent.target_id,status])
        await assert.rejects(cancelPaymentCard(rt,retryCommand),{code:'PAYMENT_PENDING'})
        await assert.rejects(cancelCustomOrder(rt,{...command,id:planIntent.plan_json.selected[0]}),{code:'PAYMENT_PENDING'})
        assert.equal((await cardDetail(rt,retryCommand)).status,'processing')
        await db.query(`UPDATE d4u_payment_gateway_evidence SET allocation_status='resolved' WHERE psp_transaction_id=$1`,[status])
      }
      assert.equal((await cancelPaymentCard(rt,retryCommand)).status,'cancelled')
      console.info('PASS Wave 3 Afterpay approval and retry mail, allocation/manual evidence, terminal cancellation and atomic rollback')
      process.env.ORDER_PROGRESS_PAYMENT_ENABLED='true'
      const modes=['paypal','ocean_card','applepay_hosted','klarna','afterpay'] as const
      async function payCard(target:UnifiedTargetLocator,mode:UnifiedPaymentChannel,count=1) {
        const started=await create(target,mode)
        if (mode==='afterpay') assert.equal((await notice(started.ref,'-1')).status,'awaiting_clearing')
        const result=mode==='paypal'?await confirm(started.return_token!):await notice(started.ref)
        assert.equal(result.status,'settled',JSON.stringify(result))
        const fact=await one(`SELECT ${actualCardProvider} AS provider,i.provider_payment_id AS tx FROM d4u_custom_payment_intent i WHERE id=$1`,[started.ref])
        assert.equal(fact.provider,mode==='applepay_hosted'?'ocean_applepay':mode==='paypal'?'paypal_ppcp':mode)
        assert.equal(Number((await one('SELECT count(*) n FROM d4u_order_payment_link WHERE external_tx_id=$1',[fact.tx])).n),count)
        const links=await db.query(`SELECT ${customCaptureChannel} AS channel FROM d4u_order_payment_link l WHERE l.external_tx_id=$1`,[fact.tx])
        assert.ok(links.rows.every(row=>row.channel===(mode==='applepay_hosted'?'apple_pay':mode)))
        const settled=await core.resolve({version:1,target})
        assert.equal(settled.card?.status,'paid')
        assert.equal(settled.card?.receipt?.items.length,count)
        return started
      }
      for (const [idx,mode] of modes.entries()) {
        const email='buyer'+idx+'@example.test'
        const draft=()=>createCustomDraft(rt,{actor:staff,body:{customer_email:email,title:'Custom ring',
          product_total_cents:30000,shipping_fee_cents:0}})
        const issue=async(items:Row[])=>{
          const card=await createCombinedPaymentCard(rt,{actor:staff,body:{customer_email:email,items}})
          return {kind:'payment_card' as const,token:card.access_token}
        }
        const first=await draft()
        await payCard(await issue([{custom_order_id:first.id,amount_cents:15000}]),mode)
        await payCard(await issue([{custom_order_id:first.id,amount_cents:15000}]),mode)
        const combined=await issue([{custom_order_id:(await draft()).id,amount_cents:10000},
          {custom_order_id:(await draft()).id,amount_cents:15000}])
        await payCard(combined,mode,2)
        const fee=(await createShippingFeeBill(rt,{actor:staff,body:{customer_email:email,source_order_type:'legacy_order',
          source_order_no:'WC-190-'+idx,original_shipping_method:'Free',requested_shipping_method:'Insured',amount_cents:900}})).bill
        const postage=await issue([{shipping_fee_bill_id:fee.id}])
        if (!idx) {
          const pending=await create(postage,'klarna')
          assert.equal((await notice(pending.ref,'-1')).status,'awaiting_clearing')
          await assert.rejects(cancelShippingFeeBill(rt,{actor:staff,id:fee.id,body:{reason:'Customer cancelled'}}),{code:'PAYMENT_PENDING'})
          assert.equal((await notice(pending.ref,'0')).safe_to_retry,true)
        }
        await payCard(postage,mode)
        const user=await container.resolve(Modules.CUSTOMER).createCustomers({email:'progress'+idx+'@example.test',has_account:true})
        const uid=()=>randomUUID().replaceAll('-','').toUpperCase()
        const cus='CUS'+uid(),progressId='ORD_'+uid()
        await db.query('INSERT INTO d4u_customer_profile(customer_no) VALUES ($1)',[cus])
        await db.query(`INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,is_primary)
          VALUES ($1,$2,$3,$4,true)`,['CID_'+uid(),cus,user.email,user.id])
        await db.query(`INSERT INTO d4u_order(id,order_no,customer_no,origin,fulfillment_mode,title,status,
          product_total_cents,grand_total_cents,total_paid_cents)
          VALUES($1,$2,$3,'website_admin','bespoke','Ring','active',60000,60000,0)`,[progressId,'CD22AUG070'+idx,cus])
        const link=await issueProgressLink(db,{create_short_link:false,items:[{order_id:progressId,next_amount_cents:12000}]})
        const progress=await confirmProgressLinkItems(rt,{token:link.track_url.split('/').pop()!,mode:'all'})
        const milestone={kind:'payment_card' as const,token:progress.payment_url!.slice(5)}
        if (!idx) {
          const pending=await create(milestone,'klarna')
          assert.equal((await notice(pending.ref,'-1')).status,'awaiting_clearing')
          await assert.rejects(revokeProgressLink(rt,link.id),{code:'PAYMENT_PENDING'})
          assert.equal((await notice(pending.ref,'0')).safe_to_retry,true)
        }
        await payCard(milestone,mode)
        await payCard(deposit(),mode)
        console.info('PASS Wave 3 deposit, first, balance, aggregate, shipping and progress with actual allocation channels',mode)
      }
    }
    await wave3Cards()

    const legacyCustom=async(id:string,card:boolean,provider='klarna')=>{
      const actor=card?{type:'card' as const,id}:{type:'customer' as const,id:member.id}
      const token=card?(await one('SELECT access_token FROM d4u_custom_payment_card WHERE id=$1',[id])).access_token:id
      return createPaymentIntent(rt,{actor,id:token,ip:'8.8.8.8',body:{...contact,billing_address:address,
        ...(card?{contact_version:1,same_address:true}:{amount_cents:5000}),payment_provider:provider,idempotency_key:randomUUID()}})
    }
    const memberStart=async(target=direct)=>{
      const input={version:1 as const,target,contact:{...contact,email:member.email!}}
      return memberCore.create({...input,...await memberCore.resolve(input),channel:'ocean_card',platform:'android'},randomUUID())
    }
    async function cutoverCustom() {
      psp.approve(false)
      const ageLegacy=(id:string)=>db.query("UPDATE d4u_custom_payment_intent SET updated_at=now()-interval '6 hours' WHERE id=$1",[id])
      const existing=async(provider:string)=>{
        const target=deposit()
        const seed=await create(target,'ocean_card')
        await core.cancel(seed.ref,seed.capability_token!)
        const {target_id}=await intent(db,seed.ref)
        await legacyCustom(target_id,true,provider)
        const old=await one("SELECT * FROM d4u_custom_payment_intent WHERE payment_card_id=$1 AND status='pending_gateway'",[target_id])
        assert.ok(old?.provider_session_id)
        await ageLegacy(old.id)
        return {target,old}
      }
      const {target,old}=await existing('paypal_ppcp')
      const order=psp.orders.get(old.provider_session_id)!
      psp.probes.set(order.id,async()=>{})
      const blocked=async(input:UnifiedTargetLocator,id:string)=>{
        const count=psp.captures.length
        await assert.rejects(create(input,'ocean_card'),{code:'LEGACY_PAYMENT_IN_PROGRESS',status:409})
        assert.equal((await one('SELECT status FROM d4u_custom_payment_intent WHERE id=$1',[id])).status,'pending_gateway')
        assert.equal(psp.captures.length,count)
      }
      for (const status of ['APPROVED','COMPLETED','SAVED','PENDING','timeout','500']) {
        Object.assign(order,{status,failure:status})
        await blocked(target,old.id)
      }
      Object.assign(order,{status:'CREATED',failure:null})
      const next=await create(target,'ocean_card')
      const prior=await one('SELECT * FROM d4u_custom_payment_intent WHERE id=$1',[old.id])
      assert.equal(prior.status,'cancelled')
      assert.equal(prior.gateway_session_json.recovery.retired,true)
      assert.equal(prior.provider_session_id,order.id)
      order.status='APPROVED'
      const late={event_type:'CHECKOUT.ORDER.APPROVED',resource:order}
      const count=psp.captures.length
      await assert.rejects(confirmCustomWebhook(rt,'paypal',old.intent_no,{headers,body:late,raw:JSON.stringify(late)}))
      assert.equal(psp.captures.length,count)
      assert.equal((await notice(next.ref)).status,'settled')
      const plan=await existing('klarna')
      const number=plan.old.intent_no
      for (const result of ['1','80000','-1','timeout','0']) {
        psp.ocean.set(number,{timeout:result==='timeout',fields:{order_currency:'USD',order_amount:'150.00',
          payment_id:plan.old.provider_session_id,payment_results:result,auth_status:'0'}})
        if (result!=='0') await blocked(plan.target,plan.old.id)
      }
      const replacement=await create(plan.target,'ocean_card')
      assert.equal((await notice(replacement.ref)).status,'settled')
      const race=await existing('paypal_ppcp')
      psp.probes.set(race.old.provider_session_id,async()=>{
        await db.query("UPDATE d4u_custom_payment_intent SET capture_lease_until=now()+interval '1 minute' WHERE id=$1",[race.old.id])
      })
      await blocked(race.target,race.old.id)
      await db.query("UPDATE d4u_custom_payment_intent SET updated_at=now()-interval '6 hours' WHERE id='legacy'")
      const afterOrphan=await create(oldCard,'ocean_card')
      assert.equal((await one("SELECT status FROM d4u_custom_payment_intent WHERE id='legacy'")).status,'cancelled')
      await core.cancel(afterOrphan.ref,afterOrphan.capability_token!)
      await legacyCustom(orderId,false,'paypal_ppcp')
      const directRow=await one("SELECT * FROM d4u_custom_payment_intent WHERE custom_order_id=$1 AND status='pending_gateway'",[orderId])
      await ageLegacy(directRow.id)
      psp.probes.set(directRow.provider_session_id,async()=>{})
      psp.orders.get(directRow.provider_session_id)!.missing=true
      const directNext=await memberStart()
      assert.equal((await one('SELECT status FROM d4u_custom_payment_intent WHERE id=$1',[directRow.id])).status,'cancelled')
      await memberCore.cancel(directNext.ref,directNext.capability_token!)
      psp.approve()
      console.info('PASS v1 card PayPal and Klarna cutover, delayed webhook, capture lease race, stale orphan and direct tranche 404')
    }
    await cutoverCustom()
    const fenced=await cart()
    const fenceColl=await native.collection(await native.cart(fenced.cart_id))
    const cartFence=await create(fenced,'ocean_card')
    const invoiceFence=await create(await invoice(),'ocean_card')
    const billRecord=await invoiceRecord((await intent(db,invoiceFence.ref)).target_display_ref)
    const cardFence=await create(deposit(),'ocean_card')
    const cardRow=await intent(db,cardFence.ref)
    const directFence=await memberStart()
    const ids=[cartFence.ref,invoiceFence.ref,cardFence.ref,directFence.ref]
    // Simulate a callback from an attempt handed to a browser before cutover.
    await db.query(`INSERT INTO d4u_storefront_checkout_attempt
        (id,attempt_ref,capability_hash,idempotency_key,fingerprint_hash,cart_id,cart_revision,provider_id,return_profile,
         amount_major,currency_code,state,expires_at,payment_session_id,payment_collection_id)
      VALUES ('rollback','rollback','unused','rollback','rollback',$1,'rev','pp_paypal_paypal','web',
        '150.00','usd','awaiting_provider',now()+interval '5 minutes','old-session',$2)`,[fenced.cart_id,fenceColl])
    const assertNoOldCapture=()=>assert.rejects(beginStorefrontCapture(url.href,'rollback','old-session'),/no longer eligible/)
    const assertNoInvoice=async(expected=/not been confirmed/)=>{
      assert.equal(await allocatedInvoice(billRecord.order_id),true)
      await assert.rejects(beginInvoicePayment(container,billRecord,{},'8.8.8.8'),expected)
      await assert.rejects(changeInvoicePaymentMethod(container,billRecord,{}),expected)
    }
    process.env.UNIFIED_PAYMENT_CART_ENABLED=process.env.UNIFIED_PAYMENT_CARD_ENABLED=process.env.UNIFIED_PAYMENT_INVOICE_ENABLED='false'
    for (const status of ['created','awaiting_customer','capturing','awaiting_clearing','captured_pending_fulfillment','manual_review_required']) {
      await db.query(`UPDATE d4u_payment_intent SET status=$2,captured_at=now(),provider_payment_id='mock-'||id,
        verified_capture_json='{}' WHERE id=ANY($1::text[])`,[ids,status])
      const count=psp.requests.length
      assert.equal(await managedCheckoutError(db,fenced.cart_id,'cart'),'PAYMENT_IN_PROGRESS')
      assert.equal(await managedCheckoutError(db,fenceColl,'collection'),'PAYMENT_IN_PROGRESS')
      await assert.rejects(legacyCart(fenced.cart_id),{code:'PAYMENT_IN_PROGRESS'})
      await assertNoOldCapture()
      await assertNoInvoice()
      if (status==='capturing' || status==='manual_review_required') await rollbackInvoice(billRecord,'on_hold')
      for (const c of [false,true]) {
        const id=c?cardRow.target_id:orderId
        assert.ok(await pendingIntent(db,c?id:null,c?cardRow.plan_json.selected:[id]))
        await assert.rejects(legacyCustom(id,c),{code:'PAYMENT_PENDING'})
      }
      assert.equal(psp.requests.length,count)
    }
    await db.query("UPDATE d4u_payment_intent SET status='cancelled',captured_at=NULL,provider_payment_id=NULL,verified_capture_json=NULL WHERE id=ANY($1::text[])",[ids])
    for (const [type,id] of [['storefront_checkout',fenced.cart_id],['invoice',billRecord.order_id]]) {
      await db.query(`INSERT INTO d4u_payment_gateway_evidence(business_env,gateway_family,psp_transaction_id,target_type,
        target_ref,session_id,amount_minor,currency_code,allocation_status)
        VALUES ('test','ocean',$1,$2,$3,'prior',15000,'usd','manual_resolution_required')`,['prior-'+type,type,id])
    }
    await assertNoOldCapture()
    await rollbackInvoice(billRecord,'on_hold')
    await assertNoInvoice(/Payment is awaiting confirmation/)
    process.env.UNIFIED_PAYMENT_CART_ENABLED=process.env.UNIFIED_PAYMENT_CARD_ENABLED=process.env.UNIFIED_PAYMENT_INVOICE_ENABLED='true'
    console.info('PASS P0-2 disabled flags, all four target types, six active v2 states, legacy captures and manual evidence fences')

    const race=deposit()
    const seed=await create(race,'ocean_card')
    const raceCard=(await intent(db,seed.ref)).target_id
    await core.cancel(seed.ref,seed.capability_token!)
    const racers=await Promise.allSettled([legacyCustom(raceCard,true),create(race,'ocean_card')])
    assert.equal(racers.filter(r=>r.status==='fulfilled').length,1,JSON.stringify(racers))
    assert.equal((await one(`SELECT count(*) n FROM (
      SELECT id FROM d4u_custom_payment_intent WHERE payment_card_id=$1 AND status IN ('created','pending_gateway')
      UNION ALL SELECT id FROM d4u_payment_intent WHERE target_id=$1 AND status IN ('created','awaiting_customer')) s`,[raceCard])).n,'1')
    console.info('PASS P0-2 simultaneous v1/v2 card creation, one winner')

    const extras=()=>psp.alerts.filter(a=>JSON.stringify(a).includes('重复扣款')).length
    const assertExtra=async(no:string,before:number)=>{
      assert.equal((await one('SELECT allocation_status FROM d4u_payment_gateway_evidence WHERE session_id=$1',[no])).allocation_status,
        'unallocated_extra_capture')
      // Alert enrichment reads the ledger asynchronously on a separate connection.
      const end=Date.now()+3000
      while (extras()===before && Date.now()<end) await new Promise(resolve=>setTimeout(resolve,10))
      assert.equal(extras(),before+1)
    }
    const priorCard=deposit()
    const delayed=await create(priorCard,'ocean_card')
    const delayedRow=await intent(db,delayed.ref)
    await core.cancel(delayed.ref,delayed.capability_token!)
    await legacyCustom(delayedRow.target_id,true)
    const v1Paid=await one('SELECT * FROM d4u_custom_payment_intent WHERE payment_card_id=$1',[delayedRow.target_id])
    await legacyNotice('1',v1Paid)
    const previous=extras()
    assert.equal((await notice(delayed.ref)).error?.code,'unallocated_extra_capture')
    await assertExtra(delayedRow.intent_no,previous)
    assert.equal((await one('SELECT count(*) n FROM d4u_custom_payment_tranche WHERE payment_card_id=$1',[delayedRow.target_id])).n,'1')
    console.info('PASS P0-2 v1 card winner, late v2 debit isolated and alerted')

    await legacyCustom(orderId,false)
    const oldDirect=await one("SELECT * FROM d4u_custom_payment_intent WHERE custom_order_id=$1 AND status='pending_gateway'",[orderId])
    await db.query("UPDATE d4u_custom_payment_intent SET status='cancelled' WHERE id=$1",[oldDirect.id])
    const won=await memberPay(direct,'ocean_card')
    assert.deepEqual(won.plan_json.versions,oldDirect.order_versions_json)
    const beforeLate=extras()
    await assert.rejects(legacyNotice('1',oldDirect),{code:'UNALLOCATED_NEEDS_REFUND'})
    await assertExtra(oldDirect.intent_no,beforeLate)
    assert.equal(Number((await one('SELECT paid_total_cents FROM d4u_custom_order WHERE id=$1',[orderId])).paid_total_cents),25000)
    console.info('PASS P0-2 v2 tranche winner, same-version late v1 debit isolated and alerted')

    const manualTarget=deposit()
    const late=await create(manualTarget,'ocean_card')
    await core.cancel(late.ref,late.capability_token!)
    const primary=await create(manualTarget,'ocean_card')
    assert.equal((await notice(primary.ref,'1',undefined,'151.00')).status,'manual_review_required')
    // Simulate missing evidence on a pre-repair record: the sibling alone must be decisive.
    await db.query('DELETE FROM d4u_payment_gateway_evidence WHERE session_id=$1',[(await intent(db,primary.ref)).intent_no])
    const beforeExtra=extras()
    assert.equal((await notice(late.ref)).error?.code,'unallocated_extra_capture')
    await assertExtra((await intent(db,late.ref)).intent_no,beforeExtra)
    const manualOrder=(await memberPay(deposit(),'ocean_card')).plan_json.selected[0]
    const manualDirect={...direct,custom_order_id:manualOrder}
    const oldTranche=await memberStart(manualDirect)
    await memberCore.cancel(oldTranche.ref,oldTranche.capability_token!)
    const newTranche=await memberStart(manualDirect)
    assert.equal((await notice(newTranche.ref,'1',undefined,'51.00')).status,'manual_review_required')
    const extraTranches=extras()
    assert.equal((await notice(oldTranche.ref)).error?.code,'unallocated_extra_capture')
    await assertExtra((await intent(db,oldTranche.ref)).intent_no,extraTranches)
    assert.equal(Number((await one('SELECT paid_total_cents FROM d4u_custom_order WHERE id=$1',[manualOrder])).paid_total_cents),15000)
    console.info('PASS P0-2 v2 manual siblings on card and direct tranche, second charges isolated and alerted')
    assert.match(JSON.stringify(psp.alerts),/人工核对入账/)
    const setPrice=async(amount:number,sale:boolean)=>{
      await updateProductVariantsWorkflow(container).run({input:{product_variants:[{id:variant.id,
        metadata:{sale:sale?{enabled:true,price:150,total:100,end_ts:Math.floor(Date.now()/1000)+3600}:null},
        prices:[{amount,currency_code:'usd'}]}]}})
    }
    const priceTarget=await cart()
    const plain=await create(priceTarget,'paypal')
    const calls=psp.captures.length
    await setPrice(300,false)
    assert.equal((await confirm(plain.return_token!)).error?.code,'TARGET_AMOUNT_CHANGED')
    assert.equal(psp.captures.length,calls)
    await setPrice(150,true)
    const reserved=await create(await cart(),'ocean_card')
    const hold=async(ref:string)=>(await one('SELECT status FROM d4u_catalog_sale_hold WHERE attempt_id=$1',[ref]))?.status
    assert.equal(await hold(reserved.ref),'held')
    await db.query('UPDATE d4u_catalog_sale_hold SET expires_at=now() WHERE attempt_id=$1',[reserved.ref])
    await db.query('UPDATE d4u_payment_intent SET expires_at=now() WHERE id=$1',[reserved.ref])
    await legacyExpiry(container)
    assert.equal(await hold(reserved.ref),'held')
    process.env.UNIFIED_PAYMENT_CART_ENABLED='false'
    await expiry(container)
    process.env.UNIFIED_PAYMENT_CART_ENABLED='true'
    assert.equal(await hold(reserved.ref),'expired')
    const planBag=await cart()
    const planPayment=await create(planBag,'klarna')
    assert.equal((await notice(planPayment.ref,'-1')).status,'awaiting_clearing')
    assert.equal((await one("SELECT expires_at>now()+interval '350 minutes' AS extended FROM d4u_catalog_sale_hold WHERE attempt_id=$1",
      [planPayment.ref])).extended,true)
    await legacyExpiry(container)
    assert.equal(await hold(planPayment.ref),'held')
    await assert.rejects(mutation(planBag.cart_id),{code:'PAYMENT_IN_PROGRESS'})
    assert.equal((await notice(planPayment.ref,'0')).status,'failed')
    assert.equal(await mutation(planBag.cart_id),true)
    console.info('PASS Wave 4 signed 80000 six-hour sale hold, legacy expiry isolation and unlock after decline')
    const locked=await create(await cart(),'paypal')
    assert.equal(await hold(locked.ref),'held')
    await setPrice(450,false)
    const lockedResult=await confirm(locked.return_token!)
    assert.equal(lockedResult.status,'settled',JSON.stringify(lockedResult))
    assert.equal(await hold(locked.ref),'converted')
    assert.equal(psp.captures.length,calls+1)
    console.info('PASS price drift, legacy expiry isolation, flag-independent expiry, locked sale price')

    // OD-02: legacy failed/cancelled Ocean and retryable failed PayPal receipts never block unified cutover or posting.
    {
      const declinedInv=await invoice()
      const declQ=await core.resolve({version:1,target:declinedInv})
      const declRec=await invoiceRecord(declQ.display_ref)
      const oceanBegun=await beginInvoicePayment(container,declRec,{provider_id:'pp_oceanpayment_oceanpayment',
        email:contact.email,shipping_address:address,same_address:true},'8.8.8.8')
      const oceanSess=await payment.retrievePaymentSession(oceanBegun.session.id)
      await payment.updatePaymentSession({id:oceanSess.id,currency_code:'usd',amount:150,data:oceanSess.data,status:PaymentSessionStatus.CANCELED})
      await db.query(`INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$2,$3)`,
        ['od02-ocean','ocean-receipt:'+oceanSess.id,JSON.stringify({payment_status:'0',payment_authType:'0',payment_details:'50008:Customer cancelled'})])
      const ppBegun=await beginInvoicePayment(container,await invoiceRecord(declQ.display_ref),{provider_id:'pp_paypal_paypal',
        email:contact.email,shipping_address:address,same_address:true},'8.8.8.8')
      const ppSess=await payment.retrievePaymentSession(ppBegun.session.id)
      await payment.updatePaymentSession({id:ppSess.id,currency_code:'usd',amount:150,data:ppSess.data,status:PaymentSessionStatus.ERROR})
      await db.query(`INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$2,$3)`,
        ['od02-pp','paypal-receipt:'+ppSess.id,JSON.stringify({status:'failed',safe_to_retry:true})])
      const paidAfterDecline=await create(declinedInv,'ocean_card')
      assert.equal((await notice(paidAfterDecline.ref)).status,'settled')
      console.info('PASS OD-02 legacy declined Ocean and retryable PayPal receipts permit unified cutover and posting')
    }

    // OD-03: an unpaid expired v1 intent on a previously paid deposit card never locks a subsequent balance card for the same custom order.
    {
      const staff={type:'staff' as const,id:'staff_admin',role:'admin' as const,is_superadmin:true}
      const od03Order=await createCustomDraft(rt,{actor:staff,body:{customer_email:'od03@example.test',title:'OD03 Ring',
        product_total_cents:30000,shipping_fee_cents:0}})
      const depositCard=await createCombinedPaymentCard(rt,{actor:staff,body:{customer_email:'od03@example.test',
        items:[{custom_order_id:od03Order.id,amount_cents:15000}]}})
      const depTarget={kind:'payment_card' as const,token:depositCard.access_token}
      const depPaid=await create(depTarget,'ocean_card')
      assert.equal((await notice(depPaid.ref)).status,'settled')
      // Insert a historical unpaid expired v1 intent on the already-paid deposit card (without recovery.retired=true).
      await db.query(`INSERT INTO d4u_custom_payment_intent(id,intent_no,target_type,payment_card_id,customer_id,customer_email,
        currency_code,amount_cents,payment_provider,payment_mode,payment_method,selected_order_ids_json,amount_overrides_json,
        order_versions_json,return_path,request_fingerprint,idempotency_key,payment_config_version,expires_at,raw_amount_cents,
        provider_session_id,gateway_session_json,status)
        VALUES ('od03_old','d4u_ci_od03','payment_card',$1,$2,'od03@example.test','usd',15000,'paypal_ppcp','partial','paypal_ppcp',
          $3::jsonb,'{}','{}','/','fp','od03_k',0,now()-interval '2 hours','{"value":"15000","precision":20}','PP_OLD_EXP','{"id":"PP_OLD_EXP"}','expired')`,
        [depositCard.id,depositCard.customer_id,JSON.stringify([od03Order.id])])
      const balanceCard=await createCombinedPaymentCard(rt,{actor:staff,body:{customer_email:'od03@example.test',
        items:[{custom_order_id:od03Order.id,amount_cents:15000}]}})
      const balTarget={kind:'payment_card' as const,token:balanceCard.access_token}
      const balPaid=await create(balTarget,'ocean_card')
      assert.equal((await notice(balPaid.ref)).status,'settled')
      console.info('PASS OD-03 paid deposit card expired v1 intent does not lock subsequent balance card')
    }

    // OD-04 & OD-08: US billing + international shipping Klarna/Afterpay allowed; PayPal invoice accepts 200-char name, company, and international postal punctuation.
    {
      const intlInv=await invoice()
      const intlMarket=await core.resolve({version:1,target:intlInv,market:{shipping_country:'ca',billing_country:'us'}})
      assert.ok(intlMarket.channels.includes('klarna'))
      assert.ok(intlMarket.channels.includes('afterpay'))
      const intlContact={email:"o'brien@example.test",
        shipping_address:{...address,first_name:'A'.repeat(40),last_name:'B'.repeat(40),country_code:'ca',province:'ON',postal_code:'M5V 3L9'},
        billing_address:{...address,country_code:'us',province:'WA',postal_code:'98101'}}
      const intlKlarna=await core.create({version:1,target:intlInv,contact:intlContact,target_revision:intlMarket.target_revision,
        amount_cents:intlMarket.amount_cents,currency_code:intlMarket.currency_code,channel:'klarna',platform:'web'},randomUUID())
      assert.equal(intlKlarna.status,'awaiting_customer')
      await core.cancel(intlKlarna.ref,intlKlarna.capability_token!)

      const ppInv=await invoice()
      const ppQ=await core.resolve({version:1,target:ppInv})
      const intlPpContact={email:'intl@example.test',shipping_address:{first_name:'Jürgen',last_name:"O'Brien",
        company:'Luxury Atelier',address_1:'10 High St',city:'Zürich',postal_code:'CH-8001',country_code:'ch',phone:'+41 44 555 01 23'}}
      const longPp=await core.create({version:1,target:ppInv,contact:intlPpContact as any,target_revision:ppQ.target_revision,
        amount_cents:ppQ.amount_cents,currency_code:ppQ.currency_code,channel:'paypal',platform:'web'},randomUUID())
      assert.equal(longPp.status,'awaiting_customer')
      await core.cancel(longPp.ref,longPp.capability_token!)
      console.info('PASS OD-04 US-billing intl-shipping Klarna and OD-08 PayPal invoice unified contact/company/intl-postal')
    }

    // OD-10: member cart merge retires leftover canceled/error native sessions on destination cart instead of skipping merge.
    {
      const memberCart=await cart(member)
      const memberColl=await native.collection(await native.cart(memberCart.cart_id))
      const staleSess=await payment.createPaymentSession(memberColl,{provider_id:'pp_system_default',amount:150,currency_code:'usd',data:{}})
      await payment.updatePaymentSession({id:staleSess.id,currency_code:'usd',amount:150,data:{},status:PaymentSessionStatus.CANCELED})
      const guestCart=await cart()
      const bound=await withMemberCartLock(member.id,async work=>(await memberCarts(work,container,member.id,[channel.id])).bind(guestCart.cart_id,[]))
      assert.equal(bound.merged,true)
      assert.equal(bound.cart_id,memberCart.cart_id)
      assert.equal((await payment.listPaymentSessions({payment_collection_id:memberColl})).length,0)
      console.info('PASS OD-10 member cart merge retires leftover terminal native sessions offline')
    }

    // WOO-01, WOO-02 & WOO-04: Woo App 80000 awaiting_clearing readback, rollback unpaid retirement vs protected 409, and PayPal _ppcp_paypal_order_id meta.
    {
      const wooRepo=new WooRepository(container,db,'UTC')
      // WOO-01: unified Klarna 80000 awaiting_clearing shows paid + oceanklarna/Klarna in Woo list/detail/status before capture.
      const wooKlarnaInv=await invoice()
      const wooKlarna=await create(wooKlarnaInv,'klarna')
      const wooKlarnaRow=await intent(db,wooKlarna.ref)
      assert.equal((await notice(wooKlarna.ref,'-1')).status,'awaiting_clearing')
      const wooKlarnaDetail=(await wooRepo.detail(wooKlarnaRow.target_display_ref)).order
      assert.equal(wooKlarnaDetail.status,'paid')
      assert.equal(wooKlarnaDetail.payment_method,'oceanpayment_klarana')
      assert.equal(wooKlarnaDetail.payment_method_title,'Klarna')
      assert.equal((await wooRepo.status([wooKlarnaRow.target_display_ref]))[wooKlarnaRow.target_display_ref].status,'paid')
      assert.ok((await wooRepo.list(listOptions({status:'paid'}))).orders.some(o=>String(o.id)===wooKlarnaRow.target_display_ref && o.payment_method==='oceanpayment_klarana'))

      // WOO-04: settled unified PayPal invoice exposes _ppcp_paypal_order_id in Woo meta_data alongside transaction_id.
      const wooPpInv=await invoice()
      const wooPp=await create(wooPpInv,'paypal')
      const wooPpRow=await intent(db,wooPp.ref)
      const wooPpPaid=await core.confirm({version:1,platform:'web',return_token:wooPp.return_token!,provider_order_id:wooPpRow.provider_session_id!})
      assert.equal(wooPpPaid.status,'settled')
      const wooPpSettled=await intent(db,wooPp.ref)
      const wooPpDetail=(await wooRepo.detail(wooPpRow.target_display_ref)).order
      assert.equal(wooPpDetail.status,'processing')
      assert.equal(wooPpDetail.transaction_id,wooPpSettled.provider_payment_id)
      assert.deepEqual(
        wooPpDetail.meta_data.find((m:{key:string;value:unknown})=>m.key==='_ppcp_paypal_order_id'),
        {key:'_ppcp_paypal_order_id',value:wooPpRow.provider_session_id}
      )

      // WOO-02: under UNIFIED_PAYMENT_INVOICE_ENABLED=false rollback, unpaid awaiting_customer and unissued created
      // unified intents retire cleanly so customer can switch/pay immediately, while awaiting_clearing / capturing / settled / evidence stay strictly blocked (409).
      const rbAwaiting=await create(await invoice(),'ocean_card')
      const rbAwaitingRec=await billFor(rbAwaiting.ref)
      const rbCreated=await create(await invoice(),'ocean_card')
      const rbCreatedRec=await billFor(rbCreated.ref)
      await db.query(`UPDATE d4u_payment_intent SET status='created',provider_session_id=NULL,action_ciphertext=NULL,
        gateway_session_json=NULL WHERE id=$1`,[rbCreated.ref])
      const rbProtectedRec=await billFor(wooKlarna.ref) // still awaiting_clearing!
      const prevInvFlag=process.env.UNIFIED_PAYMENT_INVOICE_ENABLED
      process.env.UNIFIED_PAYMENT_INVOICE_ENABLED='false'
      try {
        const switched=await changeInvoicePaymentMethod(container,rbAwaitingRec,{provider_id:'pp_oceanpayment_oceanpayment',payment_version:0})
        assert.equal(switched.invoice.status,'unpaid')
        assert.equal((await intent(db,rbAwaiting.ref)).status,'cancelled')
        const begun=await beginInvoicePayment(container,await invoiceRecord(String(rbAwaitingRec.display_id)),{
          provider_id:'pp_oceanpayment_oceanpayment',payment_version:switched.invoice.payment_choice.version,email:contact.email,shipping_address:address,same_address:true,
        },'8.8.8.8')
        assert.ok(begun.session?.id)

        const begunCreated=await beginInvoicePayment(container,rbCreatedRec,{
          provider_id:'pp_oceanpayment_oceanpayment',payment_version:0,email:contact.email,shipping_address:address,same_address:true,
        },'8.8.8.8')
        assert.ok(begunCreated.session?.id)
        assert.equal((await intent(db,rbCreated.ref)).status,'cancelled')

        // Protected awaiting_clearing invoice must stay strictly blocked with 409 CONFLICT!
        await assert.rejects(
          beginInvoicePayment(container,rbProtectedRec,{provider_id:'pp_oceanpayment_oceanpayment',payment_version:0,email:contact.email,shipping_address:address,same_address:true},'8.8.8.8'),
          (err:any)=>err?.type==='conflict' && /not been confirmed/.test(String(err?.message))
        )
        assert.equal((await intent(db,wooKlarna.ref)).status,'awaiting_clearing')
      } finally {
        process.env.UNIFIED_PAYMENT_INVOICE_ENABLED=prevInvFlag
      }
      // Clean up wooKlarna intent by settling it before rollback/reapply checks below.
      assert.equal((await notice(wooKlarna.ref)).status,'settled')
      console.info('PASS WOO-01 Klarna 80000 Woo readback, WOO-02 rollback unpaid retirement vs 409 fence, WOO-04 PayPal _ppcp_paypal_order_id')
    }

    assert.deepEqual(held,[])
    console.info('PASS PSP HTTP target locks free, zero refund requests')
    const total=await one('SELECT count(*) n FROM d4u_payment_intent')
    await migration('down')
    assert.equal((await one("SELECT to_regclass('d4u_payment_intent') AS active")).active,null)
    assert.equal(await core.cartStatus(editable.cart_id),null)
    assert.equal(await mutation(editable.cart_id),true)
    const legacyOnly=await invoice()
    assert.ok(legacyOnly.kind==='invoice')
    const unmigrated=await invoiceRecordByToken(legacyOnly.token)
    const mutable=await updateInvoiceContact(container,unmigrated,edit,'staff')
    assert.equal(mutable.invoice.status,'unpaid')
    assert.equal(mutable.invoice.email,edit.email)
    assert.equal((await invoiceAction(container,String(unmigrated.display_id),'staff','void')).invoice.status,'canceled')
    console.info('PASS Wave 2 pre-migration invoice read, edit and void')
    await migration('up')
    assert.equal((await one('SELECT count(*) n FROM d4u_payment_intent')).n,total.n)
    assert.equal((await intent(db,i.id)).status,'settled')
    console.info('PASS populated rollback and reapply preserve every intent')
    assert.equal(psp.requests.filter(url=>/refund/i.test(url)).length,0)
  } finally {
    delete process.env.PAID_RABBIT_PUBLISH_URL
    delete process.env.PAID_SMTP_HOST
    delete process.env.PAYMENT_ALERT_FEISHU_ENABLED
    smtp.createTransport=createTransport
    global.fetch=original
  }
}

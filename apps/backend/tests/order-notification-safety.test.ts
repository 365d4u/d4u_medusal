import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Modules } from '@medusajs/framework/utils'
import { fixture } from './customization-fixture'
import { nativeReadFixture } from './order-center-fixture'
import { database, seal, sha256 } from '../src/modules/payment-shared/security'
import { oceanInvoiceReference } from '../src/modules/payment-shared/invoice-reference'
import PayPal from '../src/modules/paypal/service'
import { WooRepository } from '../src/lib/woocommerce-repository'
import { plans, installmentProvider } from '../src/modules/oceanpayment/installments'
import { OceanKlarnaProvider, OceanAfterpayProvider } from '../src/modules/oceanpayment/service'
import { RESPONSE_FIELDS } from '../src/modules/oceanpayment/protocol'
import { enqueueInvoiceHolds } from '../src/lib/invoice-hold-email'
import { installmentMailStart } from '../src/lib/installment-customer-mail'
import { enqueueInstallmentNotices } from '../src/lib/klarna-notifications'
import { billProjection } from '../src/lib/payment-bills-sql'
import { recoverInstallmentInvoices } from '../src/lib/invoice-installment-recovery'
import { listEmailLog } from '../src/lib/email-management'
import { freezeCartContact, freezePaymentContact, receiptContact } from '../src/modules/payment-shared/payment-contact'
import { beginInvoicePayment, changeInvoicePaymentMethod, completeInvoicePayment, invoiceOrder, invoiceRecord, invoiceSharePath, invoiceView, updateInvoiceContact } from '../src/lib/invoices'
import { drainPaidNotifications, enqueuePaidOrder, paidPayload, reconcilePaidNotifications } from '../src/lib/paid-notifications'
import { recordCartSource, storefrontSource } from '../src/lib/storefront-order-source'
import { checkoutProducts, verifiedPaidEvent } from '../src/lib/website-order-alert'
import { websiteOrderReplay } from '../src/scripts/replay-website-order-alert'
import { resendKlarnaSuccess } from '../src/scripts/resend-klarna-success'
import { notificationTargets, saveInternalNotification } from '../src/lib/payment-notification-outbox'
import { drainInvoiceEmails, enqueueInvoiceEmail } from '../src/lib/invoice-email'
import { dispatchOrderEvents } from '../src/modules/customization/order-delivery'
import { reconcileOrderEvents, recordOrderEvents } from '../src/modules/customization/order-events'
import { orderSender } from '../src/adapters/order-event-targets'
import type { Row } from '../src/modules/customization/store'

async function setup(t:TestContext) {
  const {pg,rt}=await fixture()
  await nativeReadFixture(pg)
  const prev={...process.env}
  const url='postgres://'+randomUUID()
  Object.assign(process.env,{DATABASE_URL:url,BUSINESS_ENVIRONMENT:'test',STOREFRONT_URL:'https://testmedusa.365d4u.com',
    PAID_NOTIFICATIONS_ENABLED:'true',PAID_NOTIFICATIONS_START_AT:'2020-01-01T00:00:00Z',
    CUSTOMER_PAID_EMAIL_START_AT:'2020-01-01T00:00:00Z',PAYPAL_ENABLED:'true',OCEAN_ENABLED:'true',
    PAID_SMTP_HOST:'smtp.invalid',PAID_SMTP_USER:'fixture',PAID_SMTP_PASSWORD:'fixture',PAID_SMTP_FROM:'sender@example.test'})
  const pool=database(url)
  t.after(async()=>{process.env=prev;await pg.close();await pool.end()})
  await pg.exec(`ALTER TABLE d4u_content_record ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN updated_at timestamptz DEFAULT now();
    CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL`)
  t.mock.method(pool,'query',(q:string,args:any[])=>pg.query(q,args))
  const sent:Row[]=[]
  t.mock.method(require('nodemailer'),'createTransport',()=>({close(){},async sendMail(mail:Row){
    sent.push(mail);return {accepted:[mail.to],messageId:mail.messageId}
  }}))
  const logger={warn(_message:string){}}
  return {pg,rt,sent,logger}
}

async function heldInvoice(t:TestContext, provider:string, numbered=false) {
  const {pg,logger,sent}=await setup(t)
  const pool=database(process.env.DATABASE_URL!)
  delete process.env.CUSTOMER_PAID_EMAIL_START_AT
  Object.assign(process.env,{WOO_KLARNA_ACCOUNT:'acc',WOO_KLARNA_TERMINAL:'term',WOO_KLARNA_SECURE_CODE:'test-key',
    WOO_AFTERPAY_ACCOUNT:'acc',WOO_AFTERPAY_TERMINAL:'term',WOO_AFTERPAY_SECURE_CODE:'test-key',
    PAID_RABBIT_PUBLISH_URL:'https://medusa.365d4u.com/v1/order-paid-test',PAID_RABBIT_USER:'fixture',PAID_RABBIT_PASSWORD:'fixture'})
  t.mock.method(pool,'connect',async()=>({release(){},query:async(sql:string,args:any[])=>({...await pg.query(sql,args),command:sql})}))
  const requests:Row[]=[]
  t.mock.method(globalThis,'fetch',async(url:string,options:RequestInit)=>{
    assert.equal(url,process.env.PAID_RABBIT_PUBLISH_URL)
    const body=JSON.parse(String(options.body))
    requests.push(body)
    return Response.json({routed:true,message_id:body.properties.message_id})
  })
  const id='payses_test', trade='invoice-trade'
  const reference=numbered ? await oceanInvoiceReference(process.env.DATABASE_URL!,{number:'17',legacy:false},id) : id
  const binding={session_id:id,method:installmentProvider(provider)?.method??'Klarna',trade_id:trade,amount:'150.00',currency:'USD',
    ...(numbered && {order_number:reference})}
  const data={invoice_number:17,invoice_payment_version:1,mode:'installment',binding,seal:seal(binding,'test-secret')}
  const address={first_name:'Buyer',address_1:'<Main>',address_2:'Apt 2',city:'Boston',province:'MA',postal_code:'02108',country_code:'us',phone:'5550101'}
  const billing={...address,address_1:'Billing street',phone:'5550102'}
  await pg.exec(`ALTER TABLE payment_session ADD COLUMN amount numeric DEFAULT 150, ADD COLUMN currency_code text DEFAULT 'usd';
    ALTER TABLE d4u_storefront_checkout_attempt ADD COLUMN payment_session_id text, ADD COLUMN attempt_ref text;
    DELETE FROM payment; DELETE FROM capture;
    UPDATE payment_collection SET captured_amount=0,authorized_amount=0,status='not_paid' WHERE id='invoice'`)
  await pg.query("UPDATE payment_session SET id=$1,provider_id=$2,data=$3 WHERE id='ip'",[id,provider,data])
  await pg.query('UPDATE "order" SET metadata=$1 WHERE id=$2',[{is_invoice:true,is_crm_order:1},'bill'])
  await pg.query("UPDATE d4u_content_record SET payload=payload||$1::jsonb WHERE key='invoice:17'",
    [{payment_version:1,payment_provider:provider}])
  await freezePaymentContact(pg,{session_id:id,collection_id:'invoice',target_type:'invoice',target_id:'bill',
    provider_id:provider,payment_version:'1',customer_id:'cus_b',owner_email:'payer@example.test',
    amount:150,currency_code:'usd',email:'buyer@example.test',shipping_address:address,billing_address:billing})
  const collection:Row={id:'invoice',captured_amount:0,payments:[]}
  const order={id:'bill',display_id:17,email:'payer@example.test',customer_id:'cus_b',status:'pending',currency_code:'usd',
    metadata:{is_invoice:true,is_crm_order:1},created_at:'2026-12-19T09:00:00Z',total:150,items:[],payment_collections:[collection]}
  const scope={resolve:(name:string)=>name==='query'?{graph:async()=>({data:[structuredClone(order)]})}:logger}
  const tasks=async()=>(await pg.query<Row>(`SELECT payload FROM d4u_content_record WHERE key LIKE 'paid-notification:%' ORDER BY key`)).rows.map(r=>r.payload)
  return {pg,scope,sent,requests,tasks,data,id,trade,collection,reference}
}

for (const {method,id:provider} of plans) test('early unpaid '+method+' return keeps the staff bill unpaid without a receipt, payment, or notification', async t=>{
  const {pg,scope,tasks,requests,data,id,collection}=await heldInvoice(t,provider,true)
  await pg.exec('ALTER TABLE "order" ADD COLUMN billing_address_id text')
  await pg.query("UPDATE d4u_content_record SET payload=payload||$1::jsonb WHERE key='invoice:17'",
    [{payment_version:1,payment_provider:provider,token:'a'.repeat(64)}])
  const record=await invoiceRecord('17')
  const session={id,provider_id:provider,status:'pending',data}
  collection.payment_sessions=[session]
  const worker={resolve(name:string) {
    if(name===Modules.LOCKING) return {execute:async(_key:string,run:()=>Promise<any>)=>run()}
    if(name===Modules.PAYMENT) return {listPaymentSessions:async()=>[session]}
    return scope.resolve(name)
  }}
  const bill=async()=> (await pg.query<Row>(billProjection(true,false,false,false)+
    " SELECT status,captured::int,paid_at FROM bills WHERE number='17'",['test','',[]])).rows[0]
  assert.equal((await completeInvoicePayment(worker,record)).invoice.status,'unpaid')
  assert.equal((await bill()).status,'unpaid')
  assert.equal((await completeInvoicePayment(worker,record,'payment_return')).invoice.status,'unpaid')
  assert.deepEqual(await bill(),{status:'unpaid',captured:0,paid_at:null})
  await enqueueInvoiceHolds(pg)
  assert.deepEqual(await tasks(),[])
  assert.deepEqual(requests,[])
  assert.equal((await pg.query('SELECT 1 FROM d4u_payment_gateway_evidence')).rows.length,0)
  await pg.query("UPDATE payment_session SET status='canceled' WHERE id=$1",[id])
  assert.equal((await bill()).status,'failed')
})

async function installmentFixture(t:TestContext, numbered:boolean, plan:typeof plans[number]=plans[0]) {
  const {id:provider,method}=plan
  const fixture=await heldInvoice(t,provider,numbered)
  const {trade,reference}=fixture
  const Provider=method==='Klarna'?OceanKlarnaProvider:OceanAfterpayProvider
  const ocean=new Provider({},{database_url:process.env.DATABASE_URL!,session_secret:'test-secret',
    account:'unused',terminal:'unused',secure_code:'unused',environment:'production',storefront_url:'',backend_url:''})
  const notice=(status:string,extra:Row={})=>{
    const fields:Row={account:'acc',terminal:'term',methods:method,response_type:'1',notice_type:'transaction',
      order_number:reference,order_amount:'150.0',order_currency:'USD',payment_authType:'1',payment_status:status,
      payment_details:'80000:Transaction Approved',payment_id:trade,...extra}
    fields.signValue=sha256(RESPONSE_FIELDS.map(k=>fields[k]??'').join('')+'test-key')
    return ocean.getWebhookActionAndData({data:fields,headers:{},rawData:''})
  }
  return {...fixture,ocean,notice,provider}
}

test('enqueueInstallmentNotices excludes canceled and completed invoices with Medusa order_status_enum',async t=>{
  const {pg,notice,tasks}=await installmentFixture(t,true)
  // Keep the approval for the scheduled scan instead of queuing it from the webhook.
  process.env.PAID_NOTIFICATIONS_ENABLED='false'
  await notice('-1')
  process.env.PAID_NOTIFICATIONS_ENABLED='true'
  await pg.exec(`CREATE TYPE order_status_enum AS ENUM ('pending','completed','draft','archived','canceled','requires_action');
    ALTER TABLE "order" ALTER COLUMN status DROP DEFAULT,
      ALTER COLUMN status TYPE order_status_enum USING status::order_status_enum`)
  for (const status of ['canceled','completed','pending']) {
    await pg.query(`UPDATE "order" SET status=$1 WHERE id='bill'`,[status])
    await enqueueInstallmentNotices(pg)
    assert.deepEqual((await tasks()).map(p=>p.channel),status==='pending'?['klarna_approved_email']:[],status)
  }
})

for (const plan of plans) for (const numbered of [false,true]) for (const approved of [false,true]) test('verified '+plan.method+' '+(approved?'approval':'hold')+
  ' then capture sends one success email and one paid event ('+(numbered?'invoice number':'legacy session')+')',async t=>{
  const {pg,scope,sent,requests,tasks,data,id,trade,collection,ocean,notice,provider}=await installmentFixture(t,numbered,plan)
  const woo=new WooRepository(scope,pg,'UTC')
  assert.equal((await woo.status(['17']))['17'].status,'pending')
  // Pin this fixture before the simulated capture. The store-wide switch is off.
  const start=await installmentMailStart(pg,'test')
  await pg.query("UPDATE d4u_content_record SET payload=$1 WHERE key='installment-customer-mail-start:test'",
    [{start_at:'2026-12-19T00:00:00Z'}])
  assert.equal(await installmentMailStart(pg,'test'),Date.parse('2026-12-19T00:00:00Z'))
  assert.ok(Number.isFinite(start))
  const pending=()=>notice('-1',approved?{}:{payment_details:'Pending review'})
  await enqueueInvoiceHolds(pg)
  assert.deepEqual(await tasks(),[])
  await assert.rejects(notice('1',{payment_id:'wrong'}),/mismatch/)
  await assert.rejects(notice('1',{response_type:'0'}),/mismatch/)
  await assert.rejects(notice('1',{order_amount:'1.00'}),/does not match/)
  assert.equal((await pending()).action,'not_supported')
  assert.equal((await ocean.getPaymentStatus({data})).status,'pending')
  assert.deepEqual((await tasks()).map(p=>p.channel),[approved?plan.method.toLowerCase()+'_approved_email':'on_hold_email'])
  await pending()
  const [summary]=await woo.summaries(['17'])
  assert.equal(summary.status,approved?'paid':'pending')
  assert.equal(summary.paid_at,null)
  await reconcilePaidNotifications(scope)
  assert.deepEqual(sent.map(m=>[m.to,m.subject]),[['zsc@365d4u.top',approved?'Order Pay Success#17':'Order On Hold#17']])
  assert.doesNotMatch(sent[0].html,/payment received|<Main>/i)
  assert.match(sent[0].html,new RegExp(plan.method,'i'))
  assert.equal(requests.length,0)
  assert.equal((await pg.query('SELECT * FROM d4u_payment_gateway_evidence')).rows.length,0)
  assert.equal((await listEmailLog({})).emails[0].type,approved?plan.method+' approved - internal':'Payment on hold - internal')
  for (let i=0;i<2;i++) assert.equal((await notice('1')).action,'captured')
  await notice('-1')
  assert.equal((await ocean.getPaymentStatus({data})).status,'captured')
  const authorization=await ocean.authorizePayment({data})
  assert.equal(authorization.data?.ocean_payment_id,trade)
  assert.equal((await pg.query('SELECT * FROM d4u_payment_gateway_evidence')).rows.length,1)
  // Medusa has not posted the full native capture yet.
  await enqueuePaidOrder(scope,'bill')
  assert.equal((await tasks()).length,1)
  const capturedAt='2026-12-20T06:00:17Z'
  await pg.query(`INSERT INTO payment(id,payment_collection_id,payment_session_id,provider_id,captured_at,data,amount)
    VALUES ('confirmed','invoice',$1,$2,$3,$4,150)`,[id,provider,capturedAt,authorization.data])
  await pg.exec(`INSERT INTO capture VALUES ('full','confirmed',150);
    UPDATE payment_collection SET captured_amount=150,authorized_amount=150,status='completed' WHERE id='invoice'`)
  const [full]=await woo.summaries(['17'])
  assert.equal(full.status,'paid')
  assert.equal(new Date(full.paid_at).toISOString(),new Date(capturedAt).toISOString())
  collection.captured_amount=150
  collection.payments=[{provider_id:provider,payment_session_id:id,captured_at:capturedAt,amount:150,data:authorization.data}]
  await enqueuePaidOrder(scope,'bill')
  await enqueuePaidOrder(scope,'bill')
  // Simulate a missed enqueue before any delivery. The scheduled scan must recover it.
  if (!numbered) await pg.query("DELETE FROM d4u_content_record WHERE payload->>'channel'='customer_email' AND payload->>'state'='pending'")
  await reconcilePaidNotifications(scope)
  await reconcilePaidNotifications(scope)
  if (approved) {
    await notice('0')
    await reconcilePaidNotifications(scope)
    assert.deepEqual(sent.filter(m=>m.to==='zsc@365d4u.top').map(m=>m.subject),['Order Pay Success#17'])
    assert.match(sent[0].html,/Capture is pending/)
    assert.doesNotMatch(sent[0].html,/had been paid/)
    const settled=(await tasks()).find(m=>m.channel==='email')
    assert.equal(settled?.state,'suppressed')
    assert.equal(sent[0].html.split('</h1>')[1],settled.email_body.html.split('</h1>')[1])
  } else {
    assert.deepEqual(sent.filter(m=>m.to==='zsc@365d4u.top').map(m=>m.subject),['Order On Hold#17','Order Pay Success#17'])
    assert.match(sent[1].html, /Your Order 17 had been paid, and changed to processing/)
    assert.notEqual(sent[0].messageId,sent[1].messageId)
  }
  const success=sent[approved?0:1].html
  assert.match(success, /buyer@example\.test<br>Buyer/)
  assert.match(success, />\$150\.00<\/td>/)
  assert.match(success, /Shipping Address:<\/th>\s*<td[^>]*>Buyer<br>&lt;Main&gt;<br>Apt 2<br>Boston,MA,US<br>02108<\/td>/)
  assert.match(success, /Billing Address:<\/th>\s*<td[^>]*>Buyer<br>Billing street<br>Apt 2<br>Boston,MA,US<br>02108<\/td>/)
  assert.match(success, /Shipping Phone:<\/th>\s*<td[^>]*>5550101<\/td>/)
  assert.match(success, /Billing Phone:<\/th>\s*<td[^>]*>5550102<\/td>/)
  assert.match(success, /Source:<\/th>\s*<td[^>]*>CRM<\/td>/)
  assert.equal(requests.length,1)
  assert.equal(requests[0].routing_key,'order_paid_test')
  const body=JSON.parse(requests[0].payload)
  assert.equal(body.method,plan.woo)
  assert.equal(body.email,'buyer@example.test')
  assert.equal(body.shipping.phone,'5550101')
  assert.equal(body.source_type,'CRM')
  assert.equal(body.order_kind,'invoice')
  assert.equal(body.website_order,undefined)
  assert.equal(body.ocean_transaction_id,trade)
  assert.equal(body.crm_payment_evidence.row.date_paid_gmt,'2026-12-20T06:00:17+00:00')
  assert.equal(body.crm_payment_evidence.row.order_id,'17')
  const customer=sent.filter(m=>m.to!=='zsc@365d4u.top')
  assert.deepEqual(customer.map(m=>m.to),['buyer@example.test'])
  assert.equal(customer[0].subject,'Your 365D4U order has been received!')
  assert.match(customer[0].text,new RegExp(plan.method))
  assert.match(customer[0].text,/Payment Confirmed/)
  assert.doesNotMatch(customer[0].text,/retry payment|payit|Capture is pending/i)
  assert.equal(customer[0].attachments[0].filename,'invoice-17.pdf')
  assert.deepEqual((await tasks()).map(p=>p.state).sort(),approved?['sent','sent','sent','suppressed']:['sent','sent','sent','sent'])
  assert.equal((await tasks()).filter(m=>m.channel==='customer_email'&&m.state==='sent').length,1)
})

test('Klarna approval uses the configured internal success template while failure stays separate',async t=>{
  const {pg,scope,sent,notice}=await installmentFixture(t,true)
  await pg.query("INSERT INTO d4u_content_record(id,key,payload) VALUES ('template','settings:email-templates',$1)",
    [{templates:[{id:'paid_notification',subject:'Success {{ORDER_ID}}',html:'<header>{{AMOUNT}} {{EMAIL}}</header>{{CONTENT}}'}]}])
  await notice('-1')
  await reconcilePaidNotifications(scope)
  await notice('0')
  await reconcilePaidNotifications(scope)
  assert.deepEqual(sent.map(m=>m.subject),['Success 17','Order Pay Failed#17'])
  assert.match(sent[0].html, /^<header>USD 150\.00 buyer@example\.test<\/header>/)
  assert.match(sent[0].html, /Shipping Address:/)
  assert.doesNotMatch(sent[1].html, /Shipping Address:|Billing street|<header>/)
})

test('operator can correct one old short Klarna mail once using only its suppressed internal email',async t=>{
  const {pg,scope,sent,requests,tasks,data,id,collection,ocean,notice,provider}=await installmentFixture(t,true)
  await installmentMailStart(pg,'test')
  await pg.query("UPDATE d4u_content_record SET payload=$1 WHERE key='installment-customer-mail-start:test'",
    [{start_at:'2026-12-21T00:00:00Z'}])
  await notice('-1')
  await reconcilePaidNotifications(scope)
  await assert.rejects(resendKlarnaSuccess(pg,'17','send-internal'),/fully captured/)
  await notice('1')
  const authorization=await ocean.authorizePayment({data})
  const capturedAt='2026-12-20T06:00:17Z'
  await pg.query(`INSERT INTO payment(id,payment_collection_id,payment_session_id,provider_id,captured_at,data,amount)
    VALUES ('confirmed','invoice',$1,$2,$3,$4,150)`,[id,provider,capturedAt,authorization.data])
  await pg.exec(`INSERT INTO capture VALUES ('full','confirmed',150);
    UPDATE payment_collection SET captured_amount=150,authorized_amount=150,status='completed' WHERE id='invoice'`)
  collection.captured_amount=150
  collection.payments=[{provider_id:provider,payment_session_id:id,captured_at:capturedAt,amount:150,data:authorization.data}]
  await enqueuePaidOrder(scope,'bill')
  await reconcilePaidNotifications(scope)
  await assert.rejects(resendKlarnaSuccess(pg,'17','send-internal'),/short approval/)
  // Reproduce an approval sent by the old template, without editing the captured success mail.
  await pg.query(`UPDATE d4u_content_record SET payload=jsonb_set(payload,'{email_body,html}',$1::jsonb)
    WHERE payload->>'channel'='klarna_approved_email'`,[JSON.stringify('<h2>Klarna payment approved</h2>')])
  await assert.rejects(resendKlarnaSuccess(pg,'17,18','send-internal'),/One order/)
  await pg.exec("UPDATE payment_collection SET refunded_amount=1 WHERE id='invoice'")
  await assert.rejects(resendKlarnaSuccess(pg,'17','send-internal'),/fully captured/)
  await pg.exec("UPDATE payment_collection SET refunded_amount=0 WHERE id='invoice'")
  const original=await tasks()
  assert.equal((await resendKlarnaSuccess(pg,'17','preview')).state,'eligible')
  assert.equal(sent.length,1)
  const rejection=t.mock.method(require('nodemailer'),'createTransport',()=>({
    close(){}, async sendMail(){throw Object.assign(new Error('definite rejection'),{responseCode:451})}
  }))
  await assert.rejects(resendKlarnaSuccess(pg,'17','send-internal'),/SMTP_RECIPIENT_REJECTED/)
  assert.equal((await resendKlarnaSuccess(pg,'17','preview')).state,'eligible')
  rejection.mock.restore()
  const results=await Promise.allSettled([resendKlarnaSuccess(pg,'17','send-internal'),resendKlarnaSuccess(pg,'17','send-internal')])
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  await assert.rejects(resendKlarnaSuccess(pg,'17','send-internal'),/already claimed/)
  assert.equal((await resendKlarnaSuccess(pg,'17','preview')).state,'sent')
  assert.deepEqual(await tasks(),original)
  assert.equal(requests.length,1)
  assert.equal(sent.length,2)
  assert.equal(sent[1].to,sent[0].to)
  assert.equal(sent[1].subject,'Order Pay Success#17')
  assert.equal(sent[1].html,original.find(m=>m.channel==='email').email_body.html)
  assert.match(sent[1].html,/Shipping Address:/)
  assert.notEqual(sent[0].messageId,sent[1].messageId)
  const audit=(await pg.query<Row>("SELECT payload FROM d4u_content_record WHERE key LIKE 'klarna-mail-correction:%'")).rows
  assert.equal(audit.length,1)
  assert.equal(audit[0].payload.receipt.accepted,true)
  assert.equal(audit[0].payload.state,'sent')
})

for (const plan of plans) for (const outcome of ['declined','canceled','early decline','decline before mail','pre-upgrade approval']) test(plan.method+' '+outcome+' only alerts once after approval',async t=>{
  const {pg,scope,sent,requests,tasks,id,notice}=await installmentFixture(t,true,plan)
  const woo=new WooRepository(scope,pg,'UTC')
  const link={display_id:17,token:'a'.repeat(64)}
  await pg.query("UPDATE d4u_content_record SET payload=payload||$1::jsonb WHERE key='invoice:17'",[link])
  await pg.exec('ALTER TABLE "order" ADD COLUMN billing_address_id text')
  const bill=async()=> (await pg.query<Row>(billProjection(true,false,false,false)+
    " SELECT status,captured::int,paid_at FROM bills WHERE number='17'",['test','',[]])).rows[0]
  if (outcome!=='early decline') {
    await notice('-1',{payment_details:'80000'})
    await notice('-1',{payment_details:'Pending'})
    assert.deepEqual(await bill(),{status:'approved',captured:0,paid_at:null})
    assert.equal((await woo.status(['17']))['17'].status,'paid')
    if (outcome!=='decline before mail') await reconcilePaidNotifications(scope)
    if (outcome==='pre-upgrade approval') await pg.query("DELETE FROM d4u_content_record WHERE key=$1",[plan.method.toLowerCase()+'-approval:'+id])
  }
  if (outcome==='canceled') await pg.query("UPDATE payment_session SET status='canceled' WHERE id=$1",[id])
  else {
    await notice('0')
    await notice('0')
    await notice('-1')
  }
  await reconcilePaidNotifications(scope)
  await reconcilePaidNotifications(scope)
  assert.deepEqual(await bill(),{status:'failed',captured:0,paid_at:null})
  assert.notEqual((await woo.status(['17']))['17'].status,'paid')
  assert.equal(requests.length,0)
  assert.equal((await pg.query('SELECT 1 FROM d4u_payment_gateway_evidence')).rows.length,0)
  if (outcome==='early decline') {
    assert.deepEqual(await tasks(),[])
    assert.deepEqual(sent,[])
  } else {
    const staff=sent.filter(m=>m.to==='zsc@365d4u.top')
    assert.deepEqual(staff.map(m=>m.subject),outcome==='decline before mail'?['Order Pay Failed#17']:
      ['Order Pay Success#17','Order Pay Failed#17'])
    assert.equal((await tasks()).filter(m=>m.channel===plan.method.toLowerCase()+'_failed_email').length,1)
    assert.match(staff.at(-1)!.html,/after approval/)
    const customer=sent.filter(m=>m.to!=='zsc@365d4u.top')
    assert.deepEqual(customer.map(m=>m.to),['buyer@example.test'])
    assert.ok(customer[0].html.includes('href="'+process.env.STOREFRONT_URL+invoiceSharePath(link)+'"'))
    assert.ok(customer[0].text.includes(process.env.STOREFRONT_URL+invoiceSharePath(link)))
    assert.ok(customer[0].text.includes(plan.method))
    assert.doesNotMatch(customer[0].html,/payses_test|invoice-trade|Payment Confirmed|Pause fulfillment/)
    const retry=(await tasks()).find(v=>v.channel==='customer_installment_failed')
    assert.equal(retry.state,'sent')
    assert.doesNotMatch(JSON.stringify(retry),/wc_order_|\/payit\//)
    assert.equal((await listEmailLog({})).emails.some((m:Row)=>m.type==='Installment retry - customer'),true)
    assert.equal((await listEmailLog({})).emails.some((m:Row)=>m.type===plan.method+' failed - internal'),true)
  }
})

for (const issue of ['missing email','before activation']) test('skip customer retry for '+issue,async t=>{
  const {pg,scope,sent,tasks,notice}=await installmentFixture(t,true)
  await pg.query("UPDATE d4u_content_record SET payload=payload||$1::jsonb WHERE key='invoice:17'",[{token:'a'.repeat(64)}])
  await notice('-1')
  if (issue==='missing email') await pg.exec("UPDATE d4u_payment_contact SET contact_json=contact_json-'email'")
  else await pg.exec("UPDATE d4u_content_record SET created_at='2021-01-01' WHERE key LIKE 'klarna-approval:%'")
  await notice('0')
  await reconcilePaidNotifications(scope)
  const retry=(await tasks()).find(m=>m.channel==='customer_installment_failed')
  assert.equal(retry?.state,issue==='missing email'?'skipped':undefined)
  assert.deepEqual(sent.map(m=>m.subject),['Order Pay Failed#17'])
})

for (const change of ['paid','new method','payer changed','order canceled','capture callback','amount changed']) {
  test('queued customer retry is suppressed after '+change,async t=>{
    const {pg,scope,sent,tasks,notice}=await installmentFixture(t,true)
    await pg.query("UPDATE d4u_content_record SET payload=payload||$1::jsonb WHERE key='invoice:17'",[{token:'a'.repeat(64)}])
    await notice('-1')
    await notice('0')
    const retry=async()=>(await tasks()).find(m=>m.channel==='customer_installment_failed')
    assert.equal((await retry()).state,'pending')
    if (change==='paid') await pg.exec("UPDATE payment_collection SET captured_amount=150 WHERE id='invoice'")
    if (change==='new method') await pg.query("UPDATE d4u_content_record SET payload=payload||$1::jsonb WHERE key='invoice:17'",
      [{payment_version:2,payment_provider:'pp_paypal_paypal'}])
    if (change==='payer changed') await pg.query("UPDATE d4u_payment_contact SET contact_json=contact_json||$1::jsonb",
      [{email:'different@example.test'}])
    if (change==='order canceled') await pg.exec(`UPDATE "order" SET status='canceled' WHERE id='bill'`)
    if (change==='capture callback') await notice('1')
    if (change==='amount changed') await pg.query("UPDATE d4u_content_record SET payload=payload||$1::jsonb WHERE key='invoice:17'",
      [{amount:'149.99'}])
    await drainPaidNotifications(scope)
    assert.equal((await retry()).state,'suppressed')
    assert.equal((await retry()).last_error,'RETRY_NO_LONGER_VALID')
    assert.deepEqual(sent.filter(m=>m.to!=='zsc@365d4u.top'),[])
  })
}

async function cartInstallmentFixture(t:TestContext,plan:typeof plans[number]) {
  const fixture=await installmentFixture(t,false,plan)
  const {pg,data,id}=fixture
  const binding={...data.binding,attempt_ref:'chk_cart'}
  await pg.exec(`ALTER TABLE d4u_storefront_checkout_attempt ADD COLUMN id text, ADD COLUMN state text, ADD COLUMN created_at timestamptz DEFAULT now(),
    ADD COLUMN expires_at timestamptz DEFAULT now(), ADD COLUMN gateway_binding jsonb,
    ADD COLUMN action_ciphertext text, ADD COLUMN failure_code text, ADD COLUMN recovery_status text,
    ADD COLUMN provider_id text, ADD COLUMN cart_revision text DEFAULT '1', ADD COLUMN customer_id text,
    ADD COLUMN deleted_at timestamptz;
    CREATE TEMP TABLE cart(id text,customer_id text,email text,completed_at timestamptz,deleted_at timestamptz);
    INSERT INTO cart (id,email) VALUES ('cart','buyer@example.test');
    CREATE TEMP TABLE IF NOT EXISTS product(id text);
    CREATE TEMP TABLE d4u_catalog_sale_hold(attempt_id text,product_id text,status text,expires_at timestamptz,updated_at timestamptz,deleted_at timestamptz);
    INSERT INTO d4u_storefront_checkout_attempt(id,cart_id,payment_collection_id,payment_session_id,
      attempt_ref,state,recovery_status) VALUES ('test','cart','invoice','payses_test','chk_cart','verifying','pending');
    UPDATE d4u_payment_contact SET target_type='cart',target_id='cart',
      contact_json=contact_json||'{"customer_id":null,"owner_email":"buyer@example.test"}'::jsonb WHERE session_id='payses_test'`)
  await pg.query('UPDATE d4u_storefront_checkout_attempt SET provider_id=$1',[plan.id])
  await pg.query('UPDATE payment_session SET data=$1 WHERE id=$2',
    [{mode:'installment',binding,seal:seal(binding,'test-secret')},id])
  return {...fixture,binding}
}

for (const plan of plans) test(plan.method+' cart receipt waits until checkout has posted full payment',async t=>{
  const {pg,id,scope,sent,tasks,notice,trade,binding,provider}=await cartInstallmentFixture(t,plan)
  await notice('-1')
  assert.ok((await pg.query("SELECT 1 FROM d4u_storefront_checkout_attempt WHERE expires_at>now()+interval '5 hours 59 minutes'")).rows.length)
  assert.deepEqual(await tasks(),[])
  assert.equal((await notice('1')).action,'captured')
  assert.deepEqual(await tasks(),[])
  const captured_at=new Date().toISOString()
  const data={ocean_payment_id:trade,binding}
  await pg.query(`INSERT INTO payment(id,payment_collection_id,payment_session_id,provider_id,captured_at,data,amount)
    VALUES ('posted','invoice',$1,$2,$3,$4,150)`,[id,provider,captured_at,data])
  await pg.exec(`DELETE FROM d4u_content_record WHERE key='invoice:17';
    UPDATE "order" SET email='buyer@example.test',customer_id=null,metadata='{}' WHERE id='bill';
    INSERT INTO order_cart VALUES ('bill','cart');
    UPDATE d4u_storefront_checkout_attempt SET state='completed',order_id='bill';
    INSERT INTO capture VALUES ('captured','posted',150);
    UPDATE payment_collection SET captured_amount=150,authorized_amount=150,status='completed' WHERE id='invoice'`)
  const payment={provider_id:provider,payment_session_id:id,amount:150,captured_at,data}
  const order={id:'bill',display_id:17,email:'buyer@example.test',customer_id:null,total:150,metadata:{},
    currency_code:'usd',created_at:captured_at,status:'pending',items:[{title:'Chain',quantity:1,unit_price:150}],
    payment_collections:[{id:'invoice',captured_amount:150,payments:[payment]}]}
  const context={resolve:(name:string)=>name==='query'?{graph:async()=>({data:[structuredClone(order)]})}:scope.resolve(name)}
  await reconcilePaidNotifications(context)
  await reconcilePaidNotifications(context)
  const customer=sent.filter(m=>m.to==='buyer@example.test')
  assert.equal(customer.length,1)
  assert.match(customer[0].text,/Payment Confirmed/)
  assert.equal(customer[0].attachments[0].filename,'invoice-17.pdf')
})

for (const plan of plans) for (const outcome of ['failed','canceled']) test(plan.method+' cart '+outcome+' returns only the shopper to checkout',async t=>{
  const {pg,id,scope,sent,requests,tasks,notice}=await cartInstallmentFixture(t,plan)
  await notice('-1')
  assert.deepEqual(await tasks(),[])
  if(outcome==='failed') await notice('0',{payment_details:'Declined'})
  else await pg.exec(`UPDATE payment_session SET status='canceled' WHERE id='payses_test';
    UPDATE d4u_storefront_checkout_attempt SET state='cancelled'`)
  await reconcilePaidNotifications(scope)
  await reconcilePaidNotifications(scope)
  assert.deepEqual(sent.filter(m=>m.to==='zsc@365d4u.top').map(m=>m.subject),['Checkout Pay Failed#'+id])
  const customer=sent.filter(m=>m.to!=='zsc@365d4u.top')
  assert.deepEqual(customer.map(m=>m.to),['buyer@example.test'])
  assert.ok(customer[0].html.includes('href="'+process.env.STOREFRONT_URL+'/checkout"'))
  assert.match(customer[0].text,/same browser/)
  assert.doesNotMatch(customer[0].text,/payses_|chk_cart|invoice-trade|wc_order_|Payment Confirmed/)
  assert.equal(requests.length,0)
})

test('a cart used by a different payer cannot send the previous payer a retry link',async t=>{
  const {pg,scope,sent,tasks,notice}=await cartInstallmentFixture(t,plans[1])
  await notice('-1')
  await notice('0')
  await pg.exec("UPDATE cart SET email='different@example.test'")
  await drainPaidNotifications(scope)
  assert.equal((await tasks()).find(m=>m.channel==='customer_installment_failed').state,'suppressed')
  assert.deepEqual(sent.filter(m=>m.to!=='zsc@365d4u.top'),[])
})

test('storefront traffic uses Woo categories without accepting arbitrary labels',()=>{
  assert.equal(storefrontSource({}),'typein')
  assert.equal(storefrontSource({first_touch:{referrer:'https://www.365d4u.com/shop'}}),'typein')
  assert.equal(storefrontSource({last_touch:{referrer:'invalid'}}),'typein')
  assert.equal(storefrontSource({first_touch:{referrer:'https://www.google.co.uk/'}}),'organic')
  assert.equal(storefrontSource({last_touch:{referrer:'https://www.google.com.evil.example/'}}),'referral')
  assert.equal(storefrontSource({last_touch:{referrer:'https://social.example/'}}),'referral')
  assert.equal(storefrontSource({last_touch:{gclid:'click',referrer:'https://www.google.com/'}}),'utm')
  assert.equal(storefrontSource({first_touch:{utm_source:'CRM'}}),'utm')
  assert.equal(storefrontSource({first_touch:{utm_id:'campaign'}}),'utm')
  assert.equal(storefrontSource({first_touch:{utm_id:'campaign'},last_touch:{landing_page:'/cart'}}),'utm')
  assert.equal(storefrontSource({first_touch:{utm_source:'initial'},last_touch:{referrer:'https://other.example/'}}),'referral')
})

test('organic cart attribution survives Apple Pay and reaches the standard order queue once',async t=>{
  const {pg,scope,requests}=await heldInvoice(t,'pp_oceanpayment-klarna_oceanpayment')
  await pg.exec(`CREATE TEMP TABLE cart(id text PRIMARY KEY,metadata jsonb,updated_at timestamptz,completed_at timestamptz,deleted_at timestamptz);
    CREATE TEMP TABLE d4u_attribution_record(entity_type text,entity_id text,first_touch_json jsonb,last_touch_json jsonb);
    INSERT INTO cart(id,metadata) VALUES ('shop','{"checkout_note":"gift"}'), ('direct',null),
      ('campaign','{"d4u_attribution_v1":{"last_touch":{"utm_campaign":"sale"}}}');
    INSERT INTO cart(id,completed_at) VALUES ('closed',now());
    INSERT INTO d4u_attribution_record VALUES ('cart','shop','{"landing_page":"/"}','{"referrer":"https://www.google.com/"}'),
      ('customer','shop',null,'{"utm_source":"elsewhere"}')`)
  const resolveCart = () => ({async updateCarts(selector,patch) {
    assert.equal(selector.completed_at,null)
    await pg.query("UPDATE cart SET metadata=coalesce(metadata,'{}'::jsonb)||$2::jsonb,updated_at=now() WHERE id=$1",
      [selector.id,JSON.stringify(patch.metadata)])
  }} as any)
  for (const id of ['shop','direct','campaign','closed']) await recordCartSource(pg,id,'session-'+id,resolveCart)
  const carts=async()=> (await pg.query<Row>('SELECT id,metadata,updated_at::text FROM cart ORDER BY id')).rows
  const initial=await carts()
  assert.deepEqual(initial.map(r=>r.metadata?._wc_order_attribution_source_type),['utm',undefined,'typein','organic'])
  await recordCartSource(pg,'shop','session-shop',resolveCart)
  assert.deepEqual(await carts(),initial)
  await freezePaymentContact(pg,{session_id:'session-shop',collection_id:'pc',target_type:'cart',target_id:'shop',
    provider_id:'pp_oceanpayment-applepay_oceanpayment',payment_version:initial[3].updated_at,amount:399,currency_code:'usd',
    email:'buyer@example.test',shipping_address:{},billing_address:{}})
  await pg.exec(`UPDATE d4u_attribution_record SET last_touch_json='{"utm_source":"later"}' WHERE entity_type='cart'`)
  await recordCartSource(pg,'shop','session-shop',resolveCart)
  assert.deepEqual(await carts(),initial)
  const metadata=initial[3].metadata
  assert.deepEqual(metadata,{checkout_note:'gift',_wc_order_attribution_source_type:'organic'})
  // Medusa complete-cart copies cart.metadata into the new order.
  const payload=paidPayload({display_id:10001,total:399,metadata,created_at:'2026-12-21T17:23:46Z'},
    {provider_id:'pp_oceanpayment-applepay_oceanpayment',data:{ocean_payment_id:'sample'},captured_at:'2026-12-21T17:23:46Z'})!
  for (let i=0;i<2;i++) {
    await saveInternalNotification(pg,notificationTargets(),'ordinary',{channel:'queue',order_no:payload.order_no,payload})
    await drainPaidNotifications(scope)
  }
  assert.equal(requests.length,1)
  const body=JSON.parse(requests[0].payload)
  assert.equal(body.source_type,'organic')
  assert.equal(body.order_kind,'standard')
  assert.equal(body.method,'oceanapplepay')
  assert.doesNotMatch(requests[0].payload,/google|referrer/)
})

test('website bell requires a verified cart, eligible product and settled ledger',()=>{
  const image='https://img.3654u.top/c365/2026/chain.jpg'
  const product={product_id:'prod',title:'Chain',quantity:1,thumbnail:image}
  const order={items:[product,{...product,metadata:{payment_stage:'j2'}},
    {...product,title:'Deposit',metadata:{'pa_payment-type':'deposit'},thumbnail:'https://example.com/private'},
    {title:'Fee',quantity:1},{...product,quantity:0}]}
  const website_order=checkoutProducts(order,'cart')
  assert.deepEqual(website_order,{checkout:'cart',products:['Chain','Deposit'],thumbnails:[image,null]})
  for(const target of [undefined,'invoice','payment_card']) assert.equal(checkoutProducts(order,target),undefined)
  for(const metadata of [{is_invoice:true},{is_crm_order:1},{is_respond_order:1},{_payment_stage:'balance'},
    {_payment_link_token:'x'},{_cus365d_fee_id:2},{woo_mobile_staff_id:'x'},{woo_compat:true},{invoice_created_by:'x'},
    ...['admin','rest-api','mobile_app','CRM','Respond','payment_link'].map(v=>({_wc_order_attribution_source_type:v}))])
    assert.equal(checkoutProducts({...order,metadata},'cart'),undefined)
  assert.equal(checkoutProducts({items:[{...product,metadata:{payment_stage:'j3'}}]},'cart'),undefined)
  const payload={website_order,order_no:'1',amount:399,crm_payment_evidence:{row:{currency:'USD'}}}
  const row={order_kind:'standard',order_status:'active',priced:true,payment_status:'settled',refund_status:'none',
    display_id:'1',currency_code:'usd',total:39900,minor_digits:2,reasons:[]}
  assert.deepEqual(verifiedPaidEvent(payload,row).website_order,website_order)
  for(const change of [{order_kind:'invoice'},{order_status:'cancelled'},{payment_status:'partial'},
    {refund_status:'partial'},{busy_id:'refund'},{reasons:['NATIVE_LEDGER']},{total:40000},{currency_code:'eur'}]){
    const event=verifiedPaidEvent(payload,{...row,...change})
    assert.equal(event.website_order,undefined)
    assert.equal(event.amount,399)
  }
})

test('only one normal queue message, then a separate CRM-only envelope for a confirmed old checkout',async t=>{
  const {pg,scope,requests,sent}=await heldInvoice(t,'pp_oceanpayment-klarna_oceanpayment')
  const provider_id='pp_oceanpayment-applepay_oceanpayment'
  const address={first_name:'Example',address_1:'Example street',city:'Seattle',country_code:'us',phone:'123'}
  await pg.exec(`INSERT INTO order_cart VALUES ('ordinary','cart');
    INSERT INTO payment(id,payment_collection_id,payment_session_id,provider_id,captured_at,data)
      VALUES ('p','pc','ps','pp_oceanpayment-applepay_oceanpayment',now(),'{"ocean_payment_id":"sample"}');
    INSERT INTO capture VALUES ('cap','p',399);
    UPDATE payment_session SET provider_id='pp_oceanpayment-applepay_oceanpayment', amount=399 WHERE id='ps';
    UPDATE "order" SET customer_id=null WHERE id='ordinary'`)
  await freezePaymentContact(pg,{session_id:'ps',collection_id:'pc',target_type:'cart',target_id:'cart',
    provider_id,payment_version:'v1',amount:399,currency_code:'usd',owner_email:'payer@example.test',
    email:'payer@example.test',shipping_address:address,billing_address:address})
  const payment={id:'p',provider_id,payment_session_id:'ps',amount:399,captured_at:'2026-12-21T17:23:46Z',
    data:{ocean_payment_id:'sample'}}
  const order={id:'ordinary',display_id:10001,email:'payer@example.test',customer_id:null,total:399,metadata:{},
    currency_code:'usd',created_at:'2026-12-21T17:23:00Z',status:'pending',
    items:[{title:'Chain',product_id:'prod',quantity:1}],payment_collections:[{id:'pc',captured_amount:399,payments:[payment]}]}
  const context={resolve:(name:string)=>name==='query'?{graph:async()=>({data:[structuredClone(order)]})}:scope.resolve(name)}
  await enqueuePaidOrder(context,order.id)
  await assert.rejects(websiteOrderReplay(pg,context,'10001'),/Confirmed original/)
  await drainPaidNotifications(context)
  await enqueuePaidOrder(context,order.id)
  await drainPaidNotifications(context)
  assert.equal(requests.length,1)
  const normal=JSON.parse(requests[0].payload)
  assert.equal(normal.source_type,'unknown')
  assert.deepEqual(normal.website_order,{checkout:'cart',products:['Chain']})
  // The original order_paid envelope for a pre-upgrade order had no products.
  await pg.exec(`UPDATE d4u_content_record SET payload=payload #- '{payload,website_order}' WHERE payload->>'channel'='queue'`)
  const count=sent.length
  const replay=await websiteOrderReplay(pg,context,'10001')
  assert.deepEqual(replay,await websiteOrderReplay(pg,context,'10001'))
  assert.notEqual(replay.message_id,requests[0].properties.message_id)
  assert.deepEqual(Object.keys(replay.payload).sort(),['method','order_no','website_order_only'])
  assert.equal(replay.payload.method,'website-order-alert-only-v1')
  assert.equal(replay.payload.order_no,'10001')
  assert.deepEqual(replay.payload.website_order_only.website_order,normal.website_order)
  assert.doesNotMatch(JSON.stringify(replay.payload),/Example street/)
  await pg.exec(`UPDATE "order" SET status='canceled' WHERE id='ordinary'`)
  await assert.rejects(websiteOrderReplay(pg,context,'10001'),/eligible/)
  assert.equal(requests.length,1)
  assert.equal(sent.length,count)
})

test('queued payments use the verified order kind independently of attribution',async t=>{
  const {pg,scope,requests}=await heldInvoice(t,'pp_oceanpayment-klarna_oceanpayment')
  for (const orderId of ['ordinary','bill']) {
    const order_no=(await pg.query<Row>(`SELECT display_id::text AS n FROM "order" WHERE id=$1`,[orderId])).rows[0].n
    await saveInternalNotification(pg,notificationTargets(),orderId,{channel:'queue',order_no,
      payload:{order_no,transaction_id:'sample-'+orderId,source_type:'unknown',order_kind:'standard'}})
  }
  await drainPaidNotifications(scope)
  await drainPaidNotifications(scope)
  const messages=requests.map(r=>JSON.parse(r.payload))
  assert.equal(messages.length,2)
  assert.equal(messages.find(p=>p.transaction_id==='sample-ordinary').order_kind,'standard')
  assert.equal(messages.find(p=>p.transaction_id==='sample-bill').order_kind,'invoice')
  assert.ok(messages.every(p=>p.source_type==='unknown'))
})

for (const {id:provider,method} of plans) for (const numbered of [false,true]) test('a missed '+method+' success is posted once from the signed receipt without a gateway request ('+
  (numbered?'invoice number':'legacy session')+')',async t=>{
  const {pg,scope,sent,requests,tasks,data,id,trade,collection,reference}=await heldInvoice(t,provider,numbered)
  const Provider=method==='Klarna'?OceanKlarnaProvider:OceanAfterpayProvider
  const ocean=new Provider({},{database_url:process.env.DATABASE_URL!,session_secret:'test-secret',
    account:'unused',terminal:'unused',secure_code:'unused',environment:'production',storefront_url:'',backend_url:''})
  const receipt:Row={account:'acc',terminal:'term',methods:method,response_type:'1',notice_type:'transaction',
    order_number:reference,order_amount:'150.0',order_currency:'USD',payment_authType:'1',payment_status:'1',
    payment_details:'80000:Transaction Approved',payment_id:trade}
  const session={id,provider_id:provider,amount:150,currency_code:'usd',status:'pending',data}
  collection.payment_sessions=[session]
  await pg.exec(`CREATE TEMP TABLE d4u_invoice_audit(invoice_number text,source text,operation text,
    provenance text,occurred_at timestamptz,before_value jsonb,after_value jsonb)`)
  await pg.query(`UPDATE d4u_content_record SET payload=payload||$1::jsonb WHERE key='invoice:17'`,
    [{payment_version:1,payment_provider:provider,token:'a'.repeat(64)}])
  await pg.query(`INSERT INTO d4u_content_record(id,key,payload) VALUES ('saved',$1,$2)`,['ocean-receipt:'+id,receipt])
  await pg.query(`INSERT INTO d4u_invoice_audit VALUES('17','ocean_receipt','UPDATE','recorded',now()-interval '10 minutes',$1,$2)`,
    [{...receipt,payment_status:'-1'},receipt])
  let posted=0
  const payments={
    listPaymentSessions:async()=>[session],
    async authorizePaymentSession(sessionId:string){
      assert.equal(sessionId,id)
      const result=await ocean.authorizePayment({data})
      assert.equal(result.status,'captured')
      posted++
      const captured_at=new Date().toISOString()
      await pg.query(`INSERT INTO payment(id,payment_collection_id,payment_session_id,provider_id,captured_at,data)
        VALUES ('posted','invoice',$1,$2,$3,$4)`,[id,provider,captured_at,result.data])
      await pg.exec(`INSERT INTO capture VALUES ('full','posted',150);
        UPDATE payment_collection SET captured_amount=150,authorized_amount=150,status='completed' WHERE id='invoice'`)
      collection.captured_amount=150
      collection.payments=[{provider_id:provider,payment_session_id:id,captured_at,amount:150,data:result.data}]
      return null
    },
  }
  const worker={resolve(name:string) {
    if(name===Modules.LOCKING) return {execute:async(_key:string,run:()=>Promise<any>)=>run()}
    if(name===Modules.PAYMENT) return payments
    return scope.resolve(name)
  }}
  // The audit entry alone is insufficient, and another provider cannot be used.
  await recoverInstallmentInvoices(worker)
  assert.equal(posted,0)
  assert.deepEqual(await tasks(),[])
  receipt.signValue=sha256(RESPONSE_FIELDS.map(k=>receipt[k]??'').join('')+'test-key')
  await pg.query("UPDATE d4u_content_record SET payload=$1 WHERE id='saved'",[receipt])
  collection.payment_sessions=[{...session,provider_id:'pp_paypal_paypal'}]
  await recoverInstallmentInvoices(worker)
  assert.equal(posted,0)
  collection.payment_sessions=[session]
  const failing={resolve(name:string){
    if (name===Modules.PAYMENT) return {...payments,authorizePaymentSession:async()=>{
      await ocean.authorizePayment({data})
      throw new Error('posting interrupted')
    }}
    return worker.resolve(name)
  }}
  await assert.rejects(completeInvoicePayment(failing,await invoiceRecord('17')),/posting interrupted/)
  assert.equal((await pg.query("SELECT 1 FROM d4u_payment_gateway_evidence WHERE allocation_status='allocated'")).rows.length,1)
  for(let i=0;i<2;i++){
    await recoverInstallmentInvoices(worker)
    await reconcilePaidNotifications(scope)
  }
  assert.equal(posted,1)
  assert.equal((await pg.query('SELECT * FROM d4u_payment_gateway_evidence')).rows.length,1)
  assert.deepEqual(sent.map(m=>[m.to,m.subject]),[['zsc@365d4u.top','Order Pay Success#17'],
    ['buyer@example.test','Your 365D4U order has been received!']])
  assert.equal(requests.length,1)
  assert.equal(JSON.parse(requests[0].payload).transaction_id,trade)
  assert.deepEqual((await tasks()).map(p=>[p.channel,p.state]),[['customer_email','sent'],['email','sent'],['queue','sent']])
})

test('PayPal pending receipt is recovered once and a resolved hold is suppressed before delivery',async t=>{
  const {pg,scope,sent,requests,tasks,id}=await heldInvoice(t,'pp_paypal_paypal')
  await pg.query(`INSERT INTO d4u_content_record(id,key,payload) VALUES ('pp',$1,'{"status":"pending","reason":"ECHECK"}')`,['paypal-receipt:'+id])
  await enqueueInvoiceHolds(pg)
  await enqueueInvoiceHolds(pg)
  const [task]=await tasks()
  assert.match(task.email_body.html,/ECHECK/)
  await pg.exec(`UPDATE d4u_content_record SET payload='{"status":"failed"}' WHERE id='pp'`)
  await reconcilePaidNotifications(scope)
  assert.deepEqual((await tasks()).map(p=>[p.state,p.last_error]),[['suppressed','HOLD_ENDED']])
  assert.equal(sent.length+requests.length,0)
})

test('unposted success suppresses stale hold alerts while waiting for local posting',async t=>{
  const {pg,scope,sent,requests,tasks,id,trade}=await heldInvoice(t,'pp_oceanpayment-klarna_oceanpayment')
  await pg.query(`INSERT INTO d4u_content_record(id,key,payload) VALUES ('prior',$1,$2)`,['ocean-receipt:'+id,
    {order_number:id,payment_id:trade,methods:'Klarna',response_type:'1',notice_type:'transaction',
      payment_status:'1',payment_authType:'1',order_currency:'USD',order_amount:'150.00'}])
  process.env.PAID_NOTIFICATIONS_START_AT='2099-01-01T00:00:00Z'
  await enqueueInvoiceHolds(pg)
  assert.equal((await tasks()).length,0)
  process.env.PAID_NOTIFICATIONS_START_AT='2020-01-01T00:00:00Z'
  for (let i=0;i<2;i++) await reconcilePaidNotifications(scope)
  assert.deepEqual(sent,[])
  assert.equal(requests.length,0)
  assert.equal((await pg.query('SELECT * FROM d4u_payment_gateway_evidence')).rows.length,0)
})

test('old capture after a method and invitation change uses only the winning receipt and freezes before return',async t=>{
  const {pg,sent,logger}=await setup(t)
  const paypal='pp_paypal_paypal',ocean='pp_oceanpayment_oceanpayment'
  const check = t.mock.method(PayPal.prototype,'checkoutEvidence',async ()=>'pending' as const)
  const email='payer@example.test'
  const record={...await invoiceRecord('17'),token:'a'.repeat(64),email,invoice_email_recipient:email,
    created_at:new Date().toISOString()}
  await pg.query("UPDATE d4u_content_record SET payload=$1 WHERE key='invoice:17'",[JSON.stringify(record)])
  const sessions:Row[]=[]
  const collection:Row={id:'invoice',captured_amount:0,payment_sessions:sessions,payments:[]}
  const current:Row={id:'bill',display_id:17,email,customer_id:'cus_b',status:'pending',created_at:record.created_at,
    metadata:{is_invoice:true},total:150,currency_code:'usd',payment_collections:[collection],items:[{title:'Ring',quantity:1,unit_price:150}]}
  const scope={resolve(name:string) {
    if (name==='query') return {graph:async()=>({data:[structuredClone(current)]})}
    if (name===Modules.LOCKING) return {execute:async(_key:string,run:()=>Promise<any>)=>run()}
    if (name===Modules.PAYMENT) return {listPaymentSessions:async()=>sessions,
      createPaymentSession:async(_collection:string,data:Row)=>{
        const id=sessions.length?'new':'ip'
        const session={...data,id,status:'pending',data:{...data.data,
          binding:{session_id:id,amount:'150.00',currency:'USD',
            ...(data.provider_id===paypal?{invoice_id:'17'}:{order_number:'17'})}}}
        sessions.push(session)
        return session
      }}
    if (name==='logger') return logger
    throw new Error('Unexpected native write '+name)
  }}
  const address={first_name:'First',last_name:'Buyer',address_1:'Old shipping',city:'Boston',country_code:'us',province:'MA',postal_code:'02108',phone:'+16175552345'}
  const old={email:'first@example.test',shipping_address:address,same_address:false,
    billing_address:{...address,address_1:'Old billing'},payment_version:0,provider_id:paypal}
  const next={...old,email:'later@example.test',shipping_address:{...address,address_1:'New shipping'},
    billing_address:{...address,address_1:'New billing'},payment_version:1,provider_id:ocean}
  await beginInvoicePayment(scope,record,old,'127.0.0.1')
  await changeInvoicePaymentMethod(scope,record,{payment_version:0,provider_id:ocean})
  assert.equal(check.mock.callCount(),1)
  await updateInvoiceContact(scope,record,{contact_version:0,email:next.email},'employee')
  await beginInvoicePayment(scope,record,next,'127.0.0.1')
  const latest=await invoiceRecord('17')
  assert.equal(latest.payment_version,1)
  assert.equal((await invoiceOrder(scope,latest)).email,email)
  assert.equal((await pg.query('SELECT * FROM d4u_payment_contact')).rows.length,2)
  collection.captured_amount=150
  collection.payments=[{...sessions[0],payment_session_id:'ip',captured_at:new Date().toISOString(),
    data:{...sessions[0].data,capture_id:'capture',binding:{session_id:'ip'}}}]
  const view=invoiceView(latest,await invoiceOrder(scope,latest))
  assert.deepEqual([view.email,view.shipping_address.address_1,view.billing_address.address_1],[old.email,'Old shipping','Old billing'])
  await pg.exec(`UPDATE payment SET captured_at=NULL WHERE id='p';
    INSERT INTO "order"(id,display_id,created_at) SELECT 'poison_'||n,50000+n,now()-interval '1 day' FROM generate_series(1,100) n;
    INSERT INTO order_payment_collection SELECT 'poison_'||n,'broken_pc_'||n FROM generate_series(1,100) n;
    INSERT INTO payment(id,payment_collection_id,captured_at,provider_id)
      SELECT 'bad_pay_'||n,'broken_pc_'||n,now(),'pp_paypal_paypal' FROM generate_series(1,100) n`)
  // The damaged source rows have collections but no usable order total.
  const scanScope={resolve(name:string){
    if (name!=='query') return scope.resolve(name)
    return {graph:async({filters}:Row)=>({data:[filters.id==='bill'?structuredClone(current):{id:filters.id,total:0}]})}
  }}
  assert.deepEqual(await reconcilePaidNotifications(scanScope),{scanned:100,failures:100})
  assert.equal((await pg.query("SELECT 1 FROM d4u_notification_review WHERE job='paid' AND state='quarantined'")).rows.length,100)
  await enqueuePaidOrder(scope,current.id)
  const customer=async()=>(await pg.query<Row>("SELECT payload FROM d4u_content_record WHERE key='paid-notification:test:bill:customer_email'")).rows[0].payload
  const mail=await customer()
  assert.equal(mail.session_id,'ip')
  assert.equal(mail.recipient,old.email)
  assert.match(mail.email_body.text,/Old shipping/)
  assert.match(mail.email_body.text,/Old billing/)
  assert.doesNotMatch(JSON.stringify(mail),/later@example.test|New shipping|New billing/)
  assert.equal(Buffer.from(mail.email_body.attachments[0].content,'base64').subarray(0,4).toString(),'%PDF')
  await pg.exec("UPDATE d4u_content_record SET payload=payload||'{\"state\":\"sent\"}'::jsonb WHERE payload->>'channel' IN ('queue','email')")
  await pg.exec("DELETE FROM d4u_content_record WHERE payload->>'channel'='customer_email'")
  assert.deepEqual(await reconcilePaidNotifications(scanScope),{scanned:1,failures:0})
  assert.deepEqual(sent.map(m=>m.to),[old.email])
  assert.equal((await customer()).state,'sent')
  const requeue=async()=>pg.exec(`UPDATE d4u_content_record SET payload=payload||jsonb_build_object('state','pending','attempts',0,'next_at',now())
    WHERE payload->>'channel'='customer_email'`)
  for (const change of ['owner','cancel','refund','missing']) {
    await requeue()
    current.email=change==='owner'?'changed@example.test':email
    await pg.query(`UPDATE "order" SET status=$1 WHERE id='bill'`,[change==='cancel'?'canceled':'pending'])
    if (change==='refund') await pg.exec(`UPDATE payment_collection SET refunded_amount=150 WHERE id='invoice';
      INSERT INTO refund(id,payment_id,amount,status) VALUES ('refund','i',150,'succeeded')`)
    if (change==='missing') await pg.exec(`UPDATE payment_collection SET refunded_amount=0 WHERE id='invoice';
      DELETE FROM refund; DELETE FROM d4u_payment_contact WHERE session_id='ip'`)
    await drainPaidNotifications(scope)
    assert.equal((await customer()).state,'suppressed',change)
    assert.equal((await customer()).last_error,({owner:'OWNER_CHANGED',cancel:'ORDER_CANCELLED',
      refund:'FULL_REFUND',missing:'MISSING_SESSION_CONTACT'} as Row)[change])
    assert.equal(sent.length,1)
  }
  assert.equal((await invoiceOrder(scope,latest)).email,'')
  assert.equal((await pg.query("SELECT 1 FROM d4u_notification_review WHERE reason='MISSING_SESSION_CONTACT'")).rows.length,1)
})

test('cart contact is immutable and requires the matching cart, collection, session, amount and customer',async t=>{
  const {pg}=await setup(t)
  await pg.exec(`CREATE TEMP TABLE customer(id text,email text,has_account boolean,deleted_at timestamptz);
    INSERT INTO customer VALUES ('cus_a','a@example.test',true);
    CREATE TEMP TABLE cart(id text,customer_id text,email text,shipping_address_id text,billing_address_id text,updated_at timestamptz,deleted_at timestamptz,metadata jsonb DEFAULT '{}'::jsonb);
    CREATE TEMP TABLE cart_address(id text,address_1 text,city text,country_code text,deleted_at timestamptz);
    INSERT INTO cart VALUES ('cart','cus_a','a@example.test','sh','b',now());
    INSERT INTO cart_address VALUES ('sh','First','Seattle','us'),('b','Billing','Seattle','us');
    INSERT INTO cart_payment_collection VALUES ('cart','pc');
    INSERT INTO order_cart VALUES ('ordinary','cart');
    ALTER TABLE payment_session ADD COLUMN amount numeric DEFAULT 399,ADD COLUMN currency_code text DEFAULT 'usd';
    ALTER TABLE d4u_storefront_checkout_attempt ADD COLUMN payment_session_id text,ADD COLUMN cart_revision text,ADD COLUMN deleted_at timestamptz`)
  await freezeCartContact(pg,'ps')
  await freezeCartContact(pg,'ps')
  await pg.exec("UPDATE cart_address SET address_1='Later'")
  await assert.rejects(freezeCartContact(pg,'ps'),/SESSION_CONTACT_CONFLICT/)
  const order={id:'ordinary',email:'a@example.test',customer_id:'cus_a',currency_code:'usd',total:399,
    payment_collections:[{id:'pc',payments:[{payment_session_id:'ps',captured_at:new Date(),provider_id:'pp_paypal_paypal',amount:399}]}]}
  assert.equal((await receiptContact(pg,order)).order.shipping_address.address_1,'First')
  await assert.rejects(receiptContact(pg,{...order,customer_id:'cus_b'}),/OWNER_CHANGED/)
  await assert.rejects(receiptContact(pg,{...order,id:'bill'}),/SESSION_BINDING_CONFLICT/)
  await assert.rejects(receiptContact(pg,{...order,total:1}),/SESSION_BINDING_CONFLICT/)
  await pg.exec("UPDATE customer SET email='changed@example.test'")
  await assert.rejects(receiptContact(pg,order),/OWNER_CHANGED/)
})

test('invites suppress stale links, isolate malformed leases and never re-send a lost SMTP acknowledgement',async t=>{
  const {pg}=await setup(t)
  process.env.INVOICE_EMAIL_ENABLED='true'
  const record={...await invoiceRecord('17'),token:'b'.repeat(64),owner_id:'cus_b',invoice_email_enabled:true,invoice_email_recipient:'payer@example.test'}
  const view=invoiceView(record,{email:'payer@example.test',items:[],payment_collections:[]},true)
  const sent:string[]=[]
  const deliver=async(p:Row)=>{sent.push(p.message_id)}
  const state=async()=>(await pg.query<Row>("SELECT payload FROM d4u_content_record WHERE payload->>'channel'='customer'")).rows[0].payload
  const reset=async()=>{
    await pg.exec("DELETE FROM d4u_content_record WHERE key LIKE 'invoice-mail:%'")
    await pg.query("UPDATE d4u_content_record SET payload=$1 WHERE key='invoice:17'",[JSON.stringify(record)])
    await enqueueInvoiceEmail(record,view)
  }
  await reset()
  await drainInvoiceEmails(deliver)
  assert.equal((await state()).last_error,'PAYMENT_RECEIVED')
  await reset()
  await pg.exec(`UPDATE "order" SET status='canceled' WHERE id='bill'`)
  await drainInvoiceEmails(deliver)
  assert.equal((await state()).last_error,'ORDER_CANCELLED')
  await reset()
  await pg.query("UPDATE d4u_content_record SET payload=$1 WHERE key='invoice:17'",[JSON.stringify({...record,invoice_email_recipient:'new@example.test'})])
  await drainInvoiceEmails(deliver)
  assert.equal((await state()).last_error,'RECIPIENT_CHANGED')
  assert.equal(sent.length,0)
  await reset()
  await pg.exec(`UPDATE "order" SET status='pending' WHERE id='bill';
    UPDATE payment_collection SET captured_amount=0,authorized_amount=0 WHERE id='invoice';
    DELETE FROM capture WHERE payment_id='i'; DELETE FROM payment WHERE id='i';
    INSERT INTO d4u_content_record(id,key,payload,created_at)
      SELECT 'bad_'||n,'invoice-mail:test:bad:'||n,'{"state":"pending","next_at":"bad","attempts":"bad"}',now()-interval '1 day'
      FROM generate_series(1,100) n`)
  for (let i=0;i<5;i++) await drainInvoiceEmails(deliver)
  assert.equal((await pg.query("SELECT id FROM d4u_content_record WHERE payload->>'state'='quarantined'")).rows.length,100)
  const pool=database(process.env.DATABASE_URL!)
  const original=pool.query.bind(pool)
  const interrupted=t.mock.method(pool,'query',(q:string,args:any[])=>{
    if (q.includes("payload-'lease'")) throw new Error('write interrupted after acceptance')
    return original(q,args)
  })
  await assert.rejects(drainInvoiceEmails(deliver),/write interrupted/)
  interrupted.mock.restore()
  assert.equal(sent.length,1)
  const id=(await state()).message_id
  await pg.exec(`UPDATE d4u_content_record SET payload=payload||jsonb_build_object('next_at',now()-interval '1 minute')
    WHERE payload->>'state'='sending'`)
  await drainInvoiceEmails(deliver)
  assert.equal((await state()).state,'uncertain')
  assert.deepEqual(sent,[id])
})

test('native event backfill advances past 100 broken ledgers and parks unconfigured destinations',async t=>{
  const {pg,rt,logger}=await setup(t)
  process.env.ORDER_CENTER_EVENTS_START_AT='2020-01-01T00:00:00Z'
  await pg.exec(`INSERT INTO "order"(id,display_id,created_at)
    SELECT 'broken_'||n,20000+n,now()-interval '2 days' FROM generate_series(1,100) n`)
  assert.deepEqual(await reconcileOrderEvents(rt,logger),{scanned:100,failures:100})
  assert.equal((await pg.query("SELECT 1 FROM d4u_notification_review WHERE state='quarantined'")).rows.length,100)
  const seen:string[]=[]
  process.env.ORDER_CENTER_WEBHOOK_URL='https://example.invalid/hook'
  process.env.ORDER_CENTER_WEBHOOK_SECRET='fixture'
  await pg.exec(`INSERT INTO d4u_crm_contact_link(id,crm_contact_id,customer_id,crm_channel)
    VALUES ('link','crm_1','cus_a','inbox')`)
  await reconcileOrderEvents(rt,logger)
  assert.equal((await pg.query<Row>("SELECT payload FROM d4u_order_event WHERE order_id='ordinary'")).rows[0].payload.crm_contact_id,'crm_1')
  await pg.exec(`INSERT INTO d4u_order_event(event_id,business_env,order_id,event_type,cause_key,occurred_at,payload)
    SELECT 'broken_'||n,'test','broken_'||n,'order.cancelled','bad',now(),'{}' FROM generate_series(1,100) n;
    INSERT INTO d4u_order_delivery(id,event_id,business_env,target,state,created_at)
    SELECT 'bad_'||n,'broken_'||n,'test','webhook','pending',now()-interval '1 day' FROM generate_series(1,100) n`)
  for (let i=0;i<6;i++) await dispatchOrderEvents(rt,logger,{fetch:async(_url,input)=>{
    seen.push(JSON.parse(String(input!.body)).event_id)
    return new Response(null,{status:204})
  }})
  assert.equal((await pg.query("SELECT 1 FROM d4u_order_delivery WHERE state='dead_letter'")).rows.length,100)
  assert.equal(seen.filter(s=>s.includes(':ordinary:payment_recorded:')).length,2)
  assert.equal((await pg.query("SELECT 1 FROM d4u_order_delivery WHERE state='held' AND target='amqp'")).rows.length,seen.length)
  process.env.ORDER_CENTER_AMQP_URL='amqps://example.invalid'
  process.env.ORDER_CENTER_AMQP_QUEUE='ｏｒｄｅｒ＿ｐａｉｄ'
  assert.equal(orderSender('amqp'),null)
  await pg.exec(`UPDATE "order" SET status='canceled' WHERE id='guest'`)
  await rt.transaction(tx=>recordOrderEvents(tx,'guest'))
  assert.equal((await pg.query("SELECT 1 FROM d4u_order_event WHERE order_id='guest' AND event_type='order.cancelled'")).rows.length,1)
})

import { fixture } from './customization-fixture'
import { nativeReadFixture } from './order-center-fixture'
import { freezePaymentContact } from '../src/modules/payment-shared/payment-contact'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {database} from '../src/modules/payment-shared/security'
import {plans} from '../src/modules/oceanpayment/installments'
import {customerPaidEmail,customerPaidEmailEligible,customerPaidRecipient} from '../src/lib/customer-paid-email'
import {enqueuePaidOrder,deliverNotification,reconcilePaidNotifications} from '../src/lib/paid-notifications'
import {listEmailLog,emailTemplates} from '../src/lib/email-management'

const payment={provider_id:'pp_paypal_paypal',captured_at:'2026-09-28T06:00:00Z',data:{capture_id:'capture_fixture'}}
const order:any={id:'order_fixture',display_id:200099,status:'pending',email:'PAYER@example.com',currency_code:'usd',total:12.5,created_at:'2026-09-28T05:00:00Z',items:[{title:'Custom <Piece>',quantity:1,unit_price:12.5}],billing_address:{first_name:'Buyer',address_1:'1 Example Street',country_code:'us'},payment_collections:[{captured_amount:12.5,payments:[payment]}],metadata:{internal_note:'SECRET_INTERNAL_NOTE'}}

test('installment activation is scoped, requires a full capture and excludes historical payments',()=>{
 const start=Date.parse(payment.captured_at)
 for(const {id:provider_id} of plans) {
   const plan={...payment,provider_id}
   assert.equal(customerPaidEmailEligible(order,plan,{},start),true)
   assert.equal(customerPaidEmailEligible(order,plan,{},start+1),false)
   assert.equal(customerPaidEmailEligible(order,{...plan,captured_at:null},{},start),false)
   assert.equal(customerPaidEmailEligible({...order,payment_collections:[{captured_amount:12.49}]},plan,{},start),false)
 }
 for(const provider_id of [payment.provider_id,'pp_oceanpayment_oceanpayment','pp_oceanpayment-applepay_oceanpayment'])
   assert.equal(customerPaidEmailEligible(order,{...payment,provider_id},{},start),false)
})
const activation={CUSTOMER_PAID_EMAIL_START_AT:'2026-09-28T05:30:00Z'}
test('Customer confirmation requires full capture, activation and a supported real gateway',()=>{
 assert.equal(customerPaidEmailEligible(order,payment,activation),true)
 assert.equal(customerPaidEmailEligible(order,payment,{}),false)
 assert.equal(customerPaidEmailEligible(order,payment,{CUSTOMER_PAID_EMAIL_START_AT:'invalid'}),false)
 assert.equal(customerPaidEmailEligible(order,{...payment,captured_at:'2026-09-28T05:00:00Z'},activation),false)
 assert.equal(customerPaidEmailEligible({...order,payment_collections:[{captured_amount:1}]},payment,activation),false)
 assert.equal(customerPaidEmailEligible({...order,status:'canceled'},payment,activation),false)
 for(const provider_id of ['paypal','Paypal Direct','pp_system_default'])assert.equal(customerPaidEmailEligible(order,{...payment,provider_id},activation),false)
 for(const provider_id of ['pp_oceanpayment_oceanpayment','pp_oceanpayment-applepay_oceanpayment'])assert.equal(customerPaidEmailEligible(order,{...payment,provider_id},activation),true)
 assert.equal(customerPaidRecipient(order),'payer@example.com')
 assert.equal(customerPaidRecipient({...order,email:'a@b.com\r\nBcc:other@example.com'}),null)
 assert.equal(customerPaidRecipient({...order,email:'',metadata:{invoice_email:'sender@example.com'}}),null)
})
test('Customer receipt includes order details and safely escapes text without internal payment data',()=>{
 const mail=customerPaidEmail(order,'ppcp-gateway')
 assert.match(mail.html,/Order #200099/);assert.match(mail.html,/12.50 USD/);assert.match(mail.html,/PayPal/);assert.match(mail.html,/Custom &lt;Piece&gt;/)
 assert.doesNotMatch(mail.html,/SECRET_INTERNAL_NOTE|capture_fixture|Complete your purchase|<Piece>/)
 assert.match(mail.text,/Custom <Piece> × 1/)
})
test('Outbox deduplicates customer mail, recovers missing jobs, retries SMTP, and lists both email channels',async t=>{
 const previous={...process.env};Object.assign(process.env,{...activation,DATABASE_URL:'postgres://customer-email-fixture',BUSINESS_ENVIRONMENT:'test',STOREFRONT_URL:'https://testmedusa.365d4u.com',PAID_NOTIFICATIONS_ENABLED:'true',PAID_NOTIFICATIONS_START_AT:'2026-09-01T00:00:00Z',PAID_SMTP_HOST:'smtp.invalid',PAID_SMTP_USER:'fixture',PAID_SMTP_PASSWORD:'fixture',PAID_SMTP_FROM:'sender@example.com'})
 const {pg}=await fixture(),pool=database(process.env.DATABASE_URL!)
 await nativeReadFixture(pg)
 await pg.exec(`TRUNCATE d4u_content_record;
   ALTER TABLE d4u_content_record ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN updated_at timestamptz DEFAULT now();
   CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
   UPDATE payment SET captured_at=NULL;
   INSERT INTO "order"(id,status,display_id,email,customer_id) VALUES ('order_fixture','pending',200099,'payer@example.com',NULL);
   INSERT INTO order_summary(order_id,totals) VALUES ('order_fixture','{"current_order_total":12.5}');
   INSERT INTO order_payment_collection VALUES ('order_fixture','pc_fixture',NULL);
   INSERT INTO order_cart VALUES ('order_fixture','cart_fixture');
   INSERT INTO payment_collection(id,amount,captured_amount) VALUES ('pc_fixture',12.5,12.5);
   INSERT INTO payment(id,payment_collection_id,payment_session_id,captured_at,provider_id)
     VALUES ('pay_fixture','pc_fixture','session_fixture','2026-09-28T06:00:00Z','pp_paypal_paypal');
   INSERT INTO capture VALUES ('cap_fixture','pay_fixture',12.5)`)
 const address={...order.billing_address,city:'Seattle'}
 await freezePaymentContact(pg,{session_id:'session_fixture',collection_id:'pc_fixture',target_type:'cart',target_id:'cart_fixture',
   provider_id:payment.provider_id,payment_version:'1',owner_email:order.email,email:order.email,amount:12.5,
   currency_code:'usd',shipping_address:address,billing_address:address})
 t.mock.method(pool,'query',async(sql:string,args:any[])=>pg.query(sql,args))
 const current=structuredClone(order),scope={resolve:(name:string)=>name==='query'?{graph:async()=>({data:[current]})}:{warn:()=>{}}}
 current.payment_collections[0].id='pc_fixture'
 Object.assign(current.payment_collections[0].payments[0],{payment_session_id:'session_fixture',amount:12.5})
 const sent:any[]=[],nodemailer=require('nodemailer');let accept=false
 t.mock.method(nodemailer,'createTransport',()=>({sendMail:async(options:any)=>{sent.push(options);return {accepted:accept?[options.to]:[],rejected:accept?[]:[options.to],messageId:options.messageId}},close:()=>{}}))
 try{
  const metadata = current.metadata
  current.metadata = {custom_order_id:'co_early'}
  await enqueuePaidOrder(scope,order.id)
  await pg.query(`UPDATE "order" SET metadata=$1 WHERE id='order_fixture'`, [JSON.stringify(current.metadata)])
  const graph = t.mock.method(scope, 'resolve', scope.resolve)
  await reconcilePaidNotifications(scope)
  assert.equal(graph.mock.calls.filter(c => c.arguments[0] === 'query').length, 0)
  assert.equal((await pg.query("SELECT id FROM d4u_content_record WHERE key LIKE 'paid-notification:%'")).rows.length, 0)
  current.metadata = metadata
  await pg.query('UPDATE "order" SET metadata=NULL')
  await enqueuePaidOrder(scope,order.id);await enqueuePaidOrder(scope,order.id)
  let rows=await pg.query<any>("SELECT payload FROM d4u_content_record WHERE key LIKE 'paid-notification:%'");assert.equal(rows.rows.length,3)
  const customer=rows.rows.find(r=>r.payload.channel==='customer_email')!.payload
  assert.equal(customer.recipient,'payer@example.com');assert.equal(customer.state,'pending')
  assert.equal(customer.email_body.attachments[0].filename,'invoice-200099.pdf');assert.equal(Buffer.from(customer.email_body.attachments[0].content,'base64').subarray(0,4).toString(),'%PDF')
  await assert.rejects(deliverNotification(customer),/SMTP_RECIPIENT_REJECTED/);accept=true;await deliverNotification(customer)
  assert.equal(sent[0].to,'payer@example.com');assert.equal(sent[0].messageId,sent[1].messageId)
  await assert.rejects(deliverNotification({...customer,recipient:'a@b.com\nBcc:bad@example.com'}),/Invalid payment email recipient/)
  await assert.rejects(deliverNotification({...customer,environment:'production'}),/environment mismatch/)
  const log=await listEmailLog({});assert.equal(log.count,2);assert.ok(log.emails.some((e:any)=>e.type==='Payment received - customer'&&e.recipient==='payer@example.com'))
  assert.ok((await emailTemplates()).templates.some((e:any)=>e.id==='customer_processing_order'&&e.enabled))
  // Simulate a partial enqueue failure: only the old internal jobs were saved.
  await pg.exec(`DELETE FROM d4u_content_record WHERE payload->>'channel'='customer_email'; UPDATE d4u_content_record SET payload=payload||'{"state":"sent"}'::jsonb;`)
  accept=false;await reconcilePaidNotifications(scope)
  rows=await pg.query<any>(`SELECT payload FROM d4u_content_record WHERE payload->>'channel'='customer_email'`)
  assert.equal(rows.rows[0].payload.state,'retry');assert.equal(rows.rows[0].payload.attempts,1)
  accept=true;await pg.exec(`UPDATE d4u_content_record SET updated_at=now()-interval '61 minutes',payload=payload||jsonb_build_object('next_at',now()-interval '1 minute') WHERE payload->>'channel'='customer_email'`)
  await reconcilePaidNotifications(scope);rows=await pg.query<any>(`SELECT payload FROM d4u_content_record WHERE payload->>'channel'='customer_email'`)
  assert.equal(rows.rows[0].payload.state,'sent');assert.equal(rows.rows[0].payload.attempts,2)
  const deliveries=sent.length;await reconcilePaidNotifications(scope);assert.equal(sent.length,deliveries)
  // A recipient change cannot send another copy for the same paid order.
  current.email='different@example.com';await enqueuePaidOrder(scope,order.id)
  rows=await pg.query<any>(`SELECT payload FROM d4u_content_record WHERE payload->>'channel'='customer_email'`);assert.equal(rows.rows.length,1);assert.equal(rows.rows[0].payload.recipient,'payer@example.com')
  current.email=order.email
  // No historical customer backfill, even when internal jobs are reconstructed.
  await pg.exec('DELETE FROM d4u_content_record');process.env.CUSTOMER_PAID_EMAIL_START_AT='2026-09-29T00:00:00Z';await enqueuePaidOrder(scope,order.id)
  assert.equal((await pg.query(`SELECT id FROM d4u_content_record WHERE payload->>'channel'='customer_email'`)).rows.length,0)
  Object.assign(process.env,activation);current.email='';await enqueuePaidOrder(scope,order.id)
  rows=await pg.query<any>(`SELECT payload FROM d4u_content_record WHERE payload->>'channel'='customer_email'`);assert.equal(rows.rows[0].payload.state,'skipped');assert.equal(rows.rows[0].payload.recipient,'')
 }finally{for(const key of Object.keys(process.env))if(!(key in previous))delete process.env[key];Object.assign(process.env,previous);await pg.close();await pool.end()}
})

import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Modules } from '@medusajs/framework/utils'
import { fixture } from './customization-fixture'
import { nativeReadFixture } from './order-center-fixture'
import { database } from '../src/modules/payment-shared/security'
import PayPal from '../src/modules/paypal/service'
import { freezeCartContact, receiptContact } from '../src/modules/payment-shared/payment-contact'
import { beginInvoicePayment, changeInvoicePaymentMethod, invoiceOrder, invoiceRecord, invoiceView, updateInvoiceContact } from '../src/lib/invoices'
import { drainPaidNotifications, enqueuePaidOrder, reconcilePaidNotifications } from '../src/lib/paid-notifications'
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
  const address={first_name:'First',last_name:'Buyer',address_1:'Old shipping',city:'Boston',country_code:'us',phone:'555'}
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
    CREATE TEMP TABLE cart(id text,customer_id text,email text,shipping_address_id text,billing_address_id text,updated_at timestamptz,deleted_at timestamptz);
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

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { Migration20261221120000 } from '../src/modules/customization/migrations/Migration20261221120000'
import { orderDetail, publicCard } from '../src/modules/customization/queries'
import { getCard, getOrder, type Row } from '../src/modules/customization/store'
import { capturePaymentIntent, createPaymentIntent } from '../src/workflows/customization/intents'
import { protocolFixture } from './custom-gateway-fixture'
import { attachCardShipping } from '../src/adapters/medusa-customization-acl'
import { admin, fixture } from './customization-fixture'

const address = { first_name:'Recipient',last_name:'C',address_1:'3 Third Lane',phone:'+12065552345',
  country_code:'US',province:'WA',city:'Seattle',postal_code:'98101' }
const contact = { contact_version:1,email:' PAYER@EXAMPLE.TEST ',shipping_address:address }
const actor = {type:'card' as const,id:'token-holder'}

test('old auto-named contact check upgrades twice without losing data or accepting unknown targets', async t => {
  const pg = new PGlite()
  t.after(()=>pg.close())
  await pg.exec(`CREATE TABLE d4u_payment_contact (target_type text NOT NULL CHECK(target_type IN ('invoice','cart')),
    amount int CHECK (amount>0)); INSERT INTO d4u_payment_contact VALUES ('invoice',1),('cart',2)`)
  for (let i=0;i<2;i++) {
    const migration = new Migration20261221120000(null!,null!)
    await migration.up()
    for (const q of migration.getQueries()) await pg.exec(String(q))
  }
  await pg.exec("INSERT INTO d4u_payment_contact VALUES ('payment_card',3)")
  await assert.rejects(pg.exec("INSERT INTO d4u_payment_contact VALUES ('custom_order',4)"),/chk_d4u_payment_contact_target_type/)
  await assert.rejects(pg.exec("INSERT INTO d4u_payment_contact VALUES ('invoice',0)"),/check constraint/)
  assert.equal((await pg.query('SELECT 1 FROM d4u_payment_contact')).rows.length,3)
})

test('later allocations never overwrite shipped or conflicting addresses, and a native write failure cannot undo capture',async t=>{
  const {rt,pg,card,draft,pay} = await fixture()
  t.after(()=>pg.close())
  const order = await draft()
  await pay(order.id,10000,'first')
  const active = await getOrder(pg,order.id)
  const nativeId = active.medusa_order_id!
  await pg.exec(`CREATE TABLE "order"(id text PRIMARY KEY,metadata jsonb,customer_id text,status text,version int DEFAULT 1,
      shipping_address_id text,deleted_at timestamptz,updated_at timestamptz);
    CREATE TABLE order_address(id text PRIMARY KEY,first_name text,last_name text,city text,address_1 text,address_2 text,
      province text,country_code text,postal_code text,phone text,company text,deleted_at timestamptz,
      CHECK(address_1 IS DISTINCT FROM 'Fail save'));
    CREATE TABLE order_item(order_id text,version int,deleted_at timestamptz,shipped_quantity int,delivered_quantity int);
    CREATE TABLE order_fulfillment(order_id text,fulfillment_id text,deleted_at timestamptz);
    CREATE TABLE fulfillment(id text,shipped_at timestamptz,delivered_at timestamptz,canceled_at timestamptz,deleted_at timestamptz)`)
  await pg.query(`INSERT INTO "order"(id,metadata,customer_id,status) VALUES($1,$2,$3,'pending')`,
    [nativeId,JSON.stringify({custom_order_id:order.id}),order.customer_id])
  const current = async()=> (await pg.query<Row>('SELECT shipping_address_id FROM "order"')).rows[0].shipping_address_id
  rt.intentGateway=protocolFixture().gateway
  const issued=await card([{custom_order_id:order.id,amount_cents:1500}])
  const i=await createPaymentIntent(rt,{actor,id:issued.access_token,body:{payment_provider:'paypal_ppcp',
    ...contact,shipping_address:{...address,address_1:'Fail save'},idempotency_key:'later'}})
  const warning=t.mock.method(console,'warn',()=>{})
  await capturePaymentIntent(rt,{actor,id:i.id,cardToken:issued.access_token,body:{}})
  assert.equal((await getOrder(pg,order.id)).paid_total_cents,11500)
  assert.equal((await getCard(pg,issued.id)).status,'paid')
  assert.equal(await current(),null)
  assert.match(JSON.stringify(warning.mock.calls.map(c=>c.arguments)),/address sync unavailable/)
  assert.doesNotMatch(JSON.stringify(warning.mock.calls.map(c=>c.arguments)),/Fail save|payer@example|Recipient|2065552345/)
  const attach = ()=>rt.transaction(tx=>attachCardShipping(tx,active,nativeId,address))
  await rt.transaction(tx=>attachCardShipping(tx,{...active,status:'shipped',shipped_at:new Date()},nativeId,address))
  assert.equal(await current(),null)
  await pg.query("INSERT INTO order_fulfillment VALUES ($1,'ful',NULL)",[nativeId])
  await pg.exec("INSERT INTO fulfillment(id,shipped_at) VALUES ('ful',now())")
  await attach()
  assert.equal(await current(),null)
  await pg.exec(`UPDATE fulfillment SET canceled_at=now();
    INSERT INTO order_address(id,first_name) VALUES ('partial','Other');
    UPDATE "order" SET shipping_address_id='partial'`)
  await attach()
  assert.equal(await current(),'partial')
  await pg.exec("UPDATE order_address SET first_name='Recipient'")
  await assert.rejects(rt.transaction(async tx=>{
    await attachCardShipping(tx,active,nativeId,address)
    throw new Error('allocation rolled back')
  }),/allocation rolled back/)
  assert.equal(await current(),'partial')
  assert.equal((await pg.query('SELECT id FROM order_address')).rows.length,1)
  await attach()
  assert.notEqual(await current(),'partial')
  assert.equal((await pg.query<Row>('SELECT * FROM order_address WHERE id=$1',[await current()])).rows[0].address_1,address.address_1)
})

test('PayPal rejects missing US/CA postal codes before v1 intent creation and accepts a versionless request',async t=>{
  const {rt,pg,card,draft}=await fixture()
  t.after(()=>pg.close())
  const issued=await card([{custom_order_id:(await draft()).id,amount_cents:10000}])
  const psp=protocolFixture()
  rt.intentGateway=psp.gateway
  const start=(fields:Row)=>createPaymentIntent(rt,{actor,id:issued.access_token,body:{
    payment_provider:'paypal_ppcp',idempotency_key:'postal-check',...fields}})
  for (const missing of [{...address,postal_code:''},{...address,country_code:'CA',province:'ON',postal_code:undefined}]) {
    await assert.rejects(start({...contact,shipping_address:missing}),(err:any)=>err?.httpStatus===400 && err?.details?.field==='shipping_address.postal_code')
    await assert.rejects(start({...contact,same_address:false,billing_address:missing}),(err:any)=>err?.httpStatus===400 && err?.details?.field==='billing_address.postal_code')
  }
  assert.equal(psp.orders.size,0)
  assert.equal((await pg.query('SELECT 1 FROM d4u_custom_payment_intent')).rows.length,0)
  assert.equal((await start({})).status,'pending_gateway')
  assert.equal((await pg.query('SELECT 1 FROM d4u_payment_contact')).rows.length,0)
})

test('proxy card freezes before PSP, retries canonical payload, separates owners, and fails closed on evidence conflicts',async t=>{
  const {rt,pg,card,draft}=await fixture()
  t.after(()=>pg.close())
  const order = await draft({crm_contact_id:'owner-crm'})
  const issued = await card([{custom_order_id:order.id,amount_cents:10000}])
  const psp = protocolFixture(async()=>{
    assert.equal((await pg.query('SELECT 1 FROM d4u_payment_contact')).rows.length,1)
  })
  rt.intentGateway=psp.gateway
  const start=(patch:Row={})=>createPaymentIntent(rt,{actor,id:issued.access_token,body:{
    payment_provider:'paypal_ppcp',idempotency_key:'first',...contact,...patch}})
  await pg.exec("ALTER TABLE d4u_payment_contact ADD CONSTRAINT reject_freeze CHECK(target_type<>'payment_card')")
  await assert.rejects(start(),/reject_freeze/)
  assert.equal((await pg.query('SELECT 1 FROM d4u_custom_payment_intent')).rows.length,0)
  assert.equal(psp.orders.size,0)
  await pg.exec('ALTER TABLE d4u_payment_contact DROP CONSTRAINT reject_freeze')
  const i=await start()
  assert.equal((await start({same_address:true,email:'payer@example.test',shipping_address:{...address,country_code:'us'}})).id,i.id)
  for (const patch of [{shipping_address:{...address,city:'Changed'}},{email:'different@example.test'},
    {same_address:false,billing_address:address}]) await assert.rejects(start(patch),{httpStatus:409})
  assert.equal(psp.orders.size,1)
  assert.equal((await getOrder(pg,order.id)).medusa_order_id,null)
  const {rows:[row]}=await pg.query<Row>('SELECT * FROM d4u_payment_contact')
  assert.deepEqual([row.session_id,row.collection_id,row.target_type,row.target_id,row.payment_version,row.provider_id],
    [i.intent_no,'card/'+issued.id,'payment_card',issued.id,'v1/'+i.id,'paypal_ppcp'])
  assert.deepEqual([row.contact_json.amount,row.contact_json.customer_id,row.contact_json.owner_email,row.contact_json.email],
    ['100.00',order.customer_id,order.customer_email,'payer@example.test'])
  await capturePaymentIntent(rt,{id:i.id,actor,body:{},cardToken:issued.access_token})
  const paid=await getCard(pg,issued.id), saved=await getOrder(pg,order.id)
  assert.deepEqual([saved.customer_email,saved.customer_id,saved.crm_contact_id,paid.customer_email,paid.customer_id],
    [order.customer_email,order.customer_id,order.crm_contact_id,order.customer_email,order.customer_id])
  assert.equal((await pg.query<Row>("SELECT payload_json FROM d4u_custom_outbox_event WHERE delivery_channel='customer_email'")).rows[0].payload_json.recipient,order.customer_email)
  const staff = async()=> (await orderDetail(pg,order.id,admin) as Row).payments[0].submitted_contact
  assert.equal((await staff()).email,'payer@example.test')
  const crm=await orderDetail(pg,order.id,{type:'staff',id:'crm',role:'staff',is_superadmin:false,crm:{}})
  const customer=await orderDetail(pg,order.id,{type:'customer',id:order.customer_id})
  assert.doesNotMatch(JSON.stringify([publicCard(paid),paid.receipt_json,crm,customer]),/payer@example|Third Lane|2065552345|submitted_contact/)
  await pg.exec("UPDATE d4u_payment_contact SET contact_json=jsonb_set(contact_json,'{email}',to_jsonb('changed@example.test'::text))")
  assert.deepEqual(await staff(),{source:'conflict'})
  await pg.query('UPDATE d4u_payment_contact SET contact_json=$1',[JSON.stringify(row.contact_json)])
  await pg.exec("UPDATE d4u_payment_contact SET contact_json=jsonb_set(contact_json,'{amount}','42')")
  assert.deepEqual(await staff(),{source:'conflict'})
  await pg.exec("UPDATE d4u_payment_contact SET business_env='elsewhere'")
  assert.deepEqual(await staff(),{source:'unavailable'})
})

test('hosted Ocean Card and Apple Pay retain effective billing and payer email without sending delivery as billing',async t=>{
  const {rt,pg,card,draft}=await fixture()
  t.after(()=>pg.close())
  rt.intentGateway=protocolFixture().gateway
  for (const provider of ['ocean_card','ocean_applepay']) {
    const order=await draft()
    const issued=await card([{custom_order_id:order.id,amount_cents:400}])
    const start=(patch:Row={})=>createPaymentIntent(rt,{actor,id:issued.access_token,ip:'192.0.2.1',body:{
      ...contact,payment_provider:provider,idempotency_key:provider,same_address:false,
      billing_address:{...address,first_name:'Payer',address_1:'1 Billing St'},...patch}})
    await assert.rejects(start({shipping_address:{...address,postal_code:''}}),{httpStatus:400})
    const i=await start()
    const {fields,mode}=i.session!
    assert.deepEqual([mode,fields.billing_firstName,fields.billing_email,fields.billing_address],
      ['hosted','Payer','payer@example.test','1 Billing St'])
    const f=(await pg.query<Row>('SELECT * FROM d4u_payment_contact WHERE session_id=$1',[i.intent_no])).rows[0]
    assert.equal(f.provider_id,provider)
    assert.equal(f.contact_json.shipping_address.first_name,'Recipient')
    assert.equal(f.contact_json.billing_address.first_name,'Payer')
    assert.doesNotMatch(JSON.stringify(f),/192\.0\.2|signValue|backUrl/)
  }
})

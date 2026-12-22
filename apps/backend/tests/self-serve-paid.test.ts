import { randomUUID } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './customization-fixture'
import { protocolFixture } from './custom-gateway-fixture'
import { nativeReadFixture, linkPromotions } from './order-center-fixture'
import { capturePaymentIntent, createPaymentIntent } from '../src/workflows/customization/intents'
import { database } from '../src/modules/payment-shared/security'
import { reconcileSelfServe, selfServeEvent, verifySelfServe, enqueueSelfServe } from '../src/lib/self-serve-paid'
import type { Row } from '../src/modules/customization/store'

test('settled self-serve allocations notify once per payment, including a partial tranche and the final balance',async t=>{
  const {pg,rt,draft,card}=await fixture()
  const prev={...process.env}
  Object.assign(process.env,{DATABASE_URL:'postgres://'+randomUUID(),STOREFRONT_URL:'https://testmedusa.365d4u.com',BUSINESS_ENVIRONMENT:'test'})
  const pool=database(process.env.DATABASE_URL!)
  t.after(async()=>{process.env=prev;await pg.close();await pool.end()})
  t.mock.method(pool,'query',(q:string,args:any[])=>pg.query(q,args))
  rt.intentGateway=protocolFixture().gateway
  const o=await draft({product_total_cents:10000,shipping_fee_cents:0})
  await pg.query("UPDATE d4u_custom_order SET source='storefront_self_serve' WHERE id=$1",[o.id])
  const actor={type:'card' as const,id:'token-holder'}
  const contact={contact_version:1,email:'payer@example.test',shipping_address:{
    first_name:'Payer',last_name:'Test',address_1:'3 Test',phone:'5550100',
    country_code:'US',province:'WA',city:'Seattle',postal_code:'98101'}}
  for(const [key,amount] of [3000,3000,4000].entries()){
    const issued=await card([{custom_order_id:o.id,amount_cents:amount}])
    const i=await createPaymentIntent(rt,{actor,id:issued.access_token,body:{payment_provider:'paypal_ppcp',...contact,idempotency_key:'card-'+key}})
    await capturePaymentIntent(rt,{actor,id:i.id,cardToken:issued.access_token,body:{}})
  }
  await nativeReadFixture(pg)
  await linkPromotions(pg)
  await pg.exec(`ALTER TABLE d4u_content_record ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN updated_at timestamptz DEFAULT now();
    CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL`)
  const scan=()=>reconcileSelfServe(pg,'2020-01-01T00:00:00Z',{warn(){}})
  const list=async()=>(await pg.query<Row>("SELECT payload FROM d4u_content_record WHERE key LIKE 'paid-notification:%' ORDER BY payload->'payload'->'payment_sequence'")).rows.map(r=>r.payload)
  const ids=(await pg.query<Row>('SELECT id FROM d4u_custom_payment_tranche ORDER BY created_at')).rows
  const first=await selfServeEvent(pg,ids[0].id)
  await pg.query("UPDATE d4u_custom_payment_tranche SET metadata_json=metadata_json-'storefront_payment_sequence' WHERE id=$1",[ids[0].id])
  assert.deepEqual(await scan(),{scanned:2,failures:0})
  assert.equal((await list()).length,4)
  await enqueueSelfServe(pg,first)
  await enqueueSelfServe(pg,await selfServeEvent(pg,ids[0].id))
  assert.equal((await scan()).scanned,0)
  const notices=await list()
  assert.equal(notices.length,6)
  assert.equal(new Set(notices.map(n=>n.message_id)).size,6)
  assert.equal(notices.filter(n=>n.channel==='email').length,3)
  const messages=notices.filter(n=>n.channel==='queue')
  assert.deepEqual(messages.map(n=>[n.payload.payment_stage,n.payload.payment_sequence,n.payload.amount]),
    [['deposit',1,30],['installment',2,30],['balance',3,40]])
  for(const n of notices) {
    assert.equal(n.payload.email,'payer@example.test')
    assert.equal(await verifySelfServe(pg,n),null)
  }
  assert.equal(await verifySelfServe(pg,{...notices[0],channel:'customer_email'}),'INVALID_SELF_SERVE_CHANNEL')
  messages[0].payload.amount=99
  assert.equal(await verifySelfServe(pg,messages[0]),'SELF_SERVE_CAPTURE_CHANGED')
  await pg.query("UPDATE d4u_custom_order SET source='crm' WHERE id=$1",[o.id])
  await assert.rejects(selfServeEvent(pg,ids[0].id),/NOT_VERIFIED/)
})

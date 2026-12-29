// Run on an isolated local PostgreSQL fixture via PGHOST=/tmp/... node
// --require ts-node/register --test integration-tests/payment-wave3-postgres.ts
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { paymentAlert } from '../src/lib/payment-alerts'
import { invoicePaymentLock } from '../src/lib/invoices'
import { legacyGatewayResult } from '../src/lib/woo-legacy-notices'
import { RESPONSE_FIELDS } from '../src/modules/oceanpayment/protocol'
import { recordEvidence } from '../src/modules/payment-shared/evidence'
import { database, sha256 } from '../src/modules/payment-shared/security'

test('concurrent migrated Woo and native payments allocate once, replay safely and flag the loser',async t=>{
  const host=process.env.PGHOST
  if (!host?.startsWith('/tmp/')) throw new Error('An isolated local PostgreSQL test socket is required')
  const schema='wave3_'+randomUUID().replaceAll('-','')
  const url='postgresql://local_wave3@localhost:54765/payment_wave3_test?host='+encodeURIComponent(host)+
    '&options='+encodeURIComponent('-c search_path='+schema)
  const original=process.env
  process.env={...original,DATABASE_URL:url,BUSINESS_ENVIRONMENT:'test',WOO_INVOICE_LINKS_ENABLED:'false',
    OCEAN_ACCOUNT:'test',OCEAN_TERMINAL:'fixture',OCEAN_SECURE_CODE:'local-only',PAYMENT_ALERT_FEISHU_ENABLED:'false'}
  const db=database(url)
  await db.query('CREATE SCHEMA '+schema)
  t.after(async()=>{
    process.env=original
    await db.query('DROP SCHEMA '+schema+' CASCADE')
    await db.end()
  })
  await db.query(readFileSync('../../scripts/sql/woo-payment-links.sql','utf8'))
  await db.query(`
    CREATE TABLE d4u_content_record (key text PRIMARY KEY,payload jsonb,deleted_at timestamptz,updated_at timestamptz);
    CREATE TABLE payment (payment_collection_id text,captured_at timestamptz,deleted_at timestamptz);
    CREATE TABLE d4u_payment_gateway_evidence (business_env text,gateway_family text,psp_transaction_id text,
      target_type text,target_ref text,session_id text,amount_minor bigint,currency_code text,
      allocation_status text,note text,PRIMARY KEY(business_env,gateway_family,psp_transaction_id));
    CREATE UNIQUE INDEX winner ON d4u_payment_gateway_evidence(business_env,target_type,target_ref)
      WHERE allocation_status IN ('allocated','manual_resolution_required')`)
  for (const [index,first] of ['legacy','native','race'].entries()) {
    const number=String(100100+index),order='ord_'+number
    const invoice={display_id:number,token:'a'.repeat(64),created_by:'api:woo-bill',order_id:order,
      payment_collection_id:'pc_'+number,amount:10,currency_code:'usd'}
    const bill={status:'wc-pending',medusa_invoice_id:order,currency:'USD',total_amount:10}
    await db.query('INSERT INTO d4u_content_record(key,payload) VALUES ($1,$2),($3,$4)',
      ['order:'+number,bill,'invoice:'+number,invoice])
    await db.query('INSERT INTO d4u_woo_payment_link(order_number,key_hash,token,amount) VALUES ($1,$2,$3,10)',
      [number,'test',invoice.token])
    const fields:Record<string,string>={account:'test',terminal:'fixture',order_number:number,
      order_amount:'10.00',order_currency:'USD',payment_id:'old_'+number,payment_authType:'0',payment_status:'1'}
    fields.signValue=sha256(RESPONSE_FIELDS.map(k=>fields[k] ?? '').join('')+'local-only')
    const legacy=()=>legacyGatewayResult({method:'POST',params:{gateway:'card'},headers:{},
      body:Buffer.from(JSON.stringify(fields)),scope:{resolve:()=>({execute:(key:string,fn:()=>Promise<unknown>)=>{
        assert.equal(key,invoicePaymentLock(invoice))
        return fn()
      }})}})
    // Simulate provider evidence arriving before its workflow obtains the
    // distributed invoice lock. PostgreSQL must arbitrate in either order.
    const native=async()=>{
      const client=await db.connect()
      try {
        await client.query('BEGIN')
        await recordEvidence(client,{targetType:'invoice',targetRef:order,family:'paypal',amount:1000n,
          id:'new_'+number,currency:'USD',session:'payses_'+number})
        await client.query('COMMIT')
      } catch (error) { await client.query('ROLLBACK');throw error }
      finally { client.release() }
    }
    if (first==='legacy') await legacy()
    if (first==='native') await native()
    await Promise.all([legacy(),native()])
    await legacy()
    const {rows}=await db.query('SELECT * FROM d4u_payment_gateway_evidence WHERE target_ref=$1 ORDER BY allocation_status',[order])
    assert.deepEqual(rows.map(r=>r.allocation_status),['allocated','unallocated_extra_capture'])
    if (first!=='race') assert.equal(rows[0].gateway_family,first==='legacy'?'ocean':'paypal')
    const {rows:[saved]}=await db.query('SELECT payload FROM d4u_content_record WHERE key=$1',['order:'+number])
    assert.equal(saved.payload.legacy_receipt_review,true)
    assert.equal(saved.payload.status,rows[0].gateway_family==='ocean'?'wc-processing':'wc-pending')
  }
  await t.test('a dispute can resolve the original billing details from the committed PSP reference',async t=>{
    await db.query(`CREATE TABLE payment_session (id text, data jsonb);
      CREATE TABLE d4u_payment_contact (session_id text, business_env text, provider_id text, contact_json jsonb);
      CREATE TABLE d4u_custom_payment_intent (intent_no text,customer_email text,payment_card_id text,custom_order_id text);
      CREATE TABLE d4u_custom_payment_card (id text,card_no text);
      CREATE TABLE order_cart (cart_id text,order_id text,deleted_at timestamptz);
      CREATE TABLE "order" (id text,display_id int);
      INSERT INTO "order" VALUES ('ord_100101',100101);
      INSERT INTO d4u_payment_contact VALUES ('payses_100101','test','pp_paypal_paypal',
        '{"email":"payer+full@example.test","access_token":"inv_private"}')`)
    Object.assign(process.env,{PAYMENT_ALERT_FEISHU_ENABLED:'true',PAYMENT_ALERT_FEISHU_CHAT_ID:'fixture',
      PAYMENT_ALERT_FEISHU_WEBHOOK_URL:'https://example.invalid/fixture'})
    const message=new Promise<string>((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('Missing local alert')),3000)
      t.mock.method(globalThis,'fetch',async (_url:string,init:RequestInit)=>{
        clearTimeout(timeout)
        resolve(JSON.stringify(JSON.parse(String(init.body)).card))
        return Response.json({code:0})
      })
    })
    paymentAlert('dispute','test-lookup',{channel:'paypal',transaction:'new_100101'})
    const text=await message
    for (const field of ['100101','payer+full@example.test','10.00 USD','PayPal','?q=100101','new_100101']) {
      assert.ok(text.includes(field),field)
    }
    assert.doesNotMatch(text,/inv_private|access_token/)
  })
})

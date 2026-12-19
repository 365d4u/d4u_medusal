import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { database } from '../src/modules/payment-shared/security'
import { invoiceHistory,invoiceReportDate,paymentDetails } from '../src/lib/invoice-reporting'
test('Invoice reporting uses Beijing calendar boundaries and rejects invalid dates',()=>{
 assert.equal(invoiceReportDate(undefined,new Date('2026-09-23T15:59:59Z')),'2026-09-23')
 assert.equal(invoiceReportDate(undefined,new Date('2026-09-23T16:00:00Z')),'2026-09-24')
 assert.throws(()=>invoiceReportDate('2026-02-30'))
 assert.throws(()=>invoiceReportDate('2026-9-24'))
})
test('Staff payment detail exposes transaction information without secrets or full card numbers',()=>{
 const fixture={id:'pay_1',provider_id:'pp_paypal_paypal',amount:'12.50',data:{binding:{order_id:'paypal_1',session_id:'payses_1'},seal:'secret-seal',capture_id:'capture_1',approval_url:'secret-url',fields:{signValue:'secret-signature'}}}
 const result=paymentDetails(fixture,{card_number:'4111111111111111',payment_id:'ocean_1',signValue:'secret-signature',payment_details:'number 4111111111111111 rejected'})
 assert.equal(result.transaction_id,'capture_1');assert.equal(result.provider_order_id,'paypal_1');assert.equal(result.receipt?.card_last_four,'1111')
 assert.doesNotMatch(JSON.stringify(result),/secret-|4111111111111111/)
})

test('Order history omits delivery work and completion timestamp rewrites before pagination',async t=>{
 const previous=process.env.DATABASE_URL
 process.env.DATABASE_URL='postgres://invoice-history-fixture'
 const pg=new PGlite(),pool=database(process.env.DATABASE_URL)
 t.mock.method(pool,'query',(sql:string,args:any[])=>pg.query(sql,args))
 try{
  await pg.exec(`
   CREATE TABLE d4u_invoice_audit (
    id bigserial PRIMARY KEY, invoice_number text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now(),
    source text NOT NULL, operation text NOT NULL, actor text, actor_name_snapshot text, before_value jsonb, after_value jsonb
   );
   CREATE FUNCTION d4u_invoice_actor_name(text) RETURNS text LANGUAGE sql AS 'SELECT $1';
   INSERT INTO d4u_invoice_audit(invoice_number,source,operation,before_value,after_value) VALUES
    ('100','order','UPDATE','{"email":"old@example.com"}','{"email":"new@example.com"}'),
    ('100','payment_collection','UPDATE','{"completed_at":null,"status":"authorized"}','{"completed_at":"first","status":"completed"}'),
    ('100','payment_collection','UPDATE','{"completed_at":"first","status":"completed"}','{"completed_at":"second","status":"completed"}'),
    ('100','invoice_email','UPDATE','{"state":"sending"}','{"state":"retry"}'),
    ('100','payment_notification','INSERT',NULL,'{"channel":"email","state":"pending"}'),
    ('100','payment_notification','UPDATE','{"state":"sending"}','{"channel":"email","state":"sent"}'),
    ('100','payment_notification','UPDATE','{"state":"sending"}','{"channel":"customer_email","state":"sent"}'),
    ('100','payment_notification','INSERT',NULL,'{"channel":"customer_email","state":"skipped"}');
   INSERT INTO d4u_invoice_audit(invoice_number,source,operation,before_value,after_value)
   SELECT '100','payment_notification','UPDATE','{"state":"retry"}','{"channel":"queue","state":"sending"}'
   FROM generate_series(1,60);
  `)
  const summary=await invoiceHistory('100',undefined,true)
  assert.deepEqual(summary.events.map(e=>e.after_value.state||e.after_value.status||e.source),
   ['skipped','sent','sent','retry','completed','order'])
  assert.equal(summary.next_cursor,null)
  const raw=await invoiceHistory('100')
  assert.equal(raw.events.length,50)
  assert.ok(raw.events.every(e=>e.after_value.state==='sending'))
  const older=await invoiceHistory('100',raw.next_cursor)
  assert.equal(older.events.length,18)
  assert.ok(older.events.some(e=>e.after_value.completed_at==='second'))
 }finally{
  if(previous===undefined)delete process.env.DATABASE_URL
  else process.env.DATABASE_URL=previous
  await pg.close()
  await pool.end()
 }
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { nativeReadFixture } from './order-center-fixture'
import { invoiceReportCTE } from '../src/lib/invoice-reporting'
import { invoiceReceiptPayment } from '../src/lib/invoice-receipt'
import { callbackEvents } from '../src/lib/payment-bills-detail'
import { oceanPaidTimes, oceanHeldTimeSql } from '../src/modules/payment-shared/ocean-payment-time'
import { paidPayload } from '../src/lib/paid-notifications'

const hold = '2026-12-20T05:00:59.955Z'
const success = '2026-12-20T06:00:17.202Z'
const posted = '2026-12-21T01:48:01.137Z'
const provider = 'pp_oceanpayment-klarna_oceanpayment'

for (const ref of ['ip','17']) test('Invoice time comes from the first recorded matching callback for '+ref, async t=>{
  const pg=new PGlite()
  t.after(()=>pg.close())
  await nativeReadFixture(pg)
  await pg.exec("ALTER TABLE d4u_content_record ADD created_at timestamptz DEFAULT now()")
  const data={invoice_number:'17',ocean_payment_id:'test-trade',binding:{
    session_id:'ip',trade_id:'test-trade',method:'Klarna',...(ref!=='ip' && {order_number:ref}),
  }}
  const receipt={order_number:ref,payment_id:'test-trade',payment_authType:'1',payment_status:'1',
    notice_type:'transaction',response_type:'1',methods:'Klarna',order_currency:'USD',order_amount:'150.00'}
  await pg.query(`UPDATE payment SET provider_id=$1,data=$2,captured_at=$3,amount=150 WHERE id='i'`,[provider,data,posted])
  await pg.query(`UPDATE payment_session SET provider_id=$1,data=$2 WHERE id='ip'`,[provider,data])
  await pg.query(`UPDATE capture SET created_at=$1 WHERE payment_id='i'`,[posted])
  await pg.query(`INSERT INTO d4u_content_record(id,key,payload) VALUES ('rx','ocean-receipt:ip',$1)`,[receipt])
  const pending={...receipt,payment_status:'-1'}
  const notice=(at:string,after:object,before?:object,provenance='recorded')=>pg.query(`
    INSERT INTO d4u_invoice_audit(invoice_number,source,operation,provenance,occurred_at,before_value,after_value)
    VALUES('17','ocean_receipt',$1,$2,$3,$4,$5)`,[before?'UPDATE':'INSERT',provenance,at,before??null,after])
  const payment={id:'i',payment_session_id:'ip',provider_id:provider,amount:150,captured_at:posted,data}
  const times=()=>oceanPaidTimes(pg,[payment])
  const report=async()=> (await pg.query<{paid_at:Date,day:string,n:number}>(invoiceReportCTE+`
    SELECT paid_at,(paid_at AT TIME ZONE 'Asia/Shanghai')::date::text AS day,count(*) OVER()::int AS n
    FROM invoice_report WHERE payload->>'display_id'='17'`)).rows[0]
  await notice(hold,pending)
  await notice(hold,{...receipt,payment_id:'another-trade'})
  await notice(hold,{...receipt,order_number:'another-invoice'})
  await notice(hold,receipt,undefined,'inferred')
  assert.equal((await times()).size,0)
  assert.equal((await report()).day,'2026-12-21')
  await notice(success,receipt,pending)
  await notice(posted,receipt,receipt)
  await notice(posted,receipt)
  const confirmed=await times()
  assert.deepEqual(confirmed.get('i'),{heldAt:new Date(hold),paidAt:new Date(success)})
  assert.deepEqual(await report(),{day:'2026-12-20',paid_at:new Date(success),n:1})
  const session=(await pg.query<any>(`SELECT s.*,r.payload AS receipt,${oceanHeldTimeSql('s')} AS held_at
    FROM payment_session s JOIN d4u_content_record r ON r.key='ocean-receipt:'||s.id WHERE s.id='ip'`)).rows[0]
  const events=callbackEvents([{...session,amount:150}],[{...payment,receipt,callback_at:new Date(success)}])
  assert.deepEqual(events.map(e=>[e.state,e.created_at]),[['pending',hold],['captured',success]])
  assert.deepEqual(invoiceReceiptPayment([{payments:[payment]}],150,confirmed),{
    paid_at:success,held_at:hold,provider_id:provider,time_basis:'receipt_received_at',
  })
  assert.equal(paidPayload({total:150,display_id:17,created_at:hold},payment,confirmed.get('i')?.paidAt)?.pay_time,
    '2026-12-20 14:00:17')
  const card={...receipt,payment_authType:'2',methods:'Credit Card',payment_id:'card-trade'}
  await notice(success,card)
  await pg.query(`UPDATE d4u_content_record SET payload=$1 WHERE id='rx'`,[card])
  await pg.query(`UPDATE payment SET provider_id=$1,data=$2 WHERE id='i'`,
    ['pp_oceanpayment_oceanpayment',{...data,ocean_payment_id:card.payment_id}])
  const cardTimes=await times()
  assert.equal(cardTimes.get('i')?.paidAt.toISOString(),success)
  assert.equal(cardTimes.get('i')?.heldAt,undefined)
  await pg.query(`UPDATE payment SET provider_id=$1,data=$2 WHERE id='i'`,[provider,data])
  await pg.query(`UPDATE d4u_content_record SET payload=$1 WHERE id='rx'`,[receipt])
  await pg.exec("DELETE FROM capture WHERE payment_id='i'")
  assert.equal((await report()).paid_at.toISOString(),success)
  await pg.query(`UPDATE d4u_content_record SET payload=$1 WHERE id='rx'`,[{...receipt,order_amount:'15.00'}])
  assert.equal((await report()).paid_at.toISOString(),posted)
  await pg.query(`UPDATE d4u_content_record SET payload=$1 WHERE id='rx'`,[pending])
  assert.equal((await times()).size,0)
  await pg.query(`UPDATE d4u_content_record SET payload=$1 WHERE id='rx'`,[receipt])
  await pg.exec("UPDATE payment SET captured_at=NULL WHERE id='i'")
  assert.equal((await report()).paid_at,null)
})

test('partial captures keep their actual settlement order',()=>{
  const split={id:'partial',provider_id:provider,amount:150,captured_at:posted,captures:[
    {id:'c1',amount:100,created_at:hold},{id:'c2',amount:50,created_at:posted},
  ]}
  assert.equal(invoiceReceiptPayment([{payments:[split]}],150,
    new Map([['partial',{paidAt:new Date(success)}]]))?.paid_at,posted)
})

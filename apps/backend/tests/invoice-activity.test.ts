import {test} from 'node:test'
import assert from 'node:assert/strict'
import {trackInvoiceAction} from '../src/lib/invoice-activity'
import {database} from '../src/modules/payment-shared/security'

test('Payment actions retain correlated outcomes without logging raw payloads or gateway exceptions',async t=>{
 const old=process.env.DATABASE_URL;process.env.DATABASE_URL='postgres://fixture:fixture@127.0.0.1:1/invoice_activity_test'
 const rows:any[]=[],pool=database(process.env.DATABASE_URL)
 t.mock.method(pool,'query',async(_sql:any,params:any)=>{rows.push({number:params[0],operation:params[1],data:JSON.parse(params[2])});return {rows:[]}})
 const scope={resolve:()=>({error:()=>{throw Error('Unexpected logging failure')}})},record={display_id:200020,order_id:'order_fixture',amount:1,currency_code:'usd',token:'SECRET'}
 try{
  const session={session:{id:'payses_fixture',provider_id:'pp_paypal_paypal',data:{secret:'SECRET'}}}
  assert.equal(await trackInvoiceAction(scope,record,'payment',{provider_id:'pp_paypal_paypal',payment_version:3,card_number:'4111111111111111'},async()=>session),session)
  assert.equal(rows[0].operation,'REQUESTED');assert.equal(rows[1].operation,'SUCCEEDED');assert.equal(rows[0].data.request_id,rows[1].data.request_id);assert.equal(rows[1].data.payment_session_id,'payses_fixture')
  const error=Object.assign(new Error('SECRET gateway payload'),{type:'invalid_data'})
  await assert.rejects(trackInvoiceAction(scope,record,'complete',{},async()=>{throw error}),e=>e===error)
  assert.equal(rows[3].operation,'FAILED');assert.equal(rows[3].data.error_code,'invalid_data');assert.notEqual(rows[1].data.request_id,rows[3].data.request_id)
  assert.doesNotMatch(JSON.stringify(rows),/SECRET|4111111111111111/)
  await t.test('Refund and payment hold reasons survive in the failed audit entry',async()=>{
   for(const message of ['This invoice has been refunded.','Payment is awaiting confirmation. Please do not pay again.']){
    const blocked=new Error(message)
    await assert.rejects(trackInvoiceAction(scope,record,'payment',{},async()=>{throw blocked}),e=>e===blocked)
    assert.equal(rows.at(-1).operation,'FAILED')
    assert.equal(rows.at(-1).data.error_reason,message)
   }
  })
 }finally{if(old===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=old;await pool.end()}
})

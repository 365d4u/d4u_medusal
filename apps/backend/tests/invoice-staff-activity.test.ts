import {test} from 'node:test'
import assert from 'node:assert/strict'
import {database} from '../src/modules/payment-shared/security'
import {recordStaffInvoiceAction,staffInvoiceTarget} from '../src/lib/invoice-staff-activity'

test('Public checkout and read requests never require or inherit Staff audit identity',()=>{
 assert.equal(staffInvoiceTarget('POST','/store/invoices/200020/payment'),null)
 assert.equal(staffInvoiceTarget('GET','/admin/orders/order_1'),null)
 assert.deepEqual(staffInvoiceTarget('POST','/admin/orders/order_1/complete?fields=id'),{resource:'orders',id:'order_1',action:'complete'})
 assert.deepEqual(staffInvoiceTarget('POST','/admin/payments/pay_1/capture'),{resource:'payments',id:'pay_1',action:'capture'})
})
test('Native backend state changes retain trusted Feishu name and persist before responding',async t=>{
 const old=process.env.DATABASE_URL;process.env.DATABASE_URL='postgres://fixture:fixture@127.0.0.1:1/staff_activity_test'
 const pool=database(process.env.DATABASE_URL),writes:any[]=[],order:any={status:'pending'}
 t.mock.method(pool,'query',async(sql:any,args:any)=>{
  if(sql.startsWith('SELECT r.payload'))return {rows:[{payload:{display_id:200020,order_id:'order_1',payment_collection_id:'paycol_1'}}]}
  if(sql.startsWith('SELECT o.status'))return {rows:[{order_status:order.status,captured_amount:10}]}
  if(sql.startsWith('INSERT INTO')){writes.push(args);return {rows:[]}}
  throw Error('Unexpected SQL')
 })
 try{
  let done:any;const response=new Promise(r=>done=r)
  const res:any={statusCode:200,json:(value:any)=>{assert.equal(writes.length,1);done(value);return res}}
  const req={method:'POST',originalUrl:'/admin/orders/order_1/complete',auth_context:{actor_type:'user',actor_id:'user_fixture',auth_provider:'feishu',user_metadata:{feishu:{name:'Verified Feishu Name'}}},body:{actor:'attacker',name:'Forged name'},scope:{resolve:()=>({error:()=>{throw Error('Unexpected audit error')}})}}
  await recordStaffInvoiceAction(req,res,()=>{order.status='completed';res.json({order:{status:'completed'}})})
  assert.deepEqual(await response,{order:{status:'completed'}});assert.equal(writes[0][1],'user_fixture');assert.equal(writes[0][2],'Verified Feishu Name');assert.equal(JSON.parse(writes[0][3]).order_status,'pending');assert.equal(JSON.parse(writes[0][4]).order_status,'completed')
  assert.doesNotMatch(JSON.stringify(writes),/attacker|Forged/)
 }finally{if(old===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=old;await pool.end()}
})

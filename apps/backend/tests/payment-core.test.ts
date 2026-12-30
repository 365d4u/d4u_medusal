import { disabledRefund } from './historical-refund-fixture'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { BigNumber } from '@medusajs/framework/utils'
import { PGlite } from '@electric-sql/pglite'
import { decimal, minorUnits, paymentCurrency } from '../src/modules/payment-shared/money-amount'
import { oceanFinality } from '../src/modules/payment-shared/ocean-finality'
import { recordEvidence } from '../src/modules/payment-shared/evidence'
import { database, seal, sha256 } from '../src/modules/payment-shared/security'
import PayPal from '../src/modules/paypal/service'
import Ocean from '../src/modules/oceanpayment/service'
import { RESPONSE_FIELDS } from '../src/modules/oceanpayment/protocol'
import { GET as anomalies } from '../src/api/admin/payment-reconciliation/anomalies/route'
import { checkoutFixture, migrateV9, migrateCheckout } from './storefront-fixture'

test('exact USD parsing handles padded Medusa raw values and refuses unsafe input',()=>{
  for (const n of ['12.34','0.01','123456789012345678.12']) {
    const b = new BigNumber(n)
    for (const input of [b,b.raw,n,{value:n}]) assert.equal(decimal(input),n)
  }
  assert.equal(minorUnits({value:12.34}),1234n)
  for (const input of [null,{},[],true,0,'0.0000','1.0001','1e5',NaN,Infinity,Number.MAX_SAFE_INTEGER,
    {value:NaN},{value:-1},{value:{}},{toString:()=> '1.00'}]) assert.throws(()=>decimal(input))
  assert.throws(()=>paymentCurrency('eur'))
})

test('V11 migration preserves active leases, historical data and reserved funds through repeated rollback',async t=>{
  const pg=new PGlite()
  t.after(()=>pg.close())
  await migrateV9(pg,'up')
  await pg.query(`INSERT INTO d4u_storefront_checkout_attempt(id,attempt_ref,capability_hash,idempotency_key,fingerprint_hash,
    cart_id,cart_revision,provider_id,return_profile,amount_major,currency_code,state,expires_at)
    VALUES('id','ref','hash','key','fp','cart','rev','provider','profile','12.34','usd','captured_order_pending',now())`)
  await migrateCheckout(pg,'up')
  await pg.exec(`UPDATE d4u_storefront_checkout_attempt SET recovery_lease_token='lease',recovery_attempts=4,next_recovery_at=now();
    INSERT INTO d4u_payment_refund_guard VALUES('test','key','c','s',100,'USD','pending_reconciliation');`)
  await pg.transaction(tx=>recordEvidence(tx,{targetType:'invoice',targetRef:'o',id:'c',session:'s',amount:100n,currency:'usd',family:'paypal'}))
  const snapshot = async()=>Promise.all(['d4u_storefront_checkout_attempt','d4u_payment_refund_guard','d4u_payment_gateway_evidence']
    .map(table=>pg.query('SELECT * FROM '+table).then(r=>r.rows)))
  const before = await snapshot()
  for (let i=0;i<2;i++) {
    await migrateCheckout(pg,'down')
    assert.deepEqual((await pg.query('SELECT amount_major FROM d4u_storefront_checkout_attempt')).rows,[{amount_major:'12.34'}])
    await migrateCheckout(pg,'up')
    assert.deepEqual(await snapshot(),before)
  }
})

const secret='fixture'
async function setup(t:TestContext) {
  const {pg}=await checkoutFixture()
  t.after(()=>pg.close())
  const url='postgres://fixture-'+randomUUID()
  const query=async(sql:string,args?:any[])=>({...await pg.query(sql,args),command:sql})
  t.mock.method(database(url),'connect',async()=>({query,release(){}}))
  t.mock.method(database(url),'query',query)
  const options:any={database_url:url,session_secret:secret,account:'acc',terminal:'term',secure_code:secret}
  return {url,pg,options}
}

test('native PayPal refund attempts never read the gateway or change historical reservations',async t=>{
  const {pg,options}=await setup(t)
  const provider=new PayPal({},options)
  const request=t.mock.method(provider as any,'request',()=>assert.fail('Unexpected gateway call'))
  const binding={order_id:'o',session_id:'payses_1',currency:'USD',amount:'12.35'}
  const data={binding,seal:seal(binding,secret),capture_id:'capture'}
  for (const status of ['succeeded','pending_reconciliation','in_progress','failed_confirmed']) {
    await pg.query(`INSERT INTO d4u_payment_refund_guard
      VALUES('test',$1,'capture','payses_1',1234,'USD',$2)`,[sha256(status),status])
  }
  const saved=async()=> (await pg.query('SELECT * FROM d4u_payment_refund_guard ORDER BY request_key')).rows
  const before=await saved()
  await Promise.all(['new','new','succeeded','pending_reconciliation','in_progress','failed_confirmed'].map(key=>
    assert.rejects(provider.refundPayment({data,amount:new BigNumber('12.34').raw!,context:{idempotency_key:key}}),disabledRefund)))
  assert.equal(request.mock.callCount(),0)
  assert.deepEqual(await saved(),before)
})

test('Ocean notification and lookup terminal codes cannot substitute for each other',()=>{
  for(const auth of ['','1','3','unknown']) assert.equal(oceanFinality('notification',{payment_status:'1',payment_authType:auth,auth_status:'3'}),'pending')
  for(const auth of ['','2','unknown']) assert.equal(oceanFinality('query',{payment_results:'1',auth_status:auth,payment_authType:'2'}),'pending')
  // Official check/normal auth_status semantics: 0=normal, 1=Void, 2=Pending, 3=Capture
  assert.equal(oceanFinality('query',{payment_results:'-1',auth_status:'2',payment_details:'80000:Transaction Approved'}),'pending')
  assert.equal(oceanFinality('query',{payment_results:'-1',auth_status:'2'}),'pending')
  assert.equal(oceanFinality('query',{payment_results:'0',auth_status:'2'}),'pending')
  assert.equal(oceanFinality('query',{payment_results:'15',auth_status:'2'}),'pending')
  assert.equal(oceanFinality('query',{payment_results:'-1',auth_status:'0',payment_details:'80000:Transaction Approved'}),'pending')
  assert.equal(oceanFinality('query',{payment_results:'-1',auth_status:'1',payment_details:'80000:Transaction Approved'}),'pending')
  assert.equal(oceanFinality('query',{payment_results:'1',auth_status:'1',payment_authType:'2'}),'declined')
  assert.equal(oceanFinality('query',{payment_results:'-1',auth_status:'1'}),'declined')
  assert.equal(oceanFinality('query',{payment_results:'0',auth_status:'1'}),'declined')
  assert.equal(oceanFinality('query',{payment_results:'15',auth_status:'1'}),'declined')
  assert.equal(oceanFinality('query',{payment_results:'1',auth_status:'1',payment_debitTime:'0000-00-00 00:00:00'}),'declined')
  assert.equal(oceanFinality('query',{payment_results:'1',auth_status:'1',payment_debitTime:'2026-12-20 14:00:17'}),'pending')
  assert.equal(oceanFinality('query',{payment_results:'-1',auth_status:'1',payment_debitTime:'2026-12-20 14:00:17'}),'pending')
  assert.equal(oceanFinality('notification',{payment_status:'1',payment_authType:'2'}),'captured')
  assert.equal(oceanFinality('query',{payment_results:'1',auth_status:'3'}),'captured')
  assert.equal(oceanFinality('query',{payment_results:'1',auth_status:'0'}),'captured')
  assert.equal(oceanFinality('query',{payment_results:'17',auth_status:''}),'declined')
  assert.equal(oceanFinality('query',{payment_results:'17',auth_status:'0'}),'declined')
  for(const auth of ['1','2','3','unknown']) assert.equal(oceanFinality('query',{payment_results:'17',auth_status:auth}),'pending')
  assert.equal(oceanFinality('notification',{payment_status:'17',payment_authType:'0'}),'pending')
})

test('signed Ocean receipts fence pre-authorization, retain first success and reconcile extra and switched invoice debits',async t=>{
  const {pg,options,url}=await setup(t)
  const ocean=new Ocean({},options)
  const old=process.env.DATABASE_URL
  process.env.DATABASE_URL=url
  t.after(()=>{if(old)process.env.DATABASE_URL=old;else delete process.env.DATABASE_URL})
  await pg.exec(`ALTER TABLE payment_session ADD COLUMN amount numeric DEFAULT 10, ADD COLUMN currency_code text DEFAULT 'usd';
    ALTER TABLE d4u_content_record ADD COLUMN created_at timestamptz, ADD COLUMN updated_at timestamptz;
    CREATE UNIQUE INDEX key_alive ON d4u_content_record(key) WHERE deleted_at IS NULL;
    CREATE TABLE order_payment_collection(order_id text,payment_collection_id text,deleted_at timestamptz);
    CREATE TABLE payment_collection(id text,amount numeric,captured_amount numeric,currency_code text,deleted_at timestamptz);
    INSERT INTO order_payment_collection VALUES('ord','invoice_pc',null);
    INSERT INTO payment_collection VALUES('invoice_pc',10,0,'usd',null);
    INSERT INTO d4u_content_record VALUES('inv','invoice:1','{"order_id":"ord","payment_collection_id":"invoice_pc"}')`)
  const binding={session_id:'payses_card',amount:'10.00',currency:'USD',method:'Credit Card'}
  const data={binding,seal:seal(binding,secret),invoice_number:1}
  await pg.query("INSERT INTO payment_session VALUES('payses_card','invoice_pc','pp_oceanpayment_oceanpayment','pending',$1,null)",[data])
  const send=(id:string,auth='0',status='1')=>{
    const fields:any={order_number:'payses_card',account:'acc',terminal:'term',payment_id:id,payment_authType:auth,
      payment_status:status,order_currency:'USD',order_amount:'10.00'}
    fields.signValue=sha256(RESPONSE_FIELDS.map(k=>fields[k]??'').join('')+secret)
    return ocean.getWebhookActionAndData({data:fields,headers:{},rawData:''})
  }
  assert.equal((await send('op1','1')).action,'not_supported')
  assert.equal((await ocean.getPaymentStatus({data})).status,'pending')
  assert.equal((await ocean.authorizePayment({data})).status,'pending')
  assert.equal((await send('op1')).action,'captured')
  await send('op1')
  assert.equal((await send('op1','0','0')).action,'not_supported')
  assert.equal((await ocean.getPaymentStatus({data})).status,'captured')
  assert.equal((await ocean.authorizePayment({data})).data?.ocean_payment_id,'op1')
  const warnings:string[]=[]
  t.mock.method(console,'warn',(...args:any[])=>warnings.push(args.join(' ')))
  for(let i=0;i<2;i++)assert.equal((await send('op2')).action,'not_supported')
  assert.equal(warnings.length,1)
  assert.ok(!warnings[0].includes('op2'))
  const paypal=new PayPal({},options)
  const pp={...binding,order_id:'pp',session_id:'payses_pp'}
  await pg.query("INSERT INTO payment_session VALUES('payses_pp','invoice_pc','pp_paypal_paypal','pending',$1,null)",
    [{binding:pp,seal:seal(pp,secret),invoice_number:1}])
  const amount={value:'10.00',currency_code:'USD'}
  t.mock.method(paypal as any,'request',async(path)=>path.includes('verify-webhook') ? {verification_status:'SUCCESS'} :
    {id:'pp',purchase_units:[{custom_id:'payses_pp',amount,payments:{captures:[{id:'pp3',status:'COMPLETED',amount}]}}]})
  const hook={headers:{},rawData:'',data:{event_type:'PAYMENT.CAPTURE.COMPLETED',resource:{id:'pp3',custom_id:'payses_pp',amount}}}
  assert.equal((await paypal.getWebhookActionAndData(hook)).action,'not_supported')
  assert.deepEqual((await pg.query('SELECT psp_transaction_id,allocation_status FROM d4u_payment_gateway_evidence ORDER BY 1')).rows,[
    {psp_transaction_id:'op1',allocation_status:'allocated'},{psp_transaction_id:'op2',allocation_status:'unallocated_extra_capture'},
    {psp_transaction_id:'pp3',allocation_status:'unallocated_extra_capture'}])
  const res:any={setHeader(k,v){this[k]=v},json(v){return v},status(n){this.code=n;return this}}
  const req:any={query:{},auth_context:{actor_id:'user',actor_type:'user'},staff_grant:{enabled:true,custom_order_role:'staff'}}
  await anomalies(req,res)
  assert.equal(res.code,403)
  req.staff_grant.custom_order_role='finance'
  const outstanding=(await anomalies(req,res) as any).anomalies
  assert.equal(outstanding.length,3)
  assert.equal(outstanding.find(r=>r.psp_transaction_id==='op1').status,'allocated_invoice_unsettled')
  await pg.query('UPDATE payment_collection SET captured_amount=amount')
  assert.equal((await anomalies(req,res) as any).anomalies.length,2)
  options.webhook_id='webhook'
  const headers=Object.fromEntries(['auth-algo','cert-url','transmission-id','transmission-sig','transmission-time']
    .map(name=>['paypal-'+name,'fixture']))
  const adjustment={id:'WH-1',event_type:'PAYMENT.CAPTURE.REFUNDED',resource:{id:'RF-1',custom_id:'payses_pp',
    supplementary_data:{related_ids:{capture_id:'pp3'}},amount:{currency_code:'USD',value:'2.50'}}}
  await paypal.getWebhookActionAndData({headers,rawData:'',data:adjustment})
  const {anomalies:records}=await anomalies(req,res) as any
  const notice=records.find(row=>row.kind==='external_notice')
  assert.deepEqual([notice.psp_transaction_id,notice.psp_refund_id,notice.target_ref,notice.session_id,
    Number(notice.amount_minor),notice.status],['pp3','RF-1','WH-1','payses_pp',250,'pending_reconciliation'])
  assert.equal(res['Cache-Control'],'private, no-store')
})

test('a deleted Ocean session can report a signed late debit after a PayPal cart payment, without changing the winner',async t=>{
  const {pg,options}=await setup(t)
  const ocean=new Ocean({},options)
  const binding={session_id:'payses_old',amount:'10.00',currency:'USD',method:'Credit Card',attempt_ref:'chk_old'}
  const saved={binding,seal:seal(binding,secret)}
  await pg.exec(`ALTER TABLE payment_session ADD COLUMN amount numeric, ADD COLUMN currency_code text;
    ALTER TABLE d4u_content_record ADD COLUMN created_at timestamptz, ADD COLUMN updated_at timestamptz;
    CREATE UNIQUE INDEX key_alive ON d4u_content_record(key) WHERE deleted_at IS NULL;`)
  await pg.query(`INSERT INTO d4u_storefront_checkout_attempt(id,attempt_ref,capability_hash,idempotency_key,fingerprint_hash,
    cart_id,cart_revision,provider_id,return_profile,payment_collection_id,payment_session_id,amount_major,currency_code,state,expires_at,gateway_binding)
    VALUES('old','chk_old','h','k','f','cart','r','pp_oceanpayment_oceanpayment','next_storefront','pc','payses_old','10.00','usd','declined',now(),$1)`,[saved])
  await pg.transaction(tx=>recordEvidence(tx,{family:'paypal',id:'pp',targetType:'storefront_checkout',
    targetRef:'cart',session:'payses_new',amount:1000n,currency:'usd'}))
  const fields:any={order_number:'payses_old',account:'acc',terminal:'term',payment_id:'late',payment_authType:'0',
    payment_status:'1',order_currency:'USD',order_amount:'10.00'}
  const send=()=>ocean.getWebhookActionAndData({data:fields,headers:{},rawData:''})
  await assert.rejects(send(),/signature/)
  fields.signValue=sha256(RESPONSE_FIELDS.map(k=>fields[k]??'').join('')+secret)
  for(let i=0;i<2;i++) assert.equal((await send()).action,'not_supported')
  assert.deepEqual((await pg.query('SELECT psp_transaction_id,allocation_status FROM d4u_payment_gateway_evidence ORDER BY 1')).rows,
    [{psp_transaction_id:'late',allocation_status:'unallocated_extra_capture'},{psp_transaction_id:'pp',allocation_status:'allocated'}])
  assert.deepEqual((await pg.query('SELECT state FROM d4u_storefront_checkout_attempt')).rows,[{state:'declined'}])
})

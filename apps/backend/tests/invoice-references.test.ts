import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import { checkoutFixture } from './storefront-fixture'
import { invoicePaymentState } from '../src/lib/invoice-payment-status'
import { database, seal, sha256 } from '../src/modules/payment-shared/security'
import { oceanInvoiceReference, oceanSessionId } from '../src/modules/payment-shared/invoice-reference'
import { RESPONSE_FIELDS, signRequest, signOceanHostedRequest } from '../src/modules/oceanpayment/protocol'
import { pollOceanSessions, retryInvoicePosting } from '../src/modules/oceanpayment/reconcile'
import { cancelOceanCheckout } from '../src/modules/oceanpayment/cancel-checkout'
import Ocean, { OceanApplePayProvider, OceanAfterpayProvider, OceanKlarnaProvider } from '../src/modules/oceanpayment/service'
import { oceanFinality } from '../src/modules/payment-shared/ocean-finality'
import { PayPalCaptureDeclined } from '../src/modules/paypal/client'
import PayPal from '../src/modules/paypal/service'

const secret='invoice-test', number='200033', card='pp_oceanpayment_oceanpayment'
const address={first_name:'Test',last_name:'Buyer',address_1:'Main St',city:'New York',postal_code:'10001',phone:'+12125552345',country_code:'us',province:'NY'}
const input=(id:string,n=number)=>({amount:10,currency_code:'usd',data:{session_id:id,invoice_number:Number(n),
  invoice_payment_version:0,email:'buyer@example.test',billing_address:address,ip_address:'127.0.0.1',
  installment_items:[{type:'1',title:'Ring',sku:'sku',quantity:1,cents:1000,tax:0}]}})

async function setup(t:TestContext) {
  const {pg}=await checkoutFixture(), url='postgres://fixture-'+randomUUID(), env={...process.env}
  const pool=database(url)
  t.after(async()=>{process.env=env;await pg.close();await pool.end()})
  Object.assign(process.env,{DATABASE_URL:url,BUSINESS_ENVIRONMENT:'test',OCEAN_APPLEPAY_MODE:'hosted',
    OCEAN_ENABLED:'true',OCEAN_ENVIRONMENT:'production',OCEAN_ACCOUNT:'acc',OCEAN_TERMINAL:'term',OCEAN_SECURE_CODE:secret})
  const query=async(sql:string,args?:any[])=>sql.includes('SELECT i.quantity')?{rows:[]}:{...await pg.query(sql,args),command:sql}
  t.mock.method(pool,'query',query)
  t.mock.method(pool,'connect',async()=>({query,release(){}}))
  await pg.exec(`ALTER TABLE payment_session ADD COLUMN amount numeric DEFAULT 10, ADD COLUMN currency_code text DEFAULT 'usd';
    ALTER TABLE d4u_content_record ADD COLUMN created_at timestamptz, ADD COLUMN updated_at timestamptz;
    CREATE UNIQUE INDEX key_alive ON d4u_content_record(key) WHERE deleted_at IS NULL`)
  async function create(id:string,provider:string,n=number) {
    const record={display_id:Number(n),created_by:n.startsWith('1')?'api:woo-bill':'staff',order_id:'ord'+n,amount:10,currency_code:'usd',
      payment_collection_id:'pc'+n,...(provider!=='pp_paypal_paypal'&&{payment_provider:provider})}
    await pg.query(`INSERT INTO d4u_content_record(id,key,payload) VALUES($1,$1,$2)
      ON CONFLICT (key) WHERE deleted_at IS NULL DO UPDATE SET payload=excluded.payload`,['invoice:'+n,record])
    await pg.query("INSERT INTO payment_session VALUES($1,$2,$3,'pending','{}',null)",[id,record.payment_collection_id,provider])
  }
  async function save(id:string,data:any,n=number) {
    await pg.query('UPDATE payment_session SET data=$2 WHERE id=$1',[id,{invoice_number:Number(n),...data}])
  }
  const options:any={database_url:url,session_secret:secret,account:'acc',terminal:'term',secure_code:secret,
    environment:'production',storefront_url:'https://store.test',backend_url:'https://backend.test',webhook_id:'fixture'}
  return {pg,url,options,create,save}
}

function notice(ref:string,extra:Record<string,string>={}) {
  const fields:Record<string,string>={account:'acc',terminal:'term',order_number:ref,order_currency:'USD',order_amount:'10.00',
    payment_id:'tx1',payment_authType:'0',payment_status:'1',...extra}
  fields.signValue=sha256(RESPONSE_FIELDS.map(k=>fields[k]??'').join('')+secret)
  return {data:fields,headers:{},rawData:''}
}

test('signed Ocean polling recovers a prior invoice version and replays its allocated receipt without a second charge',async t=>{
  const {pg,options,create,save}=await setup(t)
  process.env.COOKIE_SECRET=secret
  const provider=new Ocean({},options), id='payses_poll'
  await create(id,card)
  const session=await provider.initiatePayment(input(id))
  await save(id,session.data)
  await pg.exec(`CREATE TABLE payment_collection(id text,deleted_at timestamptz,amount numeric,captured_amount numeric);
    INSERT INTO payment_collection VALUES('pc200033',null,10,0);
    CREATE TABLE "order"(id text,deleted_at timestamptz,canceled_at timestamptz);
    INSERT INTO "order" VALUES ('ord200033',null,null);
    UPDATE payment_session SET created_at=now()-interval '3 hours';
    UPDATE d4u_content_record SET payload=payload||'{"payment_version":3}' WHERE key='invoice:200033'`)
  let calls=0
  t.mock.method(globalThis,'fetch',async (url)=>{
    assert.match(String(url),/check\/normal$/)
    calls++
    const row={account:'acc',terminal:'term',order_number:number,order_currency:'USD',order_amount:'10.00',
      order_sourceUrl:'',payment_id:'ocean_paid',payment_results:'1',payment_dateTime:'2026-12-24 22:20:15',auth_status:'3'}
    const signValue=sha256(Object.values(row).join('')+secret)
    return new Response('<response><paymentInfo>'+Object.entries({...row,signValue})
      .map(([k,v])=>'<'+k+'>'+v+'</'+k+'>').join('')+'</paymentInfo></response>')
  })
  let posts=0
  await pollOceanSessions('invoice',async()=>{posts++;throw Error('workflow unavailable')})
  assert.equal(posts,1)
  await pg.exec("UPDATE d4u_payment_gateway_evidence SET updated_at=now()-interval '3 minutes'")
  await retryInvoicePosting(async record=>{
    assert.equal(record.order_id,'ord200033')
    assert.equal((await provider.authorizePayment({data:session.data})).data?.ocean_payment_id,'ocean_paid')
    posts++
    await pg.exec('UPDATE payment_collection SET captured_amount=10')
  })
  await retryInvoicePosting(async()=>{posts++})
  assert.equal(posts,2)
  assert.equal(calls,1)
})

test('a returned installment older than 48h can clear a signed miss by its legacy merchant reference',async t=>{
  const {pg,create,save}=await setup(t)
  Object.assign(process.env,{COOKIE_SECRET:secret,WOO_KLARNA_ACCOUNT:'acc',WOO_KLARNA_TERMINAL:'term',WOO_KLARNA_SECURE_CODE:secret})
  const id='payses_legacy', provider_id='pp_oceanpayment-klarna_oceanpayment'
  const binding={session_id:id,ocean_order_number:number,method:'Klarna',amount:'10.00',currency:'USD',trade_id:'trade'}
  const data={mode:'installment',binding,seal:seal(binding,secret)}
  await create(id,provider_id)
  await save(id,data)
  await pg.exec(`CREATE TABLE payment_collection(id text,deleted_at timestamptz,amount numeric,captured_amount numeric);
    INSERT INTO payment_collection VALUES('pc200033',null,10,0);
    CREATE TABLE "order"(id text,deleted_at timestamptz,canceled_at timestamptz);
    INSERT INTO "order" VALUES ('ord200033',null,null);
    UPDATE payment_session SET created_at=now()-interval '3 days';
    UPDATE d4u_content_record SET payload=payload||'{"installment_return_session_id":"payses_legacy"}' WHERE key='invoice:200033'`)
  const record={amount:10,installment_return_session_id:id}
  const order={status:'pending',payment_collections:[{payment_sessions:[{id,provider_id,status:'pending',data}]}]}
  assert.equal(invoicePaymentState(record,order).status,'on_hold')
  const references:string[]=[]
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    references.push(init.body.get('order_number'))
    const row={account:'acc',terminal:'term',order_number:number,order_currency:'',order_amount:'',
      order_sourceUrl:'',payment_id:'',payment_results:'2',payment_dateTime:'',auth_status:''}
    const signValue=sha256(Object.values(row).join('')+secret)
    return new Response('<response><paymentInfo>'+Object.entries({...row,signValue})
      .map(([k,v])=>'<'+k+'>'+v+'</'+k+'>').join('')+'</paymentInfo></response>')
  })
  await pollOceanSessions('invoice')
  assert.deepEqual(references,[number])
  const key='ocean-receipt:'+id
  const receipt=(await pg.query<any>('SELECT payload FROM d4u_content_record WHERE key=$1',[key])).rows[0].payload
  assert.equal(receipt.query_closed,true)
  assert.equal(invoicePaymentState(record,{...order,invoice_receipts:{[key]:receipt}}).status,'unpaid')
  // A stale return marker or pending receipt cannot hold a deleted invoice session.
  assert.equal(invoicePaymentState(record,{status:'pending',payment_collections:[{payment_sessions:[]}],
    invoice_receipts:{[key]:{payment_status:'-1'}}}).status,'unpaid')
})

test('card sends the invoice, verifies callbacks, keeps raw receipts by session and isolates retries',async t=>{
  const {pg,url,options,create,save}=await setup(t)
  const provider=new Ocean({},options), id='payses_first', next='payses_second'
  await create(id,card)
  await assert.rejects(provider.initiatePayment(input(id,'200034')),/Managed invoice/)
  await pg.query("UPDATE payment_session SET amount=1 WHERE id=$1",[id])
  await assert.rejects(provider.initiatePayment(input(id)),/Managed invoice/)
  await pg.query("UPDATE payment_session SET amount=10 WHERE id=$1",[id])
  const stale=input(id)
  stale.data.invoice_payment_version=2
  await assert.rejects(provider.initiatePayment(stale),/Managed invoice/)
  const first=await provider.initiatePayment(input(id)), fields=first.data?.fields as Record<string,string>
  assert.equal(fields.order_number,number)
  assert.equal(fields.signValue,signRequest(fields,secret))
  assert.equal(first.id,id)
  await save(id,first.data)
  await create(next,card)
  const attempt=await provider.initiatePayment(input(next))
  await save(next,attempt.data)
  assert.equal((attempt.data?.fields as any).order_number,number+'-02')
  assert.deepEqual(await Promise.all([id,next,id].map(s=>oceanInvoiceReference(url,{number,legacy:false},s))),
    [number,number+'-02',number])
  await assert.rejects(oceanSessionId(url,number+'-03'))
  await assert.rejects(oceanSessionId(url,number+'-00'))
  const send=(ref:string,fields?:Record<string,string>)=>provider.getWebhookActionAndData(notice(ref,fields))
  await assert.rejects(send(number+'-01'),/Session mismatch/)
  await assert.rejects(send(id),/Session mismatch/)
  await assert.rejects(send(number,{order_amount:'11.00'}),/saved session/)
  const forged=notice(number)
  forged.data.order_number=number+'-02'
  await assert.rejects(provider.getWebhookActionAndData(forged),/signature/)
  await send(number+'-02',{payment_status:'0',payment_id:'tx2'})
  const result=await send(number)
  assert.equal(result.action,'captured')
  assert.equal(result.data?.session_id,id)
  await send(number)
  assert.equal((await provider.getPaymentStatus({data:first.data})).status,'captured')
  assert.equal((await provider.getPaymentStatus({data:attempt.data})).status,'error')
  assert.equal((await provider.authorizePayment({data:first.data})).data?.ocean_payment_id,'tx1')
  assert.deepEqual((await pg.query(`SELECT key,payload->>'order_number' AS ref FROM d4u_content_record
    WHERE key LIKE 'ocean-receipt:%' ORDER BY key`)).rows,[
    {key:'ocean-receipt:'+id,ref:number},{key:'ocean-receipt:'+next,ref:number+'-02'}])
  assert.equal((await pg.query('SELECT * FROM d4u_payment_gateway_evidence')).rows.length,1)
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    assert.equal(init.body.get('order_number'),number+'-02')
    return new Response('<response/>')
  })
  assert.equal(await cancelOceanCheckout(attempt.data!,secret),'uncertain')
})

test('PayPal refusal requires a readback and advances the request sequence only on definite decline',async t=>{
  const {options,create,save}=await setup(t)
  const id='payses_retry', pp=new PayPal({},options)
  await create(id,'pp_paypal_paypal')
  let unit:any,readback='APPROVED'
  const requests:string[]=[]
  t.mock.method(pp as any,'request',async(path,method,body,key)=>{
    if (path==='/v2/checkout/orders') {
      unit=body.purchase_units[0]
      assert.ok(!('shipping' in body.purchase_units[0]))
      assert.ok(!('shipping_preference' in body.payment_source.paypal.experience_context))
      return {id:'ORDER'}
    }
    if (method==='POST') {
      requests.push(key)
      if (requests.length===2) throw Error('lost response')
      if (requests.length===3) readback='PENDING'
      throw new PayPalCaptureDeclined()
    }
    return {id:'ORDER',status:'APPROVED',purchase_units:[{...unit,payments:{captures:readback==='PENDING'?
      [{id:'cap',status:'PENDING',amount:unit.amount}]:[]}}]}
  })
  const request=input(id)
  const created=await pp.initiatePayment({...request,data:{...request.data,shipping_address:address}})
  const data={...created.data,invoice_number:number,invoice_payment_version:0}
  await save(id,data)
  assert.equal((await pp.authorizePayment({data})).data?.safe_to_retry,true)
  await assert.rejects(pp.authorizePayment({data}),/lost response/)
  assert.equal((await pp.authorizePayment({data})).status,'pending_authorization')
  assert.notEqual(requests[0],requests[1])
  assert.equal(requests[1],requests[2])
  assert.match(requests[1],/-2$/)
})

test('signed non-transaction notices do not require a transaction amount or status',async t=>{
  const {options,create,save}=await setup(t)
  const id='payses_other',provider=new Ocean({},options)
  await create(id,card)
  const attempt=await provider.initiatePayment(input(id))
  await save(id,attempt.data)
  const payload=notice(number,{notice_type:'refund',payment_status:'other',order_amount:'',payment_id:''})
  assert.equal((await provider.getWebhookActionAndData(payload)).action,'not_supported')
  const external=notice('external-ref',{notice_type:'refund',payment_status:'',order_amount:'',payment_id:''})
  assert.equal((await provider.getWebhookActionAndData(external)).action,'not_supported')
  const externalWithAmount=notice('external-ref',{notice_type:'chargeback'})
  assert.equal((await provider.getWebhookActionAndData(externalWithAmount)).action,'not_supported')
  payload.data.signValue='bad'
  await assert.rejects(provider.getWebhookActionAndData(payload),/signature/)
})

test('PayPal sends invoice_id independently of custom_id and capture callbacks still use the session',async t=>{
  const {pg,options,create,save}=await setup(t)
  const id='payses_pp', pp=new PayPal({},options)
  await create(id,'pp_paypal_paypal')
  let unit:any
  t.mock.method(pp as any,'request',async(path,_method,body)=>{
    if (path.includes('verify-webhook')) return {verification_status:'SUCCESS'}
    if (path==='/v2/checkout/orders') {
      unit=body.purchase_units[0]
      return {id:'ORDER'}
    }
    return {id:'ORDER',purchase_units:[{...unit,payments:{captures:[{id:'cap',status:'COMPLETED',amount:unit.amount}]}}]}
  })
  const result=await pp.initiatePayment(input(id))
  assert.equal(unit.custom_id,id)
  assert.equal(unit.invoice_id,number)
  await save(id,result.data)
  const hook={headers:{},rawData:'',data:{event_type:'PAYMENT.CAPTURE.COMPLETED',resource:{id:'cap',supplementary_data:{related_ids:{order_id:'ORDER'}},amount:unit.amount}}}
  unit.invoice_id='200034'
  await assert.rejects(pp.getWebhookActionAndData(hook),/invoice mismatch/)
  unit.invoice_id=number
  assert.equal((await pp.getWebhookActionAndData(hook)).data?.session_id,id)
  for (const [type,resource] of [
    ['PAYMENT.CAPTURE.REFUNDED',{id:'ref',links:[{rel:'up',href:'https://example.test/v2/payments/captures/cap'}]}],
    ['PAYMENT.CAPTURE.REVERSED',{id:'cap'}],
    ['CUSTOMER.DISPUTE.CREATED',{dispute_id:'dispute',disputed_transactions:[{seller_transaction_id:'cap'}]}],
  ] as const) {
    const event={headers:{'paypal-auth-algo':'SHA256withRSA','paypal-cert-url':'https://example.test/cert',
      'paypal-transmission-id':'fixture','paypal-transmission-time':'2026-12-25T00:00:00Z',
      'paypal-transmission-sig':'fixture'},rawData:'',data:{event_type:type,id:'id-'+type,resource:{...resource,reason:'private'}}}
    for (let i=0;i<2;i++) assert.equal((await pp.getWebhookActionAndData(event)).action,'not_supported')
  }
  const records=await pg.query<any>("SELECT payload FROM d4u_content_record WHERE key LIKE 'paypal-exception:%'")
  assert.equal(records.rows.length,3)
  for (const {payload} of records.rows) {
    assert.equal(payload.capture,'cap')
    assert.equal(payload.session,id)
    assert.ok(!JSON.stringify(payload).includes('private'))
  }
  assert.deepEqual((await pg.query("SELECT allocation_status FROM d4u_payment_gateway_evidence")).rows,[{allocation_status:'allocated'}])
})

test('hosted Apple Pay separates migrated Woo numbers and both installment gateways sign invoice numbers',async t=>{
  const {pg,options,create,save}=await setup(t)
  const apple=new OceanApplePayProvider({},options), id='payses_apple'
  await create(id,'pp_oceanpayment-applepay_oceanpayment','195224')
  const result=await apple.initiatePayment(input(id,'195224')), fields=result.data?.fields as Record<string,string>
  assert.equal(fields.order_number,'195224-01')
  assert.equal(fields.signValue,signOceanHostedRequest(fields,secret))
  await save(id,result.data,'195224')
  await assert.rejects(apple.getWebhookActionAndData(notice('195224')),/Session mismatch/)
  assert.equal((await apple.getWebhookActionAndData(notice('195224-01'))).data?.session_id,id)
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(new URL(String(url)).pathname,'/gateway/service/sendTrade')
    const params=Object.fromEntries(new URLSearchParams(String(init?.body)))
    assert.equal(params.order_number,params.methods==='Klarna'?number:number+'-02')
    assert.equal(params.signValue,signOceanHostedRequest(params,secret))
    const reply={account:'acc',terminal:'term',order_number:params.order_number,order_currency:'USD',
      order_amount:'10.00',order_notes:'',payment_id:'trade-'+params.methods,pay_url:'https://secure.oceanpayment.com/',
      pay_results:'1',pay_details:'OK'}
    const signValue=sha256(Object.values(reply).join('')+secret)
    return new Response('<response>'+Object.entries({...reply,signValue})
      .map(([key,value])=>'<'+key+'>'+value+'</'+key+'>').join('')+'</response>')
  })
  for(const [i,Provider] of [OceanKlarnaProvider,OceanAfterpayProvider].entries()){
    const method=i?'Afterpay':'Klarna', name=method.toUpperCase(), session='payses_'+name
    Object.assign(process.env,{['OCEAN_'+name+'_ENABLED']:'true',['WOO_'+name+'_ACCOUNT']:'acc',
      ['WOO_'+name+'_TERMINAL']:'term',['WOO_'+name+'_SECURE_CODE']:secret})
    const provider=new Provider({},options)
    await create(session,'pp_oceanpayment-'+method.toLowerCase()+'_oceanpayment',number)
    const attempt=await provider.initiatePayment(input(session))
    await save(session,attempt.data)
    const extra={methods:method,notice_type:'transaction',response_type:'1',payment_id:'trade-'+method,payment_status:'0'}
    const ref=i?number+'-02':number
    await assert.rejects(provider.getWebhookActionAndData(notice(ref,{...extra,payment_id:'wrong'})),/transaction mismatch/)
    await provider.getWebhookActionAndData(notice(ref,extra))
    assert.equal((await provider.getPaymentStatus({data:attempt.data})).status,'error')
    const final={...extra,payment_status:'1',payment_authType:i?'3':'1'}
    const fields=notice(ref,final)
    const binding=attempt.data!.binding as Record<string,string>
    assert.equal(oceanFinality('notification',fields.data,binding),'captured')
    assert.equal(oceanFinality('notification',{...fields.data,order_number:session},binding),'pending')
    assert.equal(oceanFinality('notification',{...fields.data,payment_status:'-1'},binding),'pending')
    assert.equal(oceanFinality('notification',{...fields.data,payment_status:'0'},binding),'declined')
    const action=await provider.getWebhookActionAndData(fields)
    if(i){
      // The second installment method targets the already allocated invoice.
      assert.equal(action.action,'not_supported')
      assert.equal((await pg.query<{allocation_status:string}>(
        'SELECT allocation_status FROM d4u_payment_gateway_evidence WHERE session_id=$1',[session]
      )).rows[0].allocation_status,'unallocated_extra_capture')
      continue
    }
    assert.equal(action.action,'captured')
    assert.equal(action.data?.session_id,session)
    await provider.getWebhookActionAndData(notice(ref,{...final,payment_status:'-1'}))
    assert.equal((await provider.getPaymentStatus({data:attempt.data})).status,'captured')
  }
})

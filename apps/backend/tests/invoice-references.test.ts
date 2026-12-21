import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import { checkoutFixture } from './storefront-fixture'
import { database, sha256 } from '../src/modules/payment-shared/security'
import { oceanInvoiceReference, oceanSessionId } from '../src/modules/payment-shared/invoice-reference'
import { RESPONSE_FIELDS, signRequest, signOceanHostedRequest } from '../src/modules/oceanpayment/protocol'
import { cancelOceanCheckout } from '../src/modules/oceanpayment/cancel-checkout'
import Ocean, { OceanApplePayProvider, OceanAfterpayProvider, OceanKlarnaProvider } from '../src/modules/oceanpayment/service'
import { oceanFinality } from '../src/modules/payment-shared/ocean-finality'
import PayPal from '../src/modules/paypal/service'

const secret='invoice-test', number='200033', card='pp_oceanpayment_oceanpayment'
const address={first_name:'Test',last_name:'Buyer',address_1:'Main St',phone:'123',country_code:'us',province:'NY'}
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
  assert.equal(await cancelOceanCheckout(attempt.data!,secret),false)
})

test('PayPal sends invoice_id independently of custom_id and capture callbacks still use the session',async t=>{
  const {options,create,save}=await setup(t)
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
  const hook={headers:{},rawData:'',data:{event_type:'PAYMENT.CAPTURE.COMPLETED',resource:{id:'cap',custom_id:id,amount:unit.amount}}}
  unit.invoice_id='200034'
  await assert.rejects(pp.getWebhookActionAndData(hook),/invoice mismatch/)
  unit.invoice_id=number
  assert.equal((await pp.getWebhookActionAndData(hook)).data?.session_id,id)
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

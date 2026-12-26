import {test} from 'node:test'
import assert from 'node:assert/strict'
import {PGlite} from '@electric-sql/pglite'
import {createCustomPaymentGateway} from '../src/adapters/custom-payment-gateway'
import {environmentConnections} from '../src/lib/payment-connections'
import {sha256} from '../src/modules/payment-shared/security'
import {UnifiedPspGateway} from '../src/modules/unified-payment/gateway'
import {UnifiedPaymentCore} from '../src/modules/unified-payment/core'
import {Migration20261225070901} from '../src/modules/unified-payment/migrations/Migration20261225070901'
import type {Quote} from '../src/modules/unified-payment/types'

for (const channel of ['klarna','afterpay'] as const) test(channel+' unissued sandbox plans reconcile on replay, replacement and expiry',async t=>{
  const db=new PGlite()
  const old=process.env
  t.after(async()=>{process.env=old;await db.close()})
  const prefix='OCEAN_'+channel.toUpperCase(),account='plan-account',terminal='plan-'+channel,code='secret-'+channel
  process.env={...old,BUSINESS_ENVIRONMENT:'test',COOKIE_SECRET:'cookie-secret',UNIFIED_PAYMENT_CART_ENABLED:'true',
    OCEAN_ENABLED:'true',OCEAN_ENVIRONMENT:'sandbox',OCEAN_ACCOUNT:'main',OCEAN_TERMINAL:'main',OCEAN_SECURE_CODE:'main',
    [prefix+'_ENABLED']:'true',[prefix+'_ACCOUNT']:account,[prefix+'_TERMINAL']:terminal,[prefix+'_SECURE_CODE']:code}
  const migration=new Migration20261225070901(null!,null!)
  await migration.up()
  for (const sql of migration.getQueries()) await db.exec(String(sql))
  await db.exec('CREATE TABLE d4u_catalog_sale_hold(attempt_id text,status text,deleted_at timestamptz,updated_at timestamptz)')
  // Exercise the real intent, hold and sweep SQL. No legacy sessions or contact store in this fixture.
  const query=async(sql:string,args?:any[])=>{
    if (sql.startsWith('WITH linked AS')) return {rows:[]}
    if (sql.startsWith('INSERT INTO d4u_payment_contact')) return {rows:[{}]}
    const result=await db.query(sql,args)
    return {...result,command:sql}
  }
  const pool={query,connect:async()=>({query,release(){}})} as any
  const logs:string[]=[]
  t.mock.method(console,'warn',(...args)=>logs.push(args.join(' ')))
  const requests:{url:string;fields:Record<string,string>}[]=[]
  let scenario='2',issue=false
  const privateText='customer@example.test 5551234567 '+code
  const transport:typeof fetch=async(url,init)=>{
    const f=Object.fromEntries(init?.body as URLSearchParams)
    requests.push({url:String(url),fields:f})
    if (String(url).endsWith('/sendTrade')) {
      if (!issue) throw new DOMException(privateText,'TimeoutError')
      const reply={account,terminal,order_number:f.order_number,order_currency:'USD',order_amount:'399.00',order_notes:'',
        payment_id:'TRADE',pay_url:'https://test-secure.oceanpayment.com/redirect',pay_results:'1',pay_details:'0000:Success'}
      return new Response('<respon>'+xml({...reply,signValue:sha256(Object.values(reply).join('')+code)})+'</respon>')
    }
    if (scenario==='timeout') throw new DOMException(privateText,'TimeoutError')
    if (scenario==='empty') return new Response('<response/>')
    if (scenario==='http') return new Response(privateText,{status:503})
    const row={account,terminal,order_number:f.order_number,order_currency:'',order_amount:'',order_sourceUrl:'',
      payment_id:scenario==='trade'?'TRADE':'',payment_results:['17','7'].includes(scenario)?scenario:'2',
      payment_dateTime:'',auth_status:scenario==='authorized'?'1':'0'}
    const body=xml({...row,signValue:scenario==='forged'?'0'.repeat(64):sha256(Object.values(row).join('')+code),payment_details:privateText})
    return new Response('<response>'+(scenario==='flat'?body:'<paymentInfo>'+body+'</paymentInfo>')+'</response>')
  }
  function xml(row:Record<string,string>) {
    return Object.entries(row).map(([key,value])=>'<'+key+'>'+value+'</'+key+'>').join('')
  }
  const gateway=new UnifiedPspGateway('8.8.8.8',createCustomPaymentGateway({transport,assertEnabled:async()=>{},
    connections:async()=>environmentConnections(),storefront:'https://shop.example.test',backend:'https://api.example.test'}))
  gateway.channels=async()=>[channel]
  const address={first_name:'Test',last_name:'Buyer',country_code:'us',province:'NY',address_1:'Road',phone:'5551234567'}
  const q:Quote={type:'cart',id:'cart_test',display:'Cart',revision:'r1',cents:39900,currency:'usd',plan:{},resources:['cart:cart_test'],
    contact:{email:'customer@example.test',billing_address:address,shipping_address:address,same_address:true}}
  const core=new UnifiedPaymentCore({pool,secret:'cookie-secret',gateway,publish:async()=>{},
    adapter:()=>({resolve:async()=>q,validate:async()=>{}} as any)})
  const create=(key:string)=>core.create({version:1,platform:'web',channel,target:{kind:'cart',cart_id:q.id},
    target_revision:q.revision,currency_code:q.currency,amount_cents:q.cents} as any,key)
  const age=async(key:string,expired=true)=>{
    const view=await create(key)
    assert.equal(view.status,'created')
    const sql="UPDATE d4u_payment_intent SET created_at=now()-interval '26 minutes'"+
      (expired?",expires_at=now()-interval '11 minutes'":"")+" WHERE id=$1 AND provider_session_id IS NULL AND action_ciphertext IS NULL"
    assert.equal((await db.query(sql,[view.ref])).affectedRows,1)
    await db.query("INSERT INTO d4u_catalog_sale_hold VALUES ($1,'held',NULL,NULL)",[view.ref])
    requests.length=logs.length=0
    return view.ref
  }
  const released=async(ref:string)=>{
    assert.deepEqual((await db.query('SELECT i.status,h.status AS hold FROM d4u_payment_intent i JOIN d4u_catalog_sale_hold h ON h.attempt_id=i.id WHERE i.id=$1',[ref])).rows,
      [{status:'expired',hold:'expired'}])
    const {url,fields}=requests[0]
    assert.equal(url,'https://test-query.oceanpayment.com/service/check/normal')
    assert.equal(fields.account,account)
    assert.equal(fields.terminal,terminal)
    assert.equal(fields.signValue,sha256(account+terminal+fields.order_number+code))
    assert.equal(requests.filter(r=>r.url.endsWith('/check/normal')).length,1)
  }
  const replay=await age('same',false)
  process.env.OCEAN_ENVIRONMENT='production'
  process.env[prefix+'_TERMINAL']='rotated'
  assert.equal((await create('same')).status,'expired')
  await released(replay)
  assert.equal(requests.length,1)
  process.env.OCEAN_ENVIRONMENT='sandbox'
  process.env[prefix+'_TERMINAL']=terminal
  const sweep=await age('sweep')
  for (scenario of ['timeout','empty','http','forged','trade','authorized','7']) {
    logs.length=0
    await assert.rejects(create('sweep'),{code:'PAYMENT_IN_PROGRESS'})
    assert.equal(logs.length,1)
    assert.doesNotMatch(logs[0],/secret-|5551234567|customer@|plan-account|plan-klarna|plan-afterpay|d4u_pi_/)
    const log=JSON.parse(logs[0])
    assert.equal(log.event,'unified_payment_inspect_uncertain')
    assert.equal(log.environment,'sandbox')
    assert.equal(log.channel,channel)
    if (scenario==='timeout') assert.equal(log.error_name,'TimeoutError')
    if (scenario==='forged') assert.equal(log.stage,'signature')
    if (scenario==='http') assert.equal(log.http_status,503)
    if (scenario==='7') assert.equal(log.upstream_code,'7')
  }
  requests.length=0
  scenario='2'
  await core.sweep(true)
  await released(sweep)
  for (scenario of ['flat','17']) {
    const ref=await age(scenario)
    await core.sweep(true)
    await released(ref)
  }
  const oldRef=await age('old')
  scenario='2'
  issue=true
  const next=await create('new')
  assert.equal(next.status,'awaiting_customer')
  assert.notEqual(next.ref,oldRef)
  await released(oldRef)
  assert.equal(requests[1].url,'https://test-secure.oceanpayment.com/gateway/service/sendTrade')
})

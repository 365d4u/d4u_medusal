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
  await db.exec('CREATE TABLE d4u_payment_gateway_evidence(business_env text,session_id text)')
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
  const age=async(key:string,expired=true,ageSeconds=1560)=>{
    const view=await create(key)
    assert.equal(view.status,'created')
    const sql="UPDATE d4u_payment_intent SET created_at=now()-($2 || ' seconds')::interval"+
      (expired?",expires_at=now()-interval '11 minutes'":"")+" WHERE id=$1 AND provider_session_id IS NULL AND action_ciphertext IS NULL"
    assert.equal((await db.query(sql,[view.ref,String(ageSeconds)])).affectedRows,1)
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
  // Within the 15s initial probe grace window, created stays created without hitting check/normal.
  const young=await age('young',false,5)
  assert.equal((await create('young')).status,'created')
  assert.equal(requests.length,0)
  // After 15s (before 60s), signed absence ('2') immediately releases even before 15m expires_at.
  await db.query("UPDATE d4u_payment_intent SET created_at=now()-interval '20 seconds' WHERE id=$1",[young])
  process.env.OCEAN_ENVIRONMENT='production'
  process.env[prefix+'_TERMINAL']='rotated'
  assert.equal((await create('young')).status,'expired')
  await released(young)
  assert.equal(requests.length,1)
  process.env.OCEAN_ENVIRONMENT='sandbox'
  process.env[prefix+'_TERMINAL']=terminal
  // Between 15s and 60s, inconclusive checks log redacted diagnostics and keep created.
  const sweep=await age('sweep',false,20)
  for (scenario of ['timeout','empty','http','forged','trade','authorized','7']) {
    logs.length=0
    assert.equal((await create('sweep')).status,'created')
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
  // At 65s (still well before 15m expires_at!), observed trades / issued rows / evidence still block,
  // while unissued rows with inconclusive checks safely release to expired.
  await db.query("UPDATE d4u_payment_intent SET created_at=now()-interval '65 seconds' WHERE id=$1",[sweep])
  for (scenario of ['trade','authorized']) assert.equal((await create('sweep')).status,'created')
  await db.query("UPDATE d4u_payment_intent SET expires_at=now()-interval '1 minute' WHERE id=$1",[sweep])
  for (scenario of ['trade','authorized']) await assert.rejects(create('sweep'),{code:'PAYMENT_IN_PROGRESS'})
  scenario='timeout'
  for (const field of ['action_ciphertext','provider_session_id']) {
    await db.query("UPDATE d4u_payment_intent SET "+field+"='issued' WHERE id=$1",[sweep])
    await assert.rejects(create('sweep'),{code:'PAYMENT_IN_PROGRESS'})
    await db.query("UPDATE d4u_payment_intent SET "+field+"=NULL WHERE id=$1",[sweep])
  }
  await db.query('INSERT INTO d4u_payment_gateway_evidence SELECT business_env,intent_no FROM d4u_payment_intent WHERE id=$1',[sweep])
  await assert.rejects(create('sweep'),{code:'PAYMENT_IN_PROGRESS'})
  await db.exec('DELETE FROM d4u_payment_gateway_evidence')
  requests.length=0
  scenario='2'
  await core.sweep(true)
  await released(sweep)
  for (scenario of ['flat','17']) {
    const ref=await age(scenario)
    await core.sweep(true)
    await released(ref)
  }
  // Even BEFORE expires_at (unexpired, 65s old), inconclusive checks release unissued plan intents safely.
  scenario='timeout'
  const abandoned=await age('abandoned',false,65)
  const expired=await create('abandoned')
  assert.equal(expired.status,'expired')
  assert.equal(expired.safe_to_retry,true)
  assert.equal(JSON.parse(logs[0]).error_name,'TimeoutError')
  await released(abandoned)
  scenario='empty'
  const empty=await age('empty',false,65)
  await core.sweep(true)
  await released(empty)
  assert.equal(JSON.parse(logs[0]).event,'unified_payment_inspect_uncertain')
  if (channel==='klarna') {
    // Simulate a start committing while the expiry worker is outside the lock.
    const racing=await age('race',false,65)
    const probe=t.mock.method(gateway,'inspect',async()=>{
      await db.query("UPDATE d4u_payment_intent SET action_ciphertext='issued',version=version+1 WHERE id=$1",[racing])
      return {kind:'unknown'}
    })
    await core.sweep(true)
    assert.deepEqual((await db.query('SELECT status FROM d4u_payment_intent WHERE id=$1',[racing])).rows,[{status:'created'}])
    await db.query('UPDATE d4u_payment_intent SET action_ciphertext=NULL WHERE id=$1',[racing])
    probe.mock.mockImplementation(async()=>({kind:'unknown'}))
    // Non-plan channels (PayPal/Ocean Card/Apple Pay) stay created under 30s, then release at 35s without waiting 15m.
    for (const method of ['paypal','ocean_card','applepay_hosted']) {
      await db.query("UPDATE d4u_payment_intent SET channel=$1,created_at=now()-interval '10 seconds' WHERE id=$2",[method,racing])
      await core.sweep(true)
      assert.deepEqual((await db.query('SELECT status FROM d4u_payment_intent WHERE id=$1',[racing])).rows,[{status:'created'}])
      await db.query("UPDATE d4u_payment_intent SET created_at=now()-interval '35 seconds' WHERE id=$1",[racing])
      const before=probe.mock.callCount()
      await core.sweep(true)
      assert.equal(probe.mock.callCount()-before,method==='paypal'?0:1)
      assert.deepEqual((await db.query('SELECT status FROM d4u_payment_intent WHERE id=$1',[racing])).rows,[{status:'expired'}])
      if (method!=='applepay_hosted') await db.query("UPDATE d4u_payment_intent SET status='created' WHERE id=$1",[racing])
    }
    probe.mock.restore()
  }
  const oldRef=await age('old',false,65)
  scenario='7'
  issue=true
  const next=await create('new')
  assert.equal(next.status,'awaiting_customer')
  assert.notEqual(next.ref,oldRef)
  await released(oldRef)
  assert.equal(requests[1].url,'https://test-secure.oceanpayment.com/gateway/service/sendTrade')
})

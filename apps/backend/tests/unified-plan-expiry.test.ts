import {test} from 'node:test'
import assert from 'node:assert/strict'
import {PGlite} from '@electric-sql/pglite'
import {createCustomPaymentGateway} from '../src/adapters/custom-payment-gateway'
import {environmentConnections} from '../src/lib/payment-connections'
import {sha256} from '../src/modules/payment-shared/security'
import {UnifiedPspGateway} from '../src/modules/unified-payment/gateway'
import {UnifiedPaymentCore} from '../src/modules/unified-payment/core'
import {Migration20261225070901} from '../src/modules/unified-payment/migrations/Migration20261225070901'
import {Migration20261230100000} from '../src/modules/unified-payment/migrations/Migration20261230100000'
import type {Quote} from '../src/modules/unified-payment/types'

async function applyUnifiedMigrations(db:PGlite) {
  for (const M of [Migration20261225070901,Migration20261230100000]) {
    const m=new M(null!,null!)
    await m.up()
    for (const sql of m.getQueries()) await db.exec(String(sql))
  }
}

for (const channel of ['klarna','afterpay'] as const) test(channel+' unissued sandbox plans reconcile on replay, replacement and expiry',async t=>{
  const db=new PGlite()
  const old=process.env
  t.after(async()=>{process.env=old;await db.close()})
  const prefix='OCEAN_'+channel.toUpperCase(),account='plan-account',terminal='plan-'+channel,code='secret-'+channel
  process.env={...old,BUSINESS_ENVIRONMENT:'test',COOKIE_SECRET:'cookie-secret',UNIFIED_PAYMENT_CART_ENABLED:'true',
    OCEAN_ENABLED:'true',OCEAN_ENVIRONMENT:'sandbox',OCEAN_ACCOUNT:'main',OCEAN_TERMINAL:'main',OCEAN_SECURE_CODE:'main',
    [prefix+'_ENABLED']:'true',[prefix+'_ACCOUNT']:account,[prefix+'_TERMINAL']:terminal,[prefix+'_SECURE_CODE']:code}
  await applyUnifiedMigrations(db)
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
  const privateText='customer@example.test +12125552345 '+code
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
      payment_dateTime:'',auth_status:scenario==='authorized'?'2':'0'}
    const body=xml({...row,signValue:scenario==='forged'?'0'.repeat(64):sha256(Object.values(row).join('')+code),payment_details:privateText})
    return new Response('<response>'+(scenario==='flat'?body:'<paymentInfo>'+body+'</paymentInfo>')+'</response>')
  }
  function xml(row:Record<string,string>) {
    return Object.entries(row).map(([key,value])=>'<'+key+'>'+value+'</'+key+'>').join('')
  }
  const gateway=new UnifiedPspGateway('8.8.8.8',createCustomPaymentGateway({transport,assertEnabled:async()=>{},
    connections:async()=>environmentConnections(),storefront:'https://shop.example.test',backend:'https://api.example.test'}))
  gateway.channels=async()=>[channel]
  const address={first_name:'Test',last_name:'Buyer',country_code:'us',city:'New York',province:'NY',postal_code:'10001',address_1:'Road',phone:'+12125552345'}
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
  const released=async(ref:string,expectedStatus:'expired'|'failed'='expired')=>{
    assert.deepEqual((await db.query('SELECT i.status,h.status AS hold FROM d4u_payment_intent i JOIN d4u_catalog_sale_hold h ON h.attempt_id=i.id WHERE i.id=$1',[ref])).rows,
      [{status:expectedStatus,hold:expectedStatus==='expired'?'expired':'released'}])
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
    assert.doesNotMatch(logs[0],/secret-|2125552345|customer@|plan-account|plan-klarna|plan-afterpay|d4u_pi_/)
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
    await released(ref,'expired')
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

test('signed Ocean payment_results=17 with payment_id releases inspect, cancel and expiry while failing closed on auth/sig/evidence',async t=>{
  const db=new PGlite()
  const old=process.env
  t.after(async()=>{process.env=old;await db.close()})
  const account='plan-account',terminal='plan-klarna',code='secret-klarna'
  process.env={...old,BUSINESS_ENVIRONMENT:'test',COOKIE_SECRET:'cookie-secret',UNIFIED_PAYMENT_CART_ENABLED:'true',
    OCEAN_ENABLED:'true',OCEAN_ENVIRONMENT:'sandbox',OCEAN_ACCOUNT:'main',OCEAN_TERMINAL:'main',OCEAN_SECURE_CODE:'main',
    OCEAN_KLARNA_ENABLED:'true',OCEAN_KLARNA_ACCOUNT:account,OCEAN_KLARNA_TERMINAL:terminal,OCEAN_KLARNA_SECURE_CODE:code}
  await applyUnifiedMigrations(db)
  await db.exec('CREATE TABLE d4u_catalog_sale_hold(attempt_id text,status text,deleted_at timestamptz,updated_at timestamptz)')
  await db.exec('CREATE TABLE d4u_payment_gateway_evidence(business_env text,session_id text)')
  const query=async(sql:string,args?:any[])=>{
    if (sql.startsWith('WITH linked AS')) return {rows:[]}
    if (sql.startsWith('INSERT INTO d4u_payment_contact')) return {rows:[{}]}
    const result=await db.query(sql,args)
    return {...result,command:sql}
  }
  const pool={query,connect:async()=>({query,release(){}})} as any
  const logs:string[]=[]
  t.mock.method(console,'warn',(...args)=>logs.push(args.join(' ')))
  let mode:{auth:string;valid:boolean;currency:string;amount:string;flat?:boolean;paymentId?:string}=
    {auth:'',valid:true,currency:'USD',amount:'399.00',paymentId:'261226999999'}
  let startIssue=false
  const xml=(row:Record<string,string>)=>Object.entries(row).map(([k,v])=>'<'+k+'>'+v+'</'+k+'>').join('')
  const transport:typeof fetch=async(url,init)=>{
    const f=Object.fromEntries(init?.body as URLSearchParams)
    if (String(url).endsWith('/sendTrade')) {
      if (!startIssue) throw new DOMException('timeout','TimeoutError')
      const reply={account,terminal,order_number:f.order_number,order_currency:'USD',order_amount:'399.00',order_notes:'',
        payment_id:mode.paymentId??'261226999999',pay_url:'https://test-secure.oceanpayment.com/redirect',pay_results:'1',pay_details:'0000:Success'}
      return new Response('<respon>'+xml({...reply,signValue:sha256(Object.values(reply).join('')+code)})+'</respon>')
    }
    const row={account,terminal,order_number:f.order_number,order_currency:mode.currency,order_amount:mode.amount,
      order_sourceUrl:'',payment_id:mode.paymentId??'261226999999',payment_results:'17',payment_dateTime:'',auth_status:mode.auth}
    const signValue=mode.valid?sha256(Object.values(row).join('')+code):'0'.repeat(64)
    const body=xml({...row,signValue})
    return new Response('<response>'+(mode.flat?body:'<paymentInfo>'+body+'</paymentInfo>')+'</response>')
  }
  const gateway=new UnifiedPspGateway('8.8.8.8',createCustomPaymentGateway({transport,assertEnabled:async()=>{},
    connections:async()=>environmentConnections(),storefront:'https://shop.example.test',backend:'https://api.example.test'}))
  gateway.channels=async()=>['klarna']
  const address={first_name:'Test',last_name:'Buyer',country_code:'us',city:'New York',province:'NY',postal_code:'10001',address_1:'Road',phone:'+12125552345'}
  const q:Quote={type:'cart',id:'cart_17',display:'Cart',revision:'r1',cents:39900,currency:'usd',plan:{},resources:['cart:cart_17'],
    contact:{email:'customer@example.test',billing_address:address,shipping_address:address,same_address:true}}
  const core=new UnifiedPaymentCore({pool,secret:'cookie-secret',gateway,publish:async()=>{},
    adapter:()=>({resolve:async()=>q,validate:async()=>{}} as any)})
  const makeIntent=async(key:string,issued:boolean)=>{
    startIssue=issued
    const view=await core.create({version:1,platform:'web',channel:'klarna',target:{kind:'cart',cart_id:q.id},
      target_revision:q.revision,currency_code:q.currency,amount_cents:q.cents} as any,key)
    await db.query("INSERT INTO d4u_catalog_sale_hold VALUES ($1,'held',NULL,NULL)",[view.ref])
    if (!issued) await db.query("UPDATE d4u_payment_intent SET created_at=now()-interval '35 seconds' WHERE id=$1",[view.ref])
    const row=(await db.query('SELECT * FROM d4u_payment_intent WHERE id=$1',[view.ref])).rows[0] as any
    return {view,row}
  }

  // 1. Unissued created Klarna with payment_id='261226999999' and auth_status='' or '0' (and flat/empty amount)
  for (const variant of [
    {key:'k-empty-auth',auth:'',currency:'USD',amount:'399.00',flat:false},
    {key:'k-zero-auth',auth:'0',currency:'',amount:'',flat:false},
    {key:'k-flat',auth:'',currency:'',amount:'',flat:true},
  ]) {
    mode={auth:variant.auth,valid:true,currency:variant.currency,amount:variant.amount,flat:variant.flat,paymentId:'261226999999'}
    const {row}=await makeIntent(variant.key,false)
    logs.length=0
    assert.deepEqual(await gateway.inspect(row,{}),{kind:'declined'})
    assert.equal(logs.length,0)
    await core.sweep(true)
    assert.deepEqual((await db.query('SELECT i.status,i.failure_code,h.status AS hold FROM d4u_payment_intent i JOIN d4u_catalog_sale_hold h ON h.attempt_id=i.id WHERE i.id=$1',[row.id])).rows,
      [{status:'expired',failure_code:null,hold:'expired'}])
  }

  // 2. Issued awaiting_customer Klarna with payment_id='261226999991' releases immediately on cancel without PAYMENT_FAILED
  mode={auth:'0',valid:true,currency:'USD',amount:'399.00',paymentId:'261226999991'}
  const issued=await makeIntent('k-cancel',true)
  assert.equal(issued.view.status,'awaiting_customer')
  const cancelled=await core.cancel(issued.view.ref,issued.view.capability_token!)
  assert.equal(cancelled.status,'cancelled')
  assert.equal(cancelled.error,null)
  assert.equal(cancelled.safe_to_retry,true)

  // 3. Fail-closed checks: authorized auth_status ('1'/'2'/'3'), forged signature, wrong amount, and existing evidence
  mode={auth:'0',valid:true,currency:'USD',amount:'399.00',paymentId:'261226999992'}
  const locked=await makeIntent('k-fail-closed',true)
  assert.equal(locked.view.status,'awaiting_customer')
  for (const failMode of [
    {auth:'1',valid:true,currency:'USD',amount:'399.00'},
    {auth:'2',valid:true,currency:'USD',amount:'399.00'},
    {auth:'3',valid:true,currency:'USD',amount:'399.00'},
    {auth:'0',valid:true,currency:'USD',amount:'999.00'},
    {auth:'0',valid:false,currency:'USD',amount:'399.00'},
  ]) {
    mode={...failMode,paymentId:'261226999992'}
    if (failMode.valid && failMode.amount==='399.00') {
      assert.deepEqual(await gateway.inspect(locked.row,{}),{kind:'unknown'})
    } else {
      await assert.rejects(gateway.inspect(locked.row,{}))
    }
    const stillOpen=await core.cancel(locked.view.ref,locked.view.capability_token!)
    assert.equal(stillOpen.status,'awaiting_customer')
  }

  // 4. Existing captured evidence blocks retiring even on signed payment_results=17
  mode={auth:'0',valid:true,currency:'USD',amount:'399.00',paymentId:'261226999992'}
  await db.query('INSERT INTO d4u_payment_gateway_evidence VALUES ($1,$2)',[locked.row.business_env,locked.row.intent_no])
  const fenced=await core.cancel(locked.view.ref,locked.view.capability_token!)
  assert.equal(fenced.status,'awaiting_customer')
  await db.exec('DELETE FROM d4u_payment_gateway_evidence')
  const releasedAfter=await core.cancel(locked.view.ref,locked.view.capability_token!)
  assert.equal(releasedAfter.status,'cancelled')
  assert.equal(releasedAfter.error,null)
  assert.equal(releasedAfter.safe_to_retry,true)
})

test('B1/B2/B3: unconfirmed Ocean 40016/-1, sandbox card/ApplePay, PayPal transient cancel unblock retry while protecting auth/evidence and late webhooks',async t=>{
  const db=new PGlite()
  const old=process.env
  t.after(async()=>{process.env=old;await db.close()})
  const kAcc='k-acc',kTerm='k-term',kCode='k-secret'
  const oAcc='o-acc',oTerm='o-term',oCode='o-secret'
  const apTerm='ap-term',apCode='ap-secret'
  process.env={...old,BUSINESS_ENVIRONMENT:'test',COOKIE_SECRET:'cookie-secret',UNIFIED_PAYMENT_CART_ENABLED:'true',
    OCEAN_ENABLED:'true',OCEAN_ENVIRONMENT:'sandbox',OCEAN_ACCOUNT:oAcc,OCEAN_TERMINAL:oTerm,OCEAN_SECURE_CODE:oCode,OCEAN_PUBLIC_KEY:'pub-key',
    OCEAN_APPLEPAY_TERMINAL:apTerm,OCEAN_APPLEPAY_SECURE_CODE:apCode,APPLEPAY_ENABLED:'true',
    OCEAN_KLARNA_ENABLED:'true',OCEAN_KLARNA_ACCOUNT:kAcc,OCEAN_KLARNA_TERMINAL:kTerm,OCEAN_KLARNA_SECURE_CODE:kCode,
    PAYPAL_ENABLED:'true',PAYPAL_ENVIRONMENT:'sandbox',PAYPAL_CLIENT_ID:'pp-id',PAYPAL_CLIENT_SECRET:'pp-sec',PAYPAL_WEBHOOK_ID:'pp-hook'}
  await applyUnifiedMigrations(db)
  await db.exec('CREATE TABLE d4u_catalog_sale_hold(attempt_id text,status text,deleted_at timestamptz,updated_at timestamptz,expires_at timestamptz)')
  await db.exec(`CREATE TABLE d4u_payment_gateway_evidence(
    id bigserial PRIMARY KEY,business_env text NOT NULL,gateway_family text NOT NULL,psp_transaction_id text NOT NULL,
    target_type text NOT NULL,target_ref text NOT NULL,session_id text NOT NULL,amount_minor bigint NOT NULL,
    currency_code text NOT NULL,allocation_status text NOT NULL,note text,updated_at timestamptz DEFAULT now(),
    UNIQUE(business_env,gateway_family,psp_transaction_id))`)
  const query=async(sql:string,args?:any[])=>{
    if (sql.startsWith('WITH linked AS')) return {rows:[]}
    if (sql.startsWith('INSERT INTO d4u_payment_contact')) return {rows:[{}]}
    const result=await db.query(sql,args)
    return {...result,command:sql}
  }
  const pool={query,connect:async()=>({query,release(){}})} as any
  t.mock.method(console,'warn',()=>{})
  const xml=(row:Record<string,string>)=>Object.entries(row).map(([k,v])=>'<'+k+'>'+v+'</'+k+'>').join('')
  let tradeSeq=1
  let oceanQueryMode:'pending_40016'|'empty'|'auth2'|'forged'='pending_40016'
  let paypalMode:'unpaid'|'approved'|'captured'|'timeout'|'503'='unpaid'
  let closeCalls=0
  const credFor=(term:string)=>term===kTerm?{account:kAcc,terminal:kTerm,code:kCode}
    :term===apTerm?{account:oAcc,terminal:apTerm,code:apCode}:{account:oAcc,terminal:oTerm,code:oCode}
  const transport:typeof fetch=async(url,init)=>{
    const s=String(url)
    if (s.includes('/v1/oauth2/token')) return Response.json({access_token:'tok',expires_in:3600})
    if (s.endsWith('/v2/checkout/orders') && init?.method==='POST') {
      const body=JSON.parse(String(init.body))
      const id='PPORD'+String(tradeSeq++).padStart(4,'0')
      return Response.json({id,status:'PAYER_ACTION_REQUIRED',
        purchase_units:[{custom_id:body.purchase_units[0].custom_id,amount:body.purchase_units[0].amount,payee:{merchant_id:'MERCH1'}}],
        links:[{rel:'payer-action',href:'https://www.sandbox.paypal.com/checkoutnow?token='+id}]})
    }
    if (s.includes('/v2/checkout/orders/')) {
      if (paypalMode==='timeout') throw new DOMException('pp timeout','TimeoutError')
      if (paypalMode==='503') return new Response('unavailable',{status:503})
      const id=s.split('/v2/checkout/orders/')[1]
      const saved=(await db.query('SELECT intent_no FROM d4u_payment_intent WHERE provider_session_id=$1',[id])).rows[0] as any
      const status=paypalMode==='approved'?'APPROVED':paypalMode==='captured'?'COMPLETED':'PAYER_ACTION_REQUIRED'
      return Response.json({id,status,purchase_units:[{custom_id:saved.intent_no,amount:{value:'399.00',currency_code:'USD'},
        payee:{merchant_id:'MERCH1'},...(paypalMode==='captured'?{payments:{captures:[{id:'CAP1',status:'COMPLETED',amount:{value:'399.00',currency_code:'USD'}}]}}:{})}]})
    }
    const f=Object.fromEntries(init?.body as URLSearchParams)
    const cred=credFor(f.terminal)
    if (s.endsWith('/sendTrade')) {
      const pid='TR'+String(tradeSeq++).padStart(6,'0')
      const reply={account:cred.account,terminal:cred.terminal,order_number:f.order_number,order_currency:'USD',order_amount:'399.00',
        order_notes:'',payment_id:pid,pay_url:'https://test-secure.oceanpayment.com/redirect',pay_results:'1',pay_details:'0000:Success'}
      return new Response('<respon>'+xml({...reply,signValue:sha256(Object.values(reply).join('')+cred.code)})+'</respon>')
    }
    if (s.endsWith('/auth')) {
      closeCalls++
      // Reproduce exact testmedusa 40016 response from Oceanpayment
      const reply={account:cred.account,terminal:cred.terminal,payment_id:f.payment_id,order_number:f.order_number,
        payment_status:'0',payment_details:"40016:This order doesn't support to be cancelled"}
      return new Response('<response>'+xml({...reply,signValue:sha256(Object.values(reply).join('')+cred.code)})+'</response>')
    }
    if (oceanQueryMode==='empty') return new Response('<response/>')
    const saved=(await db.query('SELECT provider_session_id FROM d4u_payment_intent WHERE gateway_order_no=$1 OR intent_no=$1',[f.order_number])).rows[0] as any
    const pid=saved?.provider_session_id?.startsWith('TR')?saved.provider_session_id:'OC'+String(tradeSeq++).padStart(6,'0')
    const row={account:cred.account,terminal:cred.terminal,order_number:f.order_number,order_currency:'USD',order_amount:'399.00',
      order_sourceUrl:'',payment_id:pid,payment_results:'-1',payment_dateTime:'',auth_status:oceanQueryMode==='auth2'?'2':'0'}
    const signValue=oceanQueryMode==='forged'?'0'.repeat(64):sha256(Object.values(row).join('')+cred.code)
    return new Response('<response><paymentInfo>'+xml({...row,signValue})+'</paymentInfo></response>')
  }
  const gateway=new UnifiedPspGateway('8.8.8.8',createCustomPaymentGateway({transport,assertEnabled:async()=>{},
    connections:async()=>environmentConnections(),storefront:'https://shop.example.test',backend:'https://api.example.test'}))
  gateway.channels=async()=>['klarna','paypal','ocean_card','applepay_hosted']
  const address={first_name:'Test',last_name:'Buyer',country_code:'us',city:'New York',province:'NY',postal_code:'10001',address_1:'Road',phone:'+12125552345'}
  const q:Quote={type:'cart',id:'cart_b1',display:'Cart',revision:'r1',cents:39900,currency:'usd',plan:{},resources:['cart:cart_b1'],
    contact:{email:'customer@example.test',billing_address:address,shipping_address:address,same_address:true}}
  let fulfilledOrderCount=0
  const core=new UnifiedPaymentCore({pool,secret:'cookie-secret',gateway,publish:async()=>{},
    adapter:()=>({resolve:async()=>q,validate:async()=>{},fulfill:async()=>({orderId:'ord_'+(++fulfilledOrderCount),display:'1001'})} as any)})
  const create=(channel:'klarna'|'paypal'|'ocean_card'|'applepay_hosted',key:string)=>
    core.create({version:1,platform:'web',channel,target:{kind:'cart',cart_id:q.id},
      target_revision:q.revision,currency_code:q.currency,amount_cents:q.cents} as any,key)
  const addHold=(ref:string)=>db.query("INSERT INTO d4u_catalog_sale_hold VALUES ($1,'held',NULL,NULL,now()+interval '15 minutes')",[ref])

  // 1. Exact testmedusa scenario: Klarna awaiting_customer -> closeTrade 40016 + check/normal -1/auth_status=0
  const k1=await create('klarna','k-1')
  await addHold(k1.ref)
  assert.equal(k1.status,'awaiting_customer')
  // Non-cancelled return (/pay/return) does NOT prematurely cancel, keeps safe_to_retry=true
  const normalReturn=await core.confirm({version:1,platform:'web',return_token:k1.return_token!,cancelled:false})
  assert.equal(normalReturn.status,'awaiting_customer')
  assert.equal(normalReturn.safe_to_retry,true)
  // Clicking Pay again (same channel Klarna) retires k1 -> cancelled AND issues fresh k2 with redirect_url in ONE call!
  const k2=await create('klarna','k-2')
  await addHold(k2.ref)
  assert.notEqual(k2.ref,k1.ref)
  assert.equal(k2.status,'awaiting_customer')
  assert.equal(k2.next_action.type,'redirect_url')
  assert.deepEqual((await db.query('SELECT status,failure_code FROM d4u_payment_intent WHERE id=$1',[k1.ref])).rows,
    [{status:'cancelled',failure_code:null}])
  assert.deepEqual((await db.query('SELECT status FROM d4u_catalog_sale_hold WHERE attempt_id=$1',[k1.ref])).rows,[{status:'released'}])
  // Switching channel from Klarna k2 -> Ocean Card retires k2 and issues fresh ocean_card in ONE call!
  const c1=await create('ocean_card','c-1')
  assert.equal(c1.channel,'ocean_card')
  assert.equal(c1.status,'awaiting_customer')
  assert.equal(c1.next_action.type,'ocean_embedded')
  assert.equal(((await db.query('SELECT status FROM d4u_payment_intent WHERE id=$1',[k2.ref])).rows[0] as any).status,'cancelled')

  // 2. Sandbox Ocean Card & Apple Pay (B2): closeTrade IS attempted in sandbox, and 40016 or empty response still retires on cancel/switch
  closeCalls=0
  const ap1=await create('applepay_hosted','ap-1')
  assert.ok(closeCalls>=1,'sandbox ocean_card must attempt closeTrade before retiring unconfirmed')
  assert.equal(ap1.channel,'applepay_hosted')
  assert.equal(ap1.next_action.type,'ocean_hosted_post')
  oceanQueryMode='empty'
  const apBack=await core.confirm({version:1,platform:'web',return_token:ap1.return_token!,cancelled:true})
  assert.equal(apBack.status,'cancelled')
  assert.equal(apBack.safe_to_retry,true)

  // 3. Expired Klarna awaiting_customer with 40016 + -1/auth_status=0 is swept cleanly to expired
  oceanQueryMode='pending_40016'
  const kExp=await create('klarna','k-exp')
  await addHold(kExp.ref)
  await db.query("UPDATE d4u_payment_intent SET expires_at=now()-interval '1 minute' WHERE id=$1",[kExp.ref])
  await core.sweep(true)
  assert.deepEqual((await db.query('SELECT i.status,h.status AS hold FROM d4u_payment_intent i JOIN d4u_catalog_sale_hold h ON h.attempt_id=i.id WHERE i.id=$1',[kExp.ref])).rows,
    [{status:'expired',hold:'expired'}])

  // 4. PayPal unpaid awaiting_customer encountering transient 503/TimeoutError on cancel safely retires
  for (const errMode of ['timeout','503'] as const) {
    paypalMode='unpaid'
    const pp=await create('paypal','pp-'+errMode)
    paypalMode=errMode
    const ppCancelled=await core.cancel(pp.ref,pp.capability_token!)
    assert.equal(ppCancelled.status,'cancelled')
    assert.equal(ppCancelled.safe_to_retry,true)
  }

  // 5. Fail-closed counterexamples: auth_status=2 (Pending preauth), forged sig, PayPal APPROVED, existing evidence MUST NOT cancel!
  oceanQueryMode='auth2'
  const kAuth=await create('klarna','k-auth')
  assert.equal((await core.cancel(kAuth.ref,kAuth.capability_token!)).status,'awaiting_customer')
  oceanQueryMode='forged'
  assert.equal((await core.cancel(kAuth.ref,kAuth.capability_token!)).status,'awaiting_customer')
  oceanQueryMode='pending_40016'
  const kAuthRow=(await db.query('SELECT * FROM d4u_payment_intent WHERE id=$1',[kAuth.ref])).rows[0] as any
  await db.query("INSERT INTO d4u_payment_gateway_evidence(business_env,gateway_family,psp_transaction_id,target_type,target_ref,session_id,amount_minor,currency_code,allocation_status) VALUES ($1,'ocean','EV1','storefront_checkout',$2,$3,39900,'usd','allocated')",
    [kAuthRow.business_env,q.id,kAuthRow.intent_no])
  assert.equal((await core.cancel(kAuth.ref,kAuth.capability_token!)).status,'awaiting_customer')
  await db.exec('DELETE FROM d4u_payment_gateway_evidence')
  assert.equal((await core.cancel(kAuth.ref,kAuth.capability_token!)).status,'cancelled')

  paypalMode='unpaid'
  const ppAppr=await create('paypal','pp-appr')
  paypalMode='approved'
  assert.equal((await core.cancel(ppAppr.ref,ppAppr.capability_token!)).status,'awaiting_customer')
  paypalMode='unpaid'
  assert.equal((await core.cancel(ppAppr.ref,ppAppr.capability_token!)).status,'cancelled')

  // 6. Late 80000 webhook on cancelled Klarna k1 (B3):
  //    a) when no other intent is clearing/paid -> promotes to awaiting_clearing (zero lost approval)
  const k1Row=(await db.query('SELECT * FROM d4u_payment_intent WHERE id=$1',[k1.ref])).rows[0] as any
  const signNotice=(intentNo:string,pid:string,status:string,details:string)=>{
    const body:Record<string,string>={account:kAcc,terminal:kTerm,order_number:intentNo,order_currency:'USD',order_amount:'399.00',
      order_notes:'',card_number:'',payment_id:pid,payment_authType:'1',payment_status:status,payment_details:details,
      payment_risk:'',methods:'Klarna',response_type:'1',notice_type:'transaction'}
    const fields=['account','terminal','order_number','order_currency','order_amount','order_notes','card_number',
      'payment_id','payment_authType','payment_status','payment_details','payment_risk']
    body.signValue=sha256(fields.map(k=>body[k]).join('')+kCode)
    return {body,headers:{}}
  }
  const late80000=await core.handleOceanWebhook(signNotice(k1Row.gateway_order_no??k1Row.intent_no,k1Row.provider_session_id,'-1','80000:Approved'))
  assert.equal(late80000.status,'awaiting_clearing')
  //    b) second cancelled Klarna k2 receiving late 80000 while k1 is ALREADY awaiting_clearing -> manual_review_required!
  const k2Row=(await db.query('SELECT * FROM d4u_payment_intent WHERE id=$1',[k2.ref])).rows[0] as any
  const conflict80000=await core.handleOceanWebhook(signNotice(k2Row.gateway_order_no??k2Row.intent_no,k2Row.provider_session_id,'-1','80000:Approved'))
  assert.equal(conflict80000.status,'manual_review_required')
  assert.equal(conflict80000.error?.code,'CONCURRENT_APPROVAL')
  //    c) late real capture webhook on k1 settles the order cleanly (zero lost capture!)
  const settled=await core.handleOceanWebhook(signNotice(k1Row.gateway_order_no??k1Row.intent_no,k1Row.provider_session_id,'1','0000:Approved'))
  assert.equal(settled.status,'settled')
  assert.equal(fulfilledOrderCount,1)
  //    d) late real capture webhook on k2 after k1 settled isolates as manual_review_required (zero double fulfillment!)
  const extraCapture=await core.handleOceanWebhook(signNotice(k2Row.gateway_order_no??k2Row.intent_no,k2Row.provider_session_id,'1','0000:Approved'))
  assert.equal(extraCapture.status,'manual_review_required')
  assert.equal(fulfilledOrderCount,1)
})

test('FP-1/FP-2/FP-3: Ocean customer cancel webhooks, code 15, PayPal VOIDED, and cancel/expiry/return 0 never emit PAYMENT_FAILED',async t=>{
  const db=new PGlite()
  const old=process.env
  t.after(async()=>{process.env=old;await db.close()})
  const aAcc='a-acc',aTerm='a-term',aCode='a-secret'
  process.env={...old,BUSINESS_ENVIRONMENT:'test',COOKIE_SECRET:'cookie-secret',UNIFIED_PAYMENT_CART_ENABLED:'true',
    OCEAN_ENABLED:'true',OCEAN_ENVIRONMENT:'sandbox',OCEAN_ACCOUNT:'o-acc',OCEAN_TERMINAL:'o-term',OCEAN_SECURE_CODE:'o-sec',OCEAN_PUBLIC_KEY:'pub',
    OCEAN_AFTERPAY_ENABLED:'true',OCEAN_AFTERPAY_ACCOUNT:aAcc,OCEAN_AFTERPAY_TERMINAL:aTerm,OCEAN_AFTERPAY_SECURE_CODE:aCode,
    PAYPAL_ENABLED:'true',PAYPAL_ENVIRONMENT:'sandbox',PAYPAL_CLIENT_ID:'pp-id',PAYPAL_CLIENT_SECRET:'pp-sec',PAYPAL_WEBHOOK_ID:'pp-hook'}
  await applyUnifiedMigrations(db)
  await db.exec('CREATE TABLE d4u_catalog_sale_hold(attempt_id text,status text,deleted_at timestamptz,updated_at timestamptz,expires_at timestamptz)')
  await db.exec('CREATE TABLE d4u_payment_gateway_evidence(business_env text,session_id text)')
  const query=async(sql:string,args?:any[])=>{
    if (sql.startsWith('WITH linked AS')) return {rows:[]}
    if (sql.startsWith('INSERT INTO d4u_payment_contact')) return {rows:[{}]}
    const result=await db.query(sql,args)
    return {...result,command:sql}
  }
  const pool={query,connect:async()=>({query,release(){}})} as any
  const logs:string[]=[]
  t.mock.method(console,'warn',(...args)=>logs.push(args.join(' ')))
  const xml=(row:Record<string,string>)=>Object.entries(row).map(([k,v])=>'<'+k+'>'+v+'</'+k+'>').join('')
  let seq=1
  let queryResult:'15'|'0'='15'
  const transport:typeof fetch=async(url,init)=>{
    const s=String(url)
    if (s.includes('/v1/oauth2/token')) return Response.json({access_token:'tok',expires_in:3600})
    if (s.endsWith('/v2/checkout/orders') && init?.method==='POST') {
      const body=JSON.parse(String(init.body))
      const id='PPVOID'+String(seq++).padStart(4,'0')
      return Response.json({id,status:'PAYER_ACTION_REQUIRED',
        purchase_units:[{custom_id:body.purchase_units[0].custom_id,amount:body.purchase_units[0].amount,payee:{merchant_id:'MERCH1'}}],
        links:[{rel:'payer-action',href:'https://www.sandbox.paypal.com/checkoutnow?token='+id}]})
    }
    if (s.includes('/v2/checkout/orders/')) {
      const id=s.split('/v2/checkout/orders/')[1]
      const saved=(await db.query('SELECT intent_no FROM d4u_payment_intent WHERE provider_session_id=$1',[id])).rows[0] as any
      return Response.json({id,status:'VOIDED',purchase_units:[{custom_id:saved.intent_no,amount:{value:'399.00',currency_code:'USD'},payee:{merchant_id:'MERCH1'}}]})
    }
    const f=Object.fromEntries(init?.body as URLSearchParams)
    if (s.endsWith('/sendTrade')) {
      const pid='AP'+String(seq++).padStart(6,'0')
      const reply={account:aAcc,terminal:aTerm,order_number:f.order_number,order_currency:'USD',order_amount:'399.00',
        order_notes:'',payment_id:pid,pay_url:'https://test-secure.oceanpayment.com/redirect',pay_results:'1',pay_details:'0000:Success'}
      return new Response('<respon>'+xml({...reply,signValue:sha256(Object.values(reply).join('')+aCode)})+'</respon>')
    }
    const saved=(await db.query('SELECT provider_session_id FROM d4u_payment_intent WHERE gateway_order_no=$1 OR intent_no=$1',[f.order_number])).rows[0] as any
    const row={account:aAcc,terminal:aTerm,order_number:f.order_number,order_currency:'USD',order_amount:'399.00',
      order_sourceUrl:'',payment_id:saved.provider_session_id,payment_results:queryResult,payment_dateTime:'',auth_status:'0'}
    return new Response('<response><paymentInfo>'+xml({...row,signValue:sha256(Object.values(row).join('')+aCode)})+'</paymentInfo></response>')
  }
  const gateway=new UnifiedPspGateway('8.8.8.8',createCustomPaymentGateway({transport,assertEnabled:async()=>{},
    connections:async()=>environmentConnections(),storefront:'https://shop.example.test',backend:'https://api.example.test'}))
  gateway.channels=async()=>['afterpay','paypal']
  const address={first_name:'Test',last_name:'Buyer',country_code:'us',city:'New York',province:'NY',postal_code:'10001',address_1:'Road',phone:'+12125552345'}
  const q:Quote={type:'cart',id:'cart_fp',display:'Cart',revision:'r1',cents:39900,currency:'usd',plan:{},resources:['cart:cart_fp'],
    contact:{email:'buyer@example.test',billing_address:address,shipping_address:address,same_address:true}}
  const core=new UnifiedPaymentCore({pool,secret:'cookie-secret',gateway,publish:async()=>{},
    adapter:()=>({resolve:async()=>q,validate:async()=>{}} as any)})
  const create=(channel:'afterpay'|'paypal',key:string)=>core.create({version:1,platform:'web',channel,
    target:{kind:'cart',cart_id:q.id},target_revision:q.revision,currency_code:q.currency,amount_cents:q.cents} as any,key)
  const signAfterpayWebhook=(intentNo:string,pid:string,details:string)=>{
    const body:Record<string,string>={account:aAcc,terminal:aTerm,order_number:intentNo,order_currency:'USD',order_amount:'399.00',
      order_notes:'',card_number:'',payment_id:pid,payment_authType:'1',payment_status:'0',payment_details:details,
      payment_risk:'',methods:'Afterpay',response_type:'1',notice_type:'transaction'}
    const fields=['account','terminal','order_number','order_currency','order_amount','order_notes','card_number',
      'payment_id','payment_authType','payment_status','payment_details','payment_risk']
    body.signValue=sha256(fields.map(k=>body[k]).join('')+aCode)
    return {body,headers:{}}
  }

  // FP-1a: Customer cancellation webhooks on Afterpay (80101, 50008, 80005, abandoned) -> cancelled (NO PAYMENT_FAILED!) + redacted log
  for (const [key,details,expectedCode] of [
    ['ap-80101','80101:Customer canceled transaction buyer@example.test','80101'],
    ['ap-50008','50008:Transaction canceled by customer','50008'],
    ['ap-80005','80005:Cancelled','80005'],
    ['ap-abandoned','90002:Consumer abandoned checkout','90002'],
  ] as const) {
    const intentView=await create('afterpay',key)
    const row=(await db.query('SELECT * FROM d4u_payment_intent WHERE id=$1',[intentView.ref])).rows[0] as any
    logs.length=0
    const res=await core.handleOceanWebhook(signAfterpayWebhook(row.gateway_order_no??row.intent_no,row.provider_session_id,details))
    assert.equal(res.status,'cancelled')
    assert.equal(res.error,null)
    assert.equal(res.safe_to_retry,true)
    // Subsequent browser return sees cancelled (NOT failed -> zero Payment Notice!)
    const ret=await core.confirm({version:1,platform:'web',return_token:intentView.return_token!,cancelled:false})
    assert.equal(ret.status,'cancelled')
    assert.equal(ret.error,null)
    // Verify zero-PII diagnostic log emitted
    const diagLine=logs.find(l=>l.includes('unified_payment_ocean_non_success_webhook'))
    assert.ok(diagLine,'must emit redacted non-success webhook diagnostic')
    assert.doesNotMatch(diagLine!,/buyer@example\.test|Customer canceled|a-secret/)
    const diag=JSON.parse(diagLine!)
    assert.equal(diag.ocean_code,expectedCode)
    assert.equal(diag.is_customer_cancel,true)
    assert.equal(diag.classified,'cancelled')
  }

  // FP-1b: Genuine bank decline webhook (80010 Do Not Honour) -> still failed/PAYMENT_FAILED!
  const dec=await create('afterpay','ap-decline')
  const decRow=(await db.query('SELECT * FROM d4u_payment_intent WHERE id=$1',[dec.ref])).rows[0] as any
  logs.length=0
  const decRes=await core.handleOceanWebhook(signAfterpayWebhook(decRow.gateway_order_no??decRow.intent_no,decRow.provider_session_id,'80010:Transaction Do Not Honour'))
  assert.equal(decRes.status,'failed')
  assert.equal(decRes.error?.code,'PAYMENT_FAILED')
  const decDiag=JSON.parse(logs.find(l=>l.includes('unified_payment_ocean_non_success_webhook'))!)
  assert.equal(decDiag.ocean_code,'80010')
  assert.equal(decDiag.is_customer_cancel,false)
  assert.equal(decDiag.classified,'declined')

  // FP-2: Ocean check/normal 15 (closed) and PayPal VOIDED -> cancelled (NO PAYMENT_FAILED!)
  queryResult='15'
  const closedAp=await create('afterpay','ap-15')
  const closedRet=await core.confirm({version:1,platform:'web',return_token:closedAp.return_token!,cancelled:false})
  assert.equal(closedRet.status,'cancelled')
  assert.equal(closedRet.error,null)
  const voidPp=await create('paypal','pp-void')
  const voidRet=await core.confirm({version:1,platform:'web',return_token:voidPp.return_token!,cancelled:false})
  assert.equal(voidRet.status,'cancelled')
  assert.equal(voidRet.error,null)

  // FP-3: Ocean check/normal 0 on cancel, expiry, and Afterpay return -> cancelled/expired (NO PAYMENT_FAILED!)
  queryResult='0'
  const retAp=await create('afterpay','ap-ret-0')
  const retRes=await core.confirm({version:1,platform:'web',return_token:retAp.return_token!,cancelled:false})
  assert.equal(retRes.status,'cancelled')
  assert.equal(retRes.error,null)
  const cancelAp=await create('afterpay','ap-cancel-0')
  const cancelRes=await core.cancel(cancelAp.ref,cancelAp.capability_token!)
  assert.equal(cancelRes.status,'cancelled')
  assert.equal(cancelRes.error,null)
  const expAp=await create('afterpay','ap-exp-0')
  await db.query("UPDATE d4u_payment_intent SET expires_at=now()-interval '1 minute' WHERE id=$1",[expAp.ref])
  await core.sweep(true)
  assert.deepEqual((await db.query('SELECT status,failure_code FROM d4u_payment_intent WHERE id=$1',[expAp.ref])).rows,
    [{status:'expired',failure_code:null}])
})

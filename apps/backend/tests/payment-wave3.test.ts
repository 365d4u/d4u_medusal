import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { gatewaySample, paymentAlert, paymentFailure } from '../src/lib/payment-alerts'
import { paidPayload } from '../src/lib/paid-notifications'
import { invoiceReturnToken, invoiceUnifiedToken, validInvoiceKey } from '../src/lib/invoices'
import { database, paymentReturnUrl, sha256 } from '../src/modules/payment-shared/security'
import { minimalOceanReceipt, RESPONSE_FIELDS, verifyNotification, verifyStoredNotification } from '../src/modules/oceanpayment/protocol'
import { gatewayFetch, withGatewayBudget } from '../src/modules/payment-shared/gateway-budget'
import { recordPaypalException } from '../src/modules/paypal/events'

function alerts(t:TestContext) {
  const env=process.env
  process.env={PAYMENT_ALERT_FEISHU_ENABLED:'true',PAYMENT_ALERT_FEISHU_CHAT_ID:'oc_alert',
    PAYMENT_ALERT_ENV_LABEL:'TEST',DAILY_FEISHU_APP_ID:'daily',DAILY_FEISHU_APP_SECRET:'daily-fixture'}
  const calls:{url:string;body:any;headers:Headers}[]=[]
  t.after(()=>{ process.env=env })
  t.mock.method(globalThis,'fetch',async (url:string,init:RequestInit)=>{
    assert.ok(init.signal)
    calls.push({url,body:JSON.parse(String(init.body)),headers:new Headers(init.headers)})
    return Response.json({code:0,tenant_access_token:'internal-bearer',expire:7200})
  })
  return calls
}

test('alert switch and chat gate, webhook priority, full reconciliation fields and ten-minute cooldown',async t=>{
  const calls=alerts(t)
  t.mock.timers.enable({apis:['Date'],now:1000})
  process.env.PAYMENT_ALERT_FEISHU_WEBHOOK_URL='https://example.invalid/hook/test'
  process.env.PAYPAL_CLIENT_SECRET='hidden-fixture'
  process.env.PAYMENT_ALERT_FEISHU_ENABLED='false'
  paymentAlert('extra_capture','a',{})
  process.env.PAYMENT_ALERT_FEISHU_ENABLED='true'
  delete process.env.PAYMENT_ALERT_FEISHU_CHAT_ID
  paymentAlert('extra_capture','a',{})
  await flush()
  assert.equal(calls.length,0)
  process.env.PAYMENT_ALERT_FEISHU_CHAT_ID='oc_alert'
  const fields={ref:200005,transaction:'TX-42',channel:'ocean',amount:'124.50',currency:'USD',
    email:'customer+full@example.test',card_number:'4111111111111111',cvv:'999',expiry:'01/29',
    access_token:'inv_private',url:'/pay/pay_private',secret:'hidden-fixture',reason:'OCEANPAYMENT_SECURE_CODE'}
  paymentAlert('extra_capture','a',fields)
  paymentAlert('extra_capture','a',fields)
  await flush()
  assert.equal(calls.length,1)
  assert.equal(calls[0].url,process.env.PAYMENT_ALERT_FEISHU_WEBHOOK_URL)
  const {msg_type,card}=calls[0].body
  assert.equal(msg_type,'interactive')
  assert.equal(card.header.title.content,'[TEST] 重复扣款 · 请核对流水')
  assert.deepEqual(card.elements.at(-1),{tag:'action',actions:[{tag:'button',type:'primary',
    text:{tag:'plain_text',content:'查看交易与账单'},url:'https://madmin.365d4u.com/app/payment-bills?q=200005'}]})
  const text=JSON.stringify(card)
  for (const value of ['[TEST]','1970-01-01 08:00:01 UTC+8','200005','customer+full@example.test','124.50 USD','Oceanpayment','TX-42',
    'https://madmin.365d4u.com/app/payment-bills']) assert.ok(text.includes(value))
  t.mock.timers.tick(600_000)
  paymentAlert('extra_capture','a',{ref:'/pay/pay_private',transaction:'4111111111111111',channel:'hidden-fixture',email:'4111-1111-1111-1111@test.invalid'})
  await flush()
  assert.equal(calls.length,2)
  assert.doesNotMatch(JSON.stringify(calls.map(c=>c.body)),/4111|999|01\/29|inv_private|\/pay\/|hidden-fixture|access_token|SECURE_CODE/)
})

test('all alert kinds have localized titles, severity, safe filters and compact technical details',async t=>{
  const calls=alerts(t)
  process.env.PAYMENT_ALERT_FEISHU_WEBHOOK_URL='https://example.invalid/hook'
  process.env.ADMIN_PUBLIC_URL='https://admin.example.test/path?token=private'
  process.env.PAYMENT_ALERT_ENV_LABEL='[prod]'
  const cases=[
    ['extra_capture','red','paypal','PayPal'],
    ['captured_order_pending','red','paypal_ppcp','PayPal'],
    ['manual_resolution_required','red','ocean_card','Oceanpayment 银行卡'],
    ['invoice_posting_failed','red','ocean_applepay','Oceanpayment Apple Pay'],
    ['unallocated_needs_refund','red','klarna','Klarna'],
    ['dispute','red','afterpay','Afterpay'],
    ['reversed','red','other','other'],
    ['manual_review','orange','pp_oceanpayment-applepay_oceanpayment','Oceanpayment Apple Pay'],
    ['refunded','blue','pp_paypal_paypal','PayPal'],
    ['webhook_5xx','orange','ocean','Oceanpayment'],
    ['gateway_connection','orange','paypal','PayPal'],
  ] as const
  for (const [kind,color,channel,label] of cases) {
    paymentAlert(kind,'colors',{ref:'-',transaction:'TX:42',channel,amount:1280,currency:'usd',email:' ',event:'-'})
    await flush()
    const card=calls.at(-1)!.body.card
    assert.equal(card.header.template,color)
    assert.match(card.header.title.content,/^\[PROD\] /)
    assert.ok(!JSON.stringify(card).includes(kind))
    const lines=card.elements[0].text.content.split('\n')
    const technical=kind==='webhook_5xx' || kind==='gateway_connection'
    assert.deepEqual(lines.map((line:string)=>line.split('  ')[0]),technical ?
      ['渠道','触发说明','北京时间'] : ['金额','渠道','网关流水','北京时间'])
    assert.ok(lines.includes('渠道  '+label))
    if (!technical) assert.ok(lines.includes('金额  1280.00 USD'))
    assert.equal(card.elements.at(-1).actions[0].url,
      'https://admin.example.test/app/payment-bills'+(technical?'':'?q=TX%3A42'))
  }
  assert.equal(calls.length,cases.length)
})

test('muting selected kinds does not consume cooldown or disclose rejected identifiers',async t=>{
  const calls=alerts(t)
  process.env.PAYMENT_ALERT_FEISHU_WEBHOOK_URL='https://example.invalid/hook'
  process.env.PAYMENT_ALERT_FEISHU_MUTED_KINDS=' refunded, manual_review ,'
  paymentAlert('refunded','mute',{})
  paymentAlert('manual_review','mute',{})
  paymentAlert('reversed','mute',{ref:'inv_private',transaction:'x'.repeat(43),channel:'mo_abc1234',event:'a'.repeat(64)})
  await flush()
  assert.equal(calls.length,1)
  assert.doesNotMatch(JSON.stringify(calls[0].body),/private|xxx|mo_abc|aaaa|\?q=|业务单号|网关流水/)
  delete process.env.PAYMENT_ALERT_FEISHU_MUTED_KINDS
  paymentAlert('refunded','mute',{ref:'INV-260004'})
  await flush()
  assert.equal(calls.length,2)
  assert.match(calls[1].body.card.elements.at(-1).actions[0].url,/\?q=INV-260004$/)
})

test('capture waits for synchronization and rechecks before alerting once on unresolved checkout',async t=>{
  const calls=alerts(t)
  process.env.PAYMENT_ALERT_FEISHU_WEBHOOK_URL='https://example.invalid/hook'
  const url=process.env.DATABASE_URL='postgres://mock-pending'
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000})
  const checks:string[]=[]
  t.mock.method(database(url),'query',async(sql:string,args:string[])=>{
    if (!sql.includes('d4u_storefront_checkout_attempt')) return {rows:[]}
    checks.push(args[0])
    return {rows:args[0]==='stuck'?[{}]:[]}
  })
  for (const session of ['completed','stuck','stuck']) paymentAlert('captured_order_pending',session,{session,ref:session})
  t.mock.timers.tick(59_999)
  await flush()
  assert.equal(checks.length,0)
  assert.equal(calls.length,0)
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual(checks,['completed','stuck'])
  assert.equal(calls.length,1)
  assert.match(calls[0].body.card.elements[0].text.content,/stuck.*?\n北京时间  1970-01-01 08:00:01/)
})

test('app credentials fall back by complete pair, share token fetch and keep secrets out of text',async t=>{
  const calls=alerts(t)
  for (const [name,id] of [['DAILY_FEISHU','daily'],['FEISHU','general'],['PAYMENT_ALERT_FEISHU','alerts']]) {
    process.env[name+'_APP_ID']=id
    process.env[name+'_APP_SECRET']=id+'-fixture'
    paymentAlert('manual_review',name,{ref:'card-'+id})
    paymentAlert('unallocated_needs_refund',name,{ref:'card-'+id})
    await flush()
    assert.equal(calls.at(-3)?.body.app_id,id)
    const send=calls.at(-1)!
    assert.match(send.url,/im\/v1\/messages\?receive_id_type=chat_id$/)
    assert.equal(send.headers.get('Authorization'),'Bearer internal-bearer')
    assert.equal(send.body.receive_id,'oc_alert')
    assert.equal(send.body.msg_type,'interactive')
    assert.equal(JSON.parse(send.body.content).header.template,'red')
    assert.equal(JSON.parse(calls.at(-2)!.body.content).header.template,'orange')
    assert.doesNotMatch(send.body.content,/internal-bearer|fixture/)
  }
  assert.equal(calls.length,9)
})

test('webhook and gateway windows isolate channels, expire old failures, suppress bursts and never block or reject',async t=>{
  const calls=alerts(t)
  process.env.PAYMENT_ALERT_FEISHU_WEBHOOK_URL='https://example.invalid/hook'
  t.mock.timers.enable({apis:['Date'],now:10000})
  paymentFailure('webhook_5xx','paypal')
  t.mock.timers.tick(300_001)
  for(let i=0;i<2;i++) paymentFailure('webhook_5xx','paypal')
  await flush()
  assert.equal(calls.length,0)
  for(let i=0;i<6;i++) {
    paymentFailure('webhook_5xx','paypal')
    await assert.rejects(gatewayFetch('ocean',async()=>{throw new TypeError('offline')},'fixture',{}))
  }
  await flush()
  assert.equal(calls.length,2)
  t.mock.method(globalThis,'fetch',async()=>{throw Error('network')})
  assert.equal(paymentAlert('invoice_posting_failed','q',{}),undefined)
  await flush()
  t.mock.method(globalThis,'fetch',()=>new Promise(()=>{}))
  assert.equal(paymentAlert('captured_order_pending','pending',{}),undefined)
  await flush()
})

test('connection alerts require both a minimum count and an elevated failure rate',async t=>{
  const calls=alerts(t)
  process.env.PAYMENT_ALERT_FEISHU_WEBHOOK_URL='https://example.invalid/hook'
  for(let i=0;i<20;i++) gatewaySample('paypal')
  for(let i=0;i<5;i++) {
    gatewaySample('paypal')
    paymentFailure('gateway_connection','paypal')
    await flush()
    assert.equal(calls.length,i===4?1:0)
  }
})

test('verified PayPal exception alerts never serialize a dispute narrative',async t=>{
  const calls=alerts(t)
  process.env.PAYMENT_ALERT_FEISHU_WEBHOOK_URL='https://example.invalid/hook'
  const url='postgres://mock-wave3'
  t.mock.method(database(url),'query',async()=>({rowCount:1,rows:[{id:'saved'}]}))
  for(const event_type of ['CUSTOMER.DISPUTE.CREATED','PAYMENT.CAPTURE.REFUNDED','PAYMENT.CAPTURE.REVERSED']) {
    await recordPaypalException({id:'id_'+event_type,event_type,resource:{id:'REF',reason:'private-narrative',
      supplementary_data:{related_ids:{capture_id:'PAYPAL42'}}}},url)
  }
  await flush()
  assert.equal(calls.length,3)
  for (const c of calls) {
    assert.match(c.body.card.elements[0].text.content,/PAYPAL42/)
    assert.match(c.body.card.elements[0].text.content,/事件  (争议已创建|已退款|已撤单)/)
    assert.doesNotMatch(JSON.stringify(c.body),/private-narrative/)
  }
})

test('invoice returns are expiring, bound to one invoice and accepted alongside historical links',()=>{
  const record={display_id:200005,token:'b'.repeat(64)}
  const key=invoiceReturnToken(record)
  assert.equal(validInvoiceKey(record,key),true)
  assert.equal(validInvoiceKey({...record,display_id:200006},key),false)
  assert.equal(validInvoiceKey(record,key.replace(/\.\d+\./,'.9999999999.')),false)
  assert.equal(validInvoiceKey(record,invoiceReturnToken(record,Math.floor(Date.now()/1000)-1)),false)
  assert.equal(validInvoiceKey(record,invoiceUnifiedToken(record)),true)
  const base='https://store.invalid'
  for (const path of ['/pay/'+key,'/pay/'+key+'?payment_return=1']) assert.equal(paymentReturnUrl(base,path,'/'),base+path)
})

test('Ocean projection drops untrusted data, keeps verified last four and rejects tampering and forged inbound proofs',()=>{
  const fields:Record<string,string>={account:'a',terminal:'b',order_number:'123',order_amount:'10.00',
    order_currency:'USD',payment_id:'TX',payment_status:'1',payment_authType:'0',payment_risk:'ok',
    payment_details:'80000: ok',card_number:'4111111111111111',order_notes:'private memo',cvv:'999',
    billing_email:'private@example.test',query_closed:'true'}
  fields.signValue=sha256(RESPONSE_FIELDS.map(k=>fields[k]??'').join('')+'fixture')
  verifyNotification(fields,'a','b','fixture')
  const saved=minimalOceanReceipt(fields,'fixture')
  assert.equal(saved.card_number,'1111')
  assert.equal(saved.payment_risk,'ok')
  assert.doesNotMatch(JSON.stringify(saved),/private|411111|cvv|query_closed/)
  verifyStoredNotification(saved,'a','b','fixture')
  verifyStoredNotification(fields,'a','b','fixture')
  assert.throws(()=>verifyStoredNotification({...saved,order_amount:'99'},'a','b','fixture'))
  assert.throws(()=>verifyNotification(saved,'a','b','fixture'))
  const projected=minimalOceanReceipt({query_evidence:{...fields,payment_results:'1'}})
  assert.doesNotMatch(JSON.stringify(projected),/private|411111|cvv/)
})

test('shipping retains its own phone, billing is only a fallback',()=>{
  const payment={provider_id:'pp_paypal_paypal',captured_at:new Date(),data:{capture_id:'test'}}
  for (const phone of ['123','',undefined]) {
    const result=paidPayload({created_at:new Date(),shipping_address:{phone},billing_address:{phone:'789'}},payment)!
    assert.equal(result.shipping.phone,phone || '789')
  }
})

test('a serial gateway operation cannot start after the shared deadline',async()=>{
  let count=0
  const request=()=>gatewayFetch('paypal',async()=>{count++;return Response.json({})},'fixture',{})
  await withGatewayBudget(async()=>{
    await request()
    await new Promise(resolve=>setTimeout(resolve,25))
    await assert.rejects(request(),{name:'TimeoutError'})
  },10)
  assert.equal(count,1)
})

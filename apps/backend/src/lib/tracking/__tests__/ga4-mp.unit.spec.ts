import { createHash } from 'node:crypto'
import type { StandardTrackingEvent } from '../../../shared/contracts'
import { MetaCapiTrackingAdapter, PinterestCapiTrackingAdapter } from '../capi'
import { Ga4MpTrackingAdapter, ga4MpConfig } from '../ga4-mp'
import { ZernioTrackingAdapter, zernioConfig } from '../zernio'

const env = {ANALYTICS_GA4_MP_ENABLED:'true',ANALYTICS_GA4_MP_MODE:'test',
  ANALYTICS_GA4_MEASUREMENT_ID:'G-ABC1234567',ANALYTICS_GA4_API_SECRET:'private+secret=&'}
const live = {...env,ANALYTICS_GA4_MP_MODE:'production',NODE_ENV:'production',
  ANALYTICS_STOREFRONT_ORIGIN:'https://www.365d4u.com'}
const hints = {ga_client_id:'123456789.1767225600',ga_session_id:'1767225700',
  client_ip_address:'192.0.2.1',client_user_agent:'Private Browser',utm_campaign:'Pat Payer'}
const event: StandardTrackingEvent = {
  event_id:'std_pay_pay_123',event_name:'purchase',event_time:new Date(Date.now()-5000).toISOString(),
  currency:'usd',value_cents:12345,source:'server',order_type:'standard',payment_stage:'standard_full',
  items:[{item_id:'variant_123',sku:'12 Private Street',quantity:2,price_cents:6000},
    {item_id:'ordli_456',quantity:1,price_cents:345}],
  attribution:{anonymous_id:'private-visitor',first_touch:{ga_client_id:'100.100'},last_touch:hints},
  metadata:{order_id:'order_1',email:'pat@example.test',phone:'12025550123'},
}
const identity = {externalId:'cus_private',email:'pat@example.test',phone:'12025550123',
  firstName:'Pat',lastName:'Payer',city:'Seattle',zip:'98101'}
const sensitive = /@example|12025550123|192\.0\.2\.1|private|\bPat\b|Payer|Seattle|\b98101\b|api_secret/i
const signup: StandardTrackingEvent = {...event,event_name:'complete_registration',event_id:'cust_reg_private',
  order_type:null,payment_stage:null,value_cents:null,currency:null,items:[],metadata:{...event.metadata,method:'email_otp'}}

function refund(purchase: StandardTrackingEvent, value_cents = purchase.value_cents): StandardTrackingEvent {
  return {...purchase,event_name:'order_refunded',event_id:'ref_private',payment_stage:'refund',value_cents,
    metadata:{...purchase.metadata,original_event_id:purchase.event_id}}
}

function setup(config: NodeJS.ProcessEnv = env, response = Response.json({validationMessages:[]})) {
  const calls: {url:URL; init:RequestInit; body:any}[] = []
  const adapter = new Ga4MpTrackingAdapter(ga4MpConfig(config),async (url,init)=>{
    calls.push({url:new URL(String(url)),init:init!,body:JSON.parse(String(init?.body))})
    return response.clone()
  })
  return {adapter,calls}
}

test('GA4 is opt-in even for dry runs, which need no credentials and redact browser identifiers',async ()=>{
  for (const config of [{},{...env,ANALYTICS_GA4_MP_ENABLED:'false'},{...live,ANALYTICS_GA4_MP_ENABLED:'1'}]) {
    const {adapter,calls} = setup(config)
    expect(adapter.enabled).toBe(false)
    expect((await adapter.deliver(event)).status).toBe('not_supported_by_platform')
    expect(calls).toHaveLength(0)
  }
  const {adapter,calls} = setup({ANALYTICS_GA4_MP_ENABLED:'true'})
  expect(adapter.mode).toBe('dry_run')
  const preview = await adapter.deliver(event,identity)
  expect(preview).toMatchObject({status:'skipped_dry_run',request:{path:'/mp/collect',body:{
    client_id:'[redacted]',events:[{name:'purchase',params:{value:123.45,session_id:'[redacted]'}}]}}})
  expect(JSON.stringify(preview)).not.toMatch(sensitive)
  expect(JSON.stringify(preview)).not.toContain(hints.ga_client_id)
  expect(calls).toHaveLength(0)
})

test('invalid modes, stream IDs, credentials and unsafe collection URLs fail closed',async ()=>{
  for (const patch of [{ANALYTICS_GA4_MP_MODE:'prod'},{ANALYTICS_GA4_API_SECRET:' '},
    ...['','abc','G-ABC','G-abcd','G-'+'A'.repeat(21),'G-ABCD?secret'].map(ANALYTICS_GA4_MEASUREMENT_ID=>({ANALYTICS_GA4_MEASUREMENT_ID})),
    ...['http://www.google-analytics.com/mp/collect','https://private.example/mp/collect',
      'https://www.google-analytics.com/mp/collect?api_secret=private','https://www.google-analytics.com/debug/mp/collect']
      .map(ANALYTICS_GA4_MP_ENDPOINT=>({ANALYTICS_GA4_MP_ENDPOINT}))]) {
    const {adapter,calls} = setup({...env,...patch})
    expect(await adapter.deliver(event)).toMatchObject({status:'failed',retry:false})
    expect(adapter.card.status).toBe('unconfigured')
    expect(JSON.stringify([adapter.card,adapter.warnings])).not.toContain('private')
    expect(calls).toHaveLength(0)
  }
})

test('debug sends one exact web purchase and keeps the encoded secret only in the URL',async ()=>{
  const {adapter,calls} = setup()
  const result = await adapter.deliver(event,identity)
  expect(result).toMatchObject({status:'sent',httpStatus:200,response:{validationMessages:0}})
  expect(calls).toHaveLength(1)
  const [{url,init,body}] = calls
  expect(url.origin+url.pathname).toBe('https://www.google-analytics.com/debug/mp/collect')
  expect(Object.fromEntries(url.searchParams)).toEqual({api_secret:env.ANALYTICS_GA4_API_SECRET,measurement_id:'G-ABC1234567'})
  expect(init).toMatchObject({method:'POST',redirect:'error',headers:{'Content-Type':'application/json'}})
  expect(body).toEqual({client_id:hints.ga_client_id,timestamp_micros:Date.parse(event.event_time)*1000,
    events:[{name:'purchase',params:{order_source:'standard',payment_stage:'standard_full',transaction_id:event.event_id,currency:'USD',value:123.45,
      engagement_time_msec:1,session_id:1767225700,items:[
        {item_id:'variant_123',item_name:'Product',price:60,quantity:2},
        {item_id:'ordli_456',item_name:'Product',price:3.45,quantity:1}]}}]})
  expect(JSON.stringify([body,result])).not.toMatch(sensitive)
  expect(JSON.stringify([result,adapter])).not.toContain(hints.ga_session_id)
  expect(JSON.stringify(ga4MpConfig(env))).not.toContain('private')
})

test('debug rejects malformed responses and reports only the number of validation messages',async ()=>{
  for (const response of [new Response(null,{status:204}),Response.json({}),Response.json({validationMessages:'private'})]) {
    const {adapter} = setup(env,response)
    expect(await adapter.deliver(event)).toMatchObject({status:'failed',retry:true})
  }
  const {adapter} = setup(env,Response.json({validationMessages:[{description:'api_secret=private pat@example.test'}]}))
  const result = await adapter.deliver(event)
  expect(result).toMatchObject({status:'failed',retry:false,response:{validationMessages:1}})
  expect(JSON.stringify(result)).not.toMatch(sensitive)
})

test('production requires the exact allowed HTTPS storefront and production runtime, and accepts empty 204',async ()=>{
  for (const patch of [{NODE_ENV:'test'},{BUSINESS_ENVIRONMENT:'staging'},
    {ANALYTICS_STOREFRONT_ORIGIN:''},{ANALYTICS_STOREFRONT_ORIGIN:'https://www.365d4u.com.example.test'},
    {ANALYTICS_STOREFRONT_ORIGIN:'http://www.365d4u.com'},{ANALYTICS_ZERNIO_ALLOWED_PROD_HOSTS:'other.test'}]) {
    const {adapter,calls} = setup({...live,...patch})
    expect((await adapter.deliver(event)).status).toBe('failed')
    expect(calls).toHaveLength(0)
  }
  for (const host of ['www','region1']) {
    const endpoint = 'https://'+host+'.google-analytics.com/mp/collect'
    const config = host==='www' ? live : {...live,ANALYTICS_GA4_MP_ENDPOINT:endpoint}
    const {adapter,calls} = setup(config,new Response(null,{status:204}))
    expect(await adapter.deliver(event)).toMatchObject({status:'sent',httpStatus:204})
    expect(calls[0].url.origin+calls[0].url.pathname).toBe(endpoint)
  }
})

test('transient HTTP and transport failures are retryable with no server text or URL in diagnostics',async ()=>{
  for (const status of [400,408,429,503]) {
    const {adapter} = setup(live,new Response('api_secret=private',{status,headers:{'Retry-After':'120'}}))
    const result = await adapter.deliver(event)
    expect(result).toMatchObject({status:'failed',httpStatus:status,retry:status!==400})
    expect(result.retryAfterMs).toBe(status===400 ? undefined : 120000)
    expect(JSON.stringify(result)).not.toMatch(sensitive)
  }
  const adapter = new Ga4MpTrackingAdapter(ga4MpConfig(env),async url=>{throw new Error('Timeout '+url)})
  const result = await adapter.deliver(event)
  expect(result).toMatchObject({status:'failed',retry:true})
  expect(JSON.stringify(result)).not.toMatch(sensitive)
})

test('invalid or absent IDs use a stable numeric fallback, stale and future timestamps are omitted',async ()=>{
  const {adapter,calls} = setup()
  const attribution = {anonymous_id:'private-visitor',last_touch:{ga_client_id:'pat@example.test',ga_session_id:'NaN'}}
  const past = new Date(Date.now()-73*3600_000).toISOString()
  const future = new Date(Date.now()+3600_000).toISOString()
  for (const event_time of [past,future]) {
    await adapter.deliver({...event,event_time,attribution},identity)
  }
  expect(calls[0].body).toEqual(calls[1].body)
  expect(calls[0].body.client_id).toMatch(/^\d+\.\d+$/)
  expect(calls[0].body.events[0].params).not.toHaveProperty('session_id')
  expect(calls[0].body).not.toHaveProperty('timestamp_micros')
  await adapter.deliver({...event,attribution:{}},identity)
  expect(calls[2].body.client_id).not.toBe(calls[0].body.client_id)
  await adapter.deliver({...event,attribution:{first_touch:hints}})
  expect(calls[3].body.client_id).toBe(hints.ga_client_id)
  await adapter.deliver({...event,attribution:{last_touch:{ga_session_id:hints.ga_session_id}}})
  expect(calls[4].body.events[0].params.session_id).toBe(1767225700)
  await adapter.deliver({...event,attribution:{first_touch:hints,last_touch:{ga_client_id:'222.333'}}})
  expect(calls[5].body.events[0].params).not.toHaveProperty('session_id')
  expect(JSON.stringify(calls.map(c=>c.body))).not.toMatch(sensitive)
})

test('unexpected receipt and item identifiers stay opaque even when they look like a phone number',async ()=>{
  const {adapter,calls} = setup()
  const input = {...event,event_id:'std_pay_12025550123',items:[{item_id:'variant_12025550123',quantity:1,price_cents:12345}]}
  const result = await adapter.deliver(input,identity)
  await adapter.deliver(input,identity)
  expect(calls[0].body.events[0].params.transaction_id).toMatch(/^[a-f0-9]{64}$/)
  expect(calls[0].body).toEqual(calls[1].body)
  expect(JSON.stringify([calls[0].body,result])).not.toMatch(sensitive)
})

test('invoice and custom card receipts never inherit owner identifiers or free text',async ()=>{
  const {adapter,calls} = setup()
  for (const receipt of [
    {...event,event_id:'inv_pay_pay_1',order_type:'invoice',payment_stage:'invoice_full'},
    {...event,event_id:'cst_pay_tr_1',event_name:'custom_payment_received',order_type:'custom',
      payment_stage:'custom_deposit',metadata:{payment_card_id:'private-card'}},
  ] as const) {
    const input = {...receipt,items:[{item_id:'Pat Payer',sku:'12025550123',price_cents:12345,quantity:1}]}
    const result = await adapter.deliver(input,identity)
    await adapter.deliver({...input,attribution:{}})
    const body = calls.at(-1)!.body
    expect(body).toEqual(calls.at(-2)!.body)
    expect(body.client_id).not.toBe(hints.ga_client_id)
    expect(body.events[0]).toMatchObject({name:'purchase',params:{transaction_id:receipt.event_id,value:123.45}})
    expect(body.events[0].params).not.toHaveProperty('session_id')
    expect(JSON.stringify([body,result])).not.toMatch(sensitive)
  }
  expect(calls[0].body.client_id).not.toBe(calls[2].body.client_id)
})

test('sign_up sends only an allowlisted method and a validated client/session pair to debug',async ()=>{
  const {adapter,calls} = setup()
  for (const method of ['email_otp','google','password','apple','pat@example.test','Pat Payer','?name=private','']) {
    const result = await adapter.deliver({...signup,metadata:{...signup.metadata,method}},identity)
    const {url,body} = calls.at(-1)!
    expect(url.pathname).toBe('/debug/mp/collect')
    expect(result).toMatchObject({status:'sent',response:{validationMessages:0}})
    expect(body).toEqual({client_id:hints.ga_client_id,timestamp_micros:Date.parse(signup.event_time)*1000,
      events:[{name:'sign_up',params:{engagement_time_msec:1,session_id:1767225700,
        method:['email_otp','google','password','apple'].includes(method) ? method : 'unknown'}}]})
    expect(JSON.stringify([result,body])).not.toMatch(sensitive)
  }
  await adapter.deliver({...signup,metadata:{},attribution:{first_touch:hints,last_touch:{ga_client_id:'222.333'}}})
  expect(calls.at(-1)!.body).toMatchObject({client_id:'222.333'})
  expect(calls.at(-1)!.body.events[0].params).toEqual({method:'unknown',engagement_time_msec:1})
  await adapter.deliver({...signup,attribution:{first_touch:hints,last_touch:{ga_client_id:'bad',ga_session_id:'111'}}})
  expect(calls.at(-1)!.body).toMatchObject({client_id:hints.ga_client_id,events:[{params:{session_id:1767225700}}]})
})

test('sign_up numeric fallback uses anonymous, customer, then event ID and never borrows a session',async ()=>{
  const {adapter,calls} = setup()
  for (const [anonymous_id,externalId,seed] of [
    ['private-visitor',identity.externalId,'private-visitor'],['',identity.externalId,identity.externalId],['','',signup.event_id],
  ]) {
    await adapter.deliver({...signup,attribution:{anonymous_id,last_touch:{ga_session_id:'123',ga_client_id:'pat@example.test'}}},
      {...identity,externalId})
    const hash = createHash('sha256').update(seed).digest()
    const body = calls.at(-1)!.body
    expect(body.client_id).toBe(hash.readUInt32BE(0)+'.'+hash.readUInt32BE(4))
    expect(body.events[0].params).toEqual({engagement_time_msec:1,method:'email_otp'})
    expect(JSON.stringify(body)).not.toMatch(sensitive)
  }
})

test('full and partial refunds reuse the purchase transaction and client, with no invented refund items',async ()=>{
  const {adapter,calls} = setup()
  const purchases: StandardTrackingEvent[] = [
    event,{...event,event_id:'std_pay_12025550123',attribution:{}},
    {...event,event_id:'inv_pay_pay_1',order_type:'invoice',payment_stage:'invoice_full'},
    {...event,event_id:'cst_pay_tr_1',order_type:'custom',event_name:'custom_payment_received',
      payment_stage:'custom_deposit',metadata:{payment_card_id:'private-card'}},
  ]
  for (const purchase of purchases) {
    await adapter.deliver(purchase,identity)
    const original = calls.at(-1)!.body
    const transaction_id = original.events[0].params.transaction_id
    expect(transaction_id).toBe(purchase.event_id==='std_pay_12025550123'
      ? createHash('sha256').update(purchase.event_id).digest('hex') : purchase.event_id)
    for (const cents of [12345,501]) {
      const result = await adapter.deliver(refund(purchase,cents),identity)
      const {url,body} = calls.at(-1)!
      expect(result).toMatchObject({status:'sent',response:{validationMessages:0}})
      expect(url.pathname).toBe('/debug/mp/collect')
      const expectedSource = purchase.order_type==='invoice' ? 'invoice' : purchase.order_type==='custom' ? 'custom_card' : 'standard'
      expect(body).toEqual({client_id:original.client_id,timestamp_micros:Date.parse(event.event_time)*1000,
        events:[{name:'refund',params:{transaction_id,currency:'USD',value:cents/100,engagement_time_msec:1,
          order_source:expectedSource,...(purchase===event && {session_id:Number(hints.ga_session_id)})}}]})
      expect(body.events[0].params).not.toHaveProperty('items')
      expect(body.events[0].params).not.toHaveProperty('payment_stage')
      expect(JSON.stringify([body,result])).not.toMatch(sensitive)
      if (purchase.order_type!=='standard') {
        expect(body.client_id).not.toBe(hints.ga_client_id)
        await adapter.deliver({...refund(purchase,cents),event_id:'ref_other',attribution:{}})
        expect(calls.at(-1)!.body).toEqual(body)
      }
    }
  }
  await adapter.deliver({...refund(event),attribution:{}})
  const guest = calls.at(-1)!.body
  await adapter.deliver({...event,attribution:{}})
  expect(guest.client_id).toBe(calls.at(-1)!.body.client_id)
})

test('refund skips manual tranches and fails closed on invalid amounts, currency and original references',async ()=>{
  const {adapter,calls} = setup()
  const manual = refund({...event,order_type:'custom',event_id:'cst_pay_tr_1'})
  expect(await adapter.deliver(manual)).toEqual({status:'not_supported_by_platform',request:{}})
  const invalid: Partial<StandardTrackingEvent>[] = [{value_cents:0},{value_cents:null},{value_cents:-1},{value_cents:1.5},
    {value_cents:Number.MAX_SAFE_INTEGER+1},{currency:'US'},{currency:'ZZZ'},{currency:null},{metadata:{}},
    {metadata:{original_event_id:'std_pay_'}},{metadata:{original_event_id:'inv_pay_1'}},
    {metadata:{original_event_id:'cst_pay_tr_1'}},{metadata:{original_event_id:'ref_123'}}]
  for (const patch of invalid) {
    expect(await adapter.deliver({...refund(event),...patch})).toMatchObject({status:'failed',retry:false,request:{}})
  }
  expect(calls).toHaveLength(0)
})

test('sign_up and refund previews redact browser identifiers without network I/O',async ()=>{
  const {adapter,calls} = setup({ANALYTICS_GA4_MP_ENABLED:'true'})
  for (const input of [signup,refund(event)]) {
    const result = await adapter.deliver(input,identity)
    expect(result).toMatchObject({status:'skipped_dry_run',request:{body:{client_id:'[redacted]',events:[
      input===signup ? {name:'sign_up',params:{method:'email_otp',session_id:'[redacted]'}} :
        {name:'refund',params:{transaction_id:event.event_id,value:123.45}}]}}})
    expect(JSON.stringify(result)).not.toMatch(sensitive)
    expect(JSON.stringify(result)).not.toContain(hints.ga_client_id)
    expect(JSON.stringify(result)).not.toContain(hints.ga_session_id)
  }
  expect(calls).toHaveLength(0)
})

test('only authoritative conversions qualify, with valid purchase money and quantity',async ()=>{
  const {adapter,calls} = setup()
  for (const patch of [{source:'web'},{event_name:'page_view'},{event_name:'contact'},{event_name:'add_to_cart'},
    {event_name:'complete_registration',source:'web'},{event_name:'order_refunded',source:'app'},{event_name:'custom_payment_received'}] as const)
    expect((await adapter.deliver({...event,...patch})).status).toBe('not_supported_by_platform')
  for (const patch of [{value_cents:0},{value_cents:1.2},{currency:'XX'},{event_id:''},{items:[{item_id:'item',quantity:-1}]}])
    expect((await adapter.deliver({...event,...patch})).status).toBe('failed')
  expect(calls).toHaveLength(0)
})

test('purchase dimensions, real member session and isolated shared or guest receipts',async ()=>{
  const {adapter,calls} = setup()
  const amount = {shipping_cents:'1599',tax_cents:'125',coupon:'RING-10',payment_method:'apple_pay'}
  const custom: StandardTrackingEvent = {...event,event_name:'custom_payment_received',order_type:'custom',
    payment_stage:'custom_deposit',event_id:'cst_pay_tr_123'}
  for (const [input,source,linked] of [
    [event,'standard',true],
    [{...event,event_id:'inv_pay_pay_1',order_type:'invoice',payment_stage:'invoice_full'},'invoice',false],
    [{...custom,metadata:{payment_card_id:'cc_1'}},'custom_card',false],
    [{...custom,metadata:{payment_card_id:'cc_ss_1',order_source:'custom_deposit'}},'custom_deposit',true],
    [{...custom,metadata:{payment_card_id:'cc_gd_1',order_source:'custom_deposit'}},'custom_deposit',false],
  ] as const) {
    const purchase = {...input,metadata:{...input.metadata,...amount}}
    await adapter.deliver(purchase)
    const {body} = calls.at(-1)!
    expect(body.events[0].params).toMatchObject({order_source:source,shipping:15.99,tax:1.25,coupon:'RING-10',
      payment_method:'apple_pay',payment_type:'apple_pay',payment_stage:input.payment_stage})
    expect(body.client_id===hints.ga_client_id).toBe(linked)
    expect(body.events[0].params.session_id).toBe(linked ? 1767225700 : undefined)
    await adapter.deliver(refund(purchase))
    const refundParams = calls.at(-1)!.body.events[0].params
    expect(refundParams).toMatchObject({order_source:source,payment_method:'apple_pay',payment_type:'apple_pay'})
    expect(refundParams.session_id).toBe(linked ? 1767225700 : undefined)
    expect(refundParams).not.toHaveProperty('items')
    expect(refundParams).not.toHaveProperty('payment_stage')
  }
  const member = {...custom,metadata:{payment_card_id:'cc_ss_1',order_source:'custom_deposit'}}
  for (const input of [member,refund(member)]) {
    await adapter.deliver(input,{differentPayer:true})
    expect(calls.at(-1)!.body.client_id).not.toBe(hints.ga_client_id)
    expect(calls.at(-1)!.body.events[0].params.session_id).toBeUndefined()
  }
  for (const session of ['-1','0','NaN','9007199254740992','1.2']) {
    await adapter.deliver({...event,attribution:{last_touch:{...hints,ga_session_id:session}},
      metadata:{shipping_cents:'-10',tax_cents:'x',coupon:'buyer@example.test',payment_method:'card ending 1234'}})
    const {params} = calls.at(-1)!.body.events[0]
    for (const key of ['session_id','shipping','tax','coupon','payment_method','payment_type']) expect(params).not.toHaveProperty(key)
  }
})

test('purchase and refund emit consistent order_source, normalized payment_method/payment_type, and allowlisted payment_stage',async ()=>{
  const {adapter,calls} = setup()
  const customBase: StandardTrackingEvent = {...event,event_name:'custom_payment_received',order_type:'custom',
    event_id:'cst_pay_tr_stage1',metadata:{payment_card_id:'cc_staff_1'}}

  const purchaseCases: Array<{input: StandardTrackingEvent; order_source: string; payment_stage: string}> = [
    {input:{...event,order_type:'standard',payment_stage:'standard_full',metadata:{payment_method:'credit_card'}},
      order_source:'standard',payment_stage:'standard_full'},
    {input:{...event,event_id:'inv_pay_pay_2',order_type:'invoice',payment_stage:'invoice_full',metadata:{payment_method:'pp_paypal_paypal'}},
      order_source:'invoice',payment_stage:'invoice_full'},
    {input:{...customBase,payment_stage:'custom_deposit',metadata:{payment_card_id:'cc_ss_9',order_source:'custom_deposit',payment_method:'ApplePay'}},
      order_source:'custom_deposit',payment_stage:'custom_deposit'},
    {input:{...customBase,payment_stage:'custom_deposit',metadata:{payment_card_id:'cc_staff_1',payment_method:'Google Pay'}},
      order_source:'custom_card',payment_stage:'custom_deposit'},
    {input:{...customBase,payment_stage:'custom_installment',metadata:{payment_card_id:'cc_staff_1',payment_method:'pp_oceanpayment-klarna_oceanpayment'}},
      order_source:'custom_card',payment_stage:'custom_installment'},
    {input:{...customBase,payment_stage:'custom_final',metadata:{payment_card_id:'cc_staff_1',payment_method:'pp_oceanpayment-afterpay_oceanpayment'}},
      order_source:'custom_card',payment_stage:'custom_final'},
  ]
  const expectedMethods = ['card','paypal','apple_pay','google_pay','klarna','afterpay']
  for (const [index, {input, order_source, payment_stage}] of purchaseCases.entries()) {
    const method = expectedMethods[index]
    const result = await adapter.deliver(input,identity)
    expect(result).toMatchObject({status:'sent',response:{validationMessages:0}})
    const params = calls.at(-1)!.body.events[0].params
    expect(params).toMatchObject({order_source,payment_stage,payment_method:method,payment_type:method})
    expect(JSON.stringify(params)).not.toMatch(sensitive)

    const refResult = await adapter.deliver(refund(input,5000),identity)
    expect(refResult).toMatchObject({status:'sent',response:{validationMessages:0}})
    const refParams = calls.at(-1)!.body.events[0].params
    expect(refParams).toMatchObject({order_source,payment_method:method,payment_type:method,value:50})
    expect(refParams).not.toHaveProperty('items')
    expect(refParams).not.toHaveProperty('payment_stage')
    expect(JSON.stringify(refParams)).not.toMatch(sensitive)
  }

  // oceanpayment enum + missing/invalid payment_method on refund safely omitted (no empty strings)
  await adapter.deliver(refund({...event,metadata:{payment_method:'pp_oceanpayment_oceanpayment'}}),identity)
  expect(calls.at(-1)!.body.events[0].params).toMatchObject({
    order_source:'standard',payment_method:'oceanpayment',payment_type:'oceanpayment',
  })
  for (const badMethod of [undefined,'','   ','pat@example.test','Visa ending 4242']) {
    const meta: Record<string,string> = badMethod===undefined ? {} : {payment_method:badMethod}
    await adapter.deliver(refund({...event,metadata:meta}),identity)
    const refParams = calls.at(-1)!.body.events[0].params
    expect(refParams.order_source).toBe('standard')
    expect(refParams).not.toHaveProperty('payment_method')
    expect(refParams).not.toHaveProperty('payment_type')
    expect(refParams).not.toHaveProperty('items')
  }

  // payment_stage strict allowlist: invalid, free text, PII, refund, or missing are never emitted
  for (const badStage of [null,'','refund','custom_other','pat@example.test','standard_full ']) {
    const purchase = {...event,payment_stage:badStage as StandardTrackingEvent['payment_stage'],
      metadata:{...(badStage===null ? {} : {payment_stage:'standard_full'})}}
    await adapter.deliver(purchase,identity)
    const params = calls.at(-1)!.body.events[0].params
    expect(params).not.toHaveProperty('payment_stage')
    expect(JSON.stringify(params)).not.toMatch(sensitive)
  }
})

test('Meta CAPI, Pinterest CAPI and Zernio remain 100% isolated from GA4 payment dimensions and refund changes',async ()=>{
  const capiCalls: Array<{adapter:string; url:string; body:any}> = []
  const capiConfig = {enabled:true,mode:'test' as const,pixelId:'123456',accessToken:'private-token',
    adAccountId:'45678',testEventCode:'TEST_CODE'}
  const meta = new MetaCapiTrackingAdapter(capiConfig,async (url,init)=>{
    capiCalls.push({adapter:'meta',url:String(url),body:JSON.parse(String(init?.body))})
    return Response.json({events_received:1})
  })
  const pinterest = new PinterestCapiTrackingAdapter(capiConfig,async (url,init)=>{
    capiCalls.push({adapter:'pinterest',url:String(url),body:JSON.parse(String(init?.body))})
    return Response.json({num_events_processed:1})
  })
  const zernioCalls: Array<{url:string; method:string; body:any}> = []
  const zernio = new ZernioTrackingAdapter(zernioConfig({
    ANALYTICS_ZERNIO_ENABLED:'true',ANALYTICS_ZERNIO_MODE:'test',ANALYTICS_ZERNIO_API_KEY:'private-key',
    ANALYTICS_ZERNIO_PROFILE_ID:'profile_1',ANALYTICS_ZERNIO_TEST_CODE:'test_code',
  }),async (url,init)=>{
    zernioCalls.push({url:String(url),method:String(init?.method),body:init?.body==null ? undefined : JSON.parse(String(init.body))})
    return Response.json({queuedDestinations:1})
  })

  const enrichedPurchases: StandardTrackingEvent[] = [
    {...event,order_id:'order_1',payment_id:'pay_123',event_id:'std_pay_pay_123',order_type:'standard',
      payment_stage:'standard_full',metadata:{order_id:'order_1',order_source:'standard',payment_method:'apple_pay',payment_stage:'standard_full'}},
    {...event,order_id:'inv_1',payment_id:'pay_inv1',event_id:'inv_pay_pay_inv1',order_type:'invoice',
      payment_stage:'invoice_full',metadata:{order_id:'inv_1',order_source:'invoice',payment_method:'paypal',payment_stage:'invoice_full'}},
    {...event,order_id:'co_1',payment_id:'tr_1',event_id:'cst_pay_tr_1',event_name:'custom_payment_received',
      order_type:'custom',payment_stage:'custom_deposit',
      metadata:{custom_order_id:'co_1',payment_card_id:'cc_ss_1',order_source:'custom_deposit',payment_method:'card',payment_stage:'custom_deposit'}},
    {...event,order_id:'co_2',payment_id:'tr_2',event_id:'cst_pay_tr_2',event_name:'custom_payment_received',
      order_type:'custom',payment_stage:'custom_final',
      metadata:{custom_order_id:'co_2',payment_card_id:'cc_staff_1',order_source:'custom_card',payment_method:'klarna',payment_stage:'custom_final'}},
  ]
  const verifiedIdentity = {...identity,verifiedCardPayer:true as const}
  const forbiddenKeys = ['order_source','payment_method','payment_type','payment_stage']

  for (const purchase of enrichedPurchases) {
    expect((await meta.deliver(purchase,verifiedIdentity)).status).toBe('sent')
    expect((await pinterest.deliver(purchase,verifiedIdentity)).status).toBe('sent')
    expect((await zernio.deliver(purchase,verifiedIdentity)).status).toBe('sent')

    const metaEvent = capiCalls.at(-2)!.body.data[0]
    const pinEvent = capiCalls.at(-1)!.body.data[0]
    const zernioEvent = zernioCalls.at(-1)!.body.events[0]
    for (const key of forbiddenKeys) {
      expect(metaEvent.custom_data).not.toHaveProperty(key)
      expect(pinEvent.custom_data).not.toHaveProperty(key)
      expect(JSON.stringify(metaEvent)).not.toContain(`"${key}"`)
      expect(JSON.stringify(pinEvent)).not.toContain(`"${key}"`)
      expect(JSON.stringify(zernioEvent)).not.toContain(`"${key}"`)
    }

    const beforeCapiCount = capiCalls.length
    const refEvent = refund(purchase,5000)
    expect(await meta.deliver(refEvent,verifiedIdentity)).toMatchObject({
      status:'not_supported_by_platform',response:{reason:'refund_not_supported'},
    })
    expect(await pinterest.deliver(refEvent,verifiedIdentity)).toMatchObject({
      status:'not_supported_by_platform',response:{reason:'refund_not_supported'},
    })
    expect(capiCalls).toHaveLength(beforeCapiCount)

    expect((await zernio.deliver(refEvent,verifiedIdentity)).status).toBe('sent')
    const zernioRefund = zernioCalls.at(-1)!
    expect(zernioRefund).toEqual({
      url:`https://api.zernio.com/v2/tracking/events/${encodeURIComponent(purchase.event_id)}?profileId=profile_1`,
      method:'DELETE',
      body:undefined,
    })
  }
})

test('transactions stay unique across two customers, payment namespaces and multiple tranches, stable on retry',async ()=>{
  const {adapter,calls} = setup()
  const ids = new Set<string>()
  for (const customer of ['a','b']) for (const part of [1,2]) {
    for (const order_type of ['standard','invoice','custom'] as const) {
      const prefix = {standard:'std_pay_',invoice:'inv_pay_',custom:'cst_pay_'}[order_type]
      const purchase: StandardTrackingEvent = {...event,order_type,event_id:prefix+'payment_'+customer+part,
        event_name:order_type==='custom' ? 'custom_payment_received' : 'purchase',
        metadata:order_type==='custom' ? {payment_card_id:'same_card'} : {}}
      for (let i=0;i<2;i++) await adapter.deliver(purchase,{externalId:customer})
      const id = calls.at(-1)!.body.events[0].params.transaction_id
      expect(calls.at(-2)!.body.events[0].params.transaction_id).toBe(id)
      ids.add(id)
    }
  }
  expect(ids.size).toBe(12)
})

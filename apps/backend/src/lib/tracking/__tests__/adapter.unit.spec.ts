import type { StandardTrackingEvent } from '../../../shared/contracts'
import { ZernioTrackingAdapter, zernioConfig } from '../zernio'

const testEnv = {ANALYTICS_ZERNIO_ENABLED:'true',ANALYTICS_ZERNIO_MODE:'test',ANALYTICS_ZERNIO_API_KEY:'private-key',
  ANALYTICS_ZERNIO_PROFILE_ID:'profile',ANALYTICS_ZERNIO_TEST_CODE:'secret-code'}
const event: StandardTrackingEvent = {
  event_id:'cst_pay_tranche',event_name:'custom_payment_received',source:'server',value_cents:12345,currency:'USD',
  event_time:'2026-01-01T08:00:00+08:00',order_type:'custom',payment_stage:'custom_installment',
  items:[{item_id:'ring',quantity:1}],metadata:{custom_order_id:'co_id'},
  attribution:{zernio_visitor_id:'v-id',first_touch:{fbclid:'fbclick',fbp:'browser'},last_touch:{gclid:'gclick',fbc:'click'}},
}
const identity = {email:' Buyer@Example.test ',phone:'+1 (212) 555-0111',externalId:'cus_123'}
function setup(env: NodeJS.ProcessEnv, payload: unknown = {}, status=200, retryAfter='120') {
  const calls: {url:string; init:RequestInit; body:any}[] = []
  const adapter = new ZernioTrackingAdapter(zernioConfig(env),async (url,init)=>{
    calls.push({url:String(url),init:init!,body:JSON.parse(String(init!.body))})
    return Response.json(payload,{status,headers:{'Retry-After':retryAfter}})
  })
  return {adapter,calls}
}

test('dry run and invalid modes never send',async ()=>{
  const {adapter,calls} = setup({})
  const result = await adapter.deliver(event,identity)
  expect(result.status).toBe('skipped_dry_run')
  expect(calls).toHaveLength(0)
  expect(JSON.stringify(result)).not.toMatch(/example.test|5550111|cus_123|browser|v-id/)
  for (const env of [{ANALYTICS_ZERNIO_TEST_CODE:' '},{ANALYTICS_ZERNIO_API_KEY:''},{ANALYTICS_ZERNIO_PROFILE_ID:''},
    {ANALYTICS_ZERNIO_ENABLED:'1'},{ANALYTICS_ZERNIO_MODE:'produciton'},{ANALYTICS_ZERNIO_DESTINATION_IDS:'[]'},
    {ANALYTICS_ZERNIO_API_BASE_URL:'http://invalid.test'}]) {
    const blocked = setup({...testEnv,...env})
    expect((await blocked.adapter.deliver(event)).status).toBe('failed')
    expect(blocked.calls).toHaveLength(0)
  }
})
test('test mode uses a scoped v2 batch and stable key, with no credentials in previews',async ()=>{
  const {adapter,calls} = setup({...testEnv,ANALYTICS_ZERNIO_DESTINATION_IDS:'a, b'})
  const result = await adapter.deliver(event,identity)
  expect(result.status).toBe('sent')
  expect(calls[0]).toMatchObject({url:'https://zernio.com/api/v2/tracking/events',
    init:{method:'POST',headers:{'Idempotency-Key':event.event_id,Authorization:'Bearer private-key'}},
    body:{testCode:'secret-code',profileId:'profile',destinationIds:['a','b'],events:[{
      eventId:event.event_id,eventName:'Purchase',eventTime:1767225600,
      user:{email:'buyer@example.test',phone:'12125550111',externalId:'cus_123',visitorId:'v-id',
        fbclid:'fbclick',fbp:'browser',gclid:'gclick',fbc:'click'},
      customData:{order_type:'custom',custom_order_id:'co_id',payment_stage:'custom_installment',value:123.45,currency:'USD'},
    }]}})
  expect(JSON.stringify(result)).not.toMatch(/secret-code|private-key|example.test|5550111|cus_123/)
})
test('production requires an exact HTTPS storefront host, production process, credentials and explicit enablement',async ()=>{
  const env = {...testEnv,NODE_ENV:'production',ANALYTICS_ZERNIO_MODE:'production',
    ANALYTICS_STOREFRONT_ORIGIN:'https://www.365d4u.com',ANALYTICS_ZERNIO_DESTINATION_IDS:'["a"]'}
  for (const invalid of [{BUSINESS_ENVIRONMENT:'test'},{BUSINESS_ENVIRONMENT:'staging'},{BUSINESS_ENVIRONMENT:''},
    {NODE_ENV:'test'},{ANALYTICS_STOREFRONT_ORIGIN:'https://www.365d4u.com.evil.test'},
    {ANALYTICS_STOREFRONT_ORIGIN:'https://testmedusa.365d4u.com'},{ANALYTICS_ZERNIO_ENABLED:'false'}]) {
    const blocked = setup({...env,...invalid})
    expect((await blocked.adapter.deliver(event)).status).toBe('failed')
    expect(blocked.calls).toHaveLength(0)
  }
  const {adapter,calls} = setup(env)
  await adapter.deliver(event)
  expect(calls[0].body.testCode).toBeUndefined()
  expect(calls[0].body.destinationIds).toEqual(['a'])
  expect((await setup({...env,BUSINESS_ENVIRONMENT:'production'}).adapter.deliver(event)).status).toBe('sent')
})
test('Retry-After seconds and HTTP dates cannot hold a tracking event for more than an hour',async ()=>{
  for (const header of ['999999999999','9'.repeat(350),new Date(Date.now()+86400000).toUTCString()]) {
    const {adapter} = setup(testEnv,{},429,header)
    expect(await adapter.deliver(event)).toMatchObject({status:'failed',retry:true,retryAfterMs:3_600_000})
  }
})
test('HTTP 200 partial errors, rate limit, and unsupported refund are distinct outcomes',async ()=>{
  for (const payload of [{destinations:[{eventsFailed:1,platform:'meta',failures:[{message:'invalid pixel private-key secret-code'}]}]},
    {failures:[{reason:'invalid pixel'}]}]) {
    const result = await setup(testEnv,payload).adapter.deliver(event)
    expect(result).toMatchObject({status:'partial_failed',retry:true})
    expect(result.error).toContain('invalid pixel')
    expect(JSON.stringify(result)).not.toMatch(/private-key|secret-code/)
  }
  expect(await setup(testEnv,{},429).adapter.deliver(event)).toMatchObject({status:'failed',retry:true,retryAfterMs:120000})
  const {adapter,calls} = setup(testEnv,{error:{code:'platform_not_supported'}},422)
  const refund = {...event,event_id:'ref_1',event_name:'order_refunded' as const,metadata:{original_event_id:'std_pay_1'}}
  const result = await adapter.deliver(refund)
  expect(result.status).toBe('not_supported_by_platform')
  expect(result.retry).toBeFalsy()
  expect(calls[0]).toMatchObject({url:'https://zernio.com/api/v2/tracking/events/std_pay_1',
    init:{method:'DELETE',headers:{'Idempotency-Key':'ref_1'}}})
})

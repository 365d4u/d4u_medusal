import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseInquirySummaryQuery, parseSiteBehaviorIngestRequest, previewInquiryTracking } from '../src/inquiry-tracking'

const page = {environment:'test',event_key:'event-1',event_name:'page_view',occurred_at:'2026-12-21T12:01:00',page_path:'/custom365d/?email=discard'}
test('canonical pages, strict batch size and opaque attribution',()=>{
  const parse = parseSiteBehaviorIngestRequest
  assert.equal(parse(page)[0].page_path,'/custom365d')
  assert.equal(parse({events:Array(25).fill(page)}).length,25)
  assert.equal(parse([{...page,anonymous_id:'1564fe62-1ee1-4e81-82e9-32a390f03341'}]).length,1)
  for (const invalid of [[],Array(26).fill(page),{...page,is_valid_inquiry_click:true},
    {...page,channel:'facebook'},{...page,action:'chat'},{...page,target_type:'profile'},
    {...page,sequence:1.1},{...page,attribution_match_type:'exact_ad'}])
    assert.throws(()=>parse(invalid),/^Error: INVALID_BEHAVIOR$/)
  for (const key of ['email','phone','ip','message','customer_id','access_token','page_url','metadata'])
    assert.throws(()=>parse({...page,[key]:'ignored'}))
  for (const value of ['person@example.test','13800138000','192.0.2.1','cus_person','sk_live_example','https://example.test','any text'])
    for (const key of ['anonymous_id','event_key','ad_id','component_id','utm_source','page_version'])
      assert.throws(()=>parse({...page,[key]:value}))
})
test('all private routes fail closed for pages and landings, including encodings',()=>{
  for (const path of ['checkout','pay','payit','account','auth','reset-password','preview','invoices','payment-cards',
    'share-collection','track','sms-consent','%2570ay','%2faccount','../pay','/pay','sms-consent%2Ftoken']) {
    for (const key of ['page_path','landing_page'])
      assert.throws(()=>parseSiteBehaviorIngestRequest({...page,[key]:'/'+path.toUpperCase()+'/more?x=1'}))
  }
})
test('only supported filters and unambiguous IDs and ranges',()=>{
  const q = {environment:'test',from:'2026-12-21',until:'2026-12-22T00:00:00',account:'10001',ads:'20001,20002'}
  assert.deepEqual(parseInquirySummaryQuery(q),{...q,from:'2026-12-20T16:00:00.000Z',until:'2026-12-21T16:00:00.000Z',
    ads:['20001','20002'],group_by:'ad'})
  for (const bad of [{from:q.until},{from:'2026-02-30'},{account:undefined},{ads:'x,,y'},{group_by:'visitor'},
    {check:'yes'},{landing_page:'/auth'},{environment:'prod'},{token:'x'},{account:123}])
    assert.throws(()=>parseInquirySummaryQuery({...q,...bad}),/^Error: UNSUPPORTED_FILTER$/)
})
test('review mode excludes free text, duplicate items, unknown fields and other schemas',()=>{
  const item = {page_path:'/custom365d',event_name:'page_view',conditions:'private text',purpose:'private text',ad_count:2}
  const plan = {schema:'d4u-tracking-request/v1',mode:'review_only',items:[item]}
  assert.doesNotMatch(JSON.stringify(previewInquiryTracking(plan)),/private text/)
  for (const bad of [{mode:'publish'},{schema:'v2'},{items:[item,item]},{items:[]},{items:[{...item,url:'x'}]}])
    assert.throws(()=>previewInquiryTracking({...plan,...bad}),/INVALID_PREVIEW/)
})

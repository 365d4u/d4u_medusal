import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adminOrderProgressNoticeRequest, adminOrderProgressNoticeLinkResponse, isChatOrderMedia,
  mapStageBucketToCrmStage, orderProgressFocusStages } from '../src'

test('stage notices accept selected IDs only and enforce the CRM dictionary',()=>{
  const input = {stage_bucket:'cad',version_no:2,media_ids:['A'],text:'Hello',medusa_customer_id:'cus_A'}
  assert.deepEqual(adminOrderProgressNoticeRequest.parse(input),input)
  assert.deepEqual(orderProgressFocusStages.map(mapStageBucketToCrmStage),['sketch','3d','wax','silver','finished'])
  for (const invalid of [{stage_bucket:'silver'},{version_no:0},{text:' '},{media_ids:[]},{media_ids:Array(21).fill('A')},
    {url:'https://example.test'},{size_bytes:1},{mime_type:'image/png'},{operator_name:'admin'},{request_id:'a/b'}])
    assert.equal(adminOrderProgressNoticeRequest.safeParse({...input,...invalid}).success,false)
  const token = 'x'.repeat(43)
  const link = {delivery_id:'03308d30-0baa-47db-9c07-32071574ef4d',notice_url:'https://example.test/account/messages/notice/'+token,
    notice_expires_at:'2026-12-30T12:00:00Z'}
  assert.deepEqual(adminOrderProgressNoticeLinkResponse.parse(link),link)
  for (const notice_url of ['bad',link.notice_url+'?token=x',link.notice_url.replace('https:','http:')])
    assert.equal(adminOrderProgressNoticeLinkResponse.safeParse({...link,notice_url}).success,false)
})

test('only canonical CDN order media with supported extensions can be selected',()=>{
  const base = 'https://img.3654u.top/c365/order-media/'
  assert.ok(isChatOrderMedia(base+'cad/A-1.webp','image'))
  assert.ok(isChatOrderMedia(base+'wax/A.MOV','video'))
  for (const path of ['a.jpg?x','../a.jpg','./a.jpg','%2e/a.jpg','图.jpg','a.mp4','a.svg','/a.jpg'])
    assert.equal(isChatOrderMedia(base+path,'image'),false)
  assert.equal(isChatOrderMedia(base.replace('.top','.top.evil.test')+'a.jpg','image'),false)
})

import {stageBatchRequest,stageBatchPreviewRequest} from '../src'
test('batch notice requires 2–5 distinct orders, one channel and a valid override',()=>{
  const item={stage_bucket:'sketch',version_no:2,media_ids:['image'],text:'Sketch'}
  const items=Array.from({length:6},(_,n)=>({...item,order_id:'order'+n}))
  for(let n=1;n<=6;n++) {
    const batch={request_id:'req',send_live_chat:false,send_email:true,items:items.slice(0,n)}
    assert.equal(stageBatchRequest.safeParse(batch).success,n>=2 && n<=5)
    assert.equal(stageBatchPreviewRequest.safeParse({order_ids:batch.items.map(i=>i.order_id)}).success,n>=2 && n<=5)
  }
  const single={...item,send_live_chat:false,send_email:true}
  assert.ok(adminOrderProgressNoticeRequest.safeParse(single).success)
  for(const patch of [{send_live_chat:true},{send_email:false},{recipient_email:'foo@test.com\nBcc:test@test.com'}])
    assert.equal(adminOrderProgressNoticeRequest.safeParse({...single,...patch}).success,false)
  assert.throws(()=>stageBatchRequest.parse({request_id:'req',items:[items[0],items[0]],medusa_customer_id:'a'}))
})

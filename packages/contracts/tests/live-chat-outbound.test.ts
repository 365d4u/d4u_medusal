import { test } from 'node:test'
import assert from 'node:assert/strict'
import { medusaOutboundRequest, chatNoticeResponse, crmOperatorMessageMirrored } from '../src/live-chat-outbound'
import { chatPageQuery } from '../src/live-chat'

const file = {kind:'image',url:'https://img.3654u.top/c365/order-media/stage/a.jpg',mime_type:'image/jpeg',file_name:'a.jpg'}
const data = {medusa_customer_id:'cus_01',automation_origin:'order_progress_notice',idempotency_key:'test:1'}

test('Medusa outbound limits, strictly controlled media and no arbitrary metadata',()=>{
  const parse = (extra:object)=>medusaOutboundRequest.safeParse({...data,...extra}).success
  assert.ok(parse({attachments:Array(20).fill(file)}))
  assert.ok(parse({text:'a'.repeat(16000)}))
  for (const extra of [{},{text:' '},{text:'a'.repeat(16001)},{attachments:Array(21).fill(file)},
    {attachments:[{...file,mime_type:'video/mp4'}]},{attachments:[{...file,size_bytes:33554433}]},
    {text:'hello',automation_origin:'Bad Value'},{text:'hi',metadata:{email:'private'}},
    {text:'hi',medusa_customer_id:'',customer_hints:{crm_id:'1'}}]) assert.equal(parse(extra),false)
  for (const url of ['http://img.3654u.top/c365/order-media/a.jpg','https://img.3654u.top.evil/c365/order-media/a.jpg',
    'https://img.3654u.top/c365/order-media-poc/a.jpg',file.url+'?token=1',file.url+'#x',
    ...['../a','%2e%2e/a','a%252fb','a\\b','a//b'].map(key=>'https://img.3654u.top/c365/order-media/'+key)]) {
    assert.equal(parse({attachments:[{...file,url}]}),false,url)
  }
})

test('mirror has an independent event key and optional grant expiry, account responses stay narrow',()=>{
  const {kind,...rest} = file
  const item = {...rest,type:kind}
  const input = {schema_version:1,event_type:'operator.message.mirrored',external_event_id:'mirror:sys',
    external_message_id:'sys',account_id:'live_chat_testing',external_conversation_id:'conv',occurred_at:new Date().toISOString(),
    medusa_customer_id:'c',crm_id:null,cus_code:null,customer_profile:{display_name:'Customer',verified_email:null}}
  const valid = (attachments:unknown[])=>crmOperatorMessageMirrored.safeParse({...input,
    message:{automation_origin:'notice',attachments}}).success
  assert.ok(valid([item,{...item,expires_at:input.occurred_at}]))
  assert.ok(!valid(Array(21).fill(item)))
  assert.ok(!valid([{...item,url:'https://evil.test/a.jpg'}]))
  assert.ok(!chatNoticeResponse.safeParse({state:'invalid',message_id:'secret'}).success)
  assert.ok(!chatNoticeResponse.safeParse({state:'wrong_account',masked_email:'full@example.test'}).success)
  assert.ok(!chatPageQuery.safeParse({around_message_id:'abc',after_seq:'1'}).success)
})

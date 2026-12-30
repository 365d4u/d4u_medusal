import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crmHistoryPage, crmInbound, crmVisibleMessage, crmVisibleMessageDeleted } from '../src/live-chat-crm'

const message = {
  canonical_crm_id:'1',crm_message_id:2,crm_conversation_id:3,channel:'whatsapp',
  direction:'inbound',kind:'text',text:'hello',occurred_at:'2026-12-29T03:00:00Z',
}

test('provider message IDs survive history, deletion and customer replies without changing punctuation',()=>{
  for (const [channel,id] of [
    ['whatsapp','wamid.HBgM+/_-123=='],['email','<id+tag@domain.com>'],['facebook','mid.$cAA.abc-_'],
    ['instagram','aWdfZAG1_-='],['imessage','p:0/12345678-abcd-1234-abcd-123456789abc;1'],
    ['live_chat','wlc_out_demo'],['live_chat','wlc_in_demo'],
  ]) {
    const row = {...message,channel,external_message_id:id,reply_to_external_message_id:id}
    const [stored] = crmHistoryPage.parse({data:[row]}).messages
    assert.equal(stored.external_message_id,id)
    assert.equal(stored.reply_to_external_message_id,id)
    assert.equal(crmVisibleMessageDeleted.parse({type:'customer.visible_message.deleted',data:row}).data.external_message_id,id)
    const reply = crmInbound.parse({
      schema_version:1,event_type:'customer.message.created',external_event_id:'wlc_in_1',external_message_id:'wlc_in_1',
      external_conversation_id:'wlc_conv_1',account_id:'365d4u.com',medusa_customer_id:'cus_1',crm_id:'1',cus_code:null,
      customer_profile:{display_name:'Customer',verified_email:null},kind:'text',text:'reply',
      reply_to_external_message_id:id,context:null,occurred_at:message.occurred_at,attachments:[],
    })
    assert.equal(reply.event_type,'customer.message.created')
    assert.equal(reply.reply_to_external_message_id,id)
  }
})

test('provider IDs reject controls before trimming, empty or oversized values and keep CRM keys strict',()=>{
  for (const field of ['external_message_id','reply_to_external_message_id']) {
    for (const invalid of ['', '   ',123,'\r\nabc','abc\r\n','abc\0def','abc\x7f','x'.repeat(513)])
      assert.equal(crmVisibleMessage.safeParse({...message,[field]:invalid}).success,false)
  }
  assert.equal(crmVisibleMessage.parse({...message,external_message_id:'  id==  '}).external_message_id,'id==')
  assert.equal(crmVisibleMessage.parse({...message,external_message_id:'x'.repeat(512)}).external_message_id?.length,512)
  for (const field of ['crm_message_id','crm_conversation_id','canonical_crm_id','external_conversation_id'])
    assert.equal(crmVisibleMessage.safeParse({...message,[field]:'wamid.HBgM=='}).success,false)
})

test('customer media accepts legacy grants and only safe private R2 keys',()=>{
  const event = {
    schema_version:1,event_type:'customer.message.created',external_event_id:'msg',external_message_id:'msg',
    external_conversation_id:'conv',account_id:'365d4u.com',medusa_customer_id:'cus_1',crm_id:null,cus_code:null,
    customer_profile:{display_name:'Customer',verified_email:null},text:null,reply_to_external_message_id:null,
    context:null,occurred_at:message.occurred_at,
  }
  for (const [kind,mime_type] of [['image','image/png'],['video','video/mp4']]) {
    const file = {type:kind,mime_type,url:'https://example.org/file',expires_at:message.occurred_at,file_name:'file',size_bytes:1}
    const parse = (extra:object)=>crmInbound.safeParse({...event,kind,attachments:[{...file,...extra}]}).success
    assert.ok(parse({}))
    assert.ok(parse({r2_key:null}))
    const prefix = 'live-chat-private/'
    assert.ok(parse({r2_key:' '+prefix+'transcoded/cus_1/movie-1.mp4 '}))
    assert.ok(parse({r2_key:prefix+'a'.repeat(512-prefix.length)}))
    for (const r2_key of ['', 'public/file',prefix,prefix+'a'.repeat(513-prefix.length),
      ...['../x','a/./b','a/..','a..b','a//b','a?b','a#b','a%20b','a@b','a/'].map(path=>prefix+path)])
      assert.equal(parse({r2_key}),false,r2_key)
  }
})

const {test} = require('node:test')
const assert = require('node:assert/strict')
const {chatPageQuery,chatSend,chatSequence,crmVisibleMessage,crmSyncEvent,chatUploadPrepare} = require('../dist/apps/chat-service/src/contracts')
const {config} = require('../dist/apps/chat-service/src/config')
const {database} = require('../dist/apps/chat-service/src/db/migrate')
const {signature,authenticate} = require('../dist/apps/chat-service/src/crm-bridge/signature')

test('cursor precision, strict requests, size limits and private event rejection',()=>{
  assert.equal(chatSequence.parse('9223372036854775807'),'9223372036854775807')
  assert.throws(()=>chatSequence.parse('9223372036854775808'))
  assert.throws(()=>chatPageQuery.parse({before_seq:'2',after_seq:'1'}))
  assert.throws(()=>chatPageQuery.parse({limit:51}))
  assert.throws(()=>chatSend.parse({client_message_id:'id',text:' ',upload_ids:[]}))
  assert.throws(()=>chatSend.parse({client_message_id:'id',text:'ok',medusa_customer_id:'other'}))
  assert.throws(()=>chatUploadPrepare.parse({mime_type:'image/jpeg',file_name:'a',size_bytes:10485761}))
  const m = {canonical_crm_id:'1',crm_message_id:'2',crm_conversation_id:'3',direction:'outbound',
    channel:'email',status:'sent',kind:'text',text:'hello',occurred_at:new Date().toISOString()}
  assert.equal(crmVisibleMessage.parse(m).text,'hello')
  for (const extra of [{status:'failed'},{kind:'note'},{operator_id:'a'},{email:'staff@test.test'},{internal_note:'secret'}])
    assert.throws(()=>crmSyncEvent.parse({type:'customer.visible_message.upserted',data:{...m,...extra}}))
})

test('signature binds exact bytes, timestamp and secret',()=>{
  const now = String(Math.floor(Date.now()/1000))
  const signed = signature('secret',now,'{ }')
  authenticate('secret',now,signed,Buffer.from('{ }'))
  assert.throws(()=>authenticate('secret',now,signed,Buffer.from('{}')))
  assert.throws(()=>authenticate('secret',now,'invalid',Buffer.from('{ }')))
})

test('production refuses mocks and migration refuses unrelated database names',()=>{
  assert.throws(()=>database('postgres://localhost/medusa'))
  assert.throws(()=>config({NODE_ENV:'production',CRM_WORKSPACE_ID:'1',CRM_LIVE_CHAT_ACCOUNT_ID:'wlc_official',LIVE_CHAT_REDIS_URL:'redis://localhost',
    LIVE_CHAT_JWT_SECRET:'s'.repeat(32),CRM_LIVE_CHAT_WEBHOOK_SECRET:'t'.repeat(32),CRM_LIVE_CHAT_DRY_RUN:'true'}))
})

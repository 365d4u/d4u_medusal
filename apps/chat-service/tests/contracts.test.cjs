const {test} = require('node:test')
const assert = require('node:assert/strict')
const {liveChatClaims,chatPageQuery,chatSend,chatSequence,crmVisibleMessage,crmSyncEvent,chatUploadPrepare,chatReplyTo} = require('../dist/apps/chat-service/src/contracts')
const {config} = require('../dist/apps/chat-service/src/config')
const {database} = require('../dist/apps/chat-service/src/db/migrate')
const {signature,authenticate} = require('../dist/apps/chat-service/src/crm-bridge/signature')
const {normalizeReactionEmoji,chatReactionRequest,chatReactionResponse,crmInbound,crmMessageReaction} = require('../dist/apps/chat-service/src/contracts')

test('reaction contracts normalize hearts, preserve emoji sequences and restrict public fields',()=>{
  assert.equal(normalizeReactionEmoji('  ❤  '),'❤️')
  assert.equal(normalizeReactionEmoji('👩🏽‍💻'),'👩🏽‍💻')
  assert.equal(normalizeReactionEmoji('👍'.repeat(32)),'👍'.repeat(32))
  for (const emoji of ['', '   ','❤ ❤️','💖\n💖','👍\u0000','👍\u0080','👍'.repeat(33),'\ud800'])
    assert.equal(chatReactionRequest.safeParse({action:'add',emoji}).success,false)
  assert.throws(()=>chatReactionRequest.parse({action:'add',emoji:'👍',actorRole:'support'}))
  assert.throws(()=>chatReactionRequest.parse({action:'replace',emoji:'👍'}))
  const at = '2026-12-26T07:35:00.123Z'
  const wire = {actor_role:'support',emoji:'❤',reacted_at:at}
  assert.deepEqual(crmMessageReaction.parse({...wire,operator_id:'secret'}),{...wire,emoji:'❤️'})
  assert.throws(()=>crmMessageReaction.parse({...wire,actor_role:'private'}))
  const message = {id:'m',channel:'live_chat',direction:'outbound',senderRole:'support',senderDisplayName:'Support',
    kind:'text',text:'ok',attachments:[],context:null,deliveryStatus:'sent',occurredAt:at,sequenceId:'1'}
  assert.deepEqual(chatReactionResponse.parse({message}).message.reactions,[])
  const event = {schema_version:1,event_type:'customer.reaction.updated',external_event_id:'evt_react_1',
    account_id:'testmedusa.365d4u.com',external_conversation_id:'wlc_conv_1',medusa_customer_id:'cus_1',
    crm_id:'237125',cus_code:'CUS6291',target_external_message_id:null,target_crm_message_id:7024815,
    action:'remove',emoji:'❤',occurred_at:at}
  assert.deepEqual(crmInbound.parse(event),{...event,target_crm_message_id:'7024815',emoji:'❤️'})
  assert.throws(()=>crmInbound.parse({...event,target_crm_message_id:null}))
  assert.throws(()=>crmInbound.parse({...event,customer_profile:{}}))
})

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
  for (const extra of [{status:'failed'},{kind:'note'},{kind:'internal_note'},{kind:'ticket'},{kind:'complaint'},
    {kind:''},{attachments:[{type:''}]},{is_internal:true},{is_private:true},{internal_note:'secret'}])
    assert.throws(()=>crmSyncEvent.parse({type:'customer.visible_message.upserted',data:{...m,...extra}}))
  const metadata = {operator_id:'a',email:'staff@test.test',future_metadata:{secret:true}}
  const projected = crmSyncEvent.parse({type:'customer.visible_message.upserted',...metadata,data:{...m,...metadata}})
  assert.deepEqual(projected,{type:'customer.visible_message.upserted',data:crmVisibleMessage.parse(m)})
})

test('MQ metadata is stripped on all variants without accepting invalid identities or revisions',()=>{
  const extra = {agent_profile:{name:'staff'},future_field:'unknown'}
  const deleted = 'customer.visible_message.deleted'
  for (const [type,data] of [
    [deleted,{crm_message_id:'7220787',canonical_crm_id:'237125',occurred_at:'2026-12-28T15:12:51.199Z'}],
    ['customer.merged',{from_crm_id:'1',to_crm_id:'2'}],
    ['customer.identity_reassigned',{medusa_customer_id:'cus_demo',crm_id:'1'}],
  ]) {
    assert.deepEqual(crmSyncEvent.parse({type,...extra,data:{...extra,...data}}),{type,data})
  }
  for (const invalid of [{crm_message_id:''},{crm_message_id:1.2},{canonical_crm_id:'0'},{medusa_customer_id:'bad id'},
    {revision:-1},{workspace_id:[]},{schema_version:2},{event_type:'customer.merged'},{deleted_at:'not a date'}]) {
    assert.throws(()=>crmSyncEvent.parse({type:deleted,data:{crm_message_id:7220787,...invalid}}))
  }
})

test('replies accept local IDs only and forbid private or deleted preview content',()=>{
  const body = {client_message_id:'msg',text:'hello',replyToMessageId:'parent'}
  assert.equal(chatSend.parse(body).replyToMessageId,'parent')
  for (const extra of [{replyToMessageId:''},{reply_to_crm_message_id:'x'},{replyTo:{id:'x'}}])
    assert.throws(()=>chatSend.parse({...body,...extra}))
  const deleted = {id:'parent',senderRole:'support',senderDisplayName:'365D4U Support',kind:'media',
    channel:'instagram',deleted:true,text:null,attachmentCount:0}
  assert.deepEqual(chatReplyTo.parse(deleted),deleted)
  for (const extra of [{text:'hidden'},{attachmentCount:1},{attachments:[]},{crm_id:'1'}])
    assert.throws(()=>chatReplyTo.parse({...deleted,...extra}))
})

test('visible feed normalizes provider kinds while retaining supported media types',()=>{
  const base = {canonical_crm_id:'1',crm_message_id:'2',crm_conversation_id:'3',direction:'inbound',
    channel:'instagram',text:null,occurred_at:'2026-01-01T00:00:00Z'}
  for (const kind of ['share','sticker','story_reply','story_mention','reel','unknown']) {
    assert.equal(crmVisibleMessage.parse({...base,kind}).kind,'text')
    const message = crmVisibleMessage.parse({...base,kind,attachments:[{type:kind,url:'',media_state:null}]})
    assert.equal(message.kind,'file')
    assert.equal(message.attachments[0].type,'file')
    assert.equal(message.attachments[0].url,undefined)
  }
  for (const kind of ['image','audio','video','file']) {
    const message = crmVisibleMessage.parse({...base,kind,attachments:[{type:kind}]})
    assert.equal(message.kind,kind)
    assert.equal(message.attachments[0].type,kind)
  }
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
  assert.throws(()=>config({NODE_ENV:'production',CRM_WORKSPACE_ID:'1',CRM_LIVE_CHAT_ACCOUNT_ID:'live_chat_official',LIVE_CHAT_REDIS_URL:'redis://localhost',
    LIVE_CHAT_JWT_SECRET:'s'.repeat(32),CRM_LIVE_CHAT_WEBHOOK_SECRET:'t'.repeat(32),CRM_LIVE_CHAT_DRY_RUN:'true'}))
})

test('legacy chat tokens default to history, web-only grants cannot carry CRM identifiers',()=>{
  const claims = {sub:'account',verified_email:'account@example.test',flow_crm_id:null,cus_code:null,
    display_name:'Customer',iat:1,exp:601}
  assert.equal(liveChatClaims.parse(claims).allow_crm_history,true)
  const limited = {...claims,allow_crm_history:false,verified_email:null,login_email:'login@example.test'}
  assert.equal(liveChatClaims.parse(limited).login_email,limited.login_email)
  assert.equal(liveChatClaims.parse({...limited,login_email:null}).login_email,null)
  assert.throws(()=>liveChatClaims.parse({...limited,login_email:'a'.repeat(321)}))
  assert.equal(liveChatClaims.parse(limited).allow_crm_history,false)
  for (const extra of [{verified_email:claims.verified_email},{flow_crm_id:'1'},{cus_code:'CUS1'}])
    assert.throws(()=>liveChatClaims.parse({...limited,...extra}))
})

test('client source is optional and accepts only known platforms and bounded origins',()=>{
  const send = context=>chatSend.parse({client_message_id:'source',text:'hi',context})
  assert.equal(send(undefined).context,null)
  for (const client_platform of ['web','ios_app','android_app']) {
    const context = {client_platform,client_origin:'a'.repeat(120)}
    assert.deepEqual(send(context).context,context)
  }
  assert.throws(()=>send({client_platform:'desktop'}))
  assert.throws(()=>send({client_origin:'a'.repeat(121)}))
})

test('CRM account and workspace must match for both branded and legacy inboxes',()=>{
  const base = {LIVE_CHAT_JWT_SECRET:'s'.repeat(32),CRM_LIVE_CHAT_WEBHOOK_SECRET:'t'.repeat(32),
    LIVE_CHAT_REDIS_URL:'redis://localhost'}
  for (const [workspace,account,path] of [['1','365d4u.com','inbox'],['2','testmedusa.365d4u.com','testing-inbox'],
    ['1','live_chat_official','inbox'],['2','live_chat_testing','testing-inbox']]) {
    const env = {...base,CRM_WORKSPACE_ID:workspace,CRM_LIVE_CHAT_ACCOUNT_ID:account,
      CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL:'https://crm-hooks.365d4u.com/webhooks/v1/live-chat/'+path}
    assert.equal(config(env).CRM_LIVE_CHAT_ACCOUNT_ID,account)
    assert.equal(config(env).CRM_LIVE_CHAT_SEND_CLIENT_SOURCE,false)
    assert.equal(config(env).CRM_LIVE_CHAT_SEND_REACTIONS,false)
    assert.equal(config({...env,CRM_LIVE_CHAT_SEND_REACTIONS:'true'}).CRM_LIVE_CHAT_SEND_REACTIONS,true)
    assert.equal(config({...env,CRM_LIVE_CHAT_SEND_CLIENT_SOURCE:'true'}).CRM_LIVE_CHAT_SEND_CLIENT_SOURCE,true)
    assert.throws(()=>config({...env,CRM_WORKSPACE_ID:workspace==='1'?'2':'1'}),/Workspace\/account mismatch/)
  }
})

test('notice batches require paired distinct anchor identities and an unchanged primary',()=>{
  const {noticeGuestAnchor}=require('../dist/apps/chat-service/src/contracts')
  const anchors=Array.from({length:5},(_,i)=>({message_id:'m'+i,external_message_id:'wlc_sys_'+String(i).repeat(64),order_no:'CD'+i}))
  const data={medusa_customer_id:'buyer',anchor_message_id:'m0',external_message_id:anchors[0].external_message_id}
  assert.deepEqual(noticeGuestAnchor.parse(data),data)
  const batch={...data,anchor_scope:'batch',anchor_messages:anchors}
  assert.deepEqual(noticeGuestAnchor.parse(batch),batch)
  for(const patch of [{anchor_scope:undefined},{anchor_messages:[anchors[0]]},{anchor_message_id:'m1'},
    {anchor_messages:[...anchors,anchors[0]]},{anchor_messages:[anchors[0],anchors[0]]}])
    assert.throws(()=>noticeGuestAnchor.parse({...batch,...patch}))
})

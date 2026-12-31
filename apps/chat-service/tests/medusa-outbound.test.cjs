const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createHmac} = require('node:crypto')
const jwt = require('jsonwebtoken')
const {local,runAndSettle} = require('./local.cjs')
const {createApp} = require('../dist/apps/chat-service/src/app')
const {config} = require('../dist/apps/chat-service/src/config')
const {database,migrate} = require('../dist/apps/chat-service/src/db/migrate')
const {tasks} = require('../dist/apps/chat-service/src/worker/deliver')
const {signature} = require('../dist/apps/chat-service/src/crm-bridge/signature')
const {ingest} = require('../dist/apps/chat-service/src/crm-bridge/events')
const {backfill} = require('../dist/apps/chat-service/src/crm-bridge/history')
const {crmSyncEvent,chatPage} = require('../dist/apps/chat-service/src/contracts')

test('Medusa direct send, scoped playback, mirror job and target window',async t=>{
  const db = await local(t)
  const pool = database(db.pg)
  await migrate(pool)
  await migrate(pool)
  const sql = async(s,args)=>(await pool.query(s,args)).rows
  const c = config({LIVE_CHAT_REDIS_URL:db.redis,LIVE_CHAT_JWT_SECRET:'jwt-'.repeat(10),
    CRM_LIVE_CHAT_WEBHOOK_SECRET:'crm-'.repeat(10),CRM_LIVE_CHAT_ACCOUNT_ID:'live_chat_testing',
    CRM_WORKSPACE_ID:'2',CRM_MEDIA_ORIGINS:'https://img.3654u.top',CRM_LIVE_CHAT_WEBHOOK_URL:'http://localhost:3456/hook'})
  const {app,streams,media} = await createApp(pool,c)
  t.after(async()=>{await app.close(); await pool.end()})
  const sent = []
  t.mock.method(streams,'publish',async(_,__,e)=>sent.push(e))
  const secret = 'internal-'.repeat(4)
  const url = 'https://img.3654u.top/c365/order-media/finished/test.mp4'
  const action = {label:'View messages',url:'https://www.365d4u.com/account/messages'}
  const video = {kind:'video',mime_type:'video/mp4',url,file_name:'clip.mp4',size_bytes:16}
  const image = {kind:'image',mime_type:'image/avif',url:url+'.avif',file_name:'frame.avif',size_bytes:0}
  const data = {idempotency_key:'test:1',medusa_customer_id:'alice',automation_origin:'order_progress_notice',text:'Ready',
    cards:[{type:'order',title:'Your order',description:'Finished',actions:[action]},
      {title:'Shipping',subtitle:'Next step'}],attachments:[video,image],
    metadata:{stage:'finished'},customer_hints:{crm_id:'55',cus_code:'CUS003010',display_name:' Alice Chen ',verified_email:'hint@example.test'}}
  const post = (payload=data,key=secret,at=String(Math.floor(Date.now()/1000)))=>{
    const body = JSON.stringify(payload)
    return app.inject({url:'/internal/medusa/outbound-messages',method:'POST',payload:body,
      headers:{'content-type':'application/json','x-chat-timestamp':at,'x-chat-signature':signature(key,at,body)}})
  }
  assert.equal((await post()).statusCode,401)
  c.MEDUSA_INTERNAL_WEBHOOK_SECRET = secret
  assert.equal((await post(data,c.CRM_LIVE_CHAT_WEBHOOK_SECRET)).statusCode,401)
  assert.equal((await post(data,secret,'1000000000')).statusCode,401)
  assert.equal((await post({...data,medusa_customer_id:''})).statusCode,400)
  assert.equal(c.CRM_LIVE_CHAT_MIRROR_OUTBOUND_ENABLED,false)
  c.CRM_LIVE_CHAT_MIRROR_OUTBOUND_ENABLED = true
  for (const invalid of [{size_bytes:undefined},{size_bytes:104857601},{mime_type:'video/webm'},
    {url:url+'?x=1'},{url:url+'/../clip.mp4'},{url:url+'//clip.mp4'}]) {
    assert.equal((await post({...data,attachments:[{...video,...invalid}]})).statusCode,400)
  }
  const results = await Promise.all([post(),post({...data,metadata:{stage:'finished'}})])
  for (const r of results) assert.equal(r.statusCode,200,r.body)
  assert.deepEqual(results.map(r=>r.json().deduplicated).sort(),[false,true])
  const info = results[0].json()
  const id = info.message_id
  assert.equal(info.crm_mirror_queued,true)
  assert.match(info.external_message_id,/^wlc_sys_/)
  assert.equal((await post({...data,text:'changed'})).statusCode,409)
  assert.equal((await post({...data,medusa_customer_id:'bob'})).statusCode,409)
  const binding = async()=>(await sql("SELECT * FROM chat_customer_bindings WHERE medusa_customer_id='alice'"))[0]
  const row = async()=>(await sql('SELECT * FROM chat_messages WHERE id=$1',[id]))[0]
  const b = await binding()
  assert.deepEqual([b.session_iat,b.allow_crm_history,b.verified_email,b.flow_crm_id,b.live_chat_crm_id],['0',false,'hint@example.test','55',null])
  assert.deepEqual([b.cus_code,b.display_name],['CUS003010','Alice Chen'])
  assert.equal((await post({...data,customer_hints:{display_name:'New name'}})).json().deduplicated,true)
  assert.equal((await sql('SELECT * FROM chat_customer_bindings')).length,1)
  assert.equal((await row()).message_source,'medusa_outbound')
  assert.deepEqual(sent.map(e=>e.type),['message.upserted','unread.updated'])
  assert.equal(sent[1].unreadCount,1)
  assert.doesNotMatch(JSON.stringify(sent),/hint@example|customer_hints|originalUrl|order-media/)
  const stored = await row()
  // Even legacy presentation-only properties must not leak onto the wire.
  await pool.query(`UPDATE chat_messages SET cards_json=$2 WHERE id=$1`,[id,JSON.stringify([
    {...data.cards[0],image_url:'private',price:100,actions:[{...action,internal_id:'private'}]},data.cards[1],
  ])])
  const echoes = []
  t.mock.method(globalThis,'fetch',async (target,init)=>{
    assert.equal(init.redirect,'error')
    if (String(target)===url) {
      assert.equal(init.headers.Range,'bytes=0-3')
      return new globalThis.Response('clip',{status:206,headers:{'content-length':'4','content-range':'bytes 0-3/16','content-type':'video/mp4'}})
    }
    assert.equal(target,c.CRM_LIVE_CHAT_WEBHOOK_URL)
    echoes.push(init)
    return new globalThis.Response(null,{status:echoes.length===1?503:204})
  })
  const list = tasks(pool,c,media,streams)
  await runAndSettle(pool,list)
  assert.equal((await row()).crm_mirror_status,'failed')
  assert.equal((await row()).delivery_status,'sent')
  assert.equal((await sql("SELECT attempts FROM graphile_worker.jobs WHERE task_identifier='mirror_order_notice'"))[0].attempts,1)
  await pool.query("SELECT graphile_worker.reschedule_jobs(ARRAY(SELECT id FROM graphile_worker.jobs),run_at:=now())")
  await runAndSettle(pool,list)
  assert.equal((await row()).crm_mirror_status,'mirrored')
  assert.equal((await row()).crm_mirror_error,null)
  assert.equal(echoes.length,2)
  for (const {headers,body,credentials} of echoes) {
    assert.equal(credentials,'omit')
    const sentHeaders = new globalThis.Headers(headers)
    assert.equal(sentHeaders.has('cookie'),false)
    assert.equal(sentHeaders.has('authorization'),false)
    assert.match(headers['X-Chat-Timestamp'],/^\d{10}$/)
    assert.equal(headers['Idempotency-Key'],'mirror:'+info.external_message_id)
    assert.equal(headers['X-Chat-Signature'],signature(c.CRM_LIVE_CHAT_WEBHOOK_SECRET,headers['X-Chat-Timestamp'],body))
    const event = JSON.parse(body)
    // Independent exact JSON fixture for CRM 81bd27c3c. Reject extra keys at every level.
    assert.equal('message' in event,false)
    assert.deepEqual(event,{
      schema_version:1,event_type:'operator.message.mirrored',external_event_id:headers['Idempotency-Key'],
      account_id:'live_chat_testing',external_conversation_id:info.conversation_id,external_message_id:info.external_message_id,
      medusa_customer_id:'alice',crm_id:'55',cus_code:'CUS003010',customer_profile:{display_name:'Alice Chen',verified_email:'hint@example.test'},
      automation_origin:'order_progress_notice',kind:'video',text:'Ready',occurred_at:stored.occurred_at.toISOString(),
      attachments:[
        {type:'video',mime_type:'video/mp4',url,file_name:'clip.mp4',size_bytes:16,expires_at:null},
        {type:'image',mime_type:'image/avif',url:image.url,file_name:'frame.avif',size_bytes:0,expires_at:null},
      ],
      cards:[{title:'Your order',subtitle:'Finished',actions:[action]},{title:'Shipping',subtitle:'Next step'}],
      metadata:{stage:'finished'},
    })
    for (const f of event.attachments) {
      assert.match(f.url,/^https:\/\/img\.3654u\.top\/c365\/order-media\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/)
      assert.ok(Number.isInteger(f.size_bytes) && f.size_bytes>=0 && f.size_bytes<=104857600)
    }
  }
  await pool.query('UPDATE chat_messages SET cards_json=$2 WHERE id=$1',[id,JSON.stringify(data.cards)])
  const echo = crmSyncEvent.parse({type:'customer.visible_message.upserted',data:{
    external_message_id:info.external_message_id,external_conversation_id:info.conversation_id,canonical_crm_id:'55',
    medusa_customer_id:'alice',crm_message_id:'123',crm_conversation_id:'crm',direction:'outbound',channel:'live_chat',
    account_id:'live_chat_testing',kind:'text',text:'overwrite',status:'delivered',occurred_at:new Date().toISOString()}})
  for (const patch of [{direction:'inbound'},{medusa_customer_id:'bob'},{external_conversation_id:'other'}])
    await assert.rejects(ingest(pool,streams,{...echo,data:{...echo.data,...patch}}),/CHAT_BINDING_CONFLICT/)
  await ingest(pool,streams,echo)
  await ingest(pool,streams,echo)
  assert.deepEqual(await binding(),b)
  assert.equal(sent.length,2)
  const m = await row()
  assert.deepEqual([m.crm_message_id,m.cards_json,m.delivery_status,m.text],['123',data.cards,'sent','Ready'])
  const auth = sub=>({sub,display_name:'Alice',verified_email:sub+'@example.test',flow_crm_id:'55',cus_code:null,allow_crm_history:true})
  const get = (path,sub='alice')=>app.inject({url:'/v1/chat/'+path,headers:{authorization:'Bearer '+jwt.sign(auth(sub),c.LIVE_CHAT_JWT_SECRET,{expiresIn:600})}})
  const file = 'media/'+m.attachments_json[0].uploadId
  assert.equal((await get(file+'/url','bob')).statusCode,404)
  const playback = (await get(file+'/url')).json().url.replace('/chat-api','')
  assert.equal((await binding()).flow_crm_id,'55')
  await backfill(pool,c,auth('alice'),async()=>({messages:[{...echo.data,crm_message_id:'another'}]}))
  assert.equal((await sql('SELECT count(*) FROM chat_messages'))[0].count,'1')
  const play = ()=>app.inject({url:playback,headers:{range:'bytes=0-3'}})
  assert.equal((await play()).body,'clip')
  const preview = (resource,query,sub='alice')=>{
    const iat = Math.floor(Date.now()/1000)
    const raw = Buffer.from(JSON.stringify({purpose:'staff_preview',iat,exp:iat+30,view:'v'.repeat(43),
      medusa_customer_id:sub,flow_crm_id:null,allow_crm_history:false,request:{resource,query}})).toString('base64url')
    const token = raw+'.'+createHmac('sha256',c.LIVE_CHAT_JWT_SECRET).update('staff-preview-v1.'+raw).digest('base64url')
    return app.inject({url:'/internal/preview/'+resource,headers:{'x-chat-preview':token,range:'bytes=0-3'}})
  }
  const {key} = (await preview('messages',{})).json().messages[0].media[0]
  assert.equal((await preview('media',{key})).body,'clip')
  assert.notEqual((await preview('media',{key},'bob')).statusCode,206)
  await sql("UPDATE chat_messages SET message_source='standard'")
  assert.equal((await get(file+'/url')).statusCode,404)
  assert.equal((await play()).statusCode,404)
  await sql("UPDATE chat_messages SET message_source='medusa_outbound',attachments_json=jsonb_set(attachments_json,'{0,originalUrl}',to_jsonb($1::text))",
    ['https://img.3654u.top/c365/other/clip.mp4'])
  assert.equal((await get(file+'/url')).statusCode,404)
  assert.equal((await play()).statusCode,404)
  await sql('UPDATE chat_messages SET attachments_json=$1',[JSON.stringify(m.attachments_json)])
  c.CRM_MEDIA_ORIGINS = []
  assert.equal((await play()).statusCode,404)
  c.CRM_MEDIA_ORIGINS = ['https://img.3654u.top']
  c.CRM_LIVE_CHAT_MIRROR_OUTBOUND_ENABLED = false
  const ids = [id]
  for (let i=2;i<=9;i++) {
    const next = (await post({...data,idempotency_key:'test:'+i,text:String(i)})).json()
    assert.equal(next.crm_mirror_queued,false)
    ids.push(next.message_id)
  }
  assert.equal((await binding()).verified_email,'alice@example.test')
  const around = 'messages?limit=3&around_message_id='+ids[4]
  const page = chatPage.parse((await get(around)).json())
  assert.equal(page.target_found,true)
  assert.deepEqual(page.messages.map(m=>m.id),ids.slice(3,6))
  assert.equal((await get(around,'bob')).json().target_found,false)
  for (const [query,expected] of [['before_seq='+page.before_seq,ids.slice(0,3)],['newer_than_seq='+page.newer_than_seq,ids.slice(6)]])
    assert.deepEqual((await get('messages?limit=3&'+query)).json().messages.map(m=>m.id),expected)
  await t.test('guest receives only five paired notices and can access their media',async()=>{
    const rows=await sql('SELECT id,external_message_id,attachments_json FROM chat_messages WHERE id=ANY($1) ORDER BY sequence_id',[ids])
    const chosen=rows.filter((_,i)=>i%2===0)
    const anchors=chosen.map((r,i)=>({message_id:r.id,external_message_id:r.external_message_id,order_no:'CD'+i}))
    const iat=Math.floor(Date.now()/1000)
    const claims={aud:'d4u-live-chat-notice-guest',purpose:'notice_guest_chat',notice_link_id:require('node:crypto').randomUUID(),
      anchor_scope:'batch',anchor_messages:anchors,anchor_message_id:id,external_message_id:info.external_message_id,
      medusa_customer_id:'alice',iat,exp:iat+600,guest_expires_at:iat+3600}
    const guest=(path,changes={})=>app.inject({url:'/v1/chat/guest-notice/'+path,
      headers:{authorization:'Bearer '+jwt.sign({...claims,...changes},c.LIVE_CHAT_JWT_SECRET)}})
    assert.deepEqual((await guest('messages')).json().messages.map(m=>m.id),chosen.map(r=>r.id))
    const mediaPath=r=>'media/'+r.attachments_json[0].uploadId+'/url'
    assert.equal((await guest(mediaPath(rows[8]))).statusCode,200)
    assert.equal((await guest(mediaPath(rows[7]))).statusCode,404)
    const wrong=structuredClone(anchors)
    wrong[2].external_message_id=rows[1].external_message_id
    assert.equal((await guest('messages',{anchor_messages:wrong})).statusCode,404)
    assert.equal((await guest('messages',{medusa_customer_id:'bob'})).statusCode,404)
  })
  // A stale row without sizeBytes must fail locally, before any CRM request.
  c.CRM_LIVE_CHAT_MIRROR_OUTBOUND_ENABLED = true
  await sql("UPDATE chat_messages SET crm_mirror_status='pending',attachments_json=attachments_json #- '{0,sizeBytes}' WHERE id=$1",[id])
  await assert.rejects(list.mirror_order_notice({messageId:id}),/CRM mirror unavailable/)
  assert.equal(echoes.length,2)
  assert.equal((await row()).crm_mirror_status,'failed')
  assert.equal((await row()).delivery_status,'sent')
  await sql("UPDATE chat_customer_bindings SET live_chat_crm_id='0',cus_code=repeat('x',65) WHERE medusa_customer_id='alice'")
  await sql('UPDATE chat_messages SET attachments_json=$1 WHERE id=$2',[JSON.stringify(m.attachments_json),id])
  await list.mirror_order_notice({messageId:id})
  const retry = JSON.parse(echoes[2].body)
  assert.equal(retry.crm_id,null)
  assert.equal(retry.cus_code,null)
  await sql("UPDATE chat_customer_bindings SET merged_flow_crm_id='66',live_chat_crm_id='77' WHERE medusa_customer_id='alice'")
  const logged = await binding()
  assert.equal((await post({...data,customer_hints:{crm_id:'99',cus_code:'CUS99',display_name:'Other',verified_email:'other@example.test'}})).statusCode,200)
  assert.deepEqual(await binding(),logged)
  await sql("UPDATE chat_messages SET crm_mirror_status='pending' WHERE id=$1",[id])
  await list.mirror_order_notice({messageId:id})
  const merged = JSON.parse(echoes.at(-1).body)
  assert.equal(merged.crm_id,'66')
  assert.deepEqual(merged.customer_profile,{display_name:'Alice',verified_email:'alice@example.test'})
  await sql("UPDATE chat_customer_bindings SET display_name='Customer',verified_email=null,cus_code=null,merged_flow_crm_id=null WHERE medusa_customer_id='alice'")
  await sql("UPDATE chat_messages SET crm_mirror_status='pending' WHERE id=$1",[id])
  await list.mirror_order_notice({messageId:id})
  const fallback = JSON.parse(echoes.at(-1).body)
  assert.equal(fallback.crm_id,'77')
  assert.equal(fallback.cus_code,'CUS003010')
  assert.deepEqual(fallback.customer_profile,{display_name:'Alice Chen',verified_email:'hint@example.test'})
  const cold = {...data,idempotency_key:'cold',medusa_customer_id:'cold',customer_hints:{display_name:' Customer '}}
  const coldId = (await post(cold)).json().message_id
  assert.equal((await sql("SELECT display_name FROM chat_customer_bindings WHERE medusa_customer_id='cold'"))[0].display_name,null)
  await list.mirror_order_notice({messageId:coldId})
  assert.deepEqual(JSON.parse(echoes.at(-1).body).customer_profile,{verified_email:null})
  assert.equal((await post({...cold,customer_hints:data.customer_hints})).json().deduplicated,true)
  const [filled] = await sql("SELECT * FROM chat_customer_bindings WHERE medusa_customer_id='cold'")
  assert.deepEqual([filled.flow_crm_id,filled.cus_code,filled.display_name,filled.verified_email,filled.session_iat,filled.allow_crm_history],
    ['55','CUS003010','Alice Chen','hint@example.test','0',false])
  await sql('UPDATE chat_messages SET is_deleted=true WHERE id=$1',[id])
  assert.equal((await play()).statusCode,404)
  assert.equal((await preview('media',{key})).statusCode,404)
})

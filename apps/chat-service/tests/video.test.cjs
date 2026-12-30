const {test} = require('node:test')
const assert = require('node:assert/strict')
const jwt = require('jsonwebtoken')
const {runOnce} = require('graphile-worker')
const {local,server} = require('./local.cjs')
const {createApp} = require('../dist/apps/chat-service/src/app')
const {config} = require('../dist/apps/chat-service/src/config')
const {database,migrate} = require('../dist/apps/chat-service/src/db/migrate')
const {tasks} = require('../dist/apps/chat-service/src/worker/deliver')
const {signature} = require('../dist/apps/chat-service/src/crm-bridge/signature')
const {ingest} = require('../dist/apps/chat-service/src/crm-bridge/events')
const {decodeEvent} = require('../dist/apps/chat-service/src/crm-bridge/mq-consumer')
const {chatBootstrap,chatMediaUrlResponse,chatUploadPrepare,crmInbound} = require('../dist/apps/chat-service/src/contracts')
const {validVideoHeader} = require('../dist/apps/chat-service/src/video')

const max = 52_428_800
const webm = Buffer.from('1a45dfa38b428681014282847765626d','hex')
const iso = brand=>Buffer.concat([Buffer.from('0000001066747970','hex'),Buffer.from(brand),Buffer.alloc(4)])
const samples = [
  ['video/mp4','mp4',iso('mp42')],
  ['video/quicktime','mov',iso('qt  ')],
  ['video/webm','webm',webm],
]
test('video headers require a compatible ftyp brand or an EBML WebM DocType',()=>{
  for (const [mime,,sample] of samples) {
    assert.equal(validVideoHeader(sample,mime,max),true)
    assert.equal(validVideoHeader(sample.subarray(0,7),mime,max),false)
    assert.equal(validVideoHeader(Buffer.alloc(128),mime,max),false)
  }
  assert.equal(validVideoHeader(iso('heic'),'video/mp4',max),false)
  assert.equal(validVideoHeader(iso('isom'),'video/quicktime',max),false)
  assert.equal(validVideoHeader(iso('qt  '),'video/mp4',max),false)
  assert.equal(validVideoHeader(Buffer.from('1a45dfa38b428681014283847765626d','hex'),'video/webm',max),false)
  assert.equal(validVideoHeader(Buffer.from('1a45dfa3874282847765626d','hex'),'video/webm',max),true)
})

test('upload bounds and filename validation retain the 10 MiB image limit',()=>{
  for (const [mime_type,size_bytes] of [...samples.map(([mime])=>[mime,max]),['image/jpeg',10*1024*1024]]) {
    const file = {mime_type,size_bytes,file_name:'x'.repeat(255)}
    assert.deepEqual(chatUploadPrepare.parse(file),file)
    for (const bad of [{size_bytes:size_bytes+1},{size_bytes:0},{file_name:' '},{file_name:'x'.repeat(256)},{mime_type:'video/avi'}])
      assert.equal(chatUploadPrepare.safeParse({...file,...bad}).success,false)
  }
})

test('video upload, delivery and protected playback on real PostgreSQL and Redis',async t=>{
  const db = await local(t)
  const pool = database(db.pg)
  const sent = []
  let mime,header,removed = 0,reads = 0
  const secret = 'video-webhook-'.repeat(3)
  const mock = await server(async(req,res)=>{
    if (req.method==='HEAD') {
      res.writeHead(200,{'content-type':mime,'content-length':mime==='image/png'?12:max})
      return res.end()
    }
    if (req.method==='GET') {
      reads++
      assert.equal(req.headers.range,'bytes=0-127')
      res.writeHead(206,{'content-length':128,'content-range':'bytes 0-127/'+max,'content-type':mime})
      return res.end(Buffer.concat([header],128))
    }
    if (req.method==='DELETE') {
      removed++
      res.writeHead(204)
      return res.end()
    }
    let body = ''
    for await (const chunk of req) body+=chunk
    assert.equal(req.headers['x-chat-signature'],signature(secret,req.headers['x-chat-timestamp'],body))
    sent.push(JSON.parse(body))
    res.writeHead(202)
    res.end(JSON.stringify({accepted:true,duplicate:false,disposition:'enqueued',eventId:'1',traceId:'2'}))
  })
  t.after(async()=>{mock.http.close(); await pool.end()})
  const c = config({
    LIVE_CHAT_REDIS_URL:db.redis,LIVE_CHAT_JWT_SECRET:'test-video-'.repeat(4),
    CRM_LIVE_CHAT_WEBHOOK_SECRET:secret,CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL:mock.url,
    CRM_WORKSPACE_ID:'2',CRM_LIVE_CHAT_ACCOUNT_ID:'live_chat_testing',CRM_MEDIA_ORIGINS:'https://img.3654u.top',
    LIVE_CHAT_R2_ENDPOINT:mock.url,LIVE_CHAT_R2_PRIVATE_BUCKET:'private',LIVE_CHAT_R2_ACCESS_KEY_ID:'id',
    LIVE_CHAT_R2_SECRET_ACCESS_KEY:'secret',
  })
  await migrate(pool)
  const {app,streams,media} = await createApp(pool,c)
  t.after(()=>app.close())
  const token = (sub,flow_crm_id)=>'Bearer '+jwt.sign({
    sub,flow_crm_id,cus_code:null,display_name:'Customer',verified_email:sub+'@example.test',
  },c.LIVE_CHAT_JWT_SECRET,{expiresIn:600})
  const owner = token('video','987')
  const other = token('other','988')
  const req = async (path,payload,status=200,auth=owner)=>{
    const reply = await app.inject({url:'/v1/chat/'+path,method:payload?'POST':'GET',
      payload,headers:auth?{authorization:auth}:{}})
    assert.equal(reply.statusCode,status,path+' '+reply.body)
    return reply.json()
  }
  const ids = []
  await t.test('single-write R2 PUT, bounded verification, ownership, private GET and attachment rules',async()=>{
    const legacy = chatBootstrap.parse(await req('bootstrap')).uploads
    assert.deepEqual(legacy,{mimeTypes:['image/jpeg','image/png','image/webp','image/gif'],maxBytes:10*1024*1024,maxAttachments:5})
    assert.deepEqual(chatBootstrap.parse(await req('bootstrap?video=1')).uploads,
      {...legacy,mimeTypes:[...legacy.mimeTypes,...samples.map(([mime])=>mime)],maxVideos:1,maxVideoBytes:max})
    for (const [mime_type,ext,sample] of samples) {
      mime = mime_type
      header = sample
      const input = {mime_type,file_name:'demo.'+ext,size_bytes:max}
      await req('media/presign',{...input,size_bytes:max+1},400)
      const {uploadId,putUrl,headers} = await req('media/presign',input)
      const put = new URL(putUrl)
      assert.equal(put.searchParams.get('X-Amz-Expires'),'900')
      assert.equal(put.searchParams.get('X-Amz-SignedHeaders'),'content-length;content-type;host;if-none-match')
      assert.ok(put.pathname.endsWith('.'+ext))
      assert.deepEqual(headers,{'Content-Type':mime,'If-None-Match':'*'})
      const path = 'media/'+uploadId
      await req(path+'/complete',{},404,other)
      await req(path+'/url',null,404)
      const done = await req(path+'/complete',{})
      assert.deepEqual(done,{uploadId,type:'video',mimeType:mime,sizeBytes:max})
      assert.deepEqual(await req('uploads/complete',{upload_id:uploadId}),done)
      await req(path+'/url',null,404,other)
      await req(path+'/url',null,401,null)
      const grant = chatMediaUrlResponse.parse(await req(path+'/url'))
      assert.equal(grant.type,'video')
      assert.equal(grant.mime_type,mime)
      assert.equal(new URL(grant.url).searchParams.get('X-Amz-Expires'),'300')
      assert.equal(new URL(grant.url).pathname,put.pathname)
      assert.ok(Date.parse(grant.expires_at)>Date.now()+295_000)
      const message = await req('messages',{client_message_id:'send-'+ext,upload_ids:[uploadId]},201)
      assert.equal(message.kind,'media')
      assert.deepEqual(message.attachments,[done])
      ids.push(uploadId)
    }
    mime = 'image/png'
    const photo = await req('uploads/prepare',{mime_type:mime,file_name:'pic.png',size_bytes:12})
    assert.equal(new URL(photo.putUrl).searchParams.get('X-Amz-Expires'),'300')
    await req('media/'+photo.uploadId+'/complete',{})
    assert.equal(reads,3)
    for (const upload_ids of [[ids[0],ids[1]],[photo.uploadId,ids[1]],[ids[0],photo.uploadId]])
      assert.equal((await req('messages',{client_message_id:'mixed',upload_ids},400)).code,'INVALID_ATTACHMENTS')
  })
  await t.test('fake video rejected, detached and deleted',async()=>{
    mime = 'video/mp4'
    header = iso('heic')
    const {uploadId} = await req('media/presign',{mime_type:mime,file_name:'fake.mp4',size_bytes:max})
    const path = 'media/'+uploadId
    assert.equal((await req(path+'/complete',{},400)).code,'INVALID_VIDEO')
    assert.equal(removed,1)
    await req(path+'/complete',{},404)
    await req(path+'/url',null,404)
    await req('messages',{client_message_id:'fake',upload_ids:[uploadId]},404)
  })
  await t.test('strict CRM video webhook and both 1800s refresh keys',async()=>{
    for (let i=0;i<ids.length && sent.length<ids.length;i++)
      await runOnce({pgPool:pool,taskList:tasks(pool,c,media,streams),noHandleSignals:true})
    assert.equal(sent.length,3)
    for (const [i,event] of sent.entries()) {
      const [mime_type,ext] = samples[i]
      assert.equal(event.kind,'video')
      const [{url,expires_at}] = event.attachments
      const r2_key = 'live-chat-private/video/'+ids[i]+'.'+ext
      assert.equal(new URL(url).pathname,'/private/'+r2_key)
      assert.deepEqual(event.attachments,[{type:'video',r2_key,mime_type,file_name:'demo.'+ext,size_bytes:max,url,expires_at}])
      assert.equal(new URL(url).searchParams.get('X-Amz-Expires'),'1800')
      assert.ok(Date.parse(expires_at)>Date.now()+1790_000)
      for (const bad of [{file_name:''},{expires_at:undefined},{type:'image'},{poster:'x'}])
        assert.equal(crmInbound.safeParse({...event,attachments:[{...event.attachments[0],...bad}]}).success,false)
      assert.equal(crmInbound.safeParse({...event,kind:'media'}).success,false)
      for (const data of [{upload_id:ids[i]},{external_message_id:event.external_message_id,attachment_index:0}]) {
        const payload = JSON.stringify(data)
        const ts = String(Math.floor(Date.now()/1000))
        const r = await app.inject({method:'POST',url:'/internal/webhooks/crm/media-refresh',payload,headers:{
          'content-type':'application/json','x-chat-timestamp':ts,'x-chat-signature':signature(secret,ts,payload),
        }})
        assert.equal(r.statusCode,200,r.body)
        const refreshed = r.json()
        assert.equal(refreshed.ok,true)
        assert.equal(new URL(refreshed.url).searchParams.get('X-Amz-Expires'),'1800')
        assert.ok(Date.parse(refreshed.expires_at)>Date.now()+1790_000)
      }
    }
  })
  await t.test('recall revokes only the last reference to images and videos and retains the R2 objects',async()=>{
    c.LIVE_CHAT_EDIT_RECALL_ENABLED = true
    const video = (await req('messages')).messages.find(m=>m.attachments[0]?.uploadId===ids[0])
    const copy = await req('messages',{client_message_id:'share',upload_ids:[ids[0]]},201)
    const image = await req('uploads/prepare',{mime_type:'image/png',file_name:'recall.png',size_bytes:12})
    mime = 'image/png'
    await req('uploads/complete',{upload_id:image.uploadId})
    const photo = await req('messages',{client_message_id:'pic',upload_ids:[image.uploadId]},201)
    const recall = m=>req('messages/'+m.id+'/recall',{})
    const before = removed
    await recall(copy)
    await req('media/'+ids[0]+'/url')
    assert.equal(removed,before)
    for (const m of [photo,video]) {
      const edit = await app.inject({method:'PATCH',url:'/v1/chat/messages/'+m.id,headers:{authorization:owner},payload:{text:'no'}})
      assert.equal(edit.statusCode,400)
      assert.equal(edit.json().code,'EDIT_NOT_SUPPORTED')
      const {message} = await recall(m)
      assert.equal(message.isDeleted,true)
      assert.deepEqual(message.attachments,[])
      const id = m.attachments[0].uploadId
      const path = 'media/'+id
      assert.ok((await pool.query('SELECT revoked_at FROM chat_media_uploads WHERE id=$1',[id])).rows[0].revoked_at)
      for (const suffix of ['','/url','/stream']) {
        const denied = await app.inject({method:'GET',url:'/v1/chat/'+path+suffix,headers:{authorization:owner}})
        assert.equal(denied.statusCode,404)
        assert.equal(denied.headers.location,undefined)
        assert.doesNotMatch(denied.body,/https?:|X-Amz-|live-chat-private/)
      }
      await assert.rejects(media.previewUpload('video',id),/MEDIA_UNAVAILABLE/)
      const tombstone = (await req('messages')).messages.find(row=>row.id===m.id)
      assert.equal(tombstone.isDeleted,true)
      assert.deepEqual(tombstone.attachments,[])
      await req(path+'/complete',{},404)
      await req('uploads/complete',{upload_id:id},404)
      await req('messages',{client_message_id:'reuse',upload_ids:[id]},404)
      await assert.rejects(media.forCrm('video',id),/MEDIA_UNAVAILABLE/)
      const payload = JSON.stringify({upload_id:id})
      const ts = String(Math.floor(Date.now()/1000))
      const refresh = await app.inject({method:'POST',url:'/internal/webhooks/crm/media-refresh',payload,headers:{
        'content-type':'application/json','x-chat-timestamp':ts,'x-chat-signature':signature(secret,ts,payload),
      }})
      assert.equal(refresh.statusCode,404)
    }
    for (let i=0;i<3;i++) await runOnce({pgPool:pool,taskList:tasks(pool,c,media,streams),noHandleSignals:true})
    assert.equal(removed,before)
    assert.equal(sent.length,4)
    assert.equal(sent.at(-1).event_type,'customer.message.recalled')
    assert.equal(sent.at(-1).external_message_id,sent[0].external_message_id)
    assert.ok(!('text' in sent.at(-1)) && !('attachments' in sent.at(-1)))
  })
  await t.test('CRM ticket only authorizes one visible, ready attachment and origin',async t=>{
    const cdn = 'https://img.3654u.top/crm-inbox-video/movie.mp4'
    const data = {canonical_crm_id:'987',crm_message_id:'777',crm_conversation_id:'500',channel:'whatsapp',
      direction:'outbound',kind:'video',status:'sent',occurred_at:new Date().toISOString(),revision:1,
      attachments:[{url:cdn,type:'video',media_state:'pending'},{url:cdn,type:'video',media_state:'ready'},
        {url:'https://img.3654u.top.example.test/movie.mp4',type:'video',media_state:'ready'},
        {url:cdn,type:'video',media_state:'unavailable'}]}
    const type = 'customer.visible_message.upserted'
    await ingest(pool,streams,decodeEvent(c,'workspace.2.'+type,Buffer.from(JSON.stringify({type,data}))))
    const [message] = (await req('messages?channel=whatsapp')).messages
    assert.ok(!JSON.stringify(message).includes('3654u.top'))
    const paths = message.attachments.map(f=>'media/'+f.uploadId+'/url')
    for (const i of [0,2,3]) await req(paths[i],null,404)
    await req(paths[1],null,404,other)
    await req(paths[1],null,401,null)
    const grant = chatMediaUrlResponse.parse(await req(paths[1]))
    const id = message.attachments[1].uploadId
    assert.equal(grant.type,'video')
    assert.equal(grant.mime_type,'video/mp4')
    assert.ok(grant.url.startsWith('/chat-api/v1/chat/media/'+id+'/play?ticket='))
    assert.ok(!grant.url.includes(cdn) && !grant.url.includes(owner.slice(7)))
    const path = grant.url.slice('/chat-api'.length)
    const ticket = path.split('ticket=')[1]
    const exp = Date.parse(grant.expires_at)
    assert.deepEqual(JSON.parse(Buffer.from(ticket.split('.')[0],'base64url').toString()),
      {cid:'video',mid:message.id,idx:1,exp:exp/1000})
    assert.ok(exp>Date.now()+295_000 && exp<=Date.now()+300_000)
    const play = (range,url=path)=>app.inject({url,headers:range?{range}:{}})
    let calls = 0
    const nativeFetch = globalThis.fetch
    let finishStream
    const bytes = Buffer.from('0123456789')
    t.mock.method(globalThis,'fetch',async(url,options)=>{
      calls++
      assert.equal(String(url),cdn)
      assert.equal(options.redirect,'error')
      assert.equal(options.headers['Accept-Encoding'],'identity')
      assert.equal(options.headers.authorization,undefined)
      const headers = {'content-type':'video/mp4','content-length':'10'}
      const range = options.headers.Range
      if (range==='bytes=0-9') {
        const body = new globalThis.ReadableStream({start(controller) {
          controller.enqueue(bytes.subarray(0,2))
          finishStream = ()=>{ controller.enqueue(bytes.subarray(2)); controller.close() }
        }})
        return new globalThis.Response(body,{status:206,headers:{...headers,'content-range':'bytes 0-9/10'}})
      }
      if (!range) return new globalThis.Response(bytes,{headers})
      if (range==='bytes=20-') return new globalThis.Response(null,{status:416,
        headers:{'content-type':'video/mp4','content-range':'bytes */10','content-length':'0'}})
      if (range==='bytes=21-') return new globalThis.Response(bytes,{status:416,
        headers:{...headers,'content-range':'bytes */10'}})
      if (range==='bytes=1-2') throw Error('redirect rejected')
      const start = range==='bytes=5-' ? 5 : range==='bytes=-3' ? 7 : 0
      const end = start===0 ? 1 : 9
      return new globalThis.Response(bytes.subarray(start,end+1),{status:206,headers:{
        ...headers,'content-length':String(end-start+1),'content-range':'bytes '+start+'-'+end+'/10',
      }})
    })
    for (const url of [path.split('?')[0],path.replace(id,message.attachments[0].uploadId),
      path.slice(0,-1)+(path.endsWith('a')?'b':'a')]) assert.equal((await play(null,url)).statusCode,403)
    const clock = t.mock.method(Date,'now',()=>exp)
    assert.equal((await play()).statusCode,403)
    clock.mock.restore()
    for (const range of ['bytes=0-1,5-8','bytes=-0','bytes=4-2','bytes=ABC']) assert.equal((await play(range)).statusCode,416)
    assert.equal(calls,0)
    for (const [range,status,body,partial] of [
      ['bytes=0-1',206,'01','bytes 0-1/10'],['bytes=5-',206,'56789','bytes 5-9/10'],
      ['bytes=-3',206,'789','bytes 7-9/10'],[null,200,'0123456789',undefined],['bytes=20-',416,'','bytes */10'],
      ['bytes=21-',416,'0123456789','bytes */10'],
    ]) {
      const response = await play(range)
      assert.equal(response.statusCode,status,response.body)
      assert.equal(response.body,body)
      assert.equal(response.headers['accept-ranges'],'bytes')
      assert.equal(response.headers['content-range'],partial)
      assert.equal(Number(response.headers['content-length']),body.length)
      assert.equal(response.headers['content-type'],'video/mp4')
      assert.equal(response.headers['cache-control'],'private, max-age=60')
      assert.equal(response.headers['x-content-type-options'],'nosniff')
    }
    assert.equal((await play('bytes=3-4')).statusCode,404) // mismatched 206
    assert.equal((await play('bytes=1-2')).statusCode,404)
    // Hold back the rest of the origin body until the client has actually seen bytes on the wire.
    const base = await app.listen({host:'127.0.0.1',port:0})
    const streamed = await nativeFetch(base+path,{headers:{Range:'bytes=0-9'},signal:globalThis.AbortSignal.timeout(5000)})
    assert.equal(streamed.status,206)
    const reader = streamed.body.getReader()
    assert.equal(Buffer.from((await reader.read()).value).toString(),'01')
    finishStream()
    const rest = []
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      rest.push(chunk.value)
    }
    assert.equal(Buffer.concat(rest).toString(),'23456789')
    const before = calls
    c.CRM_MEDIA_ORIGINS = []
    assert.equal((await play()).statusCode,404)
    c.CRM_MEDIA_ORIGINS = ['https://img.3654u.top']
    const deleted = 'customer.visible_message.deleted'
    await ingest(pool,streams,decodeEvent(c,'workspace.2.'+deleted,Buffer.from(JSON.stringify({
      type:deleted,data:{crm_message_id:data.crm_message_id,revision:2,deleted_at:new Date().toISOString()},
    }))))
    assert.deepEqual((await req('messages?channel=whatsapp')).messages,[])
    await req(paths[1],null,404)
    assert.equal((await play()).statusCode,404)
    assert.equal(calls,before)
  })
})

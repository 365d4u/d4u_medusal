const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createHmac,randomUUID} = require('node:crypto')
const jwt = require('jsonwebtoken')
const {runOnce} = require('graphile-worker')
const {local,server,pause} = require('./local.cjs')
const {createApp} = require('../dist/apps/chat-service/src/app')
const {config} = require('../dist/apps/chat-service/src/config')
const {database,migrate} = require('../dist/apps/chat-service/src/db/migrate')
const {tasks} = require('../dist/apps/chat-service/src/worker/deliver')
const {signature} = require('../dist/apps/chat-service/src/crm-bridge/signature')
const {chatStreamEvent,crmInbound} = require('../dist/apps/chat-service/src/contracts')
const {fastStartMp4} = require('../dist/apps/chat-service/src/video')

function box(type,...parts) {
  const body = Buffer.concat([Buffer.alloc(4),Buffer.from(type),...parts])
  body.writeUInt32BE(body.length)
  return body
}
function track(kind,codec) {
  const hdlr = box('hdlr',Buffer.alloc(8),Buffer.from(kind))
  const stsd = box('stsd',Buffer.from('0000000000000001','hex'),box(codec,Buffer.alloc(78)))
  return box('trak',box('mdia',hdlr,box('minf',box('stbl',stsd))))
}
const ftyp = box('ftyp',Buffer.from('isom0000avc1'))
const mdat = box('mdat',Buffer.alloc(180000),Buffer.from('moovavc1mp4a'))
const trailer = box('free',Buffer.from('abcd'))
function mp4(codec='avc1',audio='mp4a',slow=false) {
  const moov = box('moov',track('vide',codec),audio?track('soun',audio):Buffer.alloc(0))
  return Buffer.concat([ftyp,...(slow?[mdat,moov]:[moov,mdat]),trailer])
}
const mov = box('ftyp',Buffer.from('qt  0000'))
const webm = Buffer.from('1a45dfa38b428681014282847765626d','hex')
const limit = 20*1024*1024
const env = {LIVE_CHAT_REDIS_URL:'redis://localhost',LIVE_CHAT_JWT_SECRET:'jwt-'.repeat(10),
  CRM_LIVE_CHAT_WEBHOOK_SECRET:'webhook-'.repeat(6),CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL:'https://crm.example.test',
  CRM_WORKSPACE_ID:'2',CRM_LIVE_CHAT_ACCOUNT_ID:'live_chat_testing'}
test('transcoding is opt-in and missing credentials or an insecure processor fail open to original delivery',()=>{
  assert.equal(config(env).CHAT_VIDEO_TRANSCODE_ENABLED,false)
  assert.equal(config(env).CHAT_VIDEO_TRANSCODE_DEADLINE_SECONDS,120)
  for (const [origin,key] of [['https://processor.test',undefined],[undefined,'test'],['http://processor.test','test'],
    ['https://user:pw@processor.test','test'],['https://processor.test/bad','test']]) {
    assert.equal(config({...env,CHAT_VIDEO_TRANSCODE_ENABLED:'true',CHAT_VIDEO_TRANSCODE_PROCESSOR_URL:origin,
      CHAT_VIDEO_TRANSCODE_HMAC_SECRET:key}).CHAT_VIDEO_TRANSCODE_ENABLED,false)
  }
})
test('MP4 fast path needs real track descriptors, front moov, AAC or silence and bounded box lengths',()=>{
  const fast = buf=>fastStartMp4(buf.subarray(0,65536),buf.subarray(-65536),buf.length)
  assert.ok(fast(mp4()))
  assert.ok(fast(mp4('avc1',null)))
  const malformed = mp4()
  malformed.writeUInt32BE(0xfffffff0,ftyp.length)
  for (const bad of [mp4('hev1'),mp4('hvc1'),mp4('avc1','Opus'),mp4('avc1','mp4a',true),malformed,
    Buffer.concat([ftyp,box('moov',track('soun','mp4a')),mdat]),
    Buffer.concat([ftyp,box('moov',box('free',Buffer.alloc(100000)),track('vide','avc1')),mdat]),
    Buffer.concat([ftyp,box('moov',track('vide','avc1'),track('vide','hvc1')),mdat])]) assert.equal(fast(bad),false)
})

test('Graphile private video processing with real PG, Redis and mock R2, processor and CRM',{timeout:90000},async t=>{
  const db = await local(t)
  const pool = database(db.pg)
  const sql = async(query,args)=>(await pool.query(query,args)).rows
  const requests = [],sent = [],deleted = [],ranges = [],events = []
  const secret = 'chat-processor-key'
  let source,mime,total,processRequest
  const mock = await server(async(req,res)=>{
    let raw = ''
    for await (const chunk of req) raw+=chunk
    if (req.url.startsWith('/chat-video/jobs')) {
      const ts = req.headers['x-timestamp']
      assert.match(ts,/^\d{10}$/)
      assert.equal(req.headers['x-signature'],createHmac('sha256',secret)
        .update([ts,req.method,req.url,raw].join('\n')).digest('hex'))
      assert.equal(req.headers.authorization,undefined)
      requests.push({method:req.method,path:req.url,raw})
      const [status,data] = await processRequest()
      res.writeHead(status,{'content-type':'application/json'})
      return res.end(JSON.stringify(data))
    }
    if (req.method==='HEAD') {
      res.writeHead(200,{'content-length':total,'content-type':mime})
      return res.end()
    }
    if (req.method==='GET') {
      const [,a,b] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range)
      const start = Number(a),end = Math.min(Number(b),total-1)
      assert.ok(end-start+1<=65536)
      ranges.push(req.headers.range)
      res.writeHead(206,{'content-length':end-start+1,'content-range':'bytes '+a+'-'+end+'/'+total,'content-type':mime})
      return res.end(source.subarray(start,end+1))
    }
    if (req.method==='DELETE') {
      deleted.push(new URL(req.url,'http://r2').pathname)
      res.writeHead(204)
      return res.end()
    }
    assert.equal(req.headers['x-chat-signature'],signature(env.CRM_LIVE_CHAT_WEBHOOK_SECRET,req.headers['x-chat-timestamp'],raw))
    sent.push(crmInbound.parse(JSON.parse(raw)))
    res.writeHead(202)
    res.end(JSON.stringify({accepted:true,duplicate:false,disposition:'enqueued',eventId:'1',traceId:'2'}))
  })
  t.after(async()=>{mock.http.close(); await pool.end()})
  const c = config({...env,LIVE_CHAT_REDIS_URL:db.redis,CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL:mock.url,
    LIVE_CHAT_R2_ENDPOINT:mock.url,LIVE_CHAT_R2_PRIVATE_BUCKET:'private',LIVE_CHAT_R2_ACCESS_KEY_ID:'id',
    LIVE_CHAT_R2_SECRET_ACCESS_KEY:'secret',LIVE_CHAT_EDIT_RECALL_ENABLED:'true',
    CHAT_VIDEO_TRANSCODE_ENABLED:'true',CHAT_VIDEO_TRANSCODE_PROCESSOR_URL:mock.url,CHAT_VIDEO_TRANSCODE_HMAC_SECRET:secret})
  await migrate(pool)
  await migrate(pool)
  const {app,media,streams} = await createApp(pool,c)
  t.after(()=>app.close())
  const sub = streams.redis.duplicate()
  await sub.subscribe('chat:customer:alice')
  sub.on('message',(_,body)=>events.push(chatStreamEvent.parse(JSON.parse(body).event)))
  t.after(()=>sub.disconnect())
  const authorization = 'Bearer '+jwt.sign({sub:'alice',flow_crm_id:'987',cus_code:null,
    display_name:'Customer',verified_email:'alice@example.test'},c.LIVE_CHAT_JWT_SECRET,{expiresIn:600})
  const req = async (path,payload,status=200)=>{
    const reply = await app.inject({url:'/v1/chat/'+path,method:payload?'POST':'GET',payload,headers:{authorization}})
    assert.equal(reply.statusCode,status,path+' '+reply.body)
    return reply.json()
  }
  const state = async id=>(await sql('SELECT * FROM chat_media_uploads WHERE id=$1',[id]))[0]
  const jobs = ()=>sql('SELECT * FROM graphile_worker.jobs ORDER BY id')
  const list = tasks(pool,c,media,streams)
  const run = async name=>{
    await runOnce({pgPool:pool,taskList:{[name]:list[name]},noHandleSignals:true})
    assert.deepEqual((await jobs()).filter(j=>j.last_error),[])
  }
  const tick = async id=>{
    await sql('SELECT graphile_worker.reschedule_jobs(ARRAY(SELECT id FROM graphile_worker.jobs WHERE key=$1),run_at:=now())',['video:'+id])
    await run('transcode_chat_video')
  }
  const deliver = ()=>run('deliver_message_to_crm')
  const send = (id,key=randomUUID())=>req('messages',{client_message_id:key,upload_ids:[id]},201)
  const recall = m=>req('messages/'+m.id+'/recall',{})
  const output = id=>'live-chat-private/transcoded/alice/'+id+'.mp4'
  const ready = id=>[200,{status:'ready',object_key:output(id),mime_type:'video/mp4',size_bytes:12345}]
  const upload = async (data=mov,type='video/quicktime',size=data.length)=>{
    source = data
    mime = type
    total = size
    const ext = mime==='video/quicktime'?'mov':mime.slice(6)
    const {uploadId:id} = await req('media/presign',{mime_type:mime,file_name:'clip.'+ext,size_bytes:size})
    await req('media/'+id+'/complete',{})
    const key = randomUUID()
    const m = await send(id,key)
    return {id,m,key}
  }
  const start = async id=>{
    const job_id = randomUUID()
    processRequest = ()=>[202,{slot:0,job_id}]
    await tick(id)
    assert.deepEqual(requests.at(-1),{method:'POST',path:'/chat-video/jobs',
      raw:JSON.stringify({source_r2_key:(await state(id)).object_key})})
    const row = await state(id)
    assert.equal(row.transcode_status,'processing')
    assert.equal(row.transcode_slot,0)
    assert.equal(row.transcode_job_id,job_id)
    return job_id
  }
  await t.test('compatible MP4 delivers immediately with bounded HEAD, magic and two windows',async()=>{
    const {id,m} = await upload(mp4(),'video/mp4')
    assert.deepEqual(ranges,['bytes=0-127','bytes=0-65535','bytes='+(total-65536)+'-'+(total-1)])
    assert.equal((await state(id)).transcode_status,'not_needed')
    assert.equal(m.attachments[0].mediaState,'ready')
    assert.deepEqual((await jobs()).map(j=>j.task_identifier),['deliver_message_to_crm'])
    await deliver()
    assert.equal(requests.length,0)
    assert.equal(new URL(sent.at(-1).attachments[0].url).pathname,'/private/'+(await state(id)).object_key)
  })
  await t.test('HEVC, tail moov, QuickTime, WebM and oversize MP4 wait for ready, refresh and send only MP4',async()=>{
    for (const [data,type,size] of [[mp4('hvc1'),'video/mp4'],[mp4('avc1',null,true),'video/mp4'],
      [mov,'video/quicktime'],[webm,'video/webm'],[mp4(),'video/mp4',limit+1]]) {
      const before = sent.length
      const {id,m,key} = await upload(data,type,size)
      assert.equal(m.attachments[0].mediaState,'pending')
      assert.deepEqual(await send(id,key),m)
      assert.equal((await state(id)).transcode_status,'pending')
      assert.deepEqual((await jobs()).map(j=>j.task_identifier),['transcode_chat_video'])
      const job = await start(id)
      processRequest = ()=>[200,{status:'running'}]
      await tick(id)
      assert.deepEqual(requests.at(-1),{method:'GET',path:'/chat-video/jobs/0/'+job,raw:''})
      assert.equal(sent.length,before)
      assert.equal((await sql('SELECT crm_delivery_claimed_at FROM chat_messages WHERE id=$1',[m.id]))[0].crm_delivery_claimed_at,null)
      processRequest = ()=>ready(id)
      await tick(id)
      const row = await state(id)
      assert.equal(row.transcode_status,'ready')
      assert.equal(row.transcoded_object_key,output(id))
      assert.ok(row.transcoded_at)
      const [stored] = await sql('SELECT attachments_json FROM chat_messages WHERE id=$1',[m.id])
      assert.equal(stored.attachments_json[0].fileName,'clip.mp4')
      const expected = {uploadId:id,type:'video',mediaState:'ready',mimeType:'video/mp4',sizeBytes:12345}
      const updated = await send(id,key)
      assert.equal(updated.id,m.id)
      assert.deepEqual(updated.attachments,[expected])
      const upserts = ()=>events.filter(e=>e.type==='message.upserted' && e.message.id===m.id)
      for (let i=0;i<25 && upserts().length<2;i++) await pause(20)
      assert.deepEqual(upserts().map(e=>e.message.attachments[0]),[m.attachments[0],expected])
      const grant = await req('media/'+id+'/url')
      assert.equal(grant.mime_type,'video/mp4')
      assert.equal(new URL(grant.url).pathname,'/private/'+output(id))
      assert.equal(new URL(grant.url).searchParams.get('X-Amz-Expires'),'300')
      await deliver()
      assert.equal(sent.length,before+1)
      const [file] = sent.at(-1).attachments
      assert.equal(file.mime_type,'video/mp4')
      assert.equal(file.size_bytes,12345)
      assert.equal(file.file_name,'clip.mp4')
      assert.equal(file.r2_key,output(id))
      assert.equal(new URL(file.url).pathname,'/private/'+output(id))
      assert.equal(new URL(file.url).searchParams.get('X-Amz-Expires'),'1800')
      const payload = JSON.stringify({external_message_id:sent.at(-1).external_message_id,attachment_index:0})
      const ts = String(Math.floor(Date.now()/1000))
      const refresh = await app.inject({method:'POST',url:'/internal/webhooks/crm/media-refresh',payload,headers:{
        'content-type':'application/json','x-chat-timestamp':ts,'x-chat-signature':signature(env.CRM_LIVE_CHAT_WEBHOOK_SECRET,ts,payload),
      }})
      assert.equal(refresh.statusCode,200)
      assert.equal(new URL(refresh.json().url).pathname,'/private/'+output(id))
    }
  })
  await t.test('429 requeues without exhausting retries and two messages share one upload job',async()=>{
    const before = sent.length
    const {id,m} = await upload()
    const deadline = (await state(id)).transcode_deadline_at
    processRequest = ()=>[429,{}]
    await tick(id)
    const second = await send(id)
    const pending = await jobs()
    assert.equal(pending.length,1)
    assert.equal(pending[0].attempts,0)
    assert.ok(pending[0].run_at>pending[0].created_at)
    assert.deepEqual((await state(id)).transcode_deadline_at,deadline)
    await start(id)
    await recall(m)
    assert.equal((await state(id)).revoked_at,null)
    processRequest = ()=>ready(id)
    await tick(id)
    await deliver()
    assert.equal(sent.length,before+1)
    assert.equal((await req('messages')).messages.find(x=>x.id===second.id).attachments[0].mediaState,'ready')
  })
  await t.test('failure, expired deadline, invalid target key and processor errors all deliver the original',async()=>{
    for (const mode of ['failed','deadline','wrong-key','http']) {
      const before = sent.length
      const {id,m} = await upload()
      if (mode!=='http') await start(id)
      const count = requests.length
      if (mode==='deadline') await sql("UPDATE chat_media_uploads SET transcode_deadline_at=now()-interval '1 second' WHERE id=$1",[id])
      processRequest = ()=>mode==='failed'?[200,{status:'failed',retryable:false,error:'bad'}]:
        mode==='wrong-key'?ready(randomUUID()):[503,{}]
      await tick(id)
      if (mode==='deadline') assert.equal(requests.length,count)
      const row = await state(id)
      assert.equal(row.transcode_status,'fallback_original')
      assert.equal(row.transcoded_object_key,null)
      const [file] = (await req('messages')).messages.find(x=>x.id===m.id).attachments
      assert.deepEqual(file,{...m.attachments[0],mediaState:'ready'})
      assert.equal((await req('media/'+id+'/url')).mime_type,'video/quicktime')
      await deliver()
      assert.equal(sent.length,before+1)
      assert.equal(new URL(sent.at(-1).attachments[0].url).pathname,'/private/'+row.object_key)
      assert.equal(sent.at(-1).attachments[0].file_name,'clip.mov')
    }
  })
  await t.test('recall before poll, during the final PUT and after ready cancels creation and retains both keys',async()=>{
    for (const mode of ['before','during','after']) {
      const before = sent.length
      const {id,m} = await upload()
      await start(id)
      const deletesBefore = deleted.length
      const count = requests.length
      if (mode==='before') await recall(m)
      processRequest = async()=>{
        if (mode==='during') {
          await recall(m)
          assert.equal(deleted.length,deletesBefore)
        }
        return ready(id)
      }
      await tick(id)
      if (mode==='before') assert.equal(requests.length,count)
      if (mode==='after') {
        assert.equal((await state(id)).transcode_status,'ready')
        await recall(m)
      }
      assert.ok(!(await jobs()).some(j=>j.task_identifier==='delete_revoked_chat_media'))
      // A cleanup job queued before the upgrade must be harmless, too.
      await pool.query("SELECT graphile_worker.add_job('delete_revoked_chat_media',json_build_object('id',$1::text))",[id])
      await run('delete_revoked_chat_media')
      await deliver()
      assert.ok((await state(id)).revoked_at)
      assert.equal(deleted.length,deletesBefore)
      assert.equal(sent.length,before)
      await req('media/'+id+'/url',null,404)
      const tombstone = (await req('messages')).messages.find(x=>x.id===m.id)
      assert.equal(tombstone.isDeleted,true)
      assert.deepEqual(tombstone.attachments,[])
      assert.equal((await jobs()).length,0)
    }
  })
})

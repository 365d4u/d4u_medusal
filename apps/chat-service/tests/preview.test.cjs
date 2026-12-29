const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createHmac} = require('node:crypto')
const jwt = require('jsonwebtoken')
const {local,server} = require('./local.cjs')
const {config} = require('../dist/apps/chat-service/src/config')
const {createApp} = require('../dist/apps/chat-service/src/app')
const {database,migrate} = require('../dist/apps/chat-service/src/db/migrate')
const {previewHistoryPage} = require('../dist/apps/chat-service/src/contracts')

test('staff preview on isolated read-only PostgreSQL, Redis, CRM and private storage',async t=>{
  const db = await local(t)
  const pool = database(db.pg)
  await migrate(pool)
  const urls = []
  const at = n=>new Date(Date.UTC(2026,1,1,0,0,n)).toISOString()
  const message = (id,extra={})=>({channel:'whatsapp',canonical_crm_id:'42',workspace_id:'2',kind:'text',
    crm_conversation_id:'conv',direction:'outbound',occurred_at:at(10),crm_message_id:id,text:id,...extra})
  const photo = 'https://images.test/secret.jpg'
  const mock = await server((req,res)=>{
    assert.equal(req.method,'GET')
    const url = new URL(req.url,'http://localhost')
    if (url.pathname.startsWith('/private/')) {
      assert.equal(url.searchParams.get('X-Amz-Expires'),'300')
      assert.equal(req.headers.range,'bytes=0-3')
      res.writeHead(206,{'content-length':'4','content-range':'bytes 0-3/24','content-type':'video/mp4'})
      return res.end('clip')
    }
    urls.push(url)
    assert.equal(req.headers.authorization,'Bearer read-only')
    assert.equal(req.headers['x-workspace-id'],'2')
    assert.equal(url.searchParams.get('limit'),'50')
    const crm = url.pathname.split('/')[4]
    assert.equal(url.pathname,'/open-api/v1/customers/'+crm+'/visible-messages')
    const cursor = url.searchParams.get('cursor')
    if (crm==='99') {
      const start = Number(cursor || 0)
      const data = Array.from({length:Math.min(50,2059-start)},(_,i)=>message('big'+(start+i),
        {canonical_crm_id:crm,occurred_at:at(2059-start-i),channel:start+i===204?'email':'instagram'}))
      return res.end(JSON.stringify({data,nextCursor:start+50<2059?String(start+50):null}))
    }
    if (crm==='77') return res.end(JSON.stringify({messages:Array.from({length:30},(_,i)=>
      message('large'+i,{canonical_crm_id:crm,text:String(i).padEnd(64000,'x')}))}))
    if (crm==='88') { res.statusCode=503; return res.end() }
    assert.equal(crm,'42')
    if (cursor) return res.end(JSON.stringify({data:[message('older',{occurred_at:at(1)})]}))
    res.end(JSON.stringify({data:[
      message('photo',{channel:'instagram',kind:'image',attachments:[{type:'image',url:photo}]}),
      message('recalled'),message('echo',{external_message_id:'local-id'}),
      message('note',{is_internal:true}),message('private',{kind:'internal_note'}),
      message('deleted',{is_deleted:true}),message('other',{medusa_customer_id:'elsewhere'}),
      message('retract',{recalled_at:at(1)}),message('wrong',{canonical_crm_id:'41'}),
      message('wrongaccount',{channel:'live_chat',account_id:'live_chat_official'}),
      message('duplicate',{external_message_id:'local-id'}),
    ],nextCursor:'opaque+cursor'}))
  })
  const secret = 'test-jwt-'.repeat(5)
  const c = config({LIVE_CHAT_REDIS_URL:db.redis,LIVE_CHAT_JWT_SECRET:secret,
    CRM_LIVE_CHAT_WEBHOOK_SECRET:'test-webhook-'.repeat(4),CRM_OPEN_API_BASE_URL:mock.url,
    CRM_OPEN_API_BEARER_TOKEN:'read-only',CRM_WORKSPACE_ID:'2',CRM_LIVE_CHAT_ACCOUNT_ID:'live_chat_testing',
    LIVE_CHAT_R2_ENDPOINT:mock.url,LIVE_CHAT_R2_PRIVATE_BUCKET:'private',LIVE_CHAT_R2_ACCESS_KEY_ID:'id',
    LIVE_CHAT_R2_SECRET_ACCESS_KEY:'test',CRM_MEDIA_ORIGINS:'https://images.test'})
  const original = fetch
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if (String(url)===photo) {
      assert.equal(init.redirect,'error')
      return new globalThis.Response('photo',{headers:{'content-type':'image/jpeg','content-length':'5'}})
    }
    assert.ok(String(url).startsWith(mock.url+'/'))
    return original(url,init)
  })
  await pool.query(`INSERT INTO chat_customer_bindings(medusa_customer_id,flow_crm_id,merged_flow_crm_id,
    history_backfilled_at,history_backfill_crm_id) VALUES ('alice','41','42',now(),'41'),('done','42',NULL,now(),'42');
    INSERT INTO chat_media_uploads(id,medusa_customer_id,object_key,mime_type,file_name,size_bytes,status)
    VALUES ('upload','alice','private-key','video/mp4','clip.mp4',24,'completed');
    INSERT INTO chat_read_cursors(medusa_customer_id) VALUES ('alice')`)
  await pool.query(`INSERT INTO chat_customer_bindings(medusa_customer_id,live_chat_crm_id,merged_flow_crm_id)
    VALUES ('newcomer','42',NULL),('merged-only',NULL,'42');
    INSERT INTO chat_messages(id,medusa_customer_id,crm_id,channel,direction,sender_role,sender_display_name,
      kind,text,delivery_status,occurred_at,is_local,is_history,attachments_json)
    VALUES ('direct','newcomer','42','live_chat','inbound','customer','Customer','text','direct','sent',now(),true,false,'[]'),
      ('archive','newcomer','42','instagram','outbound','support','Support','media','archive','sent',now()-interval '1 day',false,true,
       '[{"type":"image","uploadId":"archived","originalUrl":"https://images.test/secret.jpg","mediaState":"ready"}]'),
      ('stale','merged-only','42','email','outbound','support','Support','text','stale','sent',now(),false,true,'[]')`)
  for (const [id,extra] of [['web',{local:true}],['synced',{}],['recalled',{deleted:true}]]) {
    await pool.query(`INSERT INTO chat_messages(id,medusa_customer_id,crm_id,channel,direction,sender_role,sender_display_name,
      kind,text,external_message_id,crm_message_id,delivery_status,occurred_at,is_local,is_deleted,attachments_json)
      VALUES ($1,'alice','42',$2,'inbound','customer','Customer','media',$1,$3,$4,'sent',$5,$6,$7,$8)`,
    [id,extra.local?'live_chat':'facebook',extra.local?'local-id':null,id,extra.local?at(13):at(5),
      !!extra.local,!!extra.deleted,JSON.stringify(extra.local?[{uploadId:'upload',type:'video'}]:[])])
  }
  const snapshot = async()=>Promise.all(['chat_customer_bindings','chat_messages','chat_read_cursors'].map(async name=>
    (await pool.query('SELECT count(*),jsonb_agg(t ORDER BY t::text) AS data FROM '+name+' t')).rows))
  const before = await snapshot()
  const reader = database(db.pg+'?options=-c%20default_transaction_read_only%3Don')
  assert.equal((await reader.query('SHOW transaction_read_only')).rows[0].transaction_read_only,'on')
  const {app} = await createApp(reader,c)
  t.after(async()=>{await app.close(); await reader.end(); await pool.end(); mock.http.close()})
  const sign = (resource,query,changes={})=>{
    const iat = Math.floor(Date.now()/1000)
    const data = Buffer.from(JSON.stringify({purpose:'staff_preview',iat,exp:iat+30,view:'v'.repeat(43),
      medusa_customer_id:'alice',flow_crm_id:'41',allow_crm_history:true,request:{resource,query},...changes})).toString('base64url')
    return data+'.'+createHmac('sha256',secret).update('staff-preview-v1.'+data).digest('base64url')
  }
  const get = (resource,query={},claims={},headers={})=>app.inject({url:'/internal/preview/'+resource,
    headers:{'x-chat-preview':sign(resource,query,claims),...headers}})
  async function page(query,claims) {
    const res = await get('messages',query,claims)
    assert.equal(res.statusCode,200,res.body)
    assert.equal(res.headers['cache-control'],'private, no-store')
    assert.doesNotMatch(res.body,/opaque|private-key|https:|originalUrl|crm_id|uploadId/)
    return previewHistoryPage.parse(res.json())
  }

  await t.test('credentials cannot cross service or customer boundaries',async()=>{
    const claims = {sub:'alice',flow_crm_id:'41',cus_code:null,verified_email:'alice@example.test',display_name:'Alice'}
    const customer = jwt.sign(claims,secret,{expiresIn:600})
    const mixed = jwt.sign({...claims,purpose:'staff_preview'},secret,{expiresIn:30})
    for (const token of [customer,sign('messages',{})+'x',sign('media',{key:'a'.repeat(43)}),sign('messages',{},{exp:1})]) {
      assert.equal((await app.inject({url:'/internal/preview/messages',
        headers:{authorization:'Bearer '+customer,'x-chat-preview':token}})).statusCode,401)
    }
    for (const token of [sign('messages',{}),mixed]) {
      for (const [method,path] of [['GET','messages'],['POST','messages'],['POST','read'],['POST','uploads/prepare'],
        ['POST','messages/web/reaction'],['POST','messages/web/recall'],['PATCH','messages/web']]) {
        const res = await app.inject({method,url:'/v1/chat/'+path,headers:{authorization:'Bearer '+token}})
        assert.equal(res.statusCode,401)
      }
    }
    assert.equal(urls.length,0)
  })
  await t.test('merged owner, public rows only, immutable local media and fresh CRM media authorization',async()=>{
    const result = await page()
    assert.deepEqual(result.messages.map(m=>m.text),['older','synced','photo','web'])
    assert.equal(result.earlier,null)
    const key = result.messages.at(-1).media[0].key
    const clip = await get('media',{key},{},{range:'bytes=0-3'})
    assert.equal(clip.statusCode,206,clip.body)
    assert.equal(clip.body,'clip')
    assert.equal(clip.headers.location,undefined)
    assert.equal(clip.headers['cache-control'],'private, no-store')
    assert.equal((await get('media',{key},{view:'b'.repeat(43)})).statusCode,404)
    const image = await get('media',{key:result.messages[2].media[0].key})
    assert.equal(image.statusCode,200,image.body)
    assert.equal(image.body,'photo')
    const count = urls.length
    assert.deepEqual((await page({},{medusa_customer_id:'done',flow_crm_id:'42'})).messages,[])
    assert.deepEqual((await page({},{allow_crm_history:false,flow_crm_id:null})).messages.map(m=>m.text),['web'])
    assert.equal(urls.length,count)
  })
  await t.test('cleared Flow identity hides stale local and remote history and invalidates CRM media',async()=>{
    const active = await page({},{flow_crm_id:'42'})
    const key = active.messages.find(m=>m.text==='photo').media[0].key
    const count = urls.length
    const cleared = {flow_crm_id:null,allow_crm_history:true}
    assert.deepEqual((await page({},cleared)).messages.map(m=>m.text),['web'])
    assert.deepEqual((await page({channel:'facebook'},cleared)).messages,[])
    assert.equal((await get('media',{key},cleared)).statusCode,404)
    assert.deepEqual((await page({},{...cleared,medusa_customer_id:'merged-only'})).messages,[])
    assert.equal(urls.length,count)
  })
  await t.test('a live-only customer keeps synced media until a different Flow identity takes precedence',async()=>{
    const count = urls.length
    const newcomer = {medusa_customer_id:'newcomer',flow_crm_id:null,allow_crm_history:true}
    const active = await page({},newcomer)
    assert.deepEqual(active.messages.map(m=>m.text),['archive','direct'])
    const key = active.messages[0].media[0].key
    assert.equal((await get('media',{key},newcomer)).body,'photo')
    const relinked = {...newcomer,flow_crm_id:'99'}
    assert.deepEqual((await page({},relinked)).messages.map(m=>m.text),['direct'])
    assert.deepEqual((await page({channel:'instagram'},relinked)).messages,[])
    assert.equal((await get('media',{key},relinked)).statusCode,404)
    assert.equal(urls.length,count)
  })
  await t.test('unbound 2059-message archive advances with bounded reads, even for a sparse channel',async()=>{
    const claims = {medusa_customer_id:'never-logged-in',flow_crm_id:'99'}
    const count = urls.length
    const first = await page({},claims)
    assert.equal(first.messages.length,30)
    assert.equal(urls.length-count,1)
    assert.equal(first.messages.at(-1).text,'big0')
    assert.equal((await get('messages',{channel:'email',earlier:first.earlier},claims)).statusCode,400)
    const second = await page({channel:'all',earlier:first.earlier},claims)
    assert.equal(second.messages.at(-1).text,'big30')
    assert.equal(second.messages[0].text,'big59')
    const all = [...first.messages.toReversed(),...second.messages.toReversed()]
    let earlier = second.earlier
    while (earlier) {
      const reads = urls.length
      const current = await page({channel:'all',earlier},claims)
      assert.ok(urls.length-reads<=4)
      all.push(...current.messages.toReversed())
      assert.ok(all.length<=2059)
      earlier = current.earlier
    }
    assert.deepEqual(all.map(m=>m.text),Array.from({length:2059},(_,i)=>'big'+i))
    const sparse = await page({channel:'email'},claims)
    assert.ok(sparse.earlier)
    assert.deepEqual(sparse.messages,[])
    const next = await page({channel:'email',earlier:sparse.earlier},claims)
    assert.deepEqual(next.messages.map(m=>m.text),['big204'])
    const large = {...claims,flow_crm_id:'77'}
    const chunk = await page({},large)
    assert.ok(chunk.earlier && JSON.stringify(chunk).length<1024*1024)
    const rest = await page({channel:'all',earlier:chunk.earlier},large)
    assert.equal(rest.messages.length+chunk.messages.length,30)
    assert.equal(rest.earlier,null)
    assert.equal((await page({},{...claims,flow_crm_id:'88'})).partial,true)
  })
  assert.deepEqual(await snapshot(),before)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { managementDb, contentRecord, upsertContent } from '../src/lib/store-management'
import { configured, connectFeishu, groupPhotos, normalize, statusField, SyncError } from '../src/lib/daily-sync/source'
import { emptyResult, liveKey, prepare, publish, withdraw, type Index } from '../src/lib/daily-sync/reconcile'
import { startSync, syncStatus } from '../src/lib/daily-sync/service'
import { daily } from '../src/lib/catalog-cli/daily'
import { POST, GET } from '../src/api/admin/store-management/[section]/route'

const env = { DAILY_FEISHU_ENABLED:'true', BUSINESS_ENVIRONMENT:'production',
  DAILY_FEISHU_APP_ID:'test', DAILY_FEISHU_APP_SECRET:'mock' }
const fields = ['产品编号','时间','每日出货素材','no post'].map(field_name=>({ field_name }))
const entry = (id:string,code:string,extra:Record<string,unknown>={}) => ({
  record_id:id,
  fields:{ '产品编号':[{ text:code }], '时间':{ value:[1790000000000] },
    '每日出货素材':{ value:[{ file_token:'file1', url:'https://untrusted.invalid/download?extra=ok' }] },
    ...extra },
})
const index = ():Index => ({ versions:{}, blocked:{} })
const image = { type:'image' as const, media_url:'https://img.example.org/item.jpg' }
const ok = (data:any)=>Response.json({ code:0,data })
const auth = ()=>Response.json({code:0,tenant_access_token:'fake'})
const page = (items:any[])=>ok({items,has_more:false})

test('production opt-in, pagination, lookup columns and separate status field',async()=>{
  assert.equal(configured({...env,BUSINESS_ENVIRONMENT:'test'}),false)
  assert.equal(configured({...env,DAILY_FEISHU_ENABLED:''}),false)
  const calls:any[] = []
  const replies = [auth(),page(fields),ok({items:[entry('rec1','A')],has_more:true,page_token:'a+b'}),
    page([entry('rec2','B',{'no post':{ value:[{text:'NO POST'}] }})]),ok({}),ok({records:[{},{}]})]
  const client = await connectFeishu(async(url,init)=>{
    calls.push([String(url),init?.body && JSON.parse(String(init.body))])
    return replies.shift()!
  },env)
  const rows = await client.read()
  assert.equal(rows.length,2)
  assert.equal(rows[1].blocked,true)
  assert.equal(rows[0].files[0].extra,'ok')
  assert.match(calls[3][0],/page_token=a%2Bb/)
  assert.deepEqual(calls[2][1].field_names,fields.map(f=>f.field_name))
  await client.write(new Map([['rec1','已同步'],['rec2','已下架']]))
  assert.deepEqual(calls[4][1],{field_name:statusField,type:1})
  assert.deepEqual(calls[5][1].records[0],{record_id:'rec1',fields:{[statusField]:'已同步'}})
})

test('multiple rows for the same product and time keep all photos and update each status',async()=>{
  const rows=groupPhotos([normalize(entry('rec1','A')),normalize(entry('rec2','A',{每日出货素材:[{file_token:'file2'}]}))])
  const result=emptyResult(),state=index()
  const ready=await prepare(rows,state,[],result,async f=>({...image,media_url:image.media_url+f.token}),[],false,Infinity)
  const out=publish(rows,state,[],result,ready)
  assert.equal(result.added,1)
  assert.equal(result.scanned,2)
  assert.equal(out.payload.data.data.items[0].fields.每日出货素材.length,2)
  assert.equal(out.updates.get('rec2'),'已同步')
})

test('source schema errors and truncated cursors fail closed',async()=>{
  for (const wrong of [true,false]) {
    const replies = [auth(),page(wrong?fields.slice(0,3):fields),ok({items:[entry('rec1','A')],has_more:true})]
    const client = await connectFeishu(async()=>replies.shift()!,env)
    await assert.rejects(client.read(),wrong?/MISSING_FIELD/:/INVALID_PAGE/)
  }
})

test('a changed or withdrawn record cannot be published using the earlier download',async()=>{
  const state=index(), result=emptyResult()
  const row = normalize(entry('rec1','A'))
  const ready = await prepare([row],state,[],result,async()=>image,[],false,Infinity)
  const snapshot = publish([normalize(entry('rec1','B'))],state,[],result,ready)
  assert.equal(snapshot.payload.data.data.items.length,0)
  assert.equal(result.pending,1)
  const veto = normalize(entry('rec1','A',{'no post':'NO POST'}))
  const duplicate=normalize(entry('rec2','a'))
  const raw = [{ record_id:'cli:x',fields:{产品编号:'a'} },{record_id:'db_A',fields:{产品编号:'A'}}]
  const output = publish([veto,duplicate],state,raw,result,ready)
  assert.equal(output.payload.data.data.items.length,0)
  assert.equal(result.removed,2)
  assert.equal(output.updates.get('rec2'),'已下架')
  assert.equal(state.blocked.rec1,'A')
})

test('failed records retain old media, retry only processes failures, CLI items survive concurrent publishing',async()=>{
  const state=index(), result=emptyResult()
  const rows=[normalize(entry('rec1','A')),normalize(entry('rec2','B'))]
  const prior=[{record_id:'db_A',fields:{产品编号:'A'}}]
  const ready=await prepare(rows,state,prior,result,async()=>{ throw new SyncError('STORAGE') },[{id:'rec1',code:'A',reason:'STORAGE'}],true,Infinity)
  assert.equal(result.pending,1)
  assert.equal(result.failures.length,1)
  const payload=publish(rows,state,prior,result,ready).payload
  assert.equal(payload.data.data.items[0].record_id,'db_A')
  const retry=emptyResult()
  const batch=await prepare(rows,state,payload,retry,async()=>image,result.failures,true,Infinity)
  const concurrent = { record_id:'cli:test',fields:{产品编号:'A'} }
  payload.data.data.items.push(concurrent)
  publish(rows,state,payload,retry,batch)
  assert.equal(retry.failures[0].reason,'CLI_CONFLICT')
  assert.equal(payload.data.data.items[1],concurrent)
  assert.throws(()=>withdraw(rows,state,{broken:true},retry),/Unrecognized/)
})

test('batch limits do not prevent pending history, retries or vetoes',async()=>{
  const state=index(), result=emptyResult()
  const rows=Array.from({length:62},(_,i)=>normalize(entry('rec'+i,'A'+i,{'no post':{value:null}})))
  const raw=[{record_id:'db_A61',fields:{产品编号:'A61'}}]
  rows[61].blocked=true
  const batch=await prepare(rows,state,raw,result,async()=>image,[],false,Infinity)
  assert.equal(batch.size,60)
  assert.equal(result.pending,1)
  const first=publish(rows,state,raw,result,batch)
  assert.equal(result.removed,1)
  assert.equal(result.added,60)
  const next=await prepare(rows,state,first.payload,emptyResult(),async()=>image,[],false,Infinity)
  assert.deepEqual([...next.keys()],['rec60'])
})

test('scheduled job with local Postgres, mocked Feishu and R2: migration, retry after write failure, edit, veto',async t=>{
  const original = process.env
  process.env={ ...env, DATABASE_URL:'postgres://unused.invalid/fixture', STOREFRONT_URL:'https://www.365d4u.com',
    R2_ENDPOINT:'https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com',R2_ACCESS_KEY_ID:'mock',R2_SECRET_ACCESS_KEY:'mock',R2_BUCKET:'test' }
  const pg = new PGlite()
  t.after(async()=>{process.env=original;await pg.close()})
  await pg.exec('CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,created_at timestamptz,updated_at timestamptz,deleted_at timestamptz); CREATE UNIQUE INDEX active_content ON d4u_content_record(key) WHERE deleted_at IS NULL')
  const db=managementDb()
  t.mock.method(db,'query',pg.query.bind(pg))
  t.mock.method(db,'connect',async()=>({query:pg.query.bind(pg),release(){}}))
  const code='CD26JUL0079'
  await upsertContent(pg as any,liveKey,{items:[{record_id:'db_'+code,fields:{产品编号:[{text:code}]}},{record_id:'cli:abc',fields:{产品编号:'Other'}}]})
  let uploads=0, reject=true, writes=0, status='', extra:Record<string,unknown>={}
  t.mock.method(S3Client.prototype,'send',async(command:any)=>{
    assert.ok(command instanceof PutObjectCommand)
    assert.match(command.input.Key ?? '',/^c365\/medusa\/daily\/[a-f0-9]{64}\.jpg$/)
    uploads++
    return {}
  })
  t.mock.method(globalThis,'fetch',async(input:string,init:RequestInit)=>{
    const url = new URL(input)
    if (url.hostname!=='open.feishu.cn') throw Error('unexpected request')
    if (url.pathname.endsWith('/internal')) return auth()
    if (url.pathname.endsWith('/fields')) return page([...fields,{field_name:statusField,type:1}])
    if (url.pathname.endsWith('/search')) return page([entry('rec1',code,{[statusField]:status,...extra})])
    if (url.pathname.endsWith('/file1/download') && url.searchParams.get('extra')==='ok')
      return new Response(new Uint8Array([255,216,255,1,2,3,4,5,6,7,8,9]))
    if (url.pathname.endsWith('/batch_update')) {
      writes++
      if(reject)return Response.json({code:1001})
      status=JSON.parse(String(init.body)).records[0].fields[statusField]
      return ok({records:[{}]})
    }
    throw Error('unexpected endpoint')
  })
  const sync=async()=>{
    await pg.query("UPDATE d4u_content_record SET payload=payload-'started' WHERE key='daily_feishu_sync'")
    assert.equal(await startSync('scheduled'),'started')
    return (await syncStatus()).report!
  }
  const first=await sync()
  assert.equal((await contentRecord('daily_feishu_before_activation_v1')).live.items[0].record_id,'db_'+code)
  assert.equal(await startSync('scheduled'),'busy')
  assert.equal(first.error,'WRITE_1001')
  assert.equal(first.updated,1)
  const live=await contentRecord(liveKey)
  assert.equal(live.data.data.items.length,2)
  assert.doesNotMatch(JSON.stringify(live),/file1|rec1|untrusted|邮箱/)
  reject=false
  assert.equal((await sync()).updated,0)
  assert.equal(status,'已同步')
  assert.equal((await sync()).added,0)
  assert.equal(writes,2)
  assert.equal(uploads,1)
  extra={'时间':1791000000000}
  assert.equal((await sync()).updated,1)
  extra={'no post':'NO POST'}
  assert.equal((await sync()).removed,1)
  assert.equal(status,'已下架')
  assert.equal((await contentRecord(liveKey)).data.data.items[0].record_id,'cli:abc')
  await upsertContent(pg as any,'daily_shipments_drafts',{items:[{source_id:'x',product_code:'Order #'+code}]})
  await assert.rejects(daily('publish',{user_id:'test',name:'Test'},{ids:['x'],confirm:true},{}),/NO POST/)
})

test('sync status and trigger reject read-only staff',async()=>{
  for (const handler of [GET,POST]) {
    const res={status:(n:number)=>({json:()=>n}),setHeader(){}}
    assert.equal(await handler({params:{section:'daily-sync'},staff_grant:{enabled:true,super_admin:false,pages:['store-settings']}} as any,res as any),403)
  }
})

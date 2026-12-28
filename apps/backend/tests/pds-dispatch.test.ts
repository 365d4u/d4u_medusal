import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import type { Pool } from 'pg'
import { pdsTasks } from '../src/lib/pds-media/tasks'

test('live dispatch bounds busy retries and logs only safe events',async t=>{
  const saved = {...process.env}
  t.after(()=>{process.env=saved})
  Object.assign(process.env,{PDS_AUTO_SYNC_ENABLED:'true',PDS_API_KEY:'private-token',
    PDS_BASE_URL:'https://pds.test',MEDIA_PROCESSOR_URL:'https://cf.test',MEDIA_PROCESSOR_HMAC_SECRET:'private-secret'})
  const payload = {drive:'1040',id:'private-id',generation:randomUUID()}
  const row = {order_no:'private-order',stage_bucket:'finished',original_name:'private-name.jpg',
    media_kind:'image',pds_sha1:'a'.repeat(40)}
  const events:string[] = []
  t.mock.method(console,'log',(line:string)=>events.push(line))
  let full=false, stale=false, status=429, getStatus=200, mismatch=false
  const writes:string[] = [], queued:any[][] = []
  const db = {release(){},async query(sql:string,args:any[]) {
    if (sql.startsWith('SELECT *')) return {rows:[row]}
    if (sql.includes('LIMIT 3')) return {rows:full?[1,2,3]:[]}
    if (sql.includes('FOR UPDATE')) return {rows:stale?[]:[row]}
    if (sql.includes('add_job')) { queued.push(args); return {rows:[{id:1}]} }
    writes.push(sql)
    return {rows:[]}
  }}
  t.mock.method(globalThis,'fetch',async (url:URL)=>{
    if (url.pathname.endsWith('/get')) return Response.json({name:row.original_name,
      content_hash:mismatch?'private-sha':row.pds_sha1},{status:getStatus})
    if (url.pathname.endsWith('/get_download_url')) return Response.json({url:'https://private.test/?signature=private'})
    if (!status) throw Error('private-network-error')
    return new Response('private-response',{status})
  })
  const tasks=pdsTasks(db as unknown as Pool)
  const run=(busyCount=0,name='process_file')=>tasks['pds.'+name]!({...payload,busyCount},
    {job:{attempts:1,max_attempts:10}} as any)
  const logged=(event:string,level='error')=>assert.deepEqual(events.splice(0),
    [JSON.stringify({service:'d4u-medusa-worker',event,level})])
  const failed=async(event:string,name?:string)=>{
    await assert.rejects(async()=>run(0,name),{message:'PDS task failed'})
    logged(event)
    assert.equal(queued.length,0)
  }
  await run()
  logged('pds_cf_http_429_requeue','warning')
  assert.equal(JSON.parse(queued.shift()![1]).busyCount,1)
  await failed('pds_cf_poll_http_429','poll_file')
  getStatus=429
  await failed('pds_get_http_429')
  getStatus=404
  await failed('pds_get_http_404')
  getStatus=200
  mismatch=true
  await failed('pds_sha1_mismatch')
  mismatch=false
  status=502
  await failed('pds_cf_http_502')
  status=0
  await failed('pds_unknown_error')
  full=true
  stale=true
  await run()
  assert.deepEqual(events,[])
  assert.equal(queued.length,0)
  stale=false
  await run(59)
  logged('pds_live_pool_busy_requeue','warning')
  assert.equal(JSON.parse(queued.shift()![1]).busyCount,60)
  await run(60)
  logged('pds_busy_exhausted')
  assert.equal(writes.length,1)
  assert.match(writes[0],/status='failed',last_error='busy_exhausted'/)
  assert.deepEqual(queued.map(args=>args[0]),['pds.commit_stage'])
})

import { localSite } from './flow-sync-fixture'
import assert from 'node:assert/strict'
import test from 'node:test'
import { randomBytes } from 'node:crypto'
import { Migration20261225021500 } from '../src/modules/customer-account/migrations/Migration20261225021500'
import { GET } from '../src/api/admin/internal/flow-sync/state/route'
import { POST as apply } from '../src/api/admin/internal/flow-sync/apply-batch/route'
import { POST as transfer } from '../src/api/admin/internal/flow-sync/media-transferred/route'

test('additive Flow DDL and empty rollback',async()=>{
  const migration=new Migration20261225021500(null!,null!)
  await migration.up()
  assert.equal(migration.getQueries().length,4)
  for (const sql of migration.getQueries()) assert.match(String(sql),/^CREATE (TABLE|INDEX) IF NOT EXISTS /)
  const rollback=new Migration20261225021500(null!,null!)
  await rollback.down()
  assert.deepEqual(rollback.getQueries(),[])
})

test('all endpoints fail closed before connecting, regardless of staff credentials',async t=>{
  const saved={...process.env}
  t.after(()=>{process.env=saved})
  for (const handler of [GET,apply,transfer]) {
    let status=0
    const res={setHeader(){},status(code:number){status=code;return this},json(){}}
    const req={headers:{'x-flow-sync-token':'wrong'},auth_context:{actor_id:'staff'}}
    delete process.env.FLOW_SYNC_API_TOKEN
    await handler(req as any,res as any)
    assert.equal(status,503)
    process.env.FLOW_SYNC_API_TOKEN=randomBytes(32).toString('hex')
    await handler(req as any,res as any)
    assert.equal(status,401)
  }
})

if (process.env.FLOW_SYNC_TEST_PG_DIR) test('PG17 real Medusa router, atomic watermarks, transfer receipts and queue',async t=>{
  const {db,request}=await localSite(t,'website_659')
  const one=async(sql:string)=>(await db.query(sql)).rows[0]
  const state=()=>request('state?claim=1&media_limit=1')
  const order={order_no:'CD1',customer_no:'CUS1',fulfillment_mode:'bespoke',title:'Ring',status:'active',
    current_stage:'production',product_total_cents:1200,shipping_total_cents:200,grand_total_cents:1400,total_paid_cents:100}
  const batch={customers:[{customer_no:'CUS1',emails:['sample@example.test']}],orders:[order],
    shipping_media:[{order_no:'CD1',source_url:'https://img.365d4u.cn/a.jpg'}],
    stream_cursors:[{stream_key:'new_products',cursor_ts:'2026-01-01T00:00:00.000Z'}]}
  await request('apply-batch',{...batch,shipping_media:[{...batch.shipping_media[0],order_no:'ABSENT'}]},409)
  assert.deepEqual((await state()).streams,[])
  assert.equal(await one('SELECT 1 FROM d4u_order'),undefined)
  await Promise.all([request('apply-batch',batch),request('apply-batch',batch)])
  assert.equal((await one('SELECT version FROM d4u_order')).version,1)
  assert.equal(await one('SELECT 1 FROM d4u_order_stage_media'),undefined)
  const jobs=(await Promise.all([state(),state()])).flatMap(s=>s.media_jobs)
  assert.equal(jobs.length,1)
  const {job_id,lease}=jobs[0]
  const content_sha256='a'.repeat(64),r2_key='c365/order-media/finished/aa/'+content_sha256+'.webp'
  const receipt={job_id,lease,content_sha256,r2_key,status:'succeeded',media_type:'image',
    bytes_raw:500,bytes_compressed:200,public_url:'https://img.3654u.top/'+r2_key}
  for (const invalid of [{public_url:'https://img.3654u.top.invalid/'+r2_key},{content_sha256:'b'.repeat(64)},{r2_key:'bad'}])
    await request('media-transferred',{...receipt,...invalid},400)
  await request('media-transferred',receipt)
  await request('media-transferred',receipt)
  const notice=()=>one('SELECT status,notify_bucket FROM d4u_order_progress_queue')
  assert.deepEqual(await notice(),{status:'pending',notify_bucket:'finished'})
  await db.query("UPDATE d4u_order_progress_queue SET status='notified'")
  const direct={order_no:'CD1',source_url:'https://img.3654u.top/finished.jpg'}
  await request('apply-batch',{shipping_media:[direct,direct]})
  assert.equal((await notice()).status,'notified')
  assert.equal((await one('SELECT count(*)::int n FROM d4u_order_stage_media')).n,2)
  await db.query("UPDATE d4u_order_progress_queue SET status='pending'")
  await request('apply-batch',{orders:[{...order,current_stage:'ready'}]})
  assert.equal((await notice()).status,'confirmed')
  await request('apply-batch',{deleted_order_nos:['CD1']})
  assert.equal((await notice()).status,'confirmed')
  await request('apply-batch',{shipping_media:[{...direct,source_url:'https://img.365d4u.cn/b.jpg'}]})
  for (let n=1;n<=5;n++) {
    const [job]=(await state()).media_jobs
    await request('media-transferred',{job_id:job.job_id,lease:job.lease,status:'failed',error:'discard me'})
    const row=await one("SELECT attempts,next_retry_at>now() delayed,last_error FROM d4u_media_transfer_job WHERE status<>'succeeded'")
    assert.deepEqual(row,{attempts:n,delayed:true,last_error:'TRANSFER_FAILED'})
    await db.query("UPDATE d4u_media_transfer_job SET next_retry_at=now() WHERE status='pending'")
  }
  for (const method of ['up','down'] as const) {
    const migration=new Migration20261225021500(null!,null!)
    await migration[method]()
    for (const sql of migration.getQueries()) await db.query(String(sql))
  }
  await request('apply-batch',{orders:[{...order,order_no:'RETAIL',fulfillment_mode:'standard'}]})
  assert.equal(await one("SELECT 1 FROM d4u_order WHERE order_no='RETAIL'"),undefined)
  await request('apply-batch',{orders:[{...order,title:'Stale'}],stream_cursors:[
    {stream_key:'new_products',cursor_ts:'2025-12-01T00:00:00Z'}]},409)
  assert.equal((await one('SELECT title FROM d4u_order')).title,'Ring')
  await request('apply-batch',{customers:[{customer_no:'CUS1',emails:['next@example.test','other@example.test']}]})
  assert.equal((await one("SELECT status FROM d4u_customer_identity WHERE email_normalized='sample@example.test'")).status,'revoked')
  await db.query("UPDATE d4u_customer_identity SET verified_at=now() WHERE email_normalized='next@example.test'")
  await request('apply-batch',{customers:[{customer_no:'CUS1',emails:[],is_deleted:true}]})
  assert.equal((await one("SELECT status FROM d4u_customer_identity WHERE email_normalized='next@example.test'")).status,'active')
  assert.equal((await one("SELECT status FROM d4u_customer_profile")).status,'hold')
  assert.equal((await state()).failed_media_jobs,1)
  assert.equal((await state()).media_jobs.length,0)
})

import { seedSketchVersions } from './stage-media-fixture'
import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import test from 'node:test'
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { database } from '../src/modules/payment-shared/security'
import { allowsStaffRequest } from '../src/lib/staff-access'
import { signStageUpload, verifyStageUpload } from '../src/lib/order-stage-media-upload'
import { accountDatabase } from '../src/modules/customer-account/database'
import { commitOrderStageMedia, createOrderStageMediaVersion } from '../src/modules/customer-account/order-stage-media-actions'
import { PGlite } from '@electric-sql/pglite'
import { customerOrderMediaBatch, mirrorOrderMedia } from '../src/modules/customer-account/order-stage-media'
import { commitPdsMedia, planPdsMedia } from '../src/modules/customer-account/pds-order-media'
import { Migration20261224052305 } from '../src/modules/customer-account/migrations/Migration20261224052305'
import {
  DIRECT_UPLOAD_CACHE_CONTROL, ORDER_STAGE_MEDIA_BUCKETS, orderStageMediaPresignResponse, orderStageMediaResponse,
  orderStageMediaVersionResponse, orderStageMediaVersionVisibilityResponse,
  type OrderStageMediaBucket, type OrderStageMediaPresignResponse,
} from '../src/shared/contracts'
import { masterRouter } from './master-iam-fixture'

const base = '/admin/unified-orders'
const path = '/piece/stage-media'
const actor = {actor_id:'staff-1'}
const localR2 = {
  BUSINESS_ENVIRONMENT:'test',MEDUSA_MEDIA_PROVIDER:'r2',STOREFRONT_URL:'http://localhost:3000',
  PUBLIC_BACKEND_URL:'http://localhost:9000',R2_PUBLIC_URL:'https://img.3654u.top',R2_PREFIX:'test_c365/medusa/',
  R2_ENDPOINT:'https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com',R2_ACCESS_KEY_ID:'fake',
  R2_SECRET_ACCESS_KEY:'local-signing-only',R2_BUCKET:'media-test',
}
const target = (stage_bucket:OrderStageMediaBucket,version_no=1)=>({stage_bucket,version_no,media_type:'image' as const})
const digest = 'a1'+'b'.repeat(62)
const prepare = (bucket:OrderStageMediaBucket,version=1)=>({...target(bucket,version),content_sha256:digest,
  content_type:'image/webp' as const,byte_size:101,filename:'private-customer.webp'})
const head = (result:OrderStageMediaPresignResponse)=>({
  ContentType:result.headers['Content-Type'],ContentLength:101,CacheControl:DIRECT_UPLOAD_CACHE_CONTROL,
  ChecksumSHA256:new URL(result.upload_url).searchParams.get('x-amz-checksum-sha256')!,
})

test('customer media isolates orders, keeps unversioned galleries and resolves equal revision numbers',async t=>{
  const db=new PGlite()
  t.after(()=>db.close())
  // Looser historical data than today's NOT NULL and unique version constraints allow.
  await db.exec(`CREATE TABLE d4u_order(id text,order_no text,preview_url text);
    CREATE TABLE d4u_flow_order_staging(id text,flow_product_no text);
    CREATE TABLE d4u_order_source(order_id text,source_system text,source_key text,legacy_order_no text);
    CREATE TABLE d4u_order_stage_version(id text,order_id text,stage_bucket text,version_no int,created_at timestamptz);
    CREATE TABLE d4u_order_stage_media(id text,order_id text,gallery_kind text,version_no int,stage_version_id text,
      is_visible bool,source_system text DEFAULT 'website_admin',order_no text,legacy_staging_id text,
      media_type text,media_role text,media_url text,crop_index int,sort_order int,captured_at timestamptz,
      snapshot_at timestamptz,uploaded_by text);
    INSERT INTO d4u_order VALUES ('a','CD1',null),('b','CD2',null);
    INSERT INTO d4u_order_stage_version VALUES ('z','a','cad',2,'2026-12-29'),('a','a','cad',2,'2026-12-30');
    INSERT INTO d4u_order_stage_media(id,order_id,gallery_kind,version_no,stage_version_id,is_visible) VALUES
      ('old','a','cad',2,'z',true),('new1','a','cad',2,'a',true),('new2','a','cad',2,'a',true),
      ('hidden','a','cad',2,'a',false),('mixed','a','cad',null,null,true),
      ('legacy1','b','cad',null,null,true),('legacy2','b','cad',null,null,true),('draft','b','cad',3,null,false)`)
  const {files}=await customerOrderMediaBatch(db,['a','b'])
  assert.deepEqual(files.map(m=>m.id),['new1','new2','legacy1','legacy2'])
})

test('IAM allows only the permitted methods and paths for order staff',()=>{
  const grant = {enabled:true,super_admin:false,pages:['orders'],create_invoices:false,manage_payment_limit:false}
  for (const [method,suffix] of [['POST',''],['POST','/versions'],['POST','/presign'],['PATCH','/OSM_1'],['PATCH','/versions/visibility']]) {
    const url = base+path+suffix
    assert.ok(allowsStaffRequest(grant,method,url))
    assert.ok(allowsStaffRequest({...grant,pages:['custom-orders']},method,url))
    assert.ok(!allowsStaffRequest({...grant,pages:['customers']},method,url))
    assert.ok(!allowsStaffRequest({...grant,enabled:false},method,url))
    assert.ok(!allowsStaffRequest(grant,method==='PATCH'?'POST':'PATCH',url))
    assert.equal(allowsStaffRequest(grant,'DELETE',url),suffix==='/OSM_1')
    assert.ok(!allowsStaffRequest({...grant,pages:['customers']},'DELETE',url))
    assert.ok(!allowsStaffRequest(grant,'GET',url))
    assert.ok(!allowsStaffRequest(grant,'PUT',url))
    assert.ok(!allowsStaffRequest(grant,method,url+'/extra/path'))
  }
})

test('real R2 PUT signature binds the digest, cache, type, length and overwrite protection',async t=>{
  const saved = process.env
  process.env = {...saved,...localR2}
  t.after(()=>{process.env=saved})
  const signed = orderStageMediaPresignResponse.parse(await signStageUpload(prepare('wax')))
  const url = new URL(signed.upload_url)
  assert.equal(signed.r2_key,'c365/order-media/wax/a1/'+digest+'.webp')
  assert.equal(signed.media_url,'https://img.3654u.top/'+signed.r2_key)
  assert.equal(signed.headers['If-None-Match'],'*')
  assert.equal((await signStageUpload(prepare('wax',2))).r2_key,signed.r2_key)
  assert.equal(url.pathname,'/media-test/'+signed.r2_key)
  assert.doesNotMatch(signed.upload_url,/private-customer|staff-1|piece/)
  assert.equal(url.searchParams.get('X-Amz-SignedHeaders'),'cache-control;content-length;content-type;host;if-none-match')
  assert.equal(signed.headers['Cache-Control'],DIRECT_UPLOAD_CACHE_CONTROL)
  const input = {...target('wax'),...actor,is_visible:true,r2_key:signed.r2_key,media_url:signed.media_url}
  const valid = head(signed)
  assert.equal(valid.ChecksumSHA256,Buffer.from(digest,'hex').toString('base64'))
  await verifyStageUpload(input,async()=>valid)
  await verifyStageUpload(input,async()=>({...valid,ChecksumSHA256:undefined}))
  for (const change of [{ContentType:'image/jpeg'},{ContentLength:0},{ContentLength:16*1024*1024},
    {ChecksumSHA256:'wrong'},{CacheControl:'no-cache'}])
    await assert.rejects(verifyStageUpload(input,async()=>({...valid,...change})),{code:'INVALID_UPLOADED_MEDIA'})
})

// Use a disposable local PG17 clone of the empty backend schema, optionally before this migration.
// The IAM middleware, route loader, transactions and SDK signing are real. No R2 network access.
if (process.env.STAGE_MEDIA_TEST_PG_DIR) test('PG17 version history, IAM and stage upload workflow',async t=>{
  const url = new URL(process.env.DATABASE_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.ok(+url.port>10000 && !url.search && !url.password && url.pathname==='/media_643')
  assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
  const pg = database(process.env.DATABASE_URL!), db = accountDatabase(pg)
  const saved = {...process.env}
  t.after(async()=>{await pg.end();process.env=saved})
  const {rows:[info]} = await pg.query(`SELECT current_setting('data_directory') dir,
    current_setting('server_version_num') ver, current_database() db, inet_server_port() port`)
  assert.equal(await realpath(info.dir),await realpath(process.env.STAGE_MEDIA_TEST_PG_DIR!))
  assert.equal(Math.floor(+info.ver/10000),17)
  assert.equal(info.port,+url.port)
  assert.equal(info.db,'media_643')
  assert.equal((await pg.query('SELECT count(*) FROM public.d4u_order')).rows[0].count,'0')
  await pg.query(`INSERT INTO d4u_order(id,order_no,origin,fulfillment_mode,status,title,product_total_cents)
    VALUES ('piece','CD1','website_admin','bespoke','active','Ring',100000),
      ('old','CD2','legacy_flow','bespoke','active','Old piece',50000),
      ('other','CD3','website_admin','standard','active','Standard',10000);
    INSERT INTO d4u_customer_profile(customer_no) VALUES ('CUS648');
    UPDATE d4u_order SET customer_no='CUS648' WHERE id IN ('piece','other');
    INSERT INTO d4u_order_stage_media(id,order_id,order_no,source_system,source_report_id,
      gallery_kind,media_type,media_url,snapshot_at)
    SELECT ext,'old','CD2','legacy',ext,'sketch',CASE WHEN ext IN ('mp4','mov','webm') THEN 'video' ELSE 'image' END,
      'https://img.3654u.top/c365/order-media/stages/sketch/202612/'||repeat('a',32)||'.'||ext,now()
    FROM unnest('{webp,jpg,jpeg,png,mp4,mov,webm}'::text[]) ext`)
  const migrate = async (direction:'up'|'down')=>{
    const migration = new Migration20261224052305(null!,null!)
    await migration[direction]()
    if (direction==='down') assert.deepEqual(migration.getQueries(),[])
    for (const query of migration.getQueries()) await pg.query(String(query))
  }
  await migrate('up')
  await migrate('up')
  Object.assign(process.env,localR2)
  const files = new Map<string,ReturnType<typeof head>>()
  let heads = 0
  t.mock.method(S3Client.prototype,'send',async(command:HeadObjectCommand)=>{
    heads++
    assert.ok(command instanceof HeadObjectCommand)
    const file = files.get(command.input.Key!)
    if (!file) throw {$metadata:{httpStatusCode:404}}
    return file
  })
  const {api} = await masterRouter(t,base)
  const detail = async()=> (await api('/piece',200)).order
  const prepareFile = async (bucket:OrderStageMediaBucket,version=1)=>{
    const result = orderStageMediaPresignResponse.parse(await api(path+'/presign',200,prepare(bucket,version)))
    files.set(result.r2_key,head(result))
    return {...target(bucket,version),r2_key:result.r2_key,media_url:result.media_url,is_visible:true}
  }
  const commit = async(bucket:OrderStageMediaBucket,version=1)=>
    orderStageMediaResponse.parse(await api(path,200,await prepareFile(bucket,version))).media
  await t.test('implicit historical v1 and IAM actor cannot be forged',async()=>{
    await api(path+'/presign',401,prepare('sketch'),false)
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{customers}'")
    await api(path+'/presign',403,prepare('sketch'))
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{custom-orders}'")
    await api(path+'/presign',400,{...prepare('sketch'),...actor})
    for (const content_sha256 of [undefined,digest.toUpperCase(),digest.slice(1),digest+'a','z'.repeat(64)])
      assert.equal((await api(path+'/presign',400,{...prepare('sketch'),content_sha256})).code,'INVALID_STAGE_MEDIA_REQUEST')
    await api('/other/stage-media/presign',400,{...prepare('sketch'),stage_bucket:'production'})
    const legacy = (await api('/old',200)).order
    assert.equal(legacy.stage_media.length,7)
    assert.ok(legacy.stage_media.every((m:any)=>m.version_no===1 && m.stage_version_id===null))
    assert.equal(legacy.stage_media_groups[0].versions[0].media.length,7)
    assert.equal((await api('/old/stage-media/versions',200,{stage_bucket:'sketch'})).version.version_no,2)
  })
  await t.test('sketch, empty versions, upload verification and concurrent revisions',async()=>{
    const revision = {stage_bucket:'sketch',revision_note:'Narrow band'}
    assert.equal((await api(path+'/versions',409,revision)).code,'CURRENT_VERSION_EMPTY')
    assert.equal((await api(path+'/presign',409,prepare('sketch',2))).code,'STAGE_VERSION_NOT_FOUND')
    const first = await prepareFile('sketch')
    await api(path,400,{...first,media_url:'https://other.example/'+first.r2_key})
    for (const r2_key of [first.r2_key.replace('/a1/','/ff/'),first.r2_key.replace('sketch','stages/sketch'),
      first.r2_key.replace('bbb','BBb'),first.r2_key.replace('bbb','bb')])
      await api(path,400,{...first,r2_key,media_url:'https://img.3654u.top/'+r2_key})
    assert.equal((await api(path,409,{...first,version_no:2})).code,'STAGE_VERSION_NOT_FOUND')
    assert.equal(heads,0)
    const uploaded = files.get(first.r2_key)!
    files.delete(first.r2_key)
    assert.equal((await api(path,409,first)).code,'UPLOAD_NOT_FOUND')
    files.set(first.r2_key,{...uploaded,ContentLength:0})
    assert.equal((await api(path,409,first)).code,'INVALID_UPLOADED_MEDIA')
    files.set(first.r2_key,{...uploaded,ContentLength:99})
    assert.equal((await api(path,409,first)).code,'INVALID_UPLOADED_MEDIA')
    files.set(first.r2_key,uploaded)
    await assert.rejects(db.run(work=>commitOrderStageMedia(work,'piece',first,{actor_id:'other'})),
      {code:'INVALID_UPLOADED_MEDIA'})
    const image = orderStageMediaResponse.parse(await api(path,200,first)).media
    assert.equal(image.uploaded_by,actor.actor_id)
    assert.match(image.stage_version_id!,/^OSV_[A-F0-9]{32}$/)
    assert.equal((await api(path,409,first)).code,'MEDIA_ALREADY_REGISTERED')
    const results = await Promise.allSettled(Array.from({length:8},()=>db.run(work=>
      createOrderStageMediaVersion(work,'piece',revision,actor))))
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
    for (const r of results) if (r.status==='rejected') assert.equal(r.reason.code,'CURRENT_VERSION_EMPTY')
    const latest = (await detail()).stage_media_groups[0].versions[0]
    assert.equal(latest.version_no,2)
    assert.equal(latest.revision_note,revision.revision_note)
    assert.equal(latest.created_by,actor.actor_id)
    assert.equal((await api(path+'/versions',409,revision)).code,'CURRENT_VERSION_EMPTY')
    assert.equal((await api(path,409,{...first,version_no:2})).code,'INVALID_UPLOADED_MEDIA')
    assert.equal((await commit('sketch',2)).stage_version_id,latest.id)
    assert.equal(orderStageMediaVersionResponse.parse(await api(path+'/versions',200,revision)).version.version_no,3)
  })
  await t.test('same object on two orders, hidden slots count and concurrent commits stop at nine',async()=>{
    const old = '/old/stage-media'
    const existing = (await detail()).stage_media[0]
    const shared = {...target('sketch'),media_url:existing.media_url,r2_key:existing.media_url.split('.top/')[1],is_visible:false}
    assert.equal((await api(old,409,shared)).code,'INVALID_UPLOADED_MEDIA')
    const signed = await api(old+'/presign',200,prepare('sketch'))
    assert.equal(signed.media_url,existing.media_url)
    assert.equal(signed.r2_key,shared.r2_key)
    // Simulate PUT 412. Reuse the original HEAD result without a second write to storage.
    assert.equal((await api(old,200,shared)).media.is_visible,false)
    const candidates = await Promise.all(['d','e','f'].map(async hex=>{
      const result = await api(old+'/presign',200,{...prepare('sketch'),content_sha256:hex.repeat(64)})
      files.set(result.r2_key,head(result))
      return {...target('sketch'),r2_key:result.r2_key,media_url:result.media_url,is_visible:true}
    }))
    const results = await Promise.allSettled(candidates.map(body=>db.run(work=>
      commitOrderStageMedia(work,'old',body,actor))))
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
    for (const r of results) if (r.status==='rejected') {
      assert.equal(r.reason.status,409)
      assert.equal(r.reason.code,'VERSION_MEDIA_LIMIT_REACHED')
    }
    const group = (await api('/old',200)).order.stage_media_groups[0]
    assert.equal(group.max_items_per_version,9)
    assert.equal(group.versions.find((v:any)=>v.version_no===1).media.length,9)
    assert.equal(group.media_count,8)
    const before = heads
    for (const error of [await api(old+'/presign',409,prepare('sketch')),await api(old,409,candidates[0])]) {
      assert.equal(error.code,'VERSION_MEDIA_LIMIT_REACHED')
      assert.match(error.message,/最多支持 9 个素材，请新建版本/)
    }
    assert.equal(heads,before)
    await api(old+'/presign',200,prepare('sketch',2))
    await api(old,200,{...shared,version_no:2,is_visible:true})
  })
  await t.test('sketch-stage orders accept out-of-order uploads even when upstream media is hidden during HEAD',async()=>{
    await pg.query("UPDATE d4u_order SET current_stage='sketch' WHERE id='piece'")
    assert.ok((await detail()).stage_media_groups.every(g=>g.unlocked))
    await commit('cad')
    const wax = await commit('wax')
    const patch = (id:string,is_visible:boolean)=>api(path+'/'+id,200,{is_visible},true,'PATCH')
    const pending = await prepareFile('casting')
    const {media:casting} = await db.run(work=>commitOrderStageMedia(work,'piece',pending,actor,async key=>{
      await patch(wax.id,false)
      return files.get(key)!
    }))
    const hidden = await detail()
    assert.equal(hidden.stage_media_groups[2].media_count,0)
    assert.equal(hidden.stage_media_groups[2].versions[0].media[0].is_visible,false)
    assert.ok(hidden.stage_media.every((m:any)=>m.id!==wax.id))
    await patch(wax.id,true)
    const video = orderStageMediaPresignResponse.parse(await api(path+'/presign',200,
      {...prepare('finished'),media_type:'video',content_type:'video/quicktime',filename:'finished.mov'}))
    assert.match(video.r2_key,/\.mov$/)
    files.set(video.r2_key,head(video))
    const completed = await api(path,200,{...target('finished'),media_type:'video',media_url:video.media_url,
      r2_key:video.r2_key,is_visible:true})
    assert.equal(completed.media.media_type,'video')
    assert.equal((await detail()).latest_progress_status.notify_bucket,'finished')
    await api('/old/stage-media/'+casting.id,404,{is_visible:false},true,'PATCH')
    await patch(casting.id,false)
    await patch(casting.id,true)
    assert.equal((await detail()).stage_media_groups[4].unlocked,true)
    assert.equal((await detail()).current_stage,'sketch')
  })
  for (const mode of ['bespoke','standard']) await t.test(`all five ${mode} buckets support uploads, revisions and visibility after cancellation`,async()=>{
    const id='early-'+mode
    const root='/'+id+'/stage-media'
    await pg.query(`INSERT INTO d4u_order(id,order_no,origin,fulfillment_mode,status,current_stage,title,product_total_cents,customer_no)
      VALUES ($1,$2,'legacy_flow',$3,'active','sketch','Ring',10000,'CUS648')`,[id,mode==='standard'?'CD7':'CD4',mode])
    for (const bucket of ['finished','casting','wax','cad','sketch'] as const) {
      await pg.query("UPDATE d4u_order SET status='active' WHERE id=$1",[id])
      const upload = async(n:number)=>{
        const signed=await api(root+'/presign',200,prepare(bucket,n))
        files.set(signed.r2_key,head(signed))
        return (await api(root,200,{...target(bucket,n),is_visible:true,
          r2_key:signed.r2_key,media_url:signed.media_url})).media
      }
      await upload(1)
      const status=(await api('/'+id,200)).order.latest_progress_status
      assert.deepEqual([status.queue_status,status.notify_bucket],['pending',bucket])
      await pg.query("UPDATE d4u_order SET status=$2 WHERE id=$1",[id,bucket==='cad'?'canceled':'cancelled'])
      const groups=(await api('/'+id,200)).order.stage_media_groups
      assert.deepEqual(groups.map(g=>g.bucket),ORDER_STAGE_MEDIA_BUCKETS)
      assert.ok(groups.every(g=>g.unlocked && g.lock_reason_code===null && g.lock_reason_message===null))
      assert.equal((await api(root+'/versions',200,{stage_bucket:bucket})).version.version_no,2)
      const media=await upload(2)
      for (const is_visible of [false,true])
        assert.equal((await api(root+'/'+media.id,200,{is_visible},true,'PATCH')).media.is_visible,is_visible)
      await api(root+'/'+media.id,200,undefined,true,'DELETE')
      await api(root+'/'+media.id,404,undefined,true,'DELETE')
    }
    await pg.query("UPDATE d4u_order SET deleted_at=now() WHERE id=$1",[id])
    await api(root+'/presign',404,prepare('finished'))
  })
  await t.test('all standard media buckets support versioning, notification, visibility and deletion',async()=>{
    const root='/other/stage-media'
    const read=async()=> (await api('/other',200)).order
    assert.deepEqual((await read()).stage_media_groups.map(g=>g.bucket),ORDER_STAGE_MEDIA_BUCKETS)
    for (const [i,bucket] of ORDER_STAGE_MEDIA_BUCKETS.entries()) for (const n of [1,2]) {
      if (n===2) await api(root+'/versions',200,{stage_bucket:bucket})
      const signed=await api(root+'/presign',200,prepare(bucket,n))
      assert.equal(signed.r2_key,'c365/order-media/'+bucket+'/a1/'+digest+'.webp')
      files.set(signed.r2_key,head(signed))
      const {media}=await api(root,200,{...target(bucket,n),is_visible:true,
        r2_key:signed.r2_key,media_url:signed.media_url})
      const status=(await read()).latest_progress_status
      assert.deepEqual([status.queue_status,status.notify_bucket,status.version_no],['pending',bucket,n])
      for (const is_visible of [false,true])
        assert.equal((await api(root+'/'+media.id,200,{is_visible},true,'PATCH')).media.is_visible,is_visible)
      if (n===2) {
        await api(path+'/'+media.id,404,undefined,true,'DELETE')
        await api(root+'/'+media.id,200,undefined,true,'DELETE')
        assert.equal((await read()).stage_media.length,i+1)
        assert.equal((await read()).stage_media_groups[i].versions[0].media.length,0)
      }
    }
  })
  await t.test('presign and commit enforce the per-version limit for both fulfillment modes',async()=>{
    for (const mode of ['bespoke','standard']) {
      const id='limit-'+mode
      await pg.query(`INSERT INTO d4u_order(id,order_no,origin,fulfillment_mode,status,title,product_total_cents,customer_no)
        VALUES ($1,$2,'website_admin',$3,'active','Ring',10000,'CUS648')`,[id,mode==='standard'?'CD6':'CD5',mode])
      const root='/'+id+'/stage-media'
      for (const bucket of ['finished','sketch','cad','wax','casting'] as const) {
        const limit=bucket==='finished'?15:9
        const request=(n:number)=>({...prepare(bucket),content_sha256:n.toString(16).padStart(64,'0')})
        const sign=async(n:number)=>{
          const signed=await api(root+'/presign',200,request(n))
          files.set(signed.r2_key,head(signed))
          return {...target(bucket),is_visible:true,r2_key:signed.r2_key,media_url:signed.media_url}
        }
        // A valid signature issued before the version fills must not reserve a slot.
        const extra=await sign(limit+1)
        for (let n=1;n<=limit;n++) await api(root,200,await sign(n))
        const group=(await api('/'+id,200)).order.stage_media_groups.find((g:{bucket:string})=>g.bucket===bucket)!
        assert.equal(group.max_items_per_version,limit)
        assert.equal(group.versions[0].media.length,limit)
        for (const error of [await api(root+'/presign',409,request(limit+1)),await api(root,409,extra)]) {
          assert.equal(error.code,'VERSION_MEDIA_LIMIT_REACHED')
          assert.equal(error.max_items_per_version,limit)
          assert.equal(error.message,`单个版本最多支持 ${limit} 个素材，请新建版本`)
        }
      }
    }
  })
  await t.test('atomic audit records contain no keys or notes and rollback preserves history',async()=>{
    const {rows} = await pg.query(`SELECT * FROM d4u_staff_audit_log WHERE resource_id='piece' AND outcome='success'`)
    assert.ok(rows.every(row=>row.actor_id===actor.actor_id))
    assert.equal(rows.filter(row=>row.http_method==='PATCH').length,4)
    assert.equal(rows.filter(row=>row.route_template.endsWith('/versions')).length,2)
    assert.doesNotMatch(JSON.stringify(rows),/Narrow band|private-customer|https:|r2_key/)
    const before = await detail()
    const media = before.stage_media_groups[0].versions[1].media[0]
    await pg.query(`ALTER TABLE d4u_staff_audit_log ADD CONSTRAINT reject_media_audit
      CHECK (resource_id IS DISTINCT FROM 'piece' OR outcome<>'success') NOT VALID`)
    await api(path+'/'+media.id,503,{is_visible:false},true,'PATCH')
    assert.deepEqual((await detail()).stage_media_groups,before.stage_media_groups)
    await migrate('down')
    assert.deepEqual((await detail()).stage_media_groups,before.stage_media_groups)
  })
  await t.test('single-transaction version batch visibility, idempotency, guards, rollback and PDS protection',async()=>{
    await pg.query('ALTER TABLE d4u_staff_audit_log DROP CONSTRAINT IF EXISTS reject_media_audit')
    const id = 'batch-vis'
    const root = '/'+id+'/stage-media'
    const endpoint = root+'/versions/visibility'
    await pg.query(`INSERT INTO d4u_order(id,order_no,origin,fulfillment_mode,status,current_stage,title,product_total_cents,customer_no)
      VALUES ($1,'CD8','website_admin','bespoke','active','sketch','Batch Visibility Ring',50000,'CUS648')`,[id])
    const uploadItem = async (bucket:OrderStageMediaBucket,versionNo:number,hex:string)=>{
      const req = {...prepare(bucket,versionNo),content_sha256:hex.repeat(64)}
      const signed = await api(root+'/presign',200,req)
      files.set(signed.r2_key,head(signed))
      return (await api(root,200,{...target(bucket,versionNo),is_visible:true,
        r2_key:signed.r2_key,media_url:signed.media_url})).media
    }
    const s1 = await uploadItem('sketch',1,'1')
    const s2 = await uploadItem('sketch',1,'2')
    const s3 = await uploadItem('sketch',1,'3')
    await api(root+'/versions',200,{stage_bucket:'sketch'})
    const s2v2 = await uploadItem('sketch',2,'4')
    const cad1 = await uploadItem('cad',1,'5')
    const queueBefore = (await pg.query('SELECT * FROM d4u_order_progress_queue WHERE order_id=$1',[id])).rows

    const batchPatch = (body:unknown,status=200,login=true)=>api(endpoint,status,body,login,'PATCH')
    const readBatch = async()=> (await api('/'+id,200)).order

    // 1. Auth & permission rejections
    await batchPatch({stage_bucket:'sketch',version_no:1,is_visible:false},401,false)
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{customers}'")
    await batchPatch({stage_bucket:'sketch',version_no:1,is_visible:false},403)
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{custom-orders}'")

    // 2. Validation, missing order, missing version, empty version rejections
    for (const bad of [
      {stage_bucket:'production',version_no:1,is_visible:false},
      {stage_bucket:'sketch',version_no:0,is_visible:false},
      {stage_bucket:'sketch',version_no:1,is_visible:false,actor_id:'spoof'},
      {stage_bucket:'sketch',version_no:1},
    ]) {
      assert.equal((await batchPatch(bad,400)).code,'INVALID_STAGE_MEDIA_REQUEST')
    }
    assert.equal((await api('/missing-order/stage-media/versions/visibility',404,
      {stage_bucket:'sketch',version_no:1,is_visible:false},true,'PATCH')).code,'ORDER_NOT_FOUND')
    assert.equal((await batchPatch({stage_bucket:'sketch',version_no:99,is_visible:false},409)).code,'STAGE_VERSION_NOT_FOUND')
    assert.equal((await batchPatch({stage_bucket:'finished',version_no:1,is_visible:false},404)).code,'STAGE_MEDIA_NOT_FOUND')

    // 3. Batch hide all (3 visible -> 0 visible), does not touch v2, cad, or progress queue
    const hideAll = orderStageMediaVersionVisibilityResponse.parse(
      await batchPatch({stage_bucket:'sketch',version_no:1,is_visible:false})
    )
    assert.deepEqual(hideAll,{stage_bucket:'sketch',version_no:1,is_visible:false,updated_count:3,total_count:3})
    const afterHide = await readBatch()
    const sketchV1AfterHide = afterHide.stage_media_groups[0].versions.find((v:any)=>v.version_no===1)
    const sketchV2AfterHide = afterHide.stage_media_groups[0].versions.find((v:any)=>v.version_no===2)
    assert.ok(sketchV1AfterHide.media.every((m:any)=>m.is_visible===false))
    assert.deepEqual(sketchV2AfterHide.media.map((m:any)=>[m.id,m.is_visible]),[[s2v2.id,true]])
    assert.deepEqual(afterHide.stage_media_groups[1].versions[0].media.map((m:any)=>[m.id,m.is_visible]),[[cad1.id,true]])
    assert.deepEqual((await pg.query('SELECT * FROM d4u_order_progress_queue WHERE order_id=$1',[id])).rows,queueBefore)

    // 4. Idempotent replay when already hidden -> updated_count = 0
    const replayHide = orderStageMediaVersionVisibilityResponse.parse(
      await batchPatch({stage_bucket:'sketch',version_no:1,is_visible:false})
    )
    assert.deepEqual(replayHide,{stage_bucket:'sketch',version_no:1,is_visible:false,updated_count:0,total_count:3})

    // 5. Mixed state -> batch show all updates only the remaining hidden items
    await api(root+'/'+s1.id,200,{is_visible:true},true,'PATCH')
    const showMixed = orderStageMediaVersionVisibilityResponse.parse(
      await batchPatch({stage_bucket:'sketch',version_no:1,is_visible:true})
    )
    assert.deepEqual(showMixed,{stage_bucket:'sketch',version_no:1,is_visible:true,updated_count:2,total_count:3})
    const replayShow = orderStageMediaVersionVisibilityResponse.parse(
      await batchPatch({stage_bucket:'sketch',version_no:1,is_visible:true})
    )
    assert.deepEqual(replayShow,{stage_bucket:'sketch',version_no:1,is_visible:true,updated_count:0,total_count:3})

    // 6. Mixed state -> batch hide all updates only the remaining visible items
    await api(root+'/'+s2.id,200,{is_visible:false},true,'PATCH')
    const hideMixed = orderStageMediaVersionVisibilityResponse.parse(
      await batchPatch({stage_bucket:'sketch',version_no:1,is_visible:false})
    )
    assert.deepEqual(hideMixed,{stage_bucket:'sketch',version_no:1,is_visible:false,updated_count:2,total_count:3})
    assert.ok((await readBatch()).stage_media_groups[0].versions.find((v:any)=>v.version_no===1)
      .media.every((m:any)=>m.is_visible===false))
    assert.deepEqual((await pg.query('SELECT * FROM d4u_order_progress_queue WHERE order_id=$1',[id])).rows,queueBefore)

    // 7. Single-transaction atomicity: audit failure rolls back visibility update completely
    await pg.query(`ALTER TABLE d4u_staff_audit_log ADD CONSTRAINT reject_batch_vis_audit
      CHECK (resource_id IS DISTINCT FROM 'batch-vis' OR route_template NOT LIKE '%/versions/visibility') NOT VALID`)
    await batchPatch({stage_bucket:'sketch',version_no:1,is_visible:true},503)
    assert.ok((await readBatch()).stage_media_groups[0].versions.find((v:any)=>v.version_no===1)
      .media.every((m:any)=>m.is_visible===false))
    await pg.query('ALTER TABLE d4u_staff_audit_log DROP CONSTRAINT reject_batch_vis_audit')

    // 8. Audit rows recorded accurately
    const {rows:auditRows} = await pg.query(`SELECT http_method,route_template,safe_summary_json
      FROM d4u_staff_audit_log WHERE resource_id=$1 AND route_template=$2 ORDER BY occurred_at`,
      [id,'/admin/unified-orders/:id/stage-media/versions/visibility'])
    assert.equal(auditRows.length,5)
    assert.ok(auditRows.every(r=>r.http_method==='PATCH'))
    assert.deepEqual(auditRows.map(r=>[r.safe_summary_json.is_visible,r.safe_summary_json.updated_count,r.safe_summary_json.total_count]),
      [[false,3,3],[false,0,3],[true,2,3],[true,0,3],[false,2,3]])

    // 9. PDS & Croper safety guardrails: batch-hidden media is NEVER restored by PDS plan/commit or Croper mirror
    const pdsOrderId = 'batch-pds'
    await pg.query(`INSERT INTO d4u_order(id,order_no,origin,fulfillment_mode,status,current_stage,title,product_total_cents,customer_no)
      VALUES ($1,'CD9','legacy_flow','bespoke','active','production','PDS Guard Ring',50000,'CUS648')`,[pdsOrderId])
    const pdsSha1 = 'a'.repeat(64), pdsSha2 = 'b'.repeat(64), pdsShaNew = 'c'.repeat(64)
    const pdsKey1 = 'c365/order-media/wax/aa/'+pdsSha1+'.webp'
    const pdsKey2 = 'c365/order-media/wax/bb/'+pdsSha2+'.webp'
    const pdsKeyNew = 'c365/order-media/wax/cc/'+pdsShaNew+'.webp'
    files.set(pdsKeyNew,{ContentType:'image/webp',ContentLength:101,CacheControl:DIRECT_UPLOAD_CACHE_CONTROL,
      ChecksumSHA256:Buffer.from(pdsShaNew,'hex').toString('base64')})
    await pg.query(`INSERT INTO d4u_order_stage_media
      (id,order_id,order_no,source_system,source_report_id,gallery_kind,media_type,media_url,snapshot_at,is_visible,version_no)
      VALUES
        ('OSM_PDS_1',$1,'CD9','pds_order_media','pds-rep-1','wax','image',$2,now(),true,1),
        ('OSM_PDS_2',$1,'CD9','pds_order_media','pds-rep-2','wax','image',$3,now(),true,1)`,
      [pdsOrderId,'https://img.3654u.top/'+pdsKey1,'https://img.3654u.top/'+pdsKey2])
    const pdsActor = {id:'staff-1',cli:false}
    const pdsCandidate = {
      order_no:'CD9',stage:'wax',media_type:'image',content_sha256:pdsShaNew,byte_size:101,
      source_file_id:'pds-file-new',source_revision_id:'rev-1',
    }
    // Issue a valid PDS plan BEFORE batch hiding
    const prePlan = await planPdsMedia(db,{items:[pdsCandidate],check_r2:false},pdsActor)
    const preDetail = prePlan.details[0]
    assert.equal(preDetail.status,'ready')
    assert.ok('plan_token' in preDetail && typeof preDetail.plan_token === 'string')
    const preToken = preDetail.plan_token

    // Staff batch-hides wax v1
    const hidePds = orderStageMediaVersionVisibilityResponse.parse(
      await api('/'+pdsOrderId+'/stage-media/versions/visibility',200,
        {stage_bucket:'wax',version_no:1,is_visible:false},true,'PATCH')
    )
    assert.deepEqual(hidePds,{stage_bucket:'wax',version_no:1,is_visible:false,updated_count:2,total_count:2})

    // New PDS plan must classify hidden stage as needs_review_hidden_stage
    const postPlan = await planPdsMedia(db,{items:[pdsCandidate],check_r2:false},pdsActor)
    assert.equal(postPlan.details[0].status,'needs_review_hidden_stage')
    // Pre-signed PDS plan commit must ALSO be blocked by needs_review_hidden_stage and never restore visibility
    const commitRes = await commitPdsMedia(db,{plan_token:preToken,batch_id:'batch-vis-guard'},pdsActor)
    assert.equal(commitRes.status,'needs_review_hidden_stage')
    const {rows:pdsRows} = await pg.query(`SELECT id,is_visible FROM d4u_order_stage_media
      WHERE order_id=$1 AND gallery_kind='wax' ORDER BY id`,[pdsOrderId])
    assert.deepEqual(pdsRows,[{id:'OSM_PDS_1',is_visible:false},{id:'OSM_PDS_2',is_visible:false}])

    // Croper mirror replay with is_visible=true must NEVER restore a batch-hidden croper item
    await pg.query(`INSERT INTO d4u_flow_order_stage_media
      (id,source_system,source_report_id,flow_product_no,gallery_kind,media_type,media_url,is_visible,snapshot_at)
      VALUES ('OSM_CR_1','croper','cr-rep-1','CD9','casting','image','https://img.3654u.top/c365/order-media/casting/dd/'||repeat('d',64)||'.webp',true,now())`)
    await db.run(work=>work.transaction(tx=>mirrorOrderMedia(tx,['OSM_CR_1'])))
    const hideCroper = orderStageMediaVersionVisibilityResponse.parse(
      await api('/'+pdsOrderId+'/stage-media/versions/visibility',200,
        {stage_bucket:'casting',version_no:1,is_visible:false},true,'PATCH')
    )
    assert.deepEqual(hideCroper,{stage_bucket:'casting',version_no:1,is_visible:false,updated_count:1,total_count:1})
    await pg.query(`UPDATE d4u_flow_order_stage_media SET snapshot_at=now()+interval '1 minute',is_visible=true WHERE id='OSM_CR_1'`)
    await db.run(work=>work.transaction(tx=>mirrorOrderMedia(tx,['OSM_CR_1'])))
    const {rows:croperRows} = await pg.query(`SELECT is_visible FROM d4u_order_stage_media WHERE id='OSM_CR_1'`)
    assert.equal(croperRows[0].is_visible,false)

    // Soft-deleted order returns 404
    await pg.query("UPDATE d4u_order SET deleted_at=now() WHERE id=$1",[id])
    assert.equal((await batchPatch({stage_bucket:'sketch',version_no:1,is_visible:true},404)).code,'ORDER_NOT_FOUND')
  })
  await t.test('admin detail retains both visible sketch revisions and all nine images',async()=>{
    await pg.query(`INSERT INTO d4u_order(id,order_no,origin,status,title)
      VALUES ('history','CD1694','website_admin','active','Ring')`)
    await seedSketchVersions(pg,'history')
    const {order}=await api('/history',200)
    assert.equal(order.stage_media.length,9)
    assert.deepEqual(order.stage_media_groups[0].versions.map((v:any)=>[v.version_no,v.media.length]),[[2,5],[1,4]])
  })
})

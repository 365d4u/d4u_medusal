import type { Pool, PoolClient } from 'pg'
import type { TaskList, CronItem } from 'graphile-worker' with { 'resolution-mode':'import' }
import { z } from 'zod'
import { enqueueWebsiteJob, websiteTransaction } from '../../worker/enqueue'
import { PRIORITY_LOW } from '../../worker/priorities'
import { log } from '../../worker/runtime'
import { MediaHttpError, RecycleBinError, enabled, fileSchema, locateSource, pds, prefix, processor, recent, setting } from './client'
import { activeReceipt, commitStage, guard, internalFile, skipInternalFile } from './commit'
import { loadStages } from '../../modules/customer-account/pds-order-media-plan'

export function pdsCron():CronItem[] {
  if (!enabled()) return []
  return [{task:'pds.scan_recent',identifier:'pds_scan_recent',
    match:'*/'+setting('INTERVAL_MINUTES',10,59)+' * * * *',
    options:{priority:PRIORITY_LOW,queueName:'pds_scan',jobKey:'pds_scan',jobKeyMode:'preserve_run_at'}}]
}
const low = {priority:PRIORITY_LOW,jobKeyMode:'preserve_run_at' as const,maxAttempts:10}
const ref = z.object({drive:z.enum(['1070','1040']),id:z.string(),generation:z.uuid(),busyCount:z.int().nonnegative().default(0),count:z.int().nonnegative().default(0)})
type Ref = z.infer<typeof ref>
const params = (f:Ref)=>[f.drive,f.id,f.generation]
const identity = 'drive_id=$1 AND pds_file_id=$2 AND generation=$3'
export async function queueFile(tx:PoolClient, file:Ref, poll=false, delay?:{runAt:Date,maxAttempts:number}) {
  const key = file.drive+':'+file.id
  await enqueueWebsiteJob(tx,poll?'pds.poll_file':'pds.process_file',file,poll ?
    {...low,jobKey:'pds_poll:'+key,runAt:new Date(Date.now()+(file.count?8000:5000))} :
    {...low,...delay,jobKey:'pds_process:'+key,queueName:'pds_media_dispatch'})
}
async function queueCommit(tx:PoolClient,row:Record<string,any>) {
  const {order_no,stage_bucket} = row
  await enqueueWebsiteJob(tx,'pds.commit_stage',{order_no,stage_bucket},
    {...low,queueName:'pds_scan',jobKey:'pds_commit:'+order_no+':'+stage_bucket})
}

async function scan(db:Pool) {
  // Commit tasks share the scan lane so no stage is published halfway through a page.
  const drives = [...new Set((process.env.PDS_AUTO_SYNC_DRIVES || '1070,1040').split(',').map(s=>s.trim()))]
  for (const drive of drives) {
    if (!['1070','1040'].includes(drive)) throw Error()
    const start = new Date()
    const {rows:[state]} = await db.query(`INSERT INTO d4u_pds_sync_state(drive_id,status)
      VALUES ($1,'scanning') ON CONFLICT(drive_id) DO UPDATE SET status='scanning',updated_at=now(),
      committed_count=0 RETURNING last_scanned_at`,[drive])
    const since = new Date(+(state.last_scanned_at ?? start)-60000*setting('LOOKBACK_MINUTES',90))
    let scanned = 0
    try {
      const {files,truncated} = await recent(drive,since,async ({file,kind,stage,order,review,hint})=>{
        scanned++
        const queued = await websiteTransaction(db,async tx=>{
          // Lock before looking for the first receipt, including when neither file exists yet.
          await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify([order,stage,file.content_hash])])
          const {rows:[prev]} = await tx.query(`SELECT * FROM d4u_pds_media_file
            WHERE drive_id=$1 AND pds_file_id=$2 FOR UPDATE`,[drive,file.file_id])
          if (prev && prev.source_updated_at > new Date(file.updated_at)) return false
          const moved = prev && (prev.order_no!==order || prev.stage_bucket!==stage || prev.media_kind!==kind)
          if (!moved && prev?.last_error==='pds_recycle_bin' && prev.pds_sha1===file.content_hash &&
            prev.pds_revision_id===(file.revision_id ?? null) && +prev.source_updated_at===Date.parse(file.updated_at)) return false
          // Re-evaluate legacy review blocks only when the source is seen again.
          const retryReview = prev?.status==='needs_review' && [null,'shared_content','receipt_changed',
            'needs_review_capacity','needs_review_version','needs_review_rework','needs_review_hidden_stage'].includes(prev.last_error)
          if (!moved && !retryReview && prev?.pds_sha1===file.content_hash && !['skipped_ineligible','skipped_protected'].includes(prev.status)) return false
          // A converted duplicate remains terminal until the source changes.
          if (!moved && prev?.pds_sha1===file.content_hash && prev.r2_sha256 &&
            ['skipped_protected_admin_stage','same_order_duplicate'].includes(prev.last_error) &&
            prev.source_updated_at?.getTime()===Date.parse(file.updated_at)) return false
          // Shared backfill receipts can be committed without a unique stage_media_id.
          // Keep them frozen even after the first scan changes committed to needs_review.
          const published = prev && (prev.stage_media_id!=null || prev.status==='committed' || prev.committed_url!=null)
          const crossOrder = moved && prev.order_no!==order
          const state = crossOrder && published ? undefined : (await loadStages(tx,[order]))(order,stage)
          let {status,reason} = guard(state) ?? {status:'pending',reason:null}
          if (moved && ((crossOrder && published) || status!=='pending')) {
            await tx.query("UPDATE d4u_pds_media_file SET status='needs_review',last_error='source_moved',updated_at=now() WHERE generation=$1",[prev.generation])
            await queueCommit(tx,prev)
            return false
          }
          if (status==='pending' && state && !published && !state.media.some(m=>m.source_system==='website_admin')) {
            const {rows:matches} = await tx.query(`SELECT status,stage_media_id,
                r2_sha256,media_kind,committed_url,committed_stamp FROM d4u_pds_media_file
              WHERE pds_sha1=$1 AND (drive_id,pds_file_id)<>($2,$3)
                AND order_no=$4 AND stage_bucket=$5 AND status IN ('pending','processing','processed','committed')`,
              [file.content_hash,drive,file.file_id,order,stage])
            if (matches.some(r=>r.status!=='committed' || activeReceipt(state,r))) {
              if (!moved && prev?.last_error==='same_order_duplicate' && prev.pds_sha1===file.content_hash) return false
              status='skipped_ineligible'
              reason='same_order_duplicate'
            }
          }
          const {rows:[row]} = await tx.query(`INSERT INTO d4u_pds_media_file
            (drive_id,pds_file_id,order_no,stage_bucket,pds_revision_id,pds_sha1,original_name,version_hint,
             source_created_at,source_updated_at,media_kind,status,last_error)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
            ON CONFLICT(drive_id,pds_file_id) DO UPDATE SET
              stage_media_id=CASE WHEN d4u_pds_media_file.stage_bucket=$4 THEN d4u_pds_media_file.stage_media_id END,
              order_no=excluded.order_no,stage_bucket=excluded.stage_bucket,media_kind=excluded.media_kind,
              pds_revision_id=excluded.pds_revision_id,pds_sha1=excluded.pds_sha1,original_name=excluded.original_name,
              version_hint=excluded.version_hint,source_created_at=excluded.source_created_at,source_updated_at=excluded.source_updated_at,
              status=excluded.status,generation=excluded.generation,updated_at=now(),last_error=excluded.last_error,
              retries=0,processor_job_id=null,processor_slot=null,r2_key=null,r2_sha256=null,bytes=null,width=null,height=null,duration_ms=null
            WHERE d4u_pds_media_file.generation=$14
            RETURNING generation`,[drive,file.file_id,order,stage,file.revision_id,file.content_hash,file.name,review?'rework':hint,
              file.created_at,file.updated_at,kind,status,reason,prev?.generation])
          if (!row) throw Error('Concurrent PDS insert')
          if (status!=='pending') {
            if (prev && ['pending','processing'].includes(prev.status)) await queueCommit(tx,prev)
            return false
          }
          if (moved) await queueCommit(tx,prev)
          await queueFile(tx,{drive:drive as Ref['drive'],id:file.file_id,generation:row.generation,count:0,busyCount:0})
          return moved ? 'rebound' : 'queued'
        })
        if (queued==='rebound') log('pds_uncommitted_source_moved_rebind')
        return !!queued
      })
      const last = files.at(-1)
      const watermark = truncated
        ? last && new Date(Math.min(+start,Math.max(+(state.last_scanned_at ?? 0),Date.parse(last.file.updated_at))))
        : start
      await db.query(`UPDATE d4u_pds_sync_state SET status=$2,last_scanned_at=coalesce($3,last_scanned_at),
        scanned_count=$4,last_error=null,updated_at=now() WHERE drive_id=$1`,
        [drive,truncated?'capped':'idle',watermark,scanned])
    } catch {
      await db.query("UPDATE d4u_pds_sync_state SET status='failed',last_error='scan_failed',updated_at=now() WHERE drive_id=$1",[drive])
      throw Error()
    }
  }
}
const job = z.object({job_id:z.uuid(),slot:z.int().min(0).max(2),status:z.literal('running'),ok:z.literal(true)})
const artifact = z.object({sha256:z.string().regex(/^[0-9a-f]{64}$/),r2_key:z.string(),
  bytes:z.int().positive(),width:z.int().positive(),height:z.int().positive(),duration_ms:z.int().nonnegative()})
class MediaValidationError extends Error {
  constructor(readonly event:'pds_sha1_mismatch'|'pds_name_mismatch'|'pds_revision_mismatch'|'pds_download_invalid'|'pds_cf_ack_invalid') {
    super(event)
  }
}

function failureEvent(error:unknown) {
  if (error instanceof MediaValidationError) return error.event
  if (error instanceof MediaHttpError) {
    const code = [400,401,403,404,413,429,500,502,503,504].includes(error.status) ? error.status : 'other'
    return (error.stage==='cf_submit'?'pds_cf':error.stage==='cf_poll'?'pds_cf_poll':error.stage)+'_http_'+code
  }
  return 'pds_unknown_error'
}

async function deferBusy(db:Pool,f:Ref,maxAttempts:number,event:'pds_live_pool_busy_requeue'|'pds_cf_http_429_requeue') {
  // Graphile 0.18 detaches the locked job's key and inserts a fresh job.
  // Lock the generation first so we cannot replace a newer scan's job.
  const outcome = await websiteTransaction(db,async tx=>{
    const {rows:[row]} = await tx.query("SELECT order_no,stage_bucket FROM d4u_pds_media_file WHERE "+identity+" AND status='pending' FOR UPDATE",params(f))
    if (!row) return
    if (f.busyCount>=60) {
      await tx.query("UPDATE d4u_pds_media_file SET status='failed',last_error='busy_exhausted',updated_at=now() WHERE "+identity,params(f))
      await queueCommit(tx,row)
      return 'pds_busy_exhausted'
    }
    const runAt = new Date(Date.now()+15000+Math.floor(Math.random()*30001))
    await queueFile(tx,{...f,busyCount:f.busyCount+1},false,{runAt,maxAttempts})
    return event
  })
  if (outcome) log(outcome,outcome==='pds_busy_exhausted'?'error':'warning')
}

async function advance(db:Pool, f:Ref, poll:boolean, remaining:number) {
  const expected = poll?'processing':'pending'
  const args = params(f)
  const {rows:[row]} = await db.query('SELECT * FROM d4u_pds_media_file WHERE '+identity+' AND status=$4',[...args,expected])
  if (!row) return
  if (internalFile(row)) return websiteTransaction(db,async tx=>{
    if (await skipInternalFile(tx,row)) await queueCommit(tx,row)
  })
  const source = async ()=>{
    const info = await pds(f.drive,'get',{file_id:f.id})
    if (info.content_hash?.toLowerCase()!==row.pds_sha1) throw new MediaValidationError('pds_sha1_mismatch')
    if (info.name!==row.original_name) throw new MediaValidationError('pds_name_mismatch')
    if (row.pds_revision_id && info.revision_id!==row.pds_revision_id) throw new MediaValidationError('pds_revision_mismatch')
    return info
  }
  let reply
  let rework = false
  if (!poll) {
    // The named dispatch queue serializes submissions. Stop counting at the third live job.
    const live = await db.query(`SELECT 1 FROM d4u_pds_media_file WHERE status='processing'
      AND (processor_slot IS NULL OR processor_slot BETWEEN 0 AND 2) LIMIT 3`)
    if (live.rows.length===3) return deferBusy(db,f,remaining,'pds_live_pool_busy_requeue')
    await source()
    const {url} = await pds(f.drive,'get_download_url',{file_id:f.id,expire_sec:900})
    if (typeof url!=='string' || !URL.canParse(url) || new URL(url).protocol!=='https:') throw new MediaValidationError('pds_download_invalid')
    try {
      const ack = job.safeParse(await processor('/jobs',{download_url:url,stage:row.stage_bucket,media_kind:row.media_kind,
        filename:'source.'+row.original_name.split('.').pop(),key_prefix:prefix()}))
      if (!ack.success) throw new MediaValidationError('pds_cf_ack_invalid')
      reply = ack.data
    } catch (error) {
      if (error instanceof MediaHttpError && error.stage==='cf_submit' && error.status===429)
        return deferBusy(db,f,remaining,'pds_cf_http_429_requeue')
      throw error
    }
  } else {
    reply = await processor('/jobs/'+row.processor_slot+'/'+row.processor_job_id)
    if (!reply.ok || reply.job_id!==row.processor_job_id || reply.slot!==row.processor_slot) throw Error()
    if (reply.status==='completed') {
      // A manual requeue can bypass scanning. Check the live path before publishing.
      const info = await source()
      const target = !info.trashed && await locateSource(f.drive,fileSchema.parse(info))
      if (!target || target.order!==row.order_no || target.stage!==row.stage_bucket || target.kind!==row.media_kind) {
        return websiteTransaction(db,async tx=>{
          const changed = await tx.query(`UPDATE d4u_pds_media_file SET status='needs_review',last_error='source_moved',
            processor_slot=NULL,processor_job_id=NULL,updated_at=now() WHERE `+identity+" AND status='processing'",args)
          if (changed.rowCount) await queueCommit(tx,row)
        })
      }
      rework = target.review
    }
  }
  await websiteTransaction(db,async tx=>{
    if (!(await tx.query('SELECT 1 FROM d4u_pds_media_file WHERE '+identity+' AND status=$4 FOR UPDATE',[...args,expected])).rowCount) return
    if (!poll) {
      await tx.query("UPDATE d4u_pds_media_file SET status='processing',processor_job_id=$4,processor_slot=$5,updated_at=now() WHERE "+identity,
        [...args,reply.job_id,reply.slot])
      return queueFile(tx,f,true)
    }
    if (reply.status==='running' && f.count<34) return queueFile(tx,{...f,count:f.count+1},true)
    if (reply.status!=='completed') {
      const code = reply.status==='running'?'poll_timeout':reply.code==='invalid_media'?'invalid_media':'processing_failed'
      if (code==='processing_failed' && row.retries<2) {
        await tx.query("UPDATE d4u_pds_media_file SET status='pending',retries=retries+1,last_error=$4,updated_at=now() WHERE "+identity,[...args,code])
        return queueFile(tx,{...f,count:0})
      }
      await tx.query("UPDATE d4u_pds_media_file SET status='failed',last_error=$4,updated_at=now() WHERE "+identity,[...args,code])
      return queueCommit(tx,row)
    }
    const a = artifact.parse(reply.result)
    const ext = row.media_kind==='image'?'webp':'mp4'
    if (a.r2_key!==[prefix(),row.stage_bucket,a.sha256.slice(0,2),a.sha256+'.'+ext].join('/')) throw Error()
    await tx.query(`UPDATE d4u_pds_media_file SET status='processed',r2_key=$4,r2_sha256=$5,bytes=$6,
      width=$7,height=$8,duration_ms=$9,updated_at=now(),last_error=NULL,
      version_hint=CASE WHEN $10 THEN 'rework' ELSE version_hint END WHERE `+identity,
      [...args,a.r2_key,a.sha256,a.bytes,a.width,a.height,a.duration_ms,rework])
    await queueCommit(tx,row)
  })
}

export function pdsTasks(db:Pool):TaskList {
  if (!enabled()) return {}
  const tasks:TaskList = {}
  for (const name of ['scan_recent','process_file','poll_file','commit_stage']) {
    tasks['pds.'+name] = async (payload:unknown,{job})=>{
      if (!enabled()) return
      let f:Ref|undefined
      try {
        if (name==='scan_recent') return await scan(db)
        if (name==='commit_stage') return await commitStage(db,payload)
        f = ref.parse(payload)
        // A new Graphile job starts at zero. Carry forward prior failures, excluding this busy attempt.
        await advance(db,f,name==='poll_file',job.max_attempts-job.attempts+1)
      } catch (error) {
        if (f && error instanceof RecycleBinError) {
          const args = params(f)
          return websiteTransaction(db,async tx=>{
            const {rows:[row]} = await tx.query(`UPDATE d4u_pds_media_file SET status='skipped_ineligible',
              last_error='pds_recycle_bin',processor_slot=null,processor_job_id=null,updated_at=now()
              WHERE `+identity+" AND status='pending' RETURNING order_no,stage_bucket",args)
            if (row) await queueCommit(tx,row)
          })
        }
        log(!f && (name==='process_file' || name==='poll_file')?'pds_payload_invalid':failureEvent(error),'error')
        if (f && job.attempts>=job.max_attempts) {
          const args = params(f)
          await websiteTransaction(db,async tx=>{
            const {rows:[row]} = await tx.query(`UPDATE d4u_pds_media_file SET status='failed',
              last_error=$5,updated_at=now() WHERE `+identity+' AND status=$4 RETURNING order_no,stage_bucket',
              [...args,name==='poll_file'?'processing':'pending',
                failureEvent(error)==='pds_download_http_403'?'download_forbidden':'remote_failed'])
            if (row) await queueCommit(tx,row)
          }).catch(()=>log('pds_terminal_write_failed','error'))
        }
        throw Error('PDS task failed')
      }
    }
  }
  return tasks
}

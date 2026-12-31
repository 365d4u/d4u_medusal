import { createHash, randomBytes } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { AccountError } from '../../modules/customer-account/errors'
import { z } from 'zod'
import { orderStageMediaMaxBytes, orderStageMediaOrigin, ORDER_STAGE_MEDIA_BUCKETS, orderStageMediaKey } from '../../shared/contracts'
import { decide, loadStages, planRequest, workerProtection, type StageState } from '../../modules/customer-account/pds-order-media-plan'
import { allocateVersions, reworkNote, stageDigests } from './versioning'
import { verifyStageUpload } from '../order-stage-media-upload'
import { pdsMime, pdsStorage } from '../pds-order-media-storage'
import { classify } from './classifier'
import { websiteTransaction } from '../../worker/enqueue'

// A deleted or replaced gallery item must not be replayed as a new candidate.
// Shared backfill receipts have no ID and need both the canonical URL and exact stamp.
export function activeReceipt(state:StageState,row:Record<string,any>) {
  if (row.status!=='committed' || !row.r2_sha256) return false
  const url = orderStageMediaOrigin+'/'+orderStageMediaKey({stage_bucket:state.stage,
    content_sha256:row.r2_sha256,content_type:pdsMime(row.media_kind)})
  return state.media.some(m=>m.order_id===state.order.id && m.order_no===state.order.order_no &&
    m.source_system==='pds_order_media' && m.is_visible && m.media_url===url &&
    (row.stage_media_id ? m.id===row.stage_media_id :
      row.committed_url===url && m.updated_at===row.committed_stamp))
}

export function guard(state:StageState|undefined) {
  if (!state) return {status:'skipped_ineligible',reason:'stage_guard'}
  const reason = workerProtection(state)
  if (reason==='skipped_existing_other_source' && state.media.some(m=>m.source_system==='legacy_shipping_media'))
    return {status:'skipped_protected',reason:'legacy_shipping_media'}
  if (reason) return {status:'skipped_protected',reason}
}
const newId = (prefix:string)=>prefix+'_'+randomBytes(16).toString('hex').toUpperCase()
const stageRef = z.object({order_no:z.string(),stage_bucket:z.enum(ORDER_STAGE_MEDIA_BUCKETS)})
const rowsSql = `SELECT * FROM d4u_pds_media_file WHERE order_no=$1 AND stage_bucket=$2
  ORDER BY source_created_at,pds_file_id`
const ready = (r:Record<string,any>)=>r.status==='processed'

// Historical rows retain the basename only. Recheck exclusions without requiring
// a stage match, since the original folder may have supplied the stage.
export function internalFile(row:Record<string,any>) {
  return classify(row.order_no,row.original_name).reason==='internal_factory_file'
}

export async function skipInternalFile(db:Pool|PoolClient,row:Record<string,any>) {
  const result = await db.query(`UPDATE d4u_pds_media_file SET status='skipped_ineligible',
    last_error='internal_factory_file',processor_slot=NULL,processor_job_id=NULL,updated_at=now()
    WHERE drive_id=$1 AND pds_file_id=$2 AND generation=$3 AND status=$4`,
    [row.drive_id,row.pds_file_id,row.generation,row.status])
  return result.rowCount
}

async function excludeInternalFiles(db:Pool|PoolClient,rows:Record<string,any>[]) {
  for (const row of rows) {
    if (['pending','processing','processed'].includes(row.status) && internalFile(row)) {
      await skipInternalFile(db,row)
      row.status='skipped_ineligible'
    }
  }
}

export async function commitStage(db:Pool, payload:unknown) {
  const {order_no,stage_bucket:stage} = stageRef.parse(payload)
  const args = [order_no,stage]
  const {rows} = await db.query(rowsSql,args)
  await excludeInternalFiles(db,rows)
  if (rows.some(r=>['pending','processing'].includes(r.status))) return
  const verified = new Set<string>()
  // HEAD only. Never use verifyPdsObject's GET fallback on the application server.
  for (const row of rows.filter(ready)) {
    const {r2_key,media_kind:media_type,r2_sha256:content_sha256} = row
    if (Number(row.bytes)>orderStageMediaMaxBytes[media_type as 'image'|'video']) {
      await db.query("UPDATE d4u_pds_media_file SET status='needs_review',last_error='output_too_large' WHERE generation=$1 AND status='processed'",[row.generation])
      continue
    }
    const invalid = ()=>db.query("UPDATE d4u_pds_media_file SET status='needs_review',last_error='invalid_candidate',updated_at=now() WHERE generation=$1 AND status='processed'",[row.generation])
    if (!r2_key || !/^[a-f0-9]{64}$/.test(content_sha256)) {
      await invalid()
      continue
    }
    if (r2_key.startsWith('c365/order-media-poc/')) {
      await db.query("UPDATE d4u_pds_media_file SET status='needs_review',last_error='poc_only' WHERE generation=$1 AND status='processed'",[row.generation])
      continue
    }
    const key = orderStageMediaKey({stage_bucket:stage,content_sha256,content_type:pdsMime(media_type)})
    if (key!==r2_key) {
      await invalid()
      continue
    }
    try {
      const {bytes,mime} = await verifyStageUpload({stage_bucket:stage,media_type,version_no:1,
        media_url:orderStageMediaOrigin+'/'+key,r2_key,is_visible:true},pdsStorage.head)
      if (bytes!==Number(row.bytes) || mime!==pdsMime(media_type)) {
        await invalid()
        continue
      }
    } catch (error) {
      if (!(error instanceof AccountError && error.status===409)) throw error
      await invalid()
      continue
    }
    verified.add(row.generation)
  }
  if (!verified.size) return
  await websiteTransaction(db,tx=>commitVerified(tx,{order_no,stage_bucket:stage},verified,'live'))
}

// Caller owns the transaction. Backfill receipts are verified from the signed job's
// completed response and must never advance the live scanner's counters.
export async function commitVerified(tx:PoolClient, ref:z.infer<typeof stageRef>, verified:Set<string>, mode:'live'|'backfill') {
    const {order_no,stage_bucket:stage} = ref
    const args = [order_no,stage]
    await tx.query('SELECT id FROM d4u_order WHERE upper(btrim(order_no))=$1 ORDER BY id FOR UPDATE',[order_no])
    const {rows:all} = await tx.query(rowsSql+' FOR UPDATE',args)
    await excludeInternalFiles(tx,all)
    const processed = all.filter(ready)
    if (!processed.length || processed.some(r=>!verified.has(r.generation))) return
    // Every successful poll schedules another commit. Wait for sibling views to avoid splitting revisions.
    if (all.some(r=>['pending','processing'].includes(r.status))) return
    const state = (await loadStages(tx,[order_no]))(order_no,stage)
    const stop = async (reason:string, status='needs_review')=>{
      await tx.query(`UPDATE d4u_pds_media_file SET status=$3,last_error=$4,updated_at=now()
        WHERE order_no=$1 AND stage_bucket=$2 AND status='processed'`,[...args,status,reason])
    }
    const blocked = guard(state)
    if (blocked) return stop(blocked.reason,blocked.status)
    if (!state) return
    const order = state.order.id
    const digests = stageDigests(state)
    const admin = state.media.some(m=>m.source_system==='website_admin')
    // Even an orphaned receipt remembers the last published URL. Never recreate
    // a deleted object on a replay or when a different source converts identically.
    const deleted = new Set(all.filter(r=>r.committed_url && !state.media.some(m=>m.media_url===r.committed_url))
      .map(r=>r.committed_url))
    const {rows:removed} = await tx.query(`SELECT safe_summary_json->>'deleted_digest' AS digest
      FROM d4u_staff_audit_log WHERE resource_type='unified-orders' AND resource_id=$1
      AND http_method='DELETE' AND route_template='/admin/unified-orders/:id/stage-media/:mediaId'
      AND outcome='success' AND safe_summary_json->>'stage_bucket'=$2`,[order,stage])
    const deletedDigests = new Set(removed.map(r=>r.digest))
    const {rows:links} = await tx.query('SELECT id,order_id,gallery_kind FROM d4u_order_stage_media WHERE id=ANY($1::text[])',
      [processed.map(f=>f.stage_media_id).filter(Boolean)])
    const candidate = (r:Record<string,any>)=>({
      order_no,stage,media_type:r.media_kind,content_sha256:r.r2_sha256,byte_size:Number(r.bytes),
      width:r.width,height:r.height,version_hint:r.version_hint,source_file_id:r.pds_file_id,
      source_revision_id:r.pds_revision_id,source_sha1:r.pds_sha1,
      source_created_at:r.source_created_at?.toISOString(),source_updated_at:r.source_updated_at?.toISOString()
    })
    const converted = new Set<string>()
    const candidates:Parameters<typeof decide>[1] = []
    const covered = new Set(all.filter(r=>activeReceipt(state,r)).map(r=>r.pds_sha1))
    const files:typeof processed = []
    // Linked overwrites take precedence over unlinked duplicates already in the queue.
    for (const f of [...processed].sort((a,b)=>Number(!!b.stage_media_id)-Number(!!a.stage_media_id))) {
      const link = links.find(m=>m.id===f.stage_media_id)
      const old = state.media.find(m=>m.id===f.stage_media_id)
      const badLink = (link && (link.order_id!==order || link.gallery_kind!==stage || old?.order_no!==order_no)) ||
        (f.stage_media_id && !old && !f.committed_url)
      const parsed = planRequest.safeParse({items:[candidate(f)]})
      if (badLink || !parsed.success || f.r2_key!==orderStageMediaKey({stage_bucket:stage,
        content_sha256:f.r2_sha256,content_type:pdsMime(f.media_kind)})) {
        f.status='needs_review'
        await tx.query("UPDATE d4u_pds_media_file SET status='needs_review',last_error=$2,updated_at=now() WHERE generation=$1",
          [f.generation,badLink?'needs_review_ownership':'invalid_candidate'])
        continue
      }
      const sameBatch = mode==='live' && converted.has(f.r2_sha256)
      const existing = digests.has(f.r2_sha256)
      const protectedFile = admin && (existing || sameBatch)
      // An unlinked source can still register a visible historical PDS import.
      const cannotBind = f.stage_media_id || state.media.some(m=>!m.is_visible)
      const sameSource = !f.stage_media_id && !f.committed_url && covered.has(f.pds_sha1)
      const removedBefore = deletedDigests.has(f.r2_sha256) || deleted.has(orderStageMediaOrigin+'/'+f.r2_key)
      if (removedBefore || protectedFile || sameBatch || sameSource || (existing && cannotBind)) {
        f.status = protectedFile ? 'skipped_protected' : 'skipped_ineligible'
        await tx.query('UPDATE d4u_pds_media_file SET status=$2,last_error=$3,updated_at=now() WHERE generation=$1',
          [f.generation,f.status,protectedFile?'skipped_protected_admin_stage':'same_order_duplicate'])
        continue
      }
      candidates.push(parsed.data.items[0])
      converted.add(f.r2_sha256)
      files.push(f)
      covered.add(f.pds_sha1)
    }
    if (!files.length) return
    const targets = new Map<string,string>()
    // Never remove a legacy gallery on a partial import. Keep it intact and
    // publish the good siblings separately, using the same rules as a frozen version.
    const preserveLegacy = all.some(f=>['failed','needs_review'].includes(f.status))
    const basis = preserveLegacy ? {...state,media:state.media.map(m=>
      m.source_system==='croper' ? {...m,is_visible:false} : m)} : state
    const allocation = allocateVersions(basis,all,files)
    for (const f of files) {
      if (allocation.replacements.has(f.stage_media_id)) targets.set(f.stage_media_id,orderStageMediaOrigin+'/'+f.r2_key)
    }
    // Shared receipts for a URL being replaced also cease to be active in this projection.
    const projected = {...basis,media:basis.media.map(m=>({...m,media_url:targets.get(m.id) ?? m.media_url}))}
    // Project overwrites as retained files for capacity, timestamp and revision checks.
    const {plan,status} = decide(projected,candidates,'pds_worker',allocation.versions)
    if (!plan && status!=='already_committed') return stop(status)
    if (plan?.replace_ids.length) {
      const removed = await tx.query(`DELETE FROM d4u_order_stage_media WHERE order_id=$1 AND gallery_kind=$2
        AND source_system='croper' AND is_visible AND id=ANY($3::text[])`,[order,stage,plan.replace_ids])
      if (removed.rowCount!==plan.replace_ids.length) throw Error('Stage changed')
    }
    for (const [id,url] of targets) {
      const old = state.media.find(m=>m.id===id)!
      const report = createHash('sha256').update(JSON.stringify([order,stage,old.version_no,url.slice(orderStageMediaOrigin.length+1)])).digest('hex')
      const updated = await tx.query(`UPDATE d4u_order_stage_media SET media_url=$2,source_report_id=$3,updated_at=clock_timestamp()
        WHERE id=$1 AND source_system='pds_order_media' AND is_visible AND media_url=$4 AND extract(epoch FROM updated_at)::text=$5`,
        [id,url,report,old.media_url,old.updated_at])
      if (updated.rowCount!==1) throw Error('Stage changed')
    }
    for (const item of plan?.items ?? []) {
      const v = item.version_no
      await tx.query(`INSERT INTO d4u_order_stage_version(id,order_id,stage_bucket,version_no,created_by,revision_note)
        VALUES($1,$2,$3,$4,'pds_worker',$5) ON CONFLICT(order_id,stage_bucket,version_no) DO NOTHING`,[newId('OSV'),order,stage,v,allocation.rework.has(v)?reworkNote:null])
      await tx.query(`INSERT INTO d4u_order_stage_media(id,order_id,order_no,gallery_kind,version_no,stage_version_id,
        source_system,source_report_id,media_type,media_role,media_url,captured_at,snapshot_at,is_visible,sort_order)
        SELECT $1,$2,$3,$4,$5,v.id,'pds_order_media',$6,$7,$8,$9,$10,now(),true,
          (SELECT coalesce(max(sort_order),-1)+1 FROM d4u_order_stage_media WHERE order_id=$2 AND gallery_kind=$4 AND version_no=$5)
        FROM d4u_order_stage_version v WHERE order_id=$2 AND stage_bucket=$4 AND version_no=$5`,
        [newId('OSM'),order,order_no,stage,v,item.source_report_id,item.media_type,
          item.media_type==='video'?'video':'orig',orderStageMediaOrigin+'/'+item.r2_key,item.source_updated_at ?? item.source_created_at])
    }
    for (const f of files) {
      const url = orderStageMediaOrigin+'/'+f.r2_key
      const {rows:receipts} = await tx.query(`SELECT id,extract(epoch FROM updated_at)::text stamp FROM d4u_order_stage_media
        WHERE order_id=$1 AND gallery_kind=$2 AND media_url=$3 AND source_system='pds_order_media' AND is_visible`,[order,stage,url])
      const receipt = receipts[0]
      // Only one source may own in-place overwrites. Preserve a duplicate's URL
      // and timestamp for idempotency without assigning the unique FK twice.
      const shared = receipts.length===1 && (await tx.query(
        'SELECT 1 FROM d4u_pds_media_file WHERE stage_media_id=$1 AND generation<>$2',
        [receipt.id,f.generation])).rowCount
      if (receipts.length!==1 || (shared && f.stage_media_id)) {
        await tx.query("UPDATE d4u_pds_media_file SET status='needs_review',last_error='receipt_changed',updated_at=now() WHERE generation=$1",[f.generation])
        continue
      }
      if (shared && mode==='live') {
        await tx.query("UPDATE d4u_pds_media_file SET status='skipped_ineligible',last_error='same_order_duplicate',updated_at=now() WHERE generation=$1",[f.generation])
        continue
      }
      await tx.query(`UPDATE d4u_pds_media_file SET status='committed',stage_media_id=$2,committed_url=$3,
        committed_stamp=$4,updated_at=now(),last_error=null WHERE generation=$1`,[f.generation,shared?null:receipt.id,url,receipt.stamp])
      if (mode==='live') await tx.query('UPDATE d4u_pds_sync_state SET committed_count=committed_count+1 WHERE drive_id=$1',[f.drive_id])
    }
}

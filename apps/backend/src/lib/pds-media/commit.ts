import { createHash, randomBytes } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { orderStageMediaMaxBytes, orderStageMediaOrigin, ORDER_STAGE_MEDIA_BUCKETS, orderStageMediaKey } from '../../shared/contracts'
import { decide, loadStages, planRequest, workerProtection, type StageState } from '../../modules/customer-account/pds-order-media-plan'
import { adminLatestAt, allocateVersions, deletedRevision, protectedByAdmin, stageDigests } from './versioning'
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

export function guard(state:StageState|undefined, source?:Date|null) {
  if (!state) return {status:'skipped_ineligible',reason:'stage_guard'}
  if (source!==undefined && protectedByAdmin(state,source))
    return {status:'skipped_protected',reason:'skipped_protected_admin_stage'}
  const reason = workerProtection(state)
  if (reason==='needs_review_hidden_stage') return {status:'needs_review',reason}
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
    if (r2_key.startsWith('c365/order-media-poc/')) {
      await db.query("UPDATE d4u_pds_media_file SET status='needs_review',last_error='poc_only' WHERE generation=$1 AND status='processed'",[row.generation])
      continue
    }
    const key = orderStageMediaKey({stage_bucket:stage,content_sha256,content_type:pdsMime(media_type)})
    if (key!==r2_key) throw Error('Invalid PDS object')
    const {bytes,mime} = await verifyStageUpload({stage_bucket:stage,media_type,version_no:1,
      media_url:orderStageMediaOrigin+'/'+key,r2_key,is_visible:true},pdsStorage.head)
    if (bytes!==Number(row.bytes) || mime!==pdsMime(media_type)) throw Error('Invalid PDS object')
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
    // Order locks cannot serialize two different orders publishing the same content.
    // Acquire all content locks in one stable order before checking either fingerprint.
    const urls = processed.map(f=>orderStageMediaOrigin+'/'+f.r2_key)
    const hashes = processed.map(f=>f.pds_sha1)
    await tx.query(`SELECT pg_advisory_xact_lock(k) FROM (
      SELECT DISTINCT hashtextextended(value,1) k FROM unnest($1::text[]) AS t(value) ORDER BY k
    ) locks`,[[...urls,...hashes]])
    const {rows:conflicts} = await tx.query(`SELECT pds_sha1,committed_url AS url FROM d4u_pds_media_file
        WHERE order_no<>$1 AND status='committed' AND (pds_sha1=ANY($2::text[]) OR committed_url=ANY($3::text[]))
      UNION ALL SELECT NULL,media_url FROM d4u_order_stage_media
        WHERE order_id IS DISTINCT FROM $4 AND media_url=ANY($3::text[])`,[order_no,hashes,urls,order])
    const digests = stageDigests(state)
    const admin = adminLatestAt(state)!==-Infinity
    const converted = new Set<string>()
    const covered = new Set(all.filter(r=>activeReceipt(state,r)).map(r=>r.pds_sha1))
    const files:typeof processed = []
    // Linked overwrites take precedence over unlinked duplicates already in the queue.
    for (const f of [...processed].sort((a,b)=>Number(!!b.stage_media_id)-Number(!!a.stage_media_id))) {
      const shared = conflicts.some(c=>c.pds_sha1===f.pds_sha1 || c.url===orderStageMediaOrigin+'/'+f.r2_key)
      const sameBatch = mode==='live' && converted.has(f.r2_sha256)
      const existing = digests.has(f.r2_sha256)
      const protectedFile = protectedByAdmin(state,f.source_updated_at) || (admin && (existing || sameBatch))
      // An unlinked source can still register a visible historical PDS import.
      const cannotBind = f.stage_media_id || state.media.some(m=>!m.is_visible)
      if (protectedFile || sameBatch || (existing && cannotBind)) {
        f.status = protectedFile ? 'skipped_protected' : 'skipped_ineligible'
        await tx.query('UPDATE d4u_pds_media_file SET status=$2,last_error=$3,updated_at=now() WHERE generation=$1',
          [f.generation,f.status,protectedFile?'skipped_protected_admin_stage':'same_order_duplicate'])
        continue
      }
      if (shared || (!f.stage_media_id && !f.committed_url && covered.has(f.pds_sha1))) {
        f.status = shared ? 'needs_review' : 'skipped_ineligible'
        await tx.query('UPDATE d4u_pds_media_file SET status=$2,last_error=$3,updated_at=now() WHERE generation=$1',
          [f.generation,f.status,shared?'shared_content':'same_order_duplicate'])
        continue
      }
      converted.add(f.r2_sha256)
      files.push(f)
      covered.add(f.pds_sha1)
    }
    if (!files.length) return
    const targets = new Map<string,string>()
    const allocation = allocateVersions(state,all,files)
    if (!allocation) return stop('needs_review_version')
    // Only a late revision verified while scanning may lack its original row.
    for (const f of files) {
      const url = orderStageMediaOrigin+'/'+f.r2_key
      if (!f.stage_media_id) continue
      const old = state.media.find(m=>m.id===f.stage_media_id)
      if (!old && mode==='live' && f.last_error===deletedRevision && f.committed_url && f.committed_stamp &&
        f.committed_url!==url && allocation.versions.has(f.r2_sha256)) continue
      if (!old || old.order_id!==order || old.order_no!==order_no || old.source_system!=='pds_order_media' ||
        old.media_url!==f.committed_url || old.updated_at!==f.committed_stamp || old.media_type!==f.media_kind ||
        !old.is_visible || state.media.some(m=>m.id!==old.id && m.media_url===url) ||
        [...targets.values()].includes(url)) return stop('receipt_changed')
      if (allocation.replacements.has(old.id)) targets.set(old.id,url)
    }
    // Shared receipts for a URL being replaced also cease to be active in this projection.
    const projected = {...state,media:state.media.map(m=>({...m,media_url:targets.get(m.id) ?? m.media_url}))}
    // Older labelled drafts must not make a later unlabelled overwrite look
    // like an inverted first draft. Only compare ranks when the batch asserts one.
    const checkRanks = files.some(f=>f.version_hint)
    const candidates = all.filter(r=>ready(r) || (checkRanks && activeReceipt(projected,r)))
    const parsed = planRequest.safeParse({items:candidates.map(r=>({
      order_no,stage,media_type:r.media_kind,content_sha256:r.r2_sha256,byte_size:Number(r.bytes),
      width:r.width,height:r.height,version_hint:r.version_hint,source_file_id:r.pds_file_id,
      source_revision_id:r.pds_revision_id,source_sha1:r.pds_sha1,
      source_created_at:r.source_created_at?.toISOString(),source_updated_at:r.source_updated_at?.toISOString()
    }))})
    if (!parsed.success) return stop('invalid_candidate')
    // Project overwrites as retained files for capacity, timestamp and revision checks.
    const {plan,status} = decide(projected,parsed.data.items,'pds_worker',allocation.versions)
    if (!plan && status!=='already_committed') return stop(status)
    if (plan?.items.some(item=>!files.some(f=>!targets.has(f.stage_media_id) && f.r2_key===item.r2_key)))
      return stop('receipt_changed')
    if (plan?.replace_ids.length) {
      if (all.some(f=>['failed','needs_review'].includes(f.status))) return stop('incomplete_replacement')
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
      await tx.query(`INSERT INTO d4u_order_stage_version(id,order_id,stage_bucket,version_no,created_by)
        VALUES($1,$2,$3,$4,'pds_worker') ON CONFLICT(order_id,stage_bucket,version_no) DO NOTHING`,[newId('OSV'),order,stage,v])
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
      if (receipts.length!==1 || (shared && (mode==='live' || f.stage_media_id))) {
        await tx.query("UPDATE d4u_pds_media_file SET status='needs_review',last_error='shared_content',updated_at=now() WHERE generation=$1",[f.generation])
        continue
      }
      await tx.query(`UPDATE d4u_pds_media_file SET status='committed',stage_media_id=$2,committed_url=$3,
        committed_stamp=$4,updated_at=now(),last_error=null WHERE generation=$1`,[f.generation,shared?null:receipt.id,url,receipt.stamp])
      if (mode==='live') await tx.query('UPDATE d4u_pds_sync_state SET committed_count=committed_count+1 WHERE drive_id=$1',[f.drive_id])
    }
}

import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { decide, loadStages, protection, snapshot } from '../../modules/customer-account/pds-order-media-plan'
import { orderStageMediaKey, orderStageMediaMaxBytes, type OrderStageMediaBucket } from '../../shared/contracts'
import { websiteTransaction } from '../../worker/enqueue'
import { classify, mediaType, orderNumber, skipFinishedFolder } from './classifier'
import { fileSchema, pds, prefix, processor } from './client'
import { activeReceipt, commitVerified } from './commit'
import { pdsMime } from '../pds-order-media-storage'

type Kind = 'stages'|'finished'
type Source = {
  drive:string, order:string, stage:OrderStageMediaBucket, kind:'image'|'video',
  file:z.infer<typeof fileSchema>, hint:string|null, review:boolean
}
type Options = {months:string[], kinds:Kind[], concurrency:number, limitOrders?:number, recover?:string, apply:boolean}
// The CLI must call this export before recovery so an older build cannot silently run a whole month.
export function parseStandardRecovery(value:string) {
  const [order,stage,...rest] = value.split(':')
  if (rest.length || orderNumber(order)!==order || !['sketch','cad','wax','casting'].includes(stage)) throw Error('Invalid recovery target')
  return value
}

type Pause = (ms:number)=>Promise<void>
type Log = (data:Record<string,unknown>)=>void

async function retry<T>(call:()=>Promise<T>,pause:Pause) {
  for (let i=0;;i++) {
    try { return await call() }
    catch (err) {
      if (i>=6 || ![429,502,503].includes(err?.status)) throw err
      await pause(500*2**i + Math.floor(Math.random()*250))
    }
  }
}

async function parallel<T>(items:T[],n:number,work:(item:T)=>Promise<void>) {
  let next = 0
  await Promise.all(Array.from({length:Math.min(items.length,n)},async()=>{
    while (next<items.length) await work(items[next++])
  }))
}

const entry = z.object({name:z.string().min(1).regex(/^[^/\\]+$/),file_id:z.string().regex(/^[\w-]{1,128}$/),
  type:z.enum(['folder','file']),drive_id:z.string().optional(),parent_file_id:z.string().optional()}).passthrough()
const pageSchema = z.object({items:z.array(entry),next_marker:z.string().nullish()})
const months = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ')

async function scan(month:string,kind:Kind,selected:Set<string>,limit:number,pause:Pause,recover?:string) {
  const finished = kind==='finished'
  const drive = finished?'1040':'1070'
  const [year,mm] = month.split('-')
  async function list(parent_file_id:string) {
    const items:z.infer<typeof entry>[] = []
    const seen = new Set<string>()
    let marker = ''
    do {
      if (seen.has(marker)) throw Error('Repeated marker')
      seen.add(marker)
      const page = pageSchema.parse(await retry(()=>pds(drive,'list',{parent_file_id,marker,
        limit:200,order_by:'name',order_direction:'ASC'}),pause))
      for (const row of page.items) {
        if (row.trashed===true) continue
        if ((row.drive_id && row.drive_id!==drive) || (row.parent_file_id && row.parent_file_id!==parent_file_id))
          throw Error('Invalid path')
        items.push(row)
      }
      marker = page.next_marker || ''
    } while (marker)
    return items
  }
  let parent = 'root'
  const suffix = '月'+months[Number(mm)-1]
  const path = finished ? [['B每日出货-Daily finished products'],[year],[year+mm]]
    : [[year+'年'],[mm+suffix,Number(mm)+suffix]]
  for (const names of path) {
    const matches = (await list(parent)).filter(row=>row.type==='folder' && names.includes(row.name))
    if (matches.length!==1) throw Error('Missing or ambiguous month')
    parent = matches[0].file_id
  }
  const files = new Map<string,Source>()
  const visited = new Set<string>()
  type Folder = {id:string,dirs:string[],order?:string,review?:boolean}
  let folders:Folder[] = [{id:parent,dirs:[]}]
  for (let depth=0;folders.length;depth++) {
    if (depth>32) throw Error('Invalid path')
    const next:Folder[] = []
    await parallel(folders,6,async ({id,dirs,order,review})=>{
      if (visited.has(id)) throw Error('Repeated folder')
      visited.add(id)
      for (const row of await list(id)) {
        const {name,file_id} = row
        if (!order) {
          if (row.type!=='folder') continue
          const no = orderNumber(name)
          if (!no) {
            if (finished && depth===0) next.push({id:file_id,dirs:[]})
            continue
          }
          if (finished && !/^CD\d{2,4}[A-Z]{3}\d{3,6}$/.test(no)) continue
          if (recover && !recover.startsWith(no+':')) continue
          if (!selected.has(no) && selected.size>=limit) continue
          selected.add(no)
          next.push({id:file_id,order:no,dirs:[],review:finished && /返|重做|补发|rework/i.test(name)})
          continue
        }
        if (row.type==='folder') {
          if (!skipFinishedFolder(name)) next.push({id:file_id,order,dirs:[...dirs,name],review})
          continue
        }
        const media = mediaType(name)
        const result = classify(order,[...dirs,name].join('/'))
        if (!media || ['blocked','archived_subdir'].includes(result.decision)) continue
        if (finished ? !/\.(jpe?g|png|webp|heic|mp4|mov)$/i.test(name)
          : result.decision!=='include' || result.stage==='finished') continue
        const file = fileSchema.parse(row)
        if (files.has(file_id)) throw Error('Repeated source')
        if (recover && order+':'+result.stage!==recover) continue
        files.set(file_id,{drive,order,file,kind:media,review:!!review,hint:finished?null:result.version_hint,
          stage:(finished?'finished':result.stage) as OrderStageMediaBucket})
      }
    })
    folders = next
  }
  return [...files.values()]
}

const ack = z.object({ok:z.literal(true),job_id:z.uuid(),slot:z.int().min(3).max(15),status:z.literal('running')})
const artifact = z.object({sha256:z.string().regex(/^[0-9a-f]{64}$/),r2_key:z.string(),
  bytes:z.int().positive(),width:z.int().positive(),height:z.int().positive(),duration_ms:z.int().nonnegative()})
type Output = z.infer<typeof artifact>
async function processFile({drive,file,stage,kind}:Source,pause:Pause) {
  const {file_id} = file
  const check = async()=>{
    const current = await retry(()=>pds(drive,'get',{file_id}),pause)
    if (current.content_hash?.toLowerCase()!==file.content_hash || current.name!==file.name ||
      current.parent_file_id!==file.parent_file_id || (file.revision_id && current.revision_id!==file.revision_id))
      throw Error('Source changed')
  }
  await check()
  const {url} = await retry(()=>pds(drive,'get_download_url',{file_id,expire_sec:900}),pause)
  if (typeof url!=='string' || new URL(url).protocol!=='https:') throw Error('Invalid source')
  const {slot,job_id} = ack.parse(await retry(()=>processor('/jobs',{pool:'backfill',stage,
    media_kind:kind,download_url:url,key_prefix:prefix(),filename:'source.'+file.name.split('.').pop()}),pause))
  for (let i=0;i<90;i++) {
    await pause(i<3?2000:5000)
    const reply = await retry(()=>processor('/jobs/'+slot+'/'+job_id),pause)
    if (!reply.ok || reply.job_id!==job_id || reply.slot!==slot) throw Error('Invalid receipt')
    if (reply.status==='running') continue
    if (reply.status!=='completed') throw Error('Processing failed')
    const output = artifact.parse(reply.result)
    if (output.bytes>orderStageMediaMaxBytes[kind] || output.r2_key!==orderStageMediaKey({
      stage_bucket:stage,content_sha256:output.sha256,content_type:pdsMime(kind)})) throw Error('Invalid artifact')
    await check()
    return output
  }
  throw Error('Poll timeout')
}

type Receipt = {
  drive_id:string,pds_file_id:string,pds_sha1:string,order_no:string,stage_bucket:string,
  media_kind:'image'|'video',status:string,last_error:string|null,stage_media_id:string|null,committed_url:string|null,
  committed_stamp:string|null,generation:string,source_created_at:Date|null,source_updated_at:Date|null,
  version_hint:string|null,r2_sha256:string|null,bytes:string|null
}

// Before scan reasons were recorded, an ineligible scan left last_error NULL.
export function isStandardRecoveryReceipt(row:Pick<Receipt,'drive_id'|'status'|'last_error'|'stage_media_id'|'committed_url'>) {
  return row.drive_id==='1070' && row.status==='skipped_ineligible' &&
    (row.last_error===null || row.last_error==='stage_guard') &&
    row.stage_media_id===null && row.committed_url===null
}

// A failed live overwrite can clear the output while retaining its published link.
function retainedDigest(row:Receipt) {
  if (row.r2_sha256 && /^[a-f0-9]{64}$/.test(row.r2_sha256)) return row.r2_sha256
  return row.committed_url?.match(/\/([a-f0-9]{64})\.(?:webp|mp4)$/)?.[1]
}

function groupBy<T>(items:T[],key:(item:T)=>string) {
  const groups = new Map<string,T[]>()
  for (const item of items) {
    const id = key(item)
    if (!groups.has(id)) groups.set(id,[])
    groups.get(id)!.push(item)
  }
  return groups
}
const key = ({order,stage}:Source)=>order+':'+stage

// One set of queries per month, repeated for just one stage under the order lock.
async function inspect(db:Pool|PoolClient,files:Source[],lock=false,recover?:string) {
  const numbers = [...new Set(files.map(f=>f.order))]
  const lookup = await loadStages(db,numbers)
  const {rows} = await db.query<Receipt>(`SELECT drive_id,pds_file_id,pds_sha1,order_no,stage_bucket,
    media_kind,status,last_error,stage_media_id,committed_url,committed_stamp,generation,source_created_at,
    source_updated_at,version_hint,r2_sha256,bytes FROM d4u_pds_media_file
    WHERE order_no=ANY($1::text[]) OR pds_file_id=ANY($2::text[])
    ORDER BY drive_id,pds_file_id`+(lock?' FOR UPDATE':''),[numbers,files.map(f=>f.file.file_id)])
  const identities = new Map(rows.map(r=>[r.drive_id+':'+r.pds_file_id,r]))
  const stages = groupBy(rows,r=>r.order_no+':'+r.stage_bucket)
  return (group:Source[])=>{
    const {order,stage} = group[0]
    const state = lookup(order,stage)
    const skip = (reason:string)=>({reason,pending:[] as Source[],stamp:''})
    if (!state || (recover && (state.order.fulfillment_mode!=='standard' || key(group[0])!==recover))) return skip('ineligible_order')
    const guard = protection(state)
    if (guard==='skipped_existing_other_source' && stage==='finished' &&
      state.media.some(m=>m.source_system==='legacy_shipping_media')) return skip('skipped_existing_legacy_media')
    if (guard) return skip(guard)
    if (group.some(f=>f.review)) return skip('needs_review_rework')
    const prior = stages.get(key(group[0])) ?? []
    if (prior.some(r=>['pending','processing','processed'].includes(r.status))) return skip('live_in_progress')
    const active = prior.filter(r=>activeReceipt(state,r))
    const covered = new Set(active.map(r=>r.pds_sha1))
    const pending:Source[] = []
    for (const f of group) {
      const row = identities.get(f.drive+':'+f.file.file_id)
      if (!row && covered.has(f.file.content_hash)) continue
      if (row) {
        if (row.order_no!==order || row.stage_bucket!==stage || row.media_kind!==f.kind ||
          (row.source_updated_at && row.source_updated_at>new Date(f.file.updated_at))) return skip('needs_review_version')
        // Do not resurrect a deleted item just because its unchanged source still exists.
        if (row.status==='committed' && row.pds_sha1===f.file.content_hash) continue
        if (!row.stage_media_id && !row.committed_url && covered.has(f.file.content_hash)) continue
        if (row.stage_media_id && !state.media.some(m=>m.id===row.stage_media_id && m.media_url===row.committed_url &&
          m.updated_at===row.committed_stamp && m.source_system==='pds_order_media')) return skip('needs_review_version')
      }
      pending.push(f)
      covered.add(f.file.content_hash)
    }
    if (!pending.length) return skip('already_committed')
    if (recover) {
      // Require the complete, unchanged set of previously blocked files, also under the order lock.
      const blocked = new Map(prior.filter(isStandardRecoveryReceipt).map(r=>[r.pds_file_id,r.pds_sha1]))
      if (blocked.size!==pending.length || pending.some(f=>blocked.get(f.file.file_id)!==f.file.content_hash))
        return skip('recovery_mismatch')
    }
    // Before conversion the output digest is unknown. Count distinct additions conservatively,
    // projecting linked overwrites as retained. commitVerified repeats decide with actual digests.
    const changed = new Set(pending.map(f=>f.drive+':'+f.file.file_id))
    const retained = active.filter(r=>!changed.has(r.drive_id+':'+r.pds_file_id))
    const candidates = [
      ...retained.map(r=>({order_no:order,stage,media_type:r.media_kind,source_file_id:r.pds_file_id,
        source_revision_id:null,content_sha256:retainedDigest(r),byte_size:Number(r.bytes),version_hint:r.version_hint,
        source_created_at:r.source_created_at?.toISOString(),source_updated_at:r.source_updated_at?.toISOString()})),
      ...pending.map(({file,drive,kind,hint})=>{
        const old = identities.get(drive+':'+file.file_id)
        return {order_no:order,stage,media_type:kind,source_file_id:file.file_id,source_revision_id:file.revision_id??null,
          content_sha256:old?.stage_media_id ? retainedDigest(old) : createHash('sha256').update(file.file_id).digest('hex'),
          byte_size:old?.stage_media_id ? Number(old.bytes) : 1,version_hint:hint,
          source_created_at:file.created_at,source_updated_at:file.updated_at}
      })
    ]
    // Use a sibling's size for duplicate content, or a preflight-only placeholder.
    const sizes = new Map(candidates.filter(c=>c.byte_size>0).map(c=>[c.content_sha256,c.byte_size]))
    const projected:Parameters<typeof decide>[1] = []
    for (const candidate of candidates) {
      const {content_sha256} = candidate
      if (!content_sha256) return skip('needs_review_version')
      projected.push({...candidate,content_sha256,byte_size:candidate.byte_size || sizes.get(content_sha256) || 1})
    }
    const decision = decide(state,projected,'pds_worker')
    if (!decision.plan && decision.status!=='already_committed') return skip(decision.status)
    if (decision.plan?.replace_ids.length && prior.some(r=>['failed','needs_review'].includes(r.status) &&
      !changed.has(r.drive_id+':'+r.pds_file_id))) return skip('needs_review_incomplete')
    return {reason:'ready',pending,stamp:JSON.stringify([state.order.id,snapshot(state),prior.map(r=>[r.generation,r.status])])}
  }
}

async function publish(db:Pool,group:Source[],stamp:string,outputs:Map<Source,Output>,recover?:string) {
  const {order,stage} = group[0]
  return websiteTransaction(db,async tx=>{
    await tx.query('SELECT id FROM d4u_order WHERE upper(btrim(order_no))=$1 ORDER BY id FOR UPDATE',[order])
    await tx.query(`SELECT id FROM d4u_order_stage_media WHERE upper(btrim(order_no))=$1
      AND gallery_kind=$2 ORDER BY id FOR UPDATE`,[order,stage])
    const current = (await inspect(tx,group,true,recover))(group)
    if (current.reason!=='ready') return current.reason
    if (current.stamp!==stamp) return 'stage_changed'
    const verified = new Set<string>()
    for (const source of current.pending) {
      const {file,drive,hint,kind} = source
      const a = outputs.get(source)!
      const {rows:[row]} = await tx.query(`INSERT INTO d4u_pds_media_file
        (drive_id,pds_file_id,order_no,stage_bucket,pds_revision_id,pds_sha1,original_name,version_hint,
         source_created_at,source_updated_at,media_kind,status,r2_key,r2_sha256,bytes,width,height,duration_ms)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'processed',$12,$13,$14,$15,$16,$17)
        ON CONFLICT(drive_id,pds_file_id) DO UPDATE SET
          pds_revision_id=excluded.pds_revision_id,pds_sha1=excluded.pds_sha1,original_name=excluded.original_name,
          version_hint=excluded.version_hint,source_created_at=excluded.source_created_at,
          source_updated_at=excluded.source_updated_at,status='processed',generation=excluded.generation,
          updated_at=now(),last_error=null,retries=0,processor_job_id=null,processor_slot=null,
          r2_key=excluded.r2_key,r2_sha256=excluded.r2_sha256,bytes=excluded.bytes,
          width=excluded.width,height=excluded.height,duration_ms=excluded.duration_ms
        WHERE d4u_pds_media_file.order_no=$3 AND d4u_pds_media_file.stage_bucket=$4
          AND d4u_pds_media_file.status NOT IN ('pending','processing','processed')
        RETURNING generation`,[drive,file.file_id,order,stage,file.revision_id,file.content_hash,file.name,hint,
          file.created_at,file.updated_at,kind,a.r2_key,a.sha256,a.bytes,a.width,a.height,a.duration_ms])
      if (!row) throw Error('Receipt changed')
      verified.add(row.generation)
    }
    await commitVerified(tx,{order_no:order,stage_bucket:stage},verified,'backfill')
    const saved = await tx.query(`SELECT generation,status FROM d4u_pds_media_file
      WHERE order_no=$1 AND stage_bucket=$2 AND generation=ANY($3::uuid[])
      AND ((status='committed' AND committed_url IS NOT NULL AND committed_stamp IS NOT NULL)
        OR (status='needs_review' AND last_error='shared_content')
        OR (status='skipped_ineligible' AND last_error='same_order_duplicate'))`,[order,stage,[...verified]])
    if (saved.rowCount!==verified.size) throw Error('Incomplete stage')
    if (saved.rows.some(r=>r.status==='needs_review')) return 'needs_review'
    return 'committed'
  })
}

export async function runBackfill(db:Pool,options:Options,log:Log,pause:Pause=sleep) {
  const {months,kinds,concurrency,limitOrders,recover,apply} = options
  if (apply && prefix()!=='c365/order-media') throw Error('Invalid prefix')
  const selected = new Set<string>()
  let failures = 0
  for (const month of months) {
    const files:Source[] = []
    for (const kind of kinds) files.push(...await scan(month,kind,selected,limitOrders??Infinity,pause,recover))
    const start = Date.now()
    const check = await inspect(db,files,false,recover)
    const counts:Record<string,number> = {}
    const count = (reason:string,n:number)=>{ counts[reason]=(counts[reason]??0)+n }
    const work = [...groupBy(files,key).values()].flatMap(group=>{
      const {reason,pending,stamp} = check(group)
      if (!pending.length) { count(reason,group.length); return [] }
      if (pending.length<group.length) count('already_committed',group.length-pending.length)
      return [{group,pending,stamp,outputs:new Map<Source,Output>(),remaining:pending.length}]
    })
    const jobs = work.flatMap(stage=>stage.pending.map(source=>({stage,source})))
    const videos = jobs.filter(j=>j.source.kind==='video').length
    log({event:'preflight',month,files:files.length,skipped:counts,pending:jobs.length,stages:work.length,
      sql_ms:Date.now()-start,estimated_seconds:Math.ceil((videos*60+(jobs.length-videos)*10)/Math.min(concurrency,jobs.length||1))})
    if (!apply) continue
    const results:Record<string,number> = {}
    await parallel(jobs,concurrency,async ({stage,source})=>{
      try { stage.outputs.set(source,await processFile(source,pause)) }
      catch { log({event:'file_failed',month,stage:source.stage,kind:source.kind}) }
      if (--stage.remaining) return
      let status = 'incomplete_stage'
      if (stage.outputs.size===stage.pending.length) {
        try { status = await publish(db,stage.group,stage.stamp,stage.outputs,recover) }
        catch { status = 'commit_failed' }
      }
      if (status==='incomplete_stage' || status==='commit_failed') failures++
      results[status]=(results[status]??0)+1
    })
    log({event:'completed',month,stages:results})
  }
  return failures
}

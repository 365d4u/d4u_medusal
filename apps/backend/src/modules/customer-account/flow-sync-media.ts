import { createHash,randomUUID } from 'node:crypto'
import { flowMediaKey,type FlowBatch,type FlowSyncState,type FlowTransfer } from '../../shared/contracts'
import type { Connection } from '../customization/store'
import { AccountError } from './errors'
import { enqueueProgressMedia } from './progress-queue'

function publicOrigin() {
  const origin=process.env.R2_PUBLIC_URL?.replace(/\/$/,'')
  // The existing stage-media constraint also pins this public origin.
  if (origin!=='https://img.3654u.top') throw new AccountError(503,'FLOW_MEDIA_ORIGIN_UNAVAILABLE')
  return origin
}

export async function pendingTransfers(db:Connection,limit:number,claim:boolean) {
  if (!limit) return []
  const selection=`SELECT id FROM public.d4u_media_transfer_job
    WHERE gallery_kind='finished' AND source_system='legacy_shipping_media'
      AND status IN ('pending','processing') AND next_retry_at<=now()
    ORDER BY next_retry_at,id LIMIT $1 FOR UPDATE SKIP LOCKED`
  return (await db.query<FlowSyncState['media_jobs'][number]>(claim?
    `UPDATE public.d4u_media_transfer_job SET status='processing',updated_at=now(),next_retry_at=now()+interval '15 minutes'
      WHERE id IN (${selection}) RETURNING id job_id,source_url,next_retry_at::text lease`:
    `SELECT id job_id,source_url FROM public.d4u_media_transfer_job WHERE status='pending' AND next_retry_at<=now()
      AND gallery_kind='finished' AND source_system='legacy_shipping_media' ORDER BY next_retry_at,id LIMIT $1`,[limit])).rows
}

async function enqueueOrderProgressNotification(db:Connection,id:string) {
  // Imported originals have no staff version. Never reopen an existing notice.
  await enqueueProgressMedia(db,id,'finished',null,1,true)
}

async function publish(db:Connection,id:string,no:string,url:string) {
  const hash=createHash('sha256').update(JSON.stringify([id,url])).digest('hex')
  const type=/\.(mp4|mov|webm|m4v)$/i.test(url)?'video':'image'
  const {rows}=await db.query(`INSERT INTO public.d4u_order_stage_media
      (id,order_id,order_no,source_system,source_report_id,gallery_kind,media_type,media_url,is_visible,snapshot_at)
    SELECT $1,$2,$3,'legacy_shipping_media',$4,'finished',$5,$6,true,now()
    WHERE NOT EXISTS (SELECT 1 FROM public.d4u_order_stage_media WHERE order_id=$2 AND gallery_kind='finished'
      AND media_url=$6)
    ON CONFLICT(source_system,source_report_id) DO NOTHING RETURNING id`,
    ['OSM_'+hash.slice(0,32).toUpperCase(),id,no,hash,type,url])
  if (rows.length) await enqueueOrderProgressNotification(db,id)
}

export async function acceptShippingMedia(db:Connection,id:string,m:FlowBatch['shipping_media'][number]) {
  const url=new URL(m.source_url)
  if (url.origin===publicOrigin()) {
    if (url.href!==m.source_url || url.search || !/\.(mp4|mov|webm|m4v|jpe?g|png|gif|webp|avif)$/i.test(url.pathname))
      throw new AccountError(400,'FLOW_MEDIA_INVALID')
    return publish(db,id,m.order_no,m.source_url)
  }
  await db.query(`INSERT INTO public.d4u_media_transfer_job(id,order_id,order_no,source_media_id,source_url)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT(order_no,gallery_kind,source_url) DO NOTHING`,
    [randomUUID(),id,m.order_no,m.source_media_id,m.source_url])
}

export async function finishTransfer(db:Connection,input:FlowTransfer) {
  if (input.status==='succeeded') {
    const match=flowMediaKey.exec(input.r2_key)
    if (!match || match[1]!==input.content_sha256.slice(0,2) || match[2]!==input.content_sha256 ||
        match[3] !== (input.media_type==='image'?'webp':'mp4') || input.public_url!==publicOrigin()+'/'+input.r2_key)
      throw new AccountError(400,'FLOW_MEDIA_INVALID')
  }
  const {rows:[job]}=await db.query(`SELECT order_id,order_no,status,next_retry_at=$2::timestamptz AS leased,next_retry_at<=now() AS due
    FROM public.d4u_media_transfer_job WHERE id=$1 AND gallery_kind='finished'
      AND source_system='legacy_shipping_media' FOR UPDATE`,[input.job_id,input.lease])
  if (!job) throw new AccountError(404,'FLOW_JOB_NOT_FOUND')
  if (['succeeded','skipped','failed'].includes(job.status)) return {status:job.status}
  if (job.status==='pending' && !job.due && !input.lease) return {status:'pending'}
  if (job.status==='processing' ? !job.leased : input.lease!==undefined)
    throw new AccountError(409,'FLOW_LEASE_EXPIRED')
  if (input.status!=='succeeded') {
    // Discard arbitrary diagnostics. They can contain signed URLs, mailboxes or request headers.
    const {rows:[result]}=await db.query(`UPDATE public.d4u_media_transfer_job SET updated_at=now(),
      status=CASE WHEN $2='skipped' THEN 'skipped' WHEN attempts>=4 THEN 'failed' ELSE 'pending' END,
      attempts=attempts+CASE WHEN $2='failed' THEN 1 ELSE 0 END,
      next_retry_at=now()+interval '1 minute'*power(2,least(attempts,4)),
      last_error=CASE WHEN $2='failed' THEN 'TRANSFER_FAILED' ELSE 'TRANSFER_SKIPPED' END,
      completed_at=CASE WHEN $2='skipped' OR attempts>=4 THEN now() END WHERE id=$1 RETURNING status`,
      [input.job_id,input.status])
    return result
  }
  const {rows}=await db.query(`SELECT id FROM public.d4u_order WHERE id=$1 AND upper(btrim(order_no))=$2
    AND fulfillment_mode IN ('bespoke','standard') AND deleted_at IS NULL FOR UPDATE`,[job.order_id,job.order_no])
  if (!rows.length) throw new AccountError(409,'FLOW_ORDER_CHANGED')
  await db.query(`UPDATE public.d4u_media_transfer_job SET status='succeeded',r2_key=$2,public_url=$3,
      content_sha256=$4,media_type=$5,bytes_raw=$6,bytes_compressed=$7,last_error=NULL,updated_at=now(),completed_at=now()
    WHERE id=$1`,[input.job_id,input.r2_key,input.public_url,input.content_sha256,input.media_type,
    input.bytes_raw,input.bytes_compressed])
  await publish(db,job.order_id,job.order_no,input.public_url)
  return {status:'succeeded'}
}

import { isChatOrderMedia, mapStageBucketToCrmStage, medusaOutboundRequest, orderProgressFocusStages,
  type AdminOrderProgressNoticesResponse, type AdminOrderProgressNoticeRequest } from '../../shared/contracts'
import type { Connection } from '../customization/store'
import { ownedMediaCtes } from './order-stage-media'
import { AccountError } from './errors'
import { pdsMime } from '../../lib/pds-order-media-storage'

type Version = AdminOrderProgressNoticesResponse['stage_versions'][number]
type File = Pick<Version['media'][number],'id'|'stage_bucket'|'version_no'|'media_type'|'url'>
type Metadata = {size_bytes:number;mime_type:string}
type Selected = File & {size_bytes:string|null;mime_type:string|null}

const columns = 'o.id,o.gallery_kind stage_bucket,o.version_no,o.media_type,o.media_url url'
function describe(file:File) {
  const file_name = file.url.slice(file.url.lastIndexOf('/')+1)
  const sendable = file_name.length<=255 && isChatOrderMedia(file.url,file.media_type)
  return {...file,file_name,sendable_to_live_chat:sendable,unsendable_reason:sendable?null:'UNSUPPORTED_MEDIA_URL'}
}

export async function noticeVersions(db:Connection,id:string) {
  const {rows} = await db.query<File>(`WITH files AS (
      SELECT * FROM public.d4u_order_stage_media WHERE order_id=$1 AND is_visible AND gallery_kind=ANY($2)
    ), ${ownedMediaCtes}
    SELECT ${columns} FROM owned o
    ORDER BY array_position($2::text[],o.gallery_kind),version_no DESC,o.sort_order,o.id`,[id,orderProgressFocusStages])
  const versions = new Map<string,Version>()
  for (const file of rows) {
    const {stage_bucket,version_no} = file
    const key = stage_bucket+':'+version_no
    if (!versions.has(key)) versions.set(key,{stage_bucket,version_no,media:[]})
    versions.get(key)!.media.push(describe(file))
  }
  return [...versions.values()]
}

export async function selectedMedia(db:Connection,id:string,input:AdminOrderProgressNoticeRequest,lock=false) {
  const ids = [...new Set(input.media_ids)]
  // Apply the same legacy ownership veto as the gallery. Bind PDS receipts to
  // the committed URL as well as the row ID, since a source can be replaced.
  const {rows} = await db.query<Selected & {pds_kind:'image'|'video'|null}>(`WITH files AS (
      SELECT * FROM public.d4u_order_stage_media
      WHERE order_id=$1 AND is_visible AND gallery_kind=$2 AND version_no=$3 AND id=ANY($4)
      ORDER BY id ${lock?'FOR SHARE':''}
    ), ${ownedMediaCtes}
    SELECT ${columns},coalesce(to_jsonb(m)->>'size_bytes',p.bytes::text) size_bytes,
      to_jsonb(m)->>'mime_type' mime_type,p.media_kind pds_kind
    FROM owned o JOIN files m USING(id)
    LEFT JOIN public.d4u_pds_media_file p ON p.stage_media_id=o.id AND p.status='committed'
      AND p.committed_url=o.media_url AND p.media_kind=o.media_type AND p.stage_bucket=o.gallery_kind
    ORDER BY array_position($4::text[],o.id)`,[id,input.stage_bucket,input.version_no,ids])
  if (rows.length!==ids.length || rows.some(file=>!describe(file).sendable_to_live_chat))
    throw new AccountError(422,'INVALID_NOTICE_MEDIA')
  const unique = new Map(rows.map(f=>[f.url,f]))
  return [...unique.values()].map(f=>({...f,mime_type:f.mime_type ?? (f.pds_kind && pdsMime(f.pds_kind))}))
}

async function head(url:string):Promise<Metadata> {
  const response = await fetch(url,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(3000)})
  const length = response.headers.get('content-length')
  const mime_type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (response.status!==200 || !length || !/^\d+$/.test(length) || !mime_type) throw Error('Missing metadata')
  return {size_bytes:Number(length),mime_type}
}

export async function noticeAttachments(files:Selected[],resolve=head) {
  return Promise.all(files.map(async file=>{
    const {url,media_type:kind} = file
    const {sendable_to_live_chat,file_name} = describe(file)
    if (!sendable_to_live_chat) throw new AccountError(422,'INVALID_NOTICE_MEDIA')
    let size_bytes = file.size_bytes===null ? null : Number(file.size_bytes)
    let mime_type = file.mime_type
    if (size_bytes===null || !mime_type) {
      let meta:Metadata
      try { meta = await resolve(url) } catch { throw new AccountError(422,'MEDIA_METADATA_UNAVAILABLE') }
      if ((size_bytes!==null && size_bytes!==meta.size_bytes) || (mime_type && mime_type!==meta.mime_type))
        throw new AccountError(422,'MEDIA_METADATA_MISMATCH')
      size_bytes = meta.size_bytes
      mime_type = meta.mime_type
    }
    // The shared outbound schema also checks the MIME/extension pair and per-kind limits.
    if (!Number.isSafeInteger(size_bytes) || size_bytes<=0) throw new AccountError(422,'INVALID_NOTICE_MEDIA')
    return {url,kind,file_name,size_bytes,mime_type}
  }))
}

// Visibility can change after enqueue or while a failed message awaits retry.
export async function snapshotMediaVisible(db:Connection,id:string,snapshot:unknown) {
  const message = medusaOutboundRequest.safeParse(snapshot)
  if (!message.success || !message.data.attachments.length) return false
  const {metadata,attachments} = message.data
  const stage = orderProgressFocusStages.find(s=>mapStageBucketToCrmStage(s)===metadata?.stage)
  if (!stage || typeof metadata?.version!=='number') return false
  const urls = attachments.map(a=>a.url)
  const {rows} = await db.query(`WITH files AS (
      SELECT * FROM public.d4u_order_stage_media
      WHERE order_id=$1 AND is_visible AND gallery_kind=$2 AND version_no=$3 AND media_url=ANY($4)
      ORDER BY id FOR SHARE
    ), ${ownedMediaCtes} SELECT DISTINCT media_url FROM owned`,[id,stage,metadata.version,urls])
  return rows.length===urls.length
}

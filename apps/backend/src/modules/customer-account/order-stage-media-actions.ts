import { enqueueProgressMedia } from './progress-queue'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { signStageUpload, stageUploadBinding, verifyStageUpload, type StageUploadVerifier } from '../../lib/order-stage-media-upload'
import {
  remainingStageMediaSlots,
  orderStageMediaCommitRequest, orderStageMediaPresignRequest, orderStageMediaVersionRequest,
  orderStageMediaVisibilityRequest, orderStageMediaVersionVisibilityRequest,
  type OrderStageMediaBucket, type OrderStageMediaResponse, type OrderStageMediaVersion,
  type OrderStageMediaVersionVisibilityResponse, type StageMediaOrder, type StaffAuditLog,
} from '../../shared/contracts'
import type { Connection } from '../customization/store'
import type { AccountWork } from './database'
import { AccountError } from './errors'
import { listOrderStageMediaGroups, mediaColumns, versionColumns } from './order-stage-media'

type OrderRow = StageMediaOrder & {id:string,order_no:string}
type Media = OrderStageMediaResponse['media']
type Actor = {
  actor_id:string
  identity?:Pick<StaffAuditLog,'actor_open_id'|'actor_name'|'source_channel'>
  started?:number
}
const newId = (prefix:string)=>prefix+'_'+randomBytes(16).toString('hex').toUpperCase()

function validate<T>(schema:{safeParse:(value:unknown)=>{success:true,data:T}|{success:false}},body:unknown) {
  const result = schema.safeParse(body)
  if (!result.success) throw new AccountError(400,'INVALID_STAGE_MEDIA_REQUEST')
  return result.data
}

// All writes serialize on the formal order with milestone changes and other media writes.
// A separate statement after FOR UPDATE takes a fresh READ COMMITTED snapshot.
async function state(db:Connection,id:string,lock=true) {
  const {rows:[order]} = await db.query<OrderRow>(`SELECT id,order_no,status,fulfillment_mode,current_stage
    FROM public.d4u_order WHERE id=$1 AND deleted_at IS NULL`+(lock?' FOR UPDATE':''),[id])
  if (!order) throw new AccountError(404,'ORDER_NOT_FOUND')
  return {order,groups:await listOrderStageMediaGroups(db,order)}
}

function requireGroup({groups}:Awaited<ReturnType<typeof state>>,bucket:OrderStageMediaBucket,version?:number) {
  const group = groups.find(g=>g.bucket===bucket)
  if (!group) throw new AccountError(400,'INVALID_STAGE_MEDIA_BUCKET',undefined,
    {stage_bucket:bucket,message:'无效的素材阶段'})
  if (version!==undefined && !group.versions.some(v=>v.version_no===version))
    throw new AccountError(409,'STAGE_VERSION_NOT_FOUND')
  return group
}

// Count registrations directly. Hiding a file or filtering a legacy owner from the
// read model must never release a slot. Writers call this after locking the order.
async function requireUploadSlot(db:Connection,id:string,bucket:OrderStageMediaBucket,version:number,lock=true) {
  const current = await state(db,id,lock)
  const group = requireGroup(current,bucket,version)
  const {rows:[{registered}]} = await db.query(`SELECT count(*)::int AS registered
    FROM public.d4u_order_stage_media WHERE order_id=$1 AND gallery_kind=$2 AND version_no=$3`,[id,bucket,version])
  const limit = group.max_items_per_version
  if (!remainingStageMediaSlots(registered,limit)) throw new AccountError(409,'VERSION_MEDIA_LIMIT_REACHED',undefined,{
    message:`单个版本最多支持 ${limit} 个素材，请新建版本`,
    max_items_per_version:limit,stage_bucket:bucket,version_no:version,
  })
  return {order:current.order,version:group.versions.find(v=>v.version_no===version)!}
}

async function audit(db:Connection,id:string,actor:Actor,suffix:''|'/versions'|'/versions/visibility'|'/presign'|'/:mediaId',
  details:{stage_bucket:string,version_no:number,media_id?:string,deleted_digest?:string,is_visible?:boolean,upload_binding?:string,updated_count?:number,total_count?:number},deleting=false) {
  const method = deleting?'DELETE':suffix==='/:mediaId'||suffix==='/versions/visibility'?'PATCH':'POST'
  const route = '/admin/unified-orders/:id/stage-media'+suffix
  await db.query(`INSERT INTO public.d4u_staff_audit_log
    (id,request_id,actor_type,actor_id,source_channel,http_method,route_template,action,resource_type,
      resource_id,status_code,outcome,duration_ms,safe_summary_json,actor_open_id,actor_name)
    VALUES ($1,$2,'staff',$3,$4,$5,$6,$7,'unified-orders',$8,200,'success',$9,$10,$11,$12)`,
    [randomUUID(),randomUUID(),actor.actor_id,actor.identity?.source_channel ?? 'unknown',method,route,method+' '+route,id,
      actor.started===undefined ? 0 : Math.round(performance.now()-actor.started),
      {body_keys:[],query_keys:[],...details},actor.identity?.actor_open_id,actor.identity?.actor_name])
}

export async function createOrderStageMediaVersion(work:AccountWork,id:string,body:unknown,actor:Actor) {
  const {stage_bucket,revision_note} = validate(orderStageMediaVersionRequest,body)
  return work.transaction(async db=>{
    const group = requireGroup(await state(db,id),stage_bucket)
    if (!group.can_create_version) throw new AccountError(409,'CURRENT_VERSION_EMPTY')
    const version_no = group.latest_version_no+1
    const {rows:[version]} = await db.query<OrderStageMediaVersion>(`INSERT INTO public.d4u_order_stage_version
      (id,order_id,stage_bucket,version_no,revision_note,created_by)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${versionColumns}`,
      [newId('OSV'),id,stage_bucket,version_no,revision_note ?? null,actor.actor_id])
    await audit(db,id,actor,'/versions',{stage_bucket,version_no})
    return {version}
  })
}

export async function presignOrderStageMediaUpload(work:AccountWork,id:string,body:unknown,actor:Actor) {
  const input = validate(orderStageMediaPresignRequest,body)
  const {stage_bucket,version_no} = input
  return work.transaction(async db=>{
    await requireUploadSlot(db,id,stage_bucket,version_no)
    const signed = await signStageUpload(input)
    const upload_binding = stageUploadBinding(id,actor.actor_id,version_no,signed.r2_key,input.content_type,input.byte_size)
    await audit(db,id,actor,'/presign',{stage_bucket,version_no,upload_binding})
    return signed
  })
}

export async function commitOrderStageMedia(work:AccountWork,id:string,body:unknown,actor:Actor,
  verify?:StageUploadVerifier) {
  const input = validate(orderStageMediaCommitRequest,body)
  const {stage_bucket,version_no,media_type,media_url,is_visible,r2_key} = input
  // Do not hold a row lock during R2 I/O. Recheck ownership and capacity under lock after HEAD.
  await requireUploadSlot(work,id,stage_bucket,version_no,false)
  const {mime,bytes} = await verifyStageUpload(input,verify)
  const binding = stageUploadBinding(id,actor.actor_id,version_no,r2_key,mime,bytes)
  // A 412 may reuse a global object, but it still needs a matching presign for this actor and order.
  const proof = await work.query(`SELECT 1 FROM public.d4u_staff_audit_log
    WHERE resource_type='unified-orders' AND resource_id=$1 AND actor_type='staff' AND actor_id=$2
      AND route_template='/admin/unified-orders/:id/stage-media/presign' AND outcome='success'
      AND safe_summary_json->>'upload_binding'=$3 LIMIT 1`,[id,actor.actor_id,binding])
  if (!proof.rows.length) throw new AccountError(409,'INVALID_UPLOADED_MEDIA')
  return work.transaction(async db=>{
    const {order,version} = await requireUploadSlot(db,id,stage_bucket,version_no)
    let versionId = version.id
    if (!versionId) {
      versionId = newId('OSV')
      await db.query(`INSERT INTO public.d4u_order_stage_version (id,order_id,stage_bucket,version_no,created_by)
        VALUES ($1,$2,$3,1,$4)`,[versionId,id,stage_bucket,actor.actor_id])
    }
    // source_report_id is unique across the entire source. Deduplicate only within this version.
    const reportId = createHash('sha256').update(JSON.stringify([id,stage_bucket,version_no,r2_key])).digest('hex')
    const {rows:[media]} = await db.query<Media>(`INSERT INTO public.d4u_order_stage_media
      (id,order_id,order_no,source_system,source_report_id,gallery_kind,media_type,media_role,media_url,
        version_no,stage_version_id,uploaded_by,is_visible,snapshot_at,sort_order)
      VALUES ($1,$2,$3,'website_admin',$4,$5,$6,$7,$8,$9,$10,$11,$12,now(),$13)
      ON CONFLICT (source_system,source_report_id) DO NOTHING RETURNING ${mediaColumns}`,
      [newId('OSM'),id,order.order_no,reportId,stage_bucket,media_type,media_type==='video'?'video':'orig',
        media_url,version_no,versionId,actor.actor_id,is_visible,
        version.media.reduce((n,file)=>Math.max(n,file.sort_order),-1)+1])
    if (!media) throw new AccountError(409,'MEDIA_ALREADY_REGISTERED')
    if (is_visible) await enqueueProgressMedia(db,id,stage_bucket,versionId,version_no)
    await audit(db,id,actor,'',{stage_bucket,version_no,media_id:media.id,is_visible})
    return {media}
  })
}

export async function updateOrderStageMediaVisibility(work:AccountWork,id:string,mediaId:string,body:unknown,actor:Actor) {
  const {is_visible} = validate(orderStageMediaVisibilityRequest,body)
  return work.transaction(async db=>{
    const current = await state(db,id)
    const group = current.groups.find(g=>g.versions.some(v=>v.media.some(m=>m.id===mediaId)))
    if (!group) throw new AccountError(404,'STAGE_MEDIA_NOT_FOUND')
    const {rows:[media]} = await db.query<Media>(`UPDATE public.d4u_order_stage_media
      SET is_visible=$3,updated_at=now() WHERE order_id=$1 AND id=$2 AND gallery_kind=$4
      RETURNING ${mediaColumns}`,[id,mediaId,is_visible,group.bucket])
    if (!media) throw new AccountError(404,'STAGE_MEDIA_NOT_FOUND')
    await audit(db,id,actor,'/:mediaId',{stage_bucket:group.bucket,version_no:media.version_no,media_id:mediaId,is_visible})
    return {media}
  })
}

export async function updateOrderStageMediaVersionVisibility(
  work:AccountWork,id:string,body:unknown,actor:Actor
):Promise<OrderStageMediaVersionVisibilityResponse> {
  const {stage_bucket,version_no,is_visible} = validate(orderStageMediaVersionVisibilityRequest,body)
  return work.transaction(async db=>{
    const current = await state(db,id)
    const group = requireGroup(current,stage_bucket,version_no)
    const version = group.versions.find(v=>v.version_no===version_no)!
    if (!version.media.length) throw new AccountError(404,'STAGE_MEDIA_NOT_FOUND')
    const ids = version.media.map(m=>m.id)
    const {rows} = await db.query<{id:string}>(`UPDATE public.d4u_order_stage_media
      SET is_visible=$3,updated_at=now()
      WHERE order_id=$1 AND gallery_kind=$2 AND version_no=$4 AND id=ANY($5::text[])
        AND is_visible IS DISTINCT FROM $3
      RETURNING id`,[id,group.bucket,is_visible,version_no,ids])
    const updated_count = rows.length
    const total_count = ids.length
    await audit(db,id,actor,'/versions/visibility',{
      stage_bucket:group.bucket,version_no,is_visible,updated_count,total_count,
    })
    return {stage_bucket:group.bucket,version_no,is_visible,updated_count,total_count}
  })
}

export async function deleteOrderStageMedia(work:AccountWork,id:string,mediaId:string,actor:Actor) {
  return work.transaction(async db=>{
    const current = await state(db,id)
    const group = current.groups.find(g=>g.versions.some(v=>v.media.some(m=>m.id===mediaId)))
    if (!group)
      throw new AccountError(404,'STAGE_MEDIA_NOT_FOUND')
    // Content-addressed R2 objects may also belong to other orders and versions.
    const {rows:[media]} = await db.query<Media>(`DELETE FROM public.d4u_order_stage_media
      WHERE order_id=$1 AND id=$2 AND gallery_kind=$3 RETURNING ${mediaColumns}`,[id,mediaId,group.bucket])
    if (!media) throw new AccountError(404,'STAGE_MEDIA_NOT_FOUND')
    // Keep the digest even when a later revision rebinds the source receipt.
    const deleted_digest = /\/([a-f0-9]{64})\.[a-z0-9]+$/i.exec(media.media_url)?.[1].toLowerCase()
    await audit(db,id,actor,'/:mediaId',{stage_bucket:group.bucket,version_no:media.version_no,media_id:mediaId,deleted_digest},true)
    return {media}
  })
}

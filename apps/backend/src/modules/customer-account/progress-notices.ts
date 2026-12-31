import { shortenStageNoticeUrl } from '../../lib/stage-short-link'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { checkedOrigin } from '../../lib/short-links'
import { adminOrderProgressNoticeRequest, mapStageBucketToCrmStage, medusaOutboundRequest,
  type AdminOrderProgressNoticeResponse, type AdminOrderProgressNoticeLinkResponse,
  type AdminOrderProgressNoticeRetryResponse } from '../../shared/contracts'
import type { Connection } from '../customization/store'
import type { AccountWork } from './database'
import { AccountError } from './errors'
import { createChatNoticeLink, enqueueLiveChatOutboundNotice, progressNoticeOrigin, queueOutboundDispatch } from './live-chat-outbound'
import { noticeAttachments, selectedMedia, snapshotMediaVisible } from './progress-notice-media'
import { deliveryColumns, deliverySummary, noticeContext, noticeStatus, type DeliveryRow } from './progress-notice-read'

const ttl = 7*86400
async function noticeLink(notice:{id:string;path:string;expires_at:Date}) {
  const origin = checkedOrigin(process.env.STOREFRONT_PUBLIC_ORIGIN || 'https://www.365d4u.com')
  return {notice_url:await shortenStageNoticeUrl(origin+notice.path,'chat_notice_link',notice.id),notice_expires_at:notice.expires_at.toISOString()}
}

function recipient(context:Awaited<ReturnType<typeof noticeContext>>,id:string) {
  const account = context.accounts.find(a=>a.medusa_customer_id===id)
  if (!account) throw new AccountError(422,'INVALID_NOTICE_RECIPIENT')
  return account
}

export async function sendProgressNotice(work:AccountWork,id:string,body:unknown,
  operator:{operator_user_id:string;operator_name:string|null}):Promise<AdminOrderProgressNoticeResponse> {
  const parsed = adminOrderProgressNoticeRequest.safeParse(body)
  if (!parsed.success) throw new AccountError(400,'INVALID_PROGRESS_NOTICE')
  const input = parsed.data
  const {stage_bucket,version_no,medusa_customer_id,text,request_id} = input
  if (!medusa_customer_id) throw new AccountError(400,'INVALID_PROGRESS_NOTICE')
  const before = await noticeContext(work,id)
  recipient(before,medusa_customer_id)
  const files = await selectedMedia(work,id,input)
  // Resolve missing metadata with no open transaction. Lock and recheck both
  // ownership and media after the network round trip, before writing anything.
  const attachments = await noticeAttachments(files)
  const intent = request_id ?? [stage_bucket,version_no,medusa_customer_id,text,files.map(f=>f.id)]
  const key = createHash('sha256').update(JSON.stringify([id,intent])).digest('hex')
  const {notice,...receipt} = await work.transaction(async tx=>{
    const current = await noticeContext(tx,id,true)
    const {email:recipient_email} = recipient(current,medusa_customer_id)
    if (before.media_at!==current.media_at || !isDeepStrictEqual(files,await selectedMedia(tx,id,input,true)))
      throw new AccountError(409,'NOTICE_MEDIA_CHANGED')
    const message = medusaOutboundRequest.safeParse({
      idempotency_key:progressNoticeOrigin+':'+key,medusa_customer_id,text,attachments,
      automation_origin:progressNoticeOrigin,
      metadata:{order_no:current.order.order_no,stage:mapStageBucketToCrmStage(stage_bucket),version:version_no},
    })
    if (!message.success) throw new AccountError(422,'INVALID_NOTICE_MEDIA')
    const {deliveryId,notice,deduplicated} = await enqueueLiveChatOutboundNotice(tx,{
      ...message.data,order_id:id,notice_ttl_seconds:input.create_notice_link===false ? undefined : ttl,
    })
    if (!deduplicated) {
      await tx.query(`UPDATE public.d4u_live_chat_outbound_delivery SET operator_user_id=$2,operator_name=$3
        WHERE id=$1`,[deliveryId,operator.operator_user_id,operator.operator_name])
      // A new upload during HEAD, or a send from another version, must not
      // let the worker acknowledge a different pending revision.
      await tx.query(`UPDATE public.d4u_order_progress_queue SET latest_chat_delivery_id=$2,updated_at=now()
        WHERE order_id=$1 AND status='pending' AND notify_bucket=$3 AND version_no=$4
          AND latest_media_at IS NOT DISTINCT FROM $5::timestamptz`,[id,deliveryId,stage_bucket,version_no,before.media_at])
    }
    const {rows:[delivery]} = await tx.query('SELECT status FROM public.d4u_live_chat_outbound_delivery WHERE id=$1',[deliveryId])
    return {delivery_id:deliveryId,status:noticeStatus(delivery.status),deduplicated,recipient_email,
      stage_bucket,version_no,attachment_count:attachments.length,notice} as const
  })
  return {...receipt,...(notice ? await noticeLink(notice) : {notice_url:null,notice_expires_at:null})}
}

async function loadDelivery(tx:Connection,id:string,deliveryId:string) {
  const context = await noticeContext(tx,id,true)
  const {rows:[row]} = await tx.query<DeliveryRow & {medusa_customer_id:string;payload_snapshot_json:unknown}>(`
    SELECT ${deliveryColumns},d.medusa_customer_id,d.payload_snapshot_json
    FROM public.d4u_live_chat_outbound_delivery d
    WHERE d.order_id=$1 AND d.id=$2 AND d.automation_origin=$3 FOR UPDATE`,[id,deliveryId,progressNoticeOrigin])
  if (!row) throw new AccountError(404,'NOTICE_NOT_FOUND')
  if (row.delivery_status==='cancelled') throw new AccountError(409,'NOTICE_UNAVAILABLE')
  recipient(context,row.medusa_customer_id)
  return row
}

export async function retryProgressNotice(tx:Connection,id:string,deliveryId:string):Promise<AdminOrderProgressNoticeRetryResponse> {
  const row = await loadDelivery(tx,id,deliveryId)
  const summary = deliverySummary(row)
  if (!summary || summary.status!=='failed') throw new AccountError(409,'NOTICE_NOT_FAILED')
  if (!await snapshotMediaVisible(tx,id,row.payload_snapshot_json)) throw new AccountError(422,'INVALID_NOTICE_MEDIA')
  await tx.query(`UPDATE public.d4u_live_chat_outbound_delivery SET status='queued',last_error=NULL,updated_at=now()
    WHERE id=$1 AND status='failed'`,[deliveryId])
  // Keep the immutable payload and remote idempotency key. Never let an old
  // retry steal a newer delivery's slot or reopen an already acknowledged row.
  await tx.query(`UPDATE public.d4u_order_progress_queue q SET latest_chat_delivery_id=$2,updated_at=now()
    FROM public.d4u_live_chat_outbound_delivery d WHERE d.id=$2 AND q.order_id=$1 AND q.status='pending'
      AND q.notify_bucket=$3 AND q.version_no=$4 AND (q.latest_chat_delivery_id=$2 OR
        (q.latest_chat_delivery_id IS NULL AND (q.latest_media_at IS NULL OR q.latest_media_at<=d.created_at)))`,
    [id,deliveryId,summary.stage_bucket,summary.version_no])
  await queueOutboundDispatch(tx,deliveryId)
  return {delivery_id:deliveryId,status:'pending',retried:true}
}

export async function issueProgressNoticeLink(work:AccountWork,id:string,deliveryId:string):Promise<AdminOrderProgressNoticeLinkResponse> {
  const notice = await work.transaction(async tx=>{
    await loadDelivery(tx,id,deliveryId)
    return createChatNoticeLink(tx,deliveryId,ttl)
  })
  return {delivery_id:deliveryId,...await noticeLink(notice)}
}

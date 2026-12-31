import { z } from 'zod'
import { isProgressOrderNumber, liveChatKey, mapStageBucketToCrmStage, orderProgressFocusStages,
  type AdminOrderProgressNoticesResponse, type LatestChatDelivery, type ProgressNoticeRecipientResolution } from '../../shared/contracts'
import type { Connection } from '../customization/store'
import { resolveOrderRoot, type CustomerRoot } from './customer-root'
import { AccountError } from './errors'
import { mailboxWhitespace } from './flow-customer-candidates'
import { progressNoticeOrigin } from './live-chat-outbound'
import { nativeProgressJoin } from './native-order-owner'
import { storeOrderVisibility } from './order-visibility'
import { billingOwner } from './progress-owner'
import { noticeVersions } from './progress-notice-media'

type Account = ProgressNoticeRecipientResolution['accounts'][number]
type Order = AdminOrderProgressNoticesResponse['order']
const validAccount = (a:Account)=>liveChatKey.safeParse(a.medusa_customer_id).success && z.email().max(320).safeParse(a.email).success

// Use the same root decisions as the dispatcher. Email alone never grants access.
export async function noticeAccounts(db:Connection,root:CustomerRoot|null,native_id:string|null,native_email:string|null) {
  if (!root?.active_medusa_customer_ids.length) {
    return native_id && native_email ? [{medusa_customer_id:native_id,email:native_email,is_primary:true}].filter(validAccount) : []
  }
  const {rows} = await db.query<Account>(`SELECT c.id medusa_customer_id,i.email_normalized email,i.is_primary
    FROM public.d4u_customer_identity i JOIN public.customer c ON c.id=i.medusa_customer_id
    WHERE i.status='active' AND i.customer_no=ANY($1) AND i.medusa_customer_id=ANY($2)
      AND i.email_normalized=ANY($3) AND c.deleted_at IS NULL AND c.has_account
      AND lower(btrim(c.email,$4))=i.email_normalized
      AND NOT EXISTS (SELECT 1 FROM public.customer other WHERE other.id<>c.id AND other.deleted_at IS NULL
        AND lower(btrim(other.email,$4))=i.email_normalized)
      AND NOT (c.metadata->>'source' IS NOT DISTINCT FROM 'flow_import'
        AND c.metadata->>'flow_cus_id' IS NOT NULL AND c.metadata->>'flow_cus_id'<>ALL($1))
    ORDER BY i.is_primary DESC,(i.customer_no=$5) DESC,i.email_normalized`,
    [root.all_customer_nos,root.active_medusa_customer_ids,root.active_emails,mailboxWhitespace,root.root_customer_no])
  return rows.filter(validAccount)
}

export function recipientMode(accounts:Account[]) {
  return accounts.length===0 ? 'no_account' : accounts.length===1 ? 'single_account' : 'multiple_accounts'
}

export async function noticeContext(db:Connection,id:string,lock=false) {
  if (lock) await db.query('SELECT id FROM public.d4u_order WHERE id=$1 FOR UPDATE',[id])
  const {rows:[row]} = await db.query<Order & {
    native_id:string|null;native_email:string|null;trackable:boolean;media_at:string|null
  }>(`SELECT o.id,upper(btrim(o.order_no)) order_no,o.title,o.fulfillment_mode,o.current_stage,o.customer_no,
      native.id native_id,native.email native_email,q.latest_media_at::text media_at,
      lower(btrim(o.status)) NOT IN ('delivered','completed') AND
        lower(btrim(coalesce(o.current_stage,''))) NOT IN ('delivered','completed') trackable
    FROM public.d4u_order o ${nativeProgressJoin}
    LEFT JOIN public.d4u_order_progress_queue q ON q.order_id=o.id
    WHERE o.id=$1 AND ${storeOrderVisibility} AND lower(btrim(o.status)) NOT IN ('cancelled','canceled')`,[id])
  if (!row) throw new AccountError(404,'ORDER_NOT_FOUND')
  const {native_id,native_email,trackable,media_at,...order} = row
  const root = order.customer_no ? await resolveOrderRoot(db,{customer_no:order.customer_no}) : null
  const accounts = await noticeAccounts(db,root,native_id,native_email)
  return {order,root,accounts,trackable,media_at}
}

// Keep the Phase 1 outbox vocabulary internal.
export function noticeStatus(status:'queued'|'sending'|'sent'|'failed'|'cancelled') {
  return status==='queued' ? 'pending' : status==='sending' ? 'delivering' : status
}
export const deliveryColumns = `d.id delivery_id,d.status delivery_status,d.created_at delivery_created,
  d.sent_at,d.last_error,d.payload_snapshot_json#>>'{metadata,stage}' crm_stage,
  d.payload_snapshot_json#>'{metadata,version}' delivery_version`
export type DeliveryRow = {
  delivery_id:string;delivery_status:Parameters<typeof noticeStatus>[0];delivery_created:Date
  sent_at:Date|null;last_error:string|null;crm_stage:string;delivery_version:number
}

export function deliverySummary(row:DeliveryRow):LatestChatDelivery|null {
  const stage_bucket = orderProgressFocusStages.find(s=>mapStageBucketToCrmStage(s)===row.crm_stage)
  if (!row.delivery_id || !stage_bucket || !Number.isInteger(row.delivery_version) || row.delivery_version<1) return null
  return {delivery_id:row.delivery_id,status:noticeStatus(row.delivery_status),stage_bucket,version_no:row.delivery_version,
    created_at:row.delivery_created.toISOString(),delivered_at:row.sent_at?.toISOString()??null,last_error:row.last_error}
}

export async function listProgressNotices(db:Connection,id:string):Promise<AdminOrderProgressNoticesResponse> {
  const {order,accounts,root,trackable} = await noticeContext(db,id)
  const {order_no} = order
  const fallback_track_eligible = trackable && isProgressOrderNumber(order_no,order.fulfillment_mode) &&
    (root ? root.root_customer_no.startsWith('CUS') && !!await billingOwner(db,root) : !order.customer_no && !!accounts.length)
  const {rows} = await db.query<DeliveryRow & {
    medusa_customer_id:string;operator_user_id:string|null;operator_name:string|null;chat_message_id:string|null
    attachment_count:number;text_preview:string;expires_at:Date|null
  }>(`SELECT ${deliveryColumns},d.medusa_customer_id,d.operator_user_id,d.operator_name,d.chat_message_id,
      jsonb_array_length(d.payload_snapshot_json->'attachments') attachment_count,
      left(coalesce(d.payload_snapshot_json->>'text',''),200) text_preview,
      (SELECT max(l.expires_at) FROM public.d4u_chat_notice_link l
        WHERE l.delivery_id=d.id AND l.revoked_at IS NULL AND l.expires_at>now()) expires_at
    FROM public.d4u_live_chat_outbound_delivery d
    WHERE d.order_id=$1 AND d.automation_origin=$2 ORDER BY d.created_at DESC,d.id DESC`,[id,progressNoticeOrigin])
  const notices:AdminOrderProgressNoticesResponse['notices'] = []
  for (const row of rows) {
    const summary = deliverySummary(row)
    if (!summary) continue
    const {medusa_customer_id,operator_user_id,operator_name,chat_message_id,attachment_count,text_preview} = row
    const recipient_email = accounts.find(a=>a.medusa_customer_id===medusa_customer_id)?.email ?? null
    const can_issue_notice_link = !!recipient_email && !['failed','cancelled'].includes(summary.status)
    notices.push({...summary,crm_stage:mapStageBucketToCrmStage(summary.stage_bucket),medusa_customer_id,
      operator_user_id,operator_name,chat_message_id,attachment_count,text_preview,recipient_email,
      can_retry:!!recipient_email && summary.status==='failed',can_issue_notice_link,
      active_notice_link_expires_at:can_issue_notice_link ? row.expires_at?.toISOString()??null : null})
  }
  return {order,recipient_resolution:{mode:recipientMode(accounts),accounts,fallback_track_eligible,
    recommended_medusa_customer_id:accounts[0]?.medusa_customer_id??null},
    stage_versions:await noticeVersions(db,id),notices,default_templates:{
      sketch:`Your sketch for order ${order_no} is ready. What do you think of the design?`,
      cad:`Here’s a closer look at the design for order ${order_no}. Let us know if you’d like any changes.`,
      wax:`The wax model for order ${order_no} is ready. You can now see how your piece takes shape.`,
      casting:`We’ve cast your piece for order ${order_no} in metal. Here’s how it looks before polishing.`,
      finished:`Your piece for order ${order_no} is finished! We’d love to hear what you think.`,
    }}
}

export function noticeCustomerNo(ctx:Awaited<ReturnType<typeof noticeContext>>) {
  if(ctx.root) return ctx.root.root_customer_no
  if(!ctx.order.customer_no && ctx.accounts.length===1)
    return 'WEB_'+Buffer.from(ctx.accounts[0].medusa_customer_id).toString('hex').toUpperCase()
}

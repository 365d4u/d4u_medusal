// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { z } from 'zod'
import { liveChatKey } from './live-chat'
import { crmReference } from './live-chat-crm'
import { unifiedFulfillmentModes } from './order-master'
import { orderProgressFocusStages, type OrderProgressFocusStage } from './studio-order'

const stages = {sketch:'sketch',cad:'3d',wax:'wax',casting:'silver',finished:'finished'} as const
export function mapStageBucketToCrmStage(bucket:OrderProgressFocusStage) {
  return stages[bucket]
}

const stage = z.enum(orderProgressFocusStages)
const version = z.int().min(1).max(2147483647)
const timestamp = z.iso.datetime({offset:true})
const status = z.enum(['pending','delivering','sent','failed','cancelled'])
const link = z.url({protocol:/^https$/}).refine(value=>
  /^https:\/\/[^/?#@]+\/account\/messages\/notice\/[A-Za-z0-9_-]{43}$/.test(value))
const account = z.strictObject({medusa_customer_id:liveChatKey,email:z.email().max(320),is_primary:z.boolean()})
export const liveChatRecipientMode = z.enum(['single_account','multiple_accounts','no_account'])
export const progressNoticeRecipientResolution = z.strictObject({
  mode:liveChatRecipientMode,accounts:z.array(account),
  recommended_medusa_customer_id:liveChatKey.nullable(),fallback_track_eligible:z.boolean(),
})
export const latestChatDelivery = z.strictObject({
  delivery_id:z.uuid(),status,stage_bucket:stage,version_no:version,
  created_at:timestamp,delivered_at:timestamp.nullable(),last_error:z.string().nullable(),
})
const media = z.strictObject({
  id:z.string().min(1),stage_bucket:stage,version_no:version,media_type:z.enum(['image','video']),
  url:z.string(),file_name:z.string(),sendable_to_live_chat:z.boolean(),unsendable_reason:z.string().nullable(),
})
const notice = latestChatDelivery.extend({
  crm_stage:z.enum(['sketch','3d','wax','silver','finished']),attachment_count:z.int().min(0).max(20),
  text_preview:z.string(),recipient_email:z.string().nullable(),medusa_customer_id:liveChatKey,
  operator_user_id:z.string().nullable(),operator_name:z.string().nullable(),
  can_retry:z.boolean(),can_issue_notice_link:z.boolean(),active_notice_link_expires_at:timestamp.nullable(),
  chat_message_id:liveChatKey.nullable(),
})
export const stageEmailInfo=z.strictObject({
  default_email:z.email().nullable(),default_email_source:z.enum(['billing','account','none']),
  template_enabled:z.boolean(),can_send_email_only:z.boolean(),
})
export const stageEmailDelivery=z.strictObject({
  id:z.uuid(),batch_id:z.uuid(),status:z.enum(['waiting_live_chat','queued','sending','sent','failed','uncertain','cancelled']),
  recipient_email:z.email(),email_edited:z.boolean(),attempt_count:z.int(),last_error:z.string().nullable(),
  created_at:timestamp,sent_at:timestamp.nullable(),operator_name:z.string().nullable(),
})
export const adminOrderProgressNoticesResponse = z.strictObject({
  order:z.strictObject({
    id:liveChatKey,order_no:z.string(),title:z.string(),fulfillment_mode:z.enum(unifiedFulfillmentModes),
    current_stage:z.string().nullable(),customer_no:z.string().nullable(),
  }),
  recipient_resolution:progressNoticeRecipientResolution,email_notification:stageEmailInfo.optional(),email_deliveries:z.array(stageEmailDelivery).optional(),
  stage_versions:z.array(z.strictObject({stage_bucket:stage,version_no:version,media:z.array(media)})),
  default_templates:z.record(stage,z.string().min(1)),notices:z.array(notice),
})

const channels={
  send_live_chat:z.boolean().optional(),send_email:z.boolean().optional(),recipient_email:z.email().max(320).optional(),
  medusa_customer_id:liveChatKey.optional(),
}
function validChannels(v:{send_live_chat?:boolean;send_email?:boolean;medusa_customer_id?:string}) {
  return v.send_live_chat===false ? v.send_email===true : !!v.medusa_customer_id
}
export const stageNoticeItem = z.strictObject({
  stage_bucket:stage,version_no:version,
  media_ids:z.array(z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/)).min(1).max(20),
  text:z.string().trim().min(1).max(16000).regex(/^[^\x00]+$/),
})
export const stageBatchPreviewRequest=z.strictObject({order_ids:z.array(liveChatKey).min(2).max(5).refine(a=>new Set(a).size===a.length)})
export const stageBatchRequest=z.strictObject({...channels,request_id:crmReference,
  items:z.array(stageNoticeItem.extend({order_id:liveChatKey})).min(2).max(5).refine(a=>new Set(a.map(i=>i.order_id)).size===a.length),
}).refine(validChannels)
export const adminOrderProgressNoticeRequest = stageNoticeItem.extend({...channels,
  create_notice_link:z.boolean().optional(),request_id:crmReference.optional(),
}).refine(validChannels)
export const adminOrderProgressNoticeResponse = z.strictObject({
  delivery_id:z.uuid(),status,deduplicated:z.boolean(),notice_url:link.nullable(),notice_expires_at:timestamp.nullable(),
  recipient_email:z.email(),stage_bucket:stage,version_no:version,attachment_count:z.int().min(1).max(20),
})
export const adminOrderProgressNoticeRetryResponse = z.strictObject({
  delivery_id:z.uuid(),status:z.literal('pending'),retried:z.literal(true),
})
export const adminOrderProgressNoticeLinkResponse = z.strictObject({
  delivery_id:z.uuid(),notice_url:link,notice_expires_at:timestamp,
})

export type LatestChatDelivery = z.infer<typeof latestChatDelivery>
export type LiveChatRecipientMode = z.infer<typeof liveChatRecipientMode>
export type ProgressNoticeRecipientResolution = z.infer<typeof progressNoticeRecipientResolution>
export type AdminOrderProgressNoticesResponse = z.infer<typeof adminOrderProgressNoticesResponse>
export type AdminOrderProgressNoticeRequest = z.infer<typeof adminOrderProgressNoticeRequest>
export type AdminOrderProgressNoticeResponse = z.infer<typeof adminOrderProgressNoticeResponse>
export type AdminOrderProgressNoticeRetryResponse = z.infer<typeof adminOrderProgressNoticeRetryResponse>
export type AdminOrderProgressNoticeLinkResponse = z.infer<typeof adminOrderProgressNoticeLinkResponse>

export const stageBatchPreviewResponse=z.strictObject({
  customer_no:z.string(),recipient_resolution:progressNoticeRecipientResolution,email_notification:stageEmailInfo,
  items:z.array(adminOrderProgressNoticesResponse).min(2).max(5),
})
export const stageBatchLinkResponse=z.strictObject({notice_url:link,notice_expires_at:timestamp,summary_sms_text:z.string()})
export const stageBatchResponse=z.strictObject({
  batch_id:z.uuid(),status:z.enum(['pending','sent','failed','uncertain','cancelled']),
  items:z.array(z.strictObject({order_id:liveChatKey,order_no:z.string(),stage_bucket:stage,version_no:version,
    delivery_id:z.uuid().nullable(),status:status.nullable()})).min(1).max(5),
  email_delivery:stageEmailDelivery.nullable(),notice_url:link.nullable(),notice_expires_at:timestamp.nullable(),
  summary_sms_text:z.string().nullable(),deduplicated:z.boolean(),
})
export type StageBatchRequest=z.infer<typeof stageBatchRequest>
export type StageBatchResponse=z.infer<typeof stageBatchResponse>

// Requests without explicit channel flags retain the legacy single-delivery response.
export const stageNoticeSubmitResponse=z.union([adminOrderProgressNoticeResponse,stageBatchResponse])
export const stageEmailRetryResponse=z.strictObject({id:z.uuid(),status:z.literal('queued')})
export type StageBatchPreviewResponse=z.infer<typeof stageBatchPreviewResponse>
export type StageBatchLinkResponse=z.infer<typeof stageBatchLinkResponse>
export type StageEmailDelivery=z.infer<typeof stageEmailDelivery>
export type StageNoticeSubmitResponse=z.infer<typeof stageNoticeSubmitResponse>

// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { z } from 'zod'
import { chatAttachment, chatReaction, chatReactionRequest, chatSequence, liveChatChannel, liveChatKey,
  chatEditRequest, liveChatImageMime, liveChatVideoMime, liveChatMaxBytes, liveChatMaxVideoBytes,
  liveChatClientPlatform, liveChatPresenceStatus, liveChatPresenceSurface, omniChatMessage } from './live-chat'

// CRM v1. Normalize safe numeric wire IDs at the boundary, retain BIGINTs as strings.
const numeric = z.int().nonnegative().transform(String)
const crmId = z.union([chatSequence,numeric]).refine(s => s !== '0')
export const crmReference = z.string().regex(/^[A-Za-z0-9._:-]{1,256}$/)
const reference = z.union([crmReference,numeric])
const instant = z.iso.datetime({offset:true})
export const crmLiveChatAccount = z.enum(['365d4u.com','testmedusa.365d4u.com','live_chat_official','live_chat_testing'])
const kind = z.enum(['text','image','video','audio','file'])
const mediaState = z.enum(['pending','ready','unavailable'])
const grant = z.object({url:z.url(),expires_at:instant})
const namedGrant = grant.extend({file_name:z.string().trim().min(1).max(255)}).strict()
const uploadedFile = z.discriminatedUnion('type',[
  namedGrant.extend({
    type:z.literal('image'),mime_type:liveChatImageMime,size_bytes:z.int().positive().max(liveChatMaxBytes),
    width:z.int().positive().optional(),height:z.int().positive().optional(),sha256:z.string().optional(),
  }),
  namedGrant.extend({type:z.literal('video'),mime_type:liveChatVideoMime,size_bytes:z.int().positive().max(liveChatMaxVideoBytes)}),
])
const inboundIdentity = {
  schema_version:z.literal(1),medusa_customer_id:liveChatKey,crm_id:crmId.nullable(),cus_code:liveChatKey.nullable(),
  external_event_id:crmReference,account_id:crmLiveChatAccount,external_conversation_id:crmReference,
}
const crmMessageCreated = z.strictObject({
  ...inboundIdentity,event_type:z.literal('customer.message.created'),external_message_id:crmReference,
  customer_profile:z.strictObject({
    display_name:z.string(),verified_email:z.email().nullable(),login_email:z.string().max(320).nullish(),
  }),
  kind,text:z.string().nullable(),reply_to_external_message_id:crmReference.nullable(),
  reply_to_crm_message_id:reference.nullish(),context:omniChatMessage.shape.context,
  occurred_at:instant,attachments:z.array(uploadedFile).max(5),
}).refine(v=>v.external_event_id===v.external_message_id)
  .refine(v=>v.kind==='video' ? v.attachments.length===1 && v.attachments[0].type==='video' :
    v.kind==='image' ? v.attachments.length>0 && v.attachments.every(f=>f.type==='image') : !v.attachments.length)
export const crmReactionUpdated = z.strictObject({
  ...inboundIdentity,event_type:z.literal('customer.reaction.updated'),
  target_external_message_id:crmReference.nullable(),target_crm_message_id:reference.nullable(),
  ...chatReactionRequest.shape,occurred_at:instant,
}).refine(v=>!!(v.target_external_message_id || v.target_crm_message_id))
const mutation = {...inboundIdentity,external_message_id:crmReference,crm_message_id:crmReference.nullable(),occurred_at:instant}
export const crmMessageEdited = z.strictObject({
  ...mutation,event_type:z.literal('customer.message.edited'),text:chatEditRequest.shape.text,edited_at:instant,
})
export const crmMessageRecalled = z.strictObject({
  ...mutation,event_type:z.literal('customer.message.recalled'),recalled_at:instant,
})
export const crmMessageMutation = z.discriminatedUnion('event_type',[crmMessageEdited,crmMessageRecalled])
export const crmInbound = z.discriminatedUnion('event_type',[crmMessageCreated,crmReactionUpdated,crmMessageEdited,crmMessageRecalled])
// Separate endpoint. Never include conversation details, profile fields or message content.
export const crmPresenceEventSchema = z.strictObject({
  schema_version:z.literal(1),event_type:z.literal('customer.presence.updated'),
  external_event_id:crmReference.startsWith('lc_pres_'),account_id:crmLiveChatAccount,
  medusa_customer_id:liveChatKey,crm_id:chatSequence.refine(v=>v!=='0').nullable(),
  status:liveChatPresenceStatus,surface:liveChatPresenceSurface.nullable(),client_platform:liveChatClientPlatform,
  occurred_at:instant,last_active_at:instant.nullable(),ttl_seconds:z.int().min(0).max(600),
}).refine(v=>v.status==='offline' ? v.surface===null && v.ttl_seconds===0 : v.surface!==null && v.ttl_seconds>0)
export type CrmPresenceEvent = z.infer<typeof crmPresenceEventSchema>
export const crmReadReceiptEventSchema = z.strictObject({
  schema_version:z.literal(1),event_type:z.literal('customer.messages.read'),
  external_event_id:crmReference.startsWith('lc_rr_'),account_id:crmLiveChatAccount,
  medusa_customer_id:liveChatKey,crm_id:chatSequence.refine(v=>v!=='0').nullable(),
  read_up_to_crm_message_id:crmReference.nullable(),read_up_to_external_message_id:crmReference.nullable(),
  read_at:instant,occurred_at:instant,client_platform:liveChatClientPlatform,
}).refine(v=>!!(v.read_up_to_crm_message_id || v.read_up_to_external_message_id))
export type CrmReadReceiptEvent = z.infer<typeof crmReadReceiptEventSchema>
export const crmReceipt = z.object({
  accepted:z.literal(true),duplicate:z.boolean(),disposition:z.literal('enqueued'),eventId:reference,traceId:reference,
})
const target = {
  canonical_crm_id:crmId,medusa_customer_id:liveChatKey.nullish(),crm_message_id:reference,
  external_message_id:crmReference.nullish(),external_conversation_id:crmReference.nullish(),
  revision:z.union([chatSequence,numeric]).default('0'),
}
const content = {
  crm_conversation_id:reference,channel:liveChatChannel,kind,text:z.string().max(64000).nullish(),
  occurred_at:instant,media_state:mediaState.optional(),
  attachments:z.array(z.object({
    type:z.enum(['image','video','audio','file']),url:z.url().max(8192).nullish(),
    originalUrl:z.url().max(8192).nullish(),media_state:mediaState.optional(),
  })).max(30).default([]),
  cards:z.array(z.object({type:z.string().max(80).optional(),title:z.string().max(500).optional(),
    description:z.string().max(2000).optional()})).max(20).default([]),
  reply_to_external_message_id:crmReference.nullish(),reply_to_crm_message_id:reference.nullish(),
}
// Only the customer-visible feeds accept provider-specific kinds. Never map private records to text.
const providerKind = z.string().trim().min(1).refine(value=>
  !/(^|[\s_.:-])(note|internal|private|ticket|complaint|failed)([\s_.:-]|$)/i.test(value))
const optionalMediaUrl = z.union([z.literal('').transform(()=>undefined),z.url().max(8192)]).nullish()
// Project only fields needed by the media proxy. Nullable provider metadata and sender details stay private.
const visibleAttachment = z.object({
  type:z.string().trim().min(1).transform(value=>chatAttachment.shape.type.safeParse(value).data ?? 'file'),
  url:optionalMediaUrl,originalUrl:optionalMediaUrl,media_state:mediaState.nullish(),
})
// Project only public fields, regardless of provider-specific actor metadata.
export const crmMessageReaction = z.object({
  emoji:chatReaction.shape.emoji,actor_role:chatReaction.shape.actorRole,reacted_at:instant,
})
export const crmVisibleMessage = z.strictObject({
  ...target,...content,kind:providerKind,attachments:z.array(visibleAttachment).max(30).default([]),
  media_state:mediaState.nullish(),account_id:reference.nullish(),direction:omniChatMessage.shape.direction,
  workspace_id:reference.optional(),cus_code:z.string().nullish(),sender:z.object({}).optional(),
  status:z.enum(['received','sent','delivered','read']).optional(),
  is_edited:z.boolean().default(false),edited_at:instant.nullish(),
  sender_role:z.enum(['customer','support']).optional(),
  reactions:z.array(crmMessageReaction).optional(),
}).refine(m=>!m.status || (m.direction==='inbound')===(m.status==='received'))
  .refine(m=>!m.sender_role || (m.direction==='inbound')===(m.sender_role==='customer'))
  .transform(m=>({...m,kind:kind.safeParse(m.kind).data ?? (m.attachments.length?'file':'text')}))
export const crmOutbound = z.strictObject({
  event_type:z.literal('operator.message.sent').optional(),schema_version:z.literal(1).optional(),
  ...content,idempotency_key:crmReference,send_command_id:reference,crm_message_id:reference,
  external_conversation_id:crmReference,canonical_crm_id:crmId,medusa_customer_id:liveChatKey.nullish(),
  account_id:crmLiveChatAccount,channel:z.literal('live_chat'),
  sender:z.object({role:z.enum(['support','operator','agent']),display_name:z.string().nullable()}),
}).refine(m=>!!m.text?.trim() || m.attachments.length>0 || m.cards.length>0)
export const crmConfirmation = z.strictObject({
  ok:z.literal(true),external_message_id:crmReference,deduplicated:z.boolean(),occurred_at:instant,
})
export const crmLookup = z.discriminatedUnion('found',[
  z.strictObject({ok:z.literal(true),found:z.literal(true),external_message_id:crmReference,crm_message_id:reference,occurred_at:instant}),
  z.strictObject({ok:z.literal(false),found:z.literal(false)}),
])
export const crmMediaRefresh = z.union([
  z.strictObject({external_message_id:crmReference,attachment_index:z.int().nonnegative().default(0)}),
  z.strictObject({upload_id:liveChatKey}),
])
export const crmMediaGrant = grant
export const crmVisibleMessageUpserted = z.strictObject({type:z.literal('customer.visible_message.upserted'),data:crmVisibleMessage})
export const crmSyncEvent = z.discriminatedUnion('type',[
  crmVisibleMessageUpserted,
  z.strictObject({type:z.literal('customer.visible_message.deleted'),data:z.strictObject({...target,
    canonical_crm_id:crmId.optional(),revision:z.union([chatSequence,numeric]).optional(),deleted_at:instant.nullish()})}),
  z.strictObject({type:z.literal('customer.merged'),data:z.strictObject({from_crm_id:crmId,to_crm_id:crmId})}),
  z.strictObject({type:z.literal('customer.identity_reassigned'),data:z.strictObject({
    medusa_customer_id:liveChatKey,crm_id:crmId,from_crm_id:crmId.nullish(),
  })}),
])
// Skip only unrecognized channels. Malformed messages on supported channels still fail validation.
const supportedChannels = new Set<string>(liveChatChannel.options)
export const unsupportedCrmChannel = (value:unknown)=>typeof value==='string' && value.length>0 && !supportedChannels.has(value)
const historyMessages = z.array(z.union([
  crmVisibleMessage,z.object({channel:z.string().refine(unsupportedCrmChannel)}).transform(()=>null),
])).max(50).transform(rows=>rows.filter(row=>row!==null))
const historyCursor = z.string().max(2048).nullish()
export const crmHistoryPage = z.union([
  z.object({canonical_crm_id:crmId.optional(),data:historyMessages,nextCursor:historyCursor})
    .transform(({canonical_crm_id,data,nextCursor})=>({canonical_crm_id,messages:data,next_cursor:nextCursor})),
  z.object({canonical_crm_id:crmId.optional(),messages:historyMessages,next_cursor:historyCursor}),
])
export type CrmVisibleMessage = z.infer<typeof crmVisibleMessage>
export type CrmMessageReaction = z.infer<typeof crmMessageReaction>
export type CrmSyncEvent = z.infer<typeof crmSyncEvent>
export type CrmInbound = z.infer<typeof crmInbound>
export type CrmReceipt = z.infer<typeof crmReceipt>
export type CrmOutbound = z.infer<typeof crmOutbound>

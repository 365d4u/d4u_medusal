// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { z } from 'zod'

export const liveChatChannel = z.enum(['live_chat','whatsapp','instagram','imessage','facebook','email','apple_messages'])
export const liveChatMime = z.enum(['image/jpeg','image/png','image/webp','image/gif'])
export const liveChatMaxBytes = 10 * 1024 * 1024
export const liveChatKey = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
export const chatSequence = z.string().regex(/^(0|[1-9]\d{0,18})$/).refine(v => BigInt(v) <= 9223372036854775807n)
const crmId = chatSequence.refine(v => v !== '0')
const instant = z.iso.datetime({offset:true})
const normalizedEmoji = z.string().trim().min(1).refine(value=>
  !/[\s\p{Cc}\p{Cs}]/u.test(value) && Array.from(value).length<=32)
  .transform(value=>value==='❤'?'❤️':value)
export function normalizeReactionEmoji(value:string) {
  return normalizedEmoji.parse(value)
}
export const chatReaction = z.strictObject({
  emoji:normalizedEmoji,actorRole:z.enum(['customer','support']),reactedAt:instant,
})
export const chatReactionRequest = z.strictObject({action:z.enum(['add','remove']),emoji:normalizedEmoji})
const context = z.strictObject({
  orderId:liveChatKey.optional(),productId:liveChatKey.optional(),
  client_platform:z.enum(['web','ios_app','android_app']).optional(),
  client_origin:z.string().trim().min(1).max(120).optional(),
}).nullable()
const direction = z.enum(['inbound','outbound'])
const kind = z.enum(['text','media'])
const deliveryStatus = z.enum(['queued','sent','delivered','failed'])
export const liveChatClaims = z.object({
  sub:liveChatKey, flow_crm_id:crmId.nullable(), cus_code:liveChatKey.nullable(),
  display_name:z.string().max(200), verified_email:z.email().nullable(), allow_crm_history:z.boolean().default(true),
  login_email:z.string().max(320).nullish(),exp:z.int(), iat:z.int(),
}).refine(v => v.exp > v.iat && v.exp - v.iat <= 600)
  .refine(v => v.allow_crm_history ? v.verified_email!==null :
    v.verified_email===null && v.flow_crm_id===null && v.cus_code===null)
export const chatSessionResponse = z.discriminatedUnion('enabled',[
  z.strictObject({enabled:z.literal(true),token:z.string(),expires_at:instant,chat_api_base_url:z.url()}),
  z.strictObject({enabled:z.literal(false),token:z.null(),expires_at:z.null(),chat_api_base_url:z.null()}),
])
export const chatAttachment = z.strictObject({
  uploadId:liveChatKey, type:z.enum(['image','video','audio','file']), mediaState:z.enum(['pending','ready','unavailable']).optional(), mimeType:z.string().optional(), sizeBytes:z.int().positive().optional(),
})
export const chatReplyTo = z.strictObject({
  id:liveChatKey,channel:liveChatChannel,senderRole:z.enum(['customer','support']),
  senderDisplayName:z.string(),kind,text:z.string().nullable(),deleted:z.boolean(),attachmentCount:z.int().nonnegative(),
}).refine(v=>!v.deleted || (v.text===null && v.attachmentCount===0))
export const omniChatMessage = z.strictObject({
  id:liveChatKey,channel:liveChatChannel,direction,senderRole:z.enum(['customer','support']),
  senderDisplayName:z.string(),kind,text:z.string().nullable(),attachments:z.array(chatAttachment),
  reactions:z.array(chatReaction).default([]),isEdited:z.boolean().optional(),editedAt:instant.nullish(),
  cards:z.array(z.strictObject({type:z.string().optional(),title:z.string().optional(),description:z.string().optional()})).optional(),
  context,replyTo:chatReplyTo.nullish(),deliveryStatus,occurredAt:instant,sequenceId:chatSequence,
})
export const chatReactionResponse = z.strictObject({message:omniChatMessage})
export const chatBootstrap = z.strictObject({
  unreadCount:z.int().nonnegative(),channels:z.array(liveChatChannel),realtime:z.boolean(),
  uploads:z.strictObject({mimeTypes:z.array(liveChatMime),maxBytes:z.int(),maxAttachments:z.int()}),
})
export const chatPageQuery = z.strictObject({
  channel:z.union([liveChatChannel,z.literal('all')]).default('all'),
  before_seq:chatSequence.optional(),after_seq:chatSequence.optional(),limit:z.coerce.number().int().min(1).max(50).default(30),
}).refine(v => !(v.before_seq && v.after_seq))
export const chatPage = z.strictObject({ messages:z.array(omniChatMessage),hasMore:z.boolean() })
export const chatSend = z.strictObject({
  client_message_id:liveChatKey,replyToMessageId:liveChatKey.optional(),text:z.string().trim().min(1).max(8000).optional(),
  upload_ids:z.array(liveChatKey).max(5).default([]),context:context.default(null),
}).refine(v => !!v.text || !!v.upload_ids.length).refine(v => new Set(v.upload_ids).size === v.upload_ids.length)
export const chatRead = z.strictObject({last_read_sequence_id:chatSequence})
export const chatReadResponse = z.strictObject({lastReadSequenceId:chatSequence,unreadCount:z.int().nonnegative()})
export const chatUploadPrepare = z.strictObject({
  mime_type:liveChatMime,file_name:z.string().trim().min(1).max(255),size_bytes:z.int().positive().max(liveChatMaxBytes),
})
export const chatUploadPrepared = z.strictObject({
  uploadId:liveChatKey,putUrl:z.url(),headers:z.strictObject({'Content-Type':liveChatMime,'If-None-Match':z.literal('*')}),
})
export const chatUploadComplete = z.strictObject({upload_id:liveChatKey})
export const chatStreamEvent = z.discriminatedUnion('type',[
  z.strictObject({type:z.literal('message.upserted'),message:omniChatMessage}),
  z.strictObject({type:z.literal('message.deleted'),id:liveChatKey}),
  z.strictObject({type:z.literal('message.status'),id:liveChatKey,deliveryStatus}),
  z.strictObject({type:z.literal('unread.updated'),unreadCount:z.int().nonnegative()}),
  z.strictObject({type:z.literal('ping')}),
  z.strictObject({type:z.literal('resync.required')}),
])
export type OmniChatMessage = z.infer<typeof omniChatMessage>
export type ChatReaction = z.infer<typeof chatReaction>
export type ChatReactionRequest = z.infer<typeof chatReactionRequest>
export type ChatReactionResponse = z.infer<typeof chatReactionResponse>
export type ChatReplyTo = z.infer<typeof chatReplyTo>
export type LiveChatClaims = z.infer<typeof liveChatClaims>
export type ChatStreamEvent = z.infer<typeof chatStreamEvent>
export type ChatSend = z.infer<typeof chatSend>
export type ChatBootstrap = z.infer<typeof chatBootstrap>
export type ChatPage = z.infer<typeof chatPage>
export type ChatSessionResponse = z.infer<typeof chatSessionResponse>
export type ChatRead = z.infer<typeof chatRead>
export type ChatUploadPrepare = z.infer<typeof chatUploadPrepare>
export type ChatUploadComplete = z.infer<typeof chatUploadComplete>

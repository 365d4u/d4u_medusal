// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { z } from 'zod'
import { sanitizeChatTracking } from './live-chat-attribution'
export * from './live-chat-attribution'

export const liveChatChannel = z.enum(['live_chat','whatsapp','instagram','imessage','facebook','email','apple_messages'])
export const liveChatImageMime = z.enum(['image/jpeg','image/png','image/webp','image/gif'])
export const liveChatVideoMime = z.enum(['video/mp4','video/quicktime','video/webm'])
export const liveChatMime = z.enum([...liveChatImageMime.options,...liveChatVideoMime.options])
export const liveChatMaxBytes = 10 * 1024 * 1024
export const liveChatMaxVideoBytes = 50 * 1024 * 1024
export function liveChatUploadType(mime:string) {
  return liveChatMime.parse(mime).startsWith('video/') ? 'video' : 'image'
}
export const liveChatKey = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
export const chatSequence = z.string().regex(/^(0|[1-9]\d{0,18})$/, {abort:true}).refine(v => BigInt(v) <= 9223372036854775807n)
const crmId = chatSequence.refine(v => v !== '0')
const instant = z.iso.datetime({offset:true})
export const liveChatPresenceStatus = z.enum(['online','away','offline'])
export const liveChatPresenceSurface = z.enum(['chat','site'])
export const liveChatClientPlatform = z.enum(['web','ios_app','android_app'])
const visibility = z.enum(['visible','hidden'])
export const chatStreamQuery = z.strictObject({
  read_version:z.literal('1').optional(),
  since_seq:chatSequence.optional(),surface:liveChatPresenceSurface.optional(),view:liveChatPresenceSurface.optional(),
  visibility:visibility.default('visible'),client_platform:liveChatClientPlatform.default('web'),
}).transform(({view,surface,...rest})=>({...rest,surface:surface ?? view ?? 'site'}))
export const chatStreamReady = z.strictObject({type:z.literal('ready'),connection_id:z.uuid()})
export const chatPresenceRequest = z.strictObject({
  connection_id:z.uuid(),visibility,surface:liveChatPresenceSurface,
  client_platform:liveChatClientPlatform.optional(),leaving:z.boolean().optional(),
})
export const chatPresenceResponse = z.strictObject({ok:z.literal(true)})
export const liveChatCustomerPresenceSnapshot = z.strictObject({
  status:liveChatPresenceStatus,surface:liveChatPresenceSurface.nullable(),client_platform:liveChatClientPlatform.nullable(),
  last_active_at:instant.nullable(),updated_at:instant.nullable(),active_connections:z.int().nonnegative(),
}).refine(v=>v.status==='offline' ? v.surface===null && v.active_connections===0 : v.surface!==null && v.client_platform!==null)
export type LiveChatPresenceStatus = z.infer<typeof liveChatPresenceStatus>
export type LiveChatPresenceSurface = z.infer<typeof liveChatPresenceSurface>
export type LiveChatClientPlatform = z.infer<typeof liveChatClientPlatform>
export type ChatPresenceRequest = z.infer<typeof chatPresenceRequest>
export type ChatPresenceResponse = z.infer<typeof chatPresenceResponse>
export type ChatStreamQuery = z.infer<typeof chatStreamQuery>
export type LiveChatCustomerPresenceSnapshot = z.infer<typeof liveChatCustomerPresenceSnapshot>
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
  client_platform:liveChatClientPlatform.optional(),
  client_origin:z.string().trim().min(1).max(120).optional(),
}).nullable()
// Send-only hints must never become part of the public history/SSE schema.
const sendContext = context.unwrap().extend({
  page_url:z.unknown().optional(),attribution:z.unknown().optional(),
}).transform(({page_url,attribution,...visible})=>({
  ...visible,...sanitizeChatTracking(attribution,page_url),
})).nullable()
const direction = z.enum(['inbound','outbound'])
const kind = z.enum(['text','media'])
const deliveryStatus = z.enum(['queued','sent','delivered','failed'])
export const liveChatClaims = z.object({
  purpose:z.never().optional(),aud:z.never().optional(),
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
  reactions:z.array(chatReaction).default([]),isEdited:z.boolean().default(false),editedAt:instant.nullable().default(null),
  isDeleted:z.boolean().default(false),recalledAt:instant.nullable().default(null),
  cards:z.array(z.strictObject({type:z.string().optional(),title:z.string().optional(),description:z.string().optional()})).optional(),
  context,replyTo:chatReplyTo.nullish(),deliveryStatus,occurredAt:instant,sequenceId:chatSequence,
}).refine(m=>!m.isDeleted || (m.text===null && !m.attachments.length && !m.reactions.length &&
  !m.cards?.length && !m.context && !m.replyTo && !!m.recalledAt))
export const liveChatMaxEditChars = 2000
export const chatEditRequest = z.strictObject({text:z.string().trim().min(1).max(liveChatMaxEditChars)})
export const chatEditResponse = z.strictObject({message:omniChatMessage.refine(m=>!m.isDeleted)})
export const chatRecallResponse = z.strictObject({message:omniChatMessage.refine(m=>m.isDeleted)})
export type ChatEditRequest = z.infer<typeof chatEditRequest>
export type ChatEditResponse = z.infer<typeof chatEditResponse>
export type ChatRecallResponse = z.infer<typeof chatRecallResponse>
export const chatReactionResponse = z.strictObject({message:omniChatMessage})
export const chatBootstrap = z.strictObject({
  unreadCount:z.int().nonnegative(),channels:z.array(liveChatChannel),realtime:z.boolean(),
  attribution:z.boolean().catch(false).optional(),
  version:chatSequence.optional(),
  editRecall:z.strictObject({enabled:z.boolean(),editWindowSeconds:z.int().nonnegative(),
    recallWindowSeconds:z.int().nonnegative(),maxEditChars:z.literal(liveChatMaxEditChars)}).optional(),
  uploads:z.strictObject({mimeTypes:z.array(liveChatMime),maxBytes:z.int(),maxAttachments:z.int(),
    maxVideoBytes:z.int().positive().optional(),maxVideos:z.literal(1).optional()}),
})
export const chatPageQuery = z.strictObject({
  channel:z.union([liveChatChannel,z.literal('all')]).default('all'),
  around_message_id:liveChatKey.optional(),newer_than_seq:chatSequence.optional(),
  before_seq:chatSequence.optional(),after_seq:chatSequence.optional(),limit:z.coerce.number().int().min(1).max(50).default(30),
}).refine(v => [v.before_seq,v.after_seq,v.around_message_id,v.newer_than_seq].filter(Boolean).length<=1)
export const chatPage = z.strictObject({ messages:z.array(omniChatMessage),hasMore:z.boolean(),
  target_found:z.boolean().optional(),before_seq:chatSequence.nullish(),newer_than_seq:chatSequence.nullish() })
export const chatSend = z.strictObject({
  client_message_id:liveChatKey,replyToMessageId:liveChatKey.optional(),text:z.string().trim().min(1).max(8000).optional(),
  upload_ids:z.array(liveChatKey).max(5).default([]),context:sendContext.default(null),
}).refine(v => !!v.text || !!v.upload_ids.length).refine(v => new Set(v.upload_ids).size === v.upload_ids.length)
export const chatRead = z.strictObject({
  last_read_sequence_id:chatSequence.optional(),read_seq:chatSequence.optional(),up_to_sequence_id:chatSequence.optional(),
  // A bad hint must not prevent the authenticated local cursor update.
  seen_live_chat_message_id:z.string().transform(id=>z.uuid().safeParse(id).data).optional(),
  client_platform:liveChatClientPlatform.optional(),
}).transform(({last_read_sequence_id,read_seq,up_to_sequence_id,...rest},ctx)=>{
  const seq = last_read_sequence_id ?? read_seq ?? up_to_sequence_id
  if (!seq || [read_seq,up_to_sequence_id].some(v=>v!==undefined && v!==seq)) {
    ctx.addIssue({code:'custom',message:'Expected one unambiguous read sequence'})
    return z.NEVER
  }
  return {...rest,last_read_sequence_id:seq}
})
export const chatReadResponse = z.strictObject({
  lastReadSequenceId:chatSequence,unreadCount:z.int().nonnegative(),version:chatSequence.optional(),
})
export const chatUploadPrepare = z.strictObject({
  mime_type:liveChatMime,file_name:z.string().trim().min(1).max(255),size_bytes:z.int().positive(),
}).refine(v=>v.size_bytes<=(liveChatUploadType(v.mime_type)==='video'?liveChatMaxVideoBytes:liveChatMaxBytes))
export const chatUploadPrepared = z.strictObject({
  uploadId:liveChatKey,putUrl:z.url(),headers:z.strictObject({'Content-Type':liveChatMime,'If-None-Match':z.literal('*')}),
})
export const chatUploadComplete = z.strictObject({upload_id:liveChatKey})
export const chatMediaUrlResponse = z.strictObject({
  url:z.union([z.url({protocol:/^https?$/}),z.string().regex(/^\/chat-api\/v1\/chat\/media\/[\w-]+\/play\?ticket=[\w-]+\.[\w-]+$/)]),
  expires_at:instant,mime_type:z.string().min(1),type:z.enum(['image','video','file']),
})
export type ChatMediaUrlResponse = z.infer<typeof chatMediaUrlResponse>
export const chatStreamEvent = z.discriminatedUnion('type',[
  chatStreamReady,
  z.strictObject({type:z.literal('message.upserted'),message:omniChatMessage}),
  z.strictObject({type:z.literal('message.deleted'),id:liveChatKey,isDeleted:z.literal(true).optional(),recalledAt:instant.optional()}),
  z.strictObject({type:z.literal('message.status'),id:liveChatKey,deliveryStatus}),
  z.strictObject({type:z.literal('unread.updated'),unreadCount:z.int().nonnegative(),version:chatSequence.optional()}),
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

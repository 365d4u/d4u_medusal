// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { z } from 'zod'
import { chatSequence, liveChatKey, chatSend } from './live-chat'
import { crmReference, inboundIdentity } from './live-chat-crm'

// Order media keys are canonical ASCII paths. Reject escapes, dot segments,
// query strings and alternate authorities before URL normalization.
export const chatOrderMediaUrl = z.string().max(2048).regex(
  /^https:\/\/img\.3654u\.top\/c365\/order-media\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/
).refine(url=>!url.includes('..') && !url.split('/').includes('.'))

const extensions:Record<string,string[]> = {
  'image/jpeg':['jpg','jpeg'],'image/webp':['webp'],'image/png':['png'],'image/gif':['gif'],'image/avif':['avif'],
  'video/mp4':['mp4'],'video/quicktime':['mov'],'video/webm':['webm'],
}
const media = {
  url:chatOrderMediaUrl,file_name:z.string().min(1).max(255).regex(/^[^\x00-\x1f\x7f/\\]+$/),
  size_bytes:z.int().min(0).max(104857600),mime_type:z.string(),
}
function matchesMedia(file:{url:string;mime_type:string},type:string) {
  const ext = /\.([A-Za-z0-9]+)$/.exec(file.url)?.[1].toLowerCase()
  return !!ext && file.mime_type.startsWith(type+'/') && Object.prototype.hasOwnProperty.call(extensions,file.mime_type) &&
    extensions[file.mime_type].includes(ext)
}
export function isChatOrderMedia(url:string,kind:'image'|'video') {
  return chatOrderMediaUrl.safeParse(url).success &&
    Object.keys(extensions).some(mime_type=>matchesMedia({url,mime_type},kind))
}
const dimension = z.int().positive()
const attachments = z.array(z.strictObject({
  ...media,kind:z.enum(['image','video']),width:dimension.optional(),height:dimension.optional(),
}).refine(f=>matchesMedia(f,f.kind) && (f.kind!=='image' || f.size_bytes<=32*1024*1024))).max(20)

const mirroredAttachments = z.array(z.strictObject({
  ...media,type:z.enum(['image','video','audio','file']),expires_at:z.iso.datetime({offset:true}).nullable(),
  width:dimension.nullish(),height:dimension.nullish(),sha256:z.string().regex(/^[a-f0-9]{64}$/).nullish(),
}).refine(f=>matchesMedia(f,f.type))).max(20)
const automationOrigin = z.string().min(1).max(64).regex(/^[a-z0-9._-]+$/i)
const card = z.strictObject({
  title:z.string().min(1).max(200),subtitle:z.string().max(500).nullish(),
  actions:z.array(z.strictObject({
    label:z.string().min(1).max(80),url:z.url({protocol:/^https?$/}).max(2048).nullish(),
  })).max(5).optional(),
})
// Website presentation fields stay local. Reject conflicting subtitle aliases
// and overlong content before enqueueing rather than truncating in the worker.
const websiteCards = z.array(card.extend({
  type:z.string().max(80).optional(),description:z.string().max(500).optional(),
}).refine(c=>c.subtitle==null || c.description===undefined || c.subtitle===c.description)).max(10)
export function outboundDisplayName(value:unknown) {
  const name = typeof value==='string' ? value.trim() : ''
  return name && name.length<=200 && name!=='Customer' ? name : undefined
}

const hints = z.strictObject({
  display_name:z.string().max(200).optional(),
  crm_id:inboundIdentity.crm_id.unwrap().optional(),cus_code:liveChatKey.max(64).optional(),verified_email:z.email().max(254).optional(),
})
// Extend the allowlist explicitly. Never forward arbitrary order snapshots.
const context = {
  automation_origin:automationOrigin,text:z.string().max(16000).refine(s=>!!s.trim()).optional(),
  cards:websiteCards.optional(),
  metadata:z.strictObject({order_no:z.string().regex(/^[A-Za-z0-9#][A-Za-z0-9 _./-]{0,79}$/).optional(),stage:crmReference.optional(),
    version:z.union([z.int().nonnegative(),crmReference]).optional()}).optional(),
}
export const medusaOutboundRequest = z.strictObject({
  idempotency_key:crmReference,medusa_customer_id:liveChatKey,...context,
  attachments:attachments.default([]),customer_hints:hints.optional(),
}).refine(m=>!!m.text || m.attachments.length>0)
export const medusaOutboundResponse = z.strictObject({
  message_id:liveChatKey,external_message_id:crmReference,conversation_id:crmReference,
  deduplicated:z.boolean(),crm_mirror_queued:z.boolean(),
})
const mirrorId = z.string().min(1).max(200)
const mirrorMetadata = z.record(z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/),
  z.union([z.string().max(512),z.number().finite(),z.boolean(),z.null()]))
  .refine(value=>Object.keys(value).length<=32 && new TextEncoder().encode(JSON.stringify(value)).length<=4096)

// CRM 81bd27c3c. This is a flat wire envelope, separate from customer.message.created.
export const crmOperatorMessageMirrored = z.strictObject({
  schema_version:z.literal(1),event_type:z.literal('operator.message.mirrored'),
  external_event_id:mirrorId,account_id:z.string().min(1).max(100),external_conversation_id:mirrorId,
  external_message_id:mirrorId,medusa_customer_id:mirrorId,
  crm_id:chatSequence.refine(id=>id!=='0').nullish(),cus_code:z.string().max(64).nullish(),
  customer_profile:z.strictObject({
    display_name:z.string().max(200).nullish(),verified_email:z.string().max(254).nullish(),
    login_email:z.email().max(320).nullish(),
  }).nullable(),
  automation_origin:automationOrigin,kind:z.enum(['text','image','video','audio','file']),
  text:z.string().max(16000).nullable(),attachments:mirroredAttachments,
  cards:z.array(card).max(10).nullish(),metadata:mirrorMetadata.nullish(),
  reply_to_external_message_id:z.string().nullish(),reply_to_crm_message_id:z.string().nullish(),
  occurred_at:z.iso.datetime({offset:true}),
}).refine(m=>m.external_event_id==='mirror:'+m.external_message_id &&
  m.kind===(m.attachments[0]?.type ?? 'text') && (!!m.text?.trim() || m.attachments.length>0))

export const chatNoticeToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const masked = z.string().max(320).regex(/^[^@]*\*+@[^@]+$/)
export const chatNoticeResponse = z.discriminatedUnion('state',[
  z.strictObject({state:z.literal('invalid')}),
  z.strictObject({state:z.literal('matched'),message_id:liveChatKey.nullable(),automation_origin:automationOrigin}),
  z.strictObject({state:z.literal('wrong_account'),masked_email:masked}),
  z.strictObject({state:z.literal('unauthenticated'),masked_email:masked,email_hint_token:chatNoticeToken.optional()}),
])
export type ChatNoticeResponse = z.infer<typeof chatNoticeResponse>
export type MedusaOutboundRequest = z.input<typeof medusaOutboundRequest>

// Opt-in GET ?guest=1 keeps the original strict notice response wire-compatible.
const instant = z.iso.datetime({offset:true})
export const chatNoticeGuestInfo = z.discriminatedUnion('status',[
  z.strictObject({
    status:z.literal('valid'),masked_email:masked,account_match:z.boolean().nullable(),
    guest_access_mode:z.enum(['guest_ready','otp_required_guest_expired','unavailable']),
    guest_expires_at:instant,expires_at:instant,anchor_message_id:liveChatKey.nullable(),
  }),
  z.strictObject({
    status:z.enum(['expired','revoked','not_found']),guest_access_mode:z.literal('unavailable'),
  }),
])
export const batchAnchors = z.array(z.strictObject({
  message_id:liveChatKey,external_message_id:z.string().regex(/^wlc_sys_[a-f0-9]{64}$/),order_no:z.string().min(1).max(128),
})).min(2).max(5)
export const noticeGuestAnchor = z.strictObject({
  anchor_scope:z.literal('batch').optional(),anchor_messages:batchAnchors.optional(),
  medusa_customer_id:liveChatKey,anchor_message_id:liveChatKey,external_message_id:z.string().regex(/^wlc_sys_[a-f0-9]{64}$/),
 }).refine(a=>a.anchor_messages ? a.anchor_scope==='batch' &&
  a.anchor_message_id===a.anchor_messages[0].message_id && a.external_message_id===a.anchor_messages[0].external_message_id &&
  new Set(a.anchor_messages.map(m=>m.message_id)).size===a.anchor_messages.length &&
  new Set(a.anchor_messages.map(m=>m.external_message_id)).size===a.anchor_messages.length : !a.anchor_scope)
export const noticeGuestAudience = 'd4u-live-chat-notice-guest'
export const noticeGuestClaims = noticeGuestAnchor.safeExtend({
  purpose:z.literal('notice_guest_chat'),aud:z.literal(noticeGuestAudience),
  notice_link_id:z.uuid(),guest_expires_at:z.int().positive(),iat:z.int().positive(),exp:z.int().positive(),
}).refine(v=>v.exp>v.iat && v.exp-v.iat<=600 && v.exp<=v.guest_expires_at && v.guest_expires_at-v.iat<=72*3600)
export const noticeGuestSession = z.strictObject({
  token:z.string().min(1),expires_at:instant,guest_expires_at:instant,
  chat_api_base_url:z.url(),anchor_message_id:liveChatKey,
})
export const noticeGuestError = z.object({code:z.enum([
  'INVALID_NOTICE','NOTICE_REVOKED','NOTICE_EXPIRED','GUEST_WINDOW_EXPIRED','NOTICE_UNAVAILABLE',
  'WRONG_ACCOUNT','CHAT_UNAVAILABLE','RATE_LIMITED','INVALID_INPUT','ACCOUNT_UNAVAILABLE',
])})
export const noticeGuestPageQuery = z.strictObject({
  before_seq:chatSequence.optional(),after_seq:chatSequence.optional(),
  limit:z.coerce.number().int().min(1).max(50).default(30),
}).refine(q=>!q.before_seq || !q.after_seq)
export const noticeGuestSend = chatSend.refine(m=>!m.replyToMessageId && !m.context)
export type ChatNoticeGuestInfo = z.infer<typeof chatNoticeGuestInfo>
export type NoticeGuestClaims = z.infer<typeof noticeGuestClaims>
export type NoticeGuestSession = z.infer<typeof noticeGuestSession>

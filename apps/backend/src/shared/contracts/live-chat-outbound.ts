// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { z } from 'zod'
import { liveChatKey, liveChatImageMime, liveChatVideoMime } from './live-chat'
import { crmChatCards, crmReference, inboundIdentity } from './live-chat-crm'

// Order media keys are canonical ASCII paths. Reject escapes, dot segments,
// query strings and alternate authorities before URL normalization.
export const chatOrderMediaUrl = z.string().max(2048).regex(
  /^https:\/\/img\.3654u\.top\/c365\/order-media\/(?:[a-zA-Z0-9_-][a-zA-Z0-9._-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/
)
const dimensions = {width:z.int().positive().optional(),height:z.int().positive().optional()}
const file = {url:chatOrderMediaUrl,file_name:z.string().min(1).max(255).regex(/^[^\x00-\x1f\x7f/\\]+$/),...dimensions}
const image = {mime_type:liveChatImageMime,size_bytes:z.int().positive().max(32*1024*1024).optional()}
const video = {mime_type:liveChatVideoMime,size_bytes:z.int().positive().max(512*1024*1024).optional()}
const attachments = z.array(z.discriminatedUnion('kind',[
  z.strictObject({...file,...image,kind:z.literal('image')}),z.strictObject({...file,...video,kind:z.literal('video')}),
])).max(20)
const expiry = {expires_at:z.iso.datetime({offset:true}).optional()}
const mirroredAttachments = z.array(z.discriminatedUnion('type',[
  z.strictObject({...file,...image,...expiry,type:z.literal('image')}),
  z.strictObject({...file,...video,...expiry,type:z.literal('video')}),
])).max(20)
const automationOrigin = z.string().max(100).regex(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/)
const hints = z.strictObject({
  crm_id:inboundIdentity.crm_id.unwrap().optional(),cus_code:liveChatKey.optional(),verified_email:z.email().max(320).optional(),
})
// Extend the allowlist explicitly. Never forward arbitrary order snapshots.
const context = {
  automation_origin:automationOrigin,text:z.string().max(16000).refine(s=>!!s.trim()).optional(),
  cards:crmChatCards.optional(),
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
export const crmOperatorMessageMirrored = z.strictObject({
  ...inboundIdentity,event_type:z.literal('operator.message.mirrored'),external_message_id:crmReference,
  customer_profile:z.strictObject({display_name:z.string(),verified_email:z.email().nullable()}),
  occurred_at:z.iso.datetime({offset:true}),
  message:z.strictObject({...context,attachments:mirroredAttachments}).refine(m=>!!m.text || m.attachments.length>0),
}).refine(m=>m.external_event_id==='mirror:'+m.external_message_id)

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

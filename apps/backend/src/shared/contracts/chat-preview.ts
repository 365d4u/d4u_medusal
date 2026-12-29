// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { z } from 'zod'
import { liveChatChannel, liveChatKey, chatSequence } from './live-chat'

export const previewChannel = z.enum(['all', ...liveChatChannel.options])
export const previewTicket = z.string().regex(/^[A-Za-z0-9_-]{32,4096}$/)
export const previewHistoryQuery = z.strictObject({
  channel: previewChannel.optional(), earlier: previewTicket.optional(),
}).refine(q => !q.earlier || !!q.channel)
export const previewMediaQuery = z.strictObject({ key: previewTicket })

// Only the backend creates this request. The signature covers the operation and its entire query.
export const staffPreviewRequest = z.strictObject({
  purpose: z.literal('staff_preview'), iat: z.int(), exp: z.int(),
  view: z.string().regex(/^[A-Za-z0-9_-]{43}$/), medusa_customer_id: liveChatKey,
  flow_crm_id: chatSequence.refine(id => id !== '0').nullable(), allow_crm_history: z.boolean(),
  request: z.discriminatedUnion('resource', [
    z.strictObject({ resource: z.literal('messages'), query: previewHistoryQuery }),
    z.strictObject({ resource: z.literal('media'), query: previewMediaQuery }),
  ]),
}).refine(a => a.exp > a.iat && a.exp - a.iat <= 30 && (a.allow_crm_history || !a.flow_crm_id))

// Project only display fields. Never pass through account, CRM, upload or source identifiers.
export const previewHistoryPage = z.object({
  channel: previewChannel,
  messages: z.array(z.object({
    channel: liveChatChannel, side: z.enum(['customer','support']), at: z.iso.datetime({offset:true}),
    text: z.string().max(64000).nullable(),
    attachment: z.enum(['image','video','audio','file','share']).nullable(),
    media: z.array(z.object({ key: previewTicket, type: z.enum(['image','video']) })).max(30),
  })).max(30),
  earlier: previewTicket.nullable(),
  partial: z.boolean().optional(),
  empty_reason: z.enum(['missing_customer_email','chat_not_configured']).optional(),
}).refine(page => page.channel === 'all' || page.messages.every(m => m.channel === page.channel))

export type StaffPreviewRequest = z.infer<typeof staffPreviewRequest>
export type PreviewHistoryPage = z.infer<typeof previewHistoryPage>

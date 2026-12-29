import { z } from 'zod'
import { crmLiveChatAccount } from './contracts'

const enabled = z.enum(['true','false']).default('false').transform(v=>v==='true')
const settings = z.object({
  LIVE_CHAT_JWT_SECRET:z.string().min(32),
  LIVE_CHAT_EDIT_RECALL_ENABLED:enabled,
  LIVE_CHAT_EDIT_WINDOW_SECONDS:z.coerce.number().int().min(0).max(2147483647).default(900),
  LIVE_CHAT_RECALL_WINDOW_SECONDS:z.coerce.number().int().min(0).max(2147483647).default(120),
  MEDUSA_INTERNAL_WEBHOOK_SECRET:z.preprocess(v=>v===''?undefined:v,z.string().refine(s=>s.trim().length>=32).optional()),
  CRM_LIVE_CHAT_MIRROR_OUTBOUND_ENABLED:enabled,
  CRM_LIVE_CHAT_WEBHOOK_URL:z.preprocess(v=>v===''?undefined:v,z.url({protocol:/^https?$/}).optional()),
  CRM_LIVE_CHAT_WEBHOOK_SECRET:z.string().min(32),
  CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL:z.url({protocol:/^https?$/}).optional(),
  CRM_LIVE_CHAT_DRY_RUN:enabled,
  CRM_LIVE_CHAT_SEND_REPLY_TO_CRM_ID:enabled,
  CRM_LIVE_CHAT_SEND_REACTIONS:enabled,
  CRM_LIVE_CHAT_SEND_READ_RECEIPTS:enabled,
  CRM_LIVE_CHAT_READ_RECEIPT_WEBHOOK_URL:z.preprocess(v=>v===''?undefined:v,z.url({protocol:/^https?$/}).optional()),
  CRM_LIVE_CHAT_SEND_PRESENCE:enabled,
  CRM_LIVE_CHAT_PRESENCE_WEBHOOK_URL:z.url({protocol:/^https?$/}).optional(),
  CRM_LIVE_CHAT_SEND_CLIENT_SOURCE:enabled,
  CRM_LIVE_CHAT_SEND_ATTRIBUTION:enabled,
  LIVE_CHAT_REDIS_URL:z.url(),
  CRM_LIVE_CHAT_ACCOUNT_ID:crmLiveChatAccount,
  CRM_OPEN_API_BASE_URL:z.url({protocol:/^https?$/}).optional(),
  CRM_OPEN_API_BEARER_TOKEN:z.string().min(1).optional(),
  CRM_OPEN_API_TOKEN_URL:z.url({protocol:/^https?$/}).optional(),
  CRM_OPEN_API_RESOURCE:z.url().optional(),
  CRM_OPEN_API_CLIENT_ID:z.string().min(1).optional(),
  CRM_OPEN_API_CLIENT_SECRET:z.string().min(1).optional(),
  CRM_OPEN_API_SCOPE:z.string().trim().min(1).default('message:read'),
  CRM_MEDIA_ORIGINS:z.string().default('').transform(s=>s.split(',').filter(Boolean).map(v=>new URL(v).origin)),
  CRM_WORKSPACE_ID:z.enum(['1','2']),
  CRM_MQ_SYNC_ENABLED:enabled,
  CRM_MQ_PASSIVE_QUEUE:z.enum(['true','false']).default('true').transform(v=>v==='true'),
  CRM_MQ_URL:z.url().optional(),
  CRM_MQ_INSTANCE_ID:z.string().optional().transform(value=>value?.trim() || null),
  CRM_MQ_QUEUE:z.string().min(1).default('d4u.live-chat'),
  CRM_MQ_EXCHANGE:z.string().min(1).default('365d.customer_events.v1'),
  LIVE_CHAT_R2_ENDPOINT:z.url({protocol:/^https?$/}).optional(),
  LIVE_CHAT_R2_PRIVATE_BUCKET:z.string().min(1).optional(),
  LIVE_CHAT_R2_ACCESS_KEY_ID:z.string().min(1).optional(),
  LIVE_CHAT_R2_SECRET_ACCESS_KEY:z.string().min(1).optional(),
  CHAT_VIDEO_TRANSCODE_ENABLED:enabled,
  CHAT_VIDEO_TRANSCODE_PROCESSOR_URL:z.string().optional(),
  CHAT_VIDEO_TRANSCODE_HMAC_SECRET:z.string().optional(),
  CHAT_VIDEO_TRANSCODE_DEADLINE_SECONDS:z.coerce.number().int().positive().max(86400).default(120),
  LIVE_CHAT_MAX_ATTEMPTS:z.coerce.number().int().min(1).max(20).default(8),
  LIVE_CHAT_PORT:z.coerce.number().int().positive().max(65535).default(3410),
  LIVE_CHAT_HOST:z.string().default('127.0.0.1'),
})
export type Config = z.infer<typeof settings>
export function config(env:NodeJS.ProcessEnv=process.env):Config {
  const c = settings.parse(env)
  if (c.CHAT_VIDEO_TRANSCODE_ENABLED) {
    const url = URL.parse(c.CHAT_VIDEO_TRANSCODE_PROCESSOR_URL ?? '')
    const local = url && env.NODE_ENV!=='production' && url.protocol==='http:' &&
      ['localhost','127.0.0.1','[::1]'].includes(url.hostname)
    if (!c.CHAT_VIDEO_TRANSCODE_HMAC_SECRET?.trim() || !url || url.username || url.password ||
        url.search || url.hash || url.pathname!=='/' || (!local && url.protocol!=='https:')) {
      c.CHAT_VIDEO_TRANSCODE_ENABLED = false
      console.warn(JSON.stringify({event:'chat.video.transcode.disabled',reason:'invalid_processor_origin_or_missing_secret'}))
    } else c.CHAT_VIDEO_TRANSCODE_PROCESSOR_URL = url.origin
  }
  if (c.CRM_LIVE_CHAT_WEBHOOK_SECRET===c.LIVE_CHAT_JWT_SECRET) throw Error('Provide independent secrets')
  if (c.MEDUSA_INTERNAL_WEBHOOK_SECRET && [c.CRM_LIVE_CHAT_WEBHOOK_SECRET,c.LIVE_CHAT_JWT_SECRET].includes(c.MEDUSA_INTERNAL_WEBHOOK_SECRET))
    throw Error('Provide an independent Medusa webhook secret')
  if (c.CRM_LIVE_CHAT_MIRROR_OUTBOUND_ENABLED && (c.CRM_LIVE_CHAT_DRY_RUN ||
      !(c.CRM_LIVE_CHAT_WEBHOOK_URL ?? c.CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL))) throw Error('Mirror requires a live CRM endpoint')
  const official = c.CRM_LIVE_CHAT_ACCOUNT_ID==='365d4u.com' || c.CRM_LIVE_CHAT_ACCOUNT_ID==='live_chat_official'
  if ((c.CRM_WORKSPACE_ID==='1')!==official) throw Error('Workspace/account mismatch')
  if (!!c.CRM_OPEN_API_CLIENT_ID!==!!c.CRM_OPEN_API_CLIENT_SECRET)
    throw Error('Open API requires both client ID and client secret')
  if (c.CRM_OPEN_API_BASE_URL) c.CRM_OPEN_API_RESOURCE ??= c.CRM_OPEN_API_BASE_URL.replace(/\/+$/,'')+'/open-api'
  if (c.CRM_LIVE_CHAT_SEND_PRESENCE && !c.CRM_LIVE_CHAT_PRESENCE_WEBHOOK_URL)
    console.warn(JSON.stringify({event:'chat.presence.disabled',reason:'missing_presence_webhook_url'}))
  if (c.CRM_LIVE_CHAT_SEND_READ_RECEIPTS && !c.CRM_LIVE_CHAT_READ_RECEIPT_WEBHOOK_URL)
    console.warn(JSON.stringify({event:'chat.read_receipt.disabled',reason:'missing_read_receipt_webhook_url'}))
  for (const endpoint of [c.CRM_LIVE_CHAT_WEBHOOK_URL,
    c.CRM_LIVE_CHAT_MIRROR_OUTBOUND_ENABLED && c.CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL,
    c.CRM_OPEN_API_BASE_URL,c.CRM_OPEN_API_TOKEN_URL,c.CRM_LIVE_CHAT_PRESENCE_WEBHOOK_URL,
    c.CRM_LIVE_CHAT_READ_RECEIPT_WEBHOOK_URL]) {
    if (!endpoint) continue
    const url = new URL(endpoint)
    const local = env.NODE_ENV!=='production' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)
    if (url.username || url.password || (!local && url.protocol!=='https:')) throw Error('Open API and CRM callbacks require HTTPS')
  }
  if (c.CRM_MQ_SYNC_ENABLED && !c.CRM_MQ_URL) throw Error('Missing RabbitMQ URL')
  if (c.CRM_MQ_INSTANCE_ID && c.CRM_MQ_URL) {
    const broker = new URL(c.CRM_MQ_URL)
    if (broker.protocol!=='amqps:' || !broker.hostname)
      throw Error('CRM_MQ_INSTANCE_ID requires an amqps:// CRM_MQ_URL')
  }
  if (c.CRM_MQ_SYNC_ENABLED && !c.CRM_MQ_PASSIVE_QUEUE && env.NODE_ENV==='production')
    throw Error('Production requires a preconfigured RabbitMQ queue')
  if (!env.CRM_MQ_QUEUE) c.CRM_MQ_QUEUE = c.CRM_MQ_PASSIVE_QUEUE && c.CRM_WORKSPACE_ID==='2'
    ? 'live_chat.crm_events.test.v1' : 'd4u.live-chat.'+c.CRM_WORKSPACE_ID
  if (env.NODE_ENV==='production' && (c.CRM_LIVE_CHAT_DRY_RUN ||
    !c.CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL?.startsWith('https://') || !c.LIVE_CHAT_R2_ENDPOINT?.startsWith('https://') ||
    !c.LIVE_CHAT_R2_PRIVATE_BUCKET || !c.LIVE_CHAT_R2_ACCESS_KEY_ID || !c.LIVE_CHAT_R2_SECRET_ACCESS_KEY))
    throw Error('Production requires HTTPS CRM delivery and private R2')
  if (c.CRM_LIVE_CHAT_DRY_RUN || !c.CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL)
    console.warn('Live Chat dry-run: CRM delivery simulated')
  return c
}

export class ChatError extends Error {
  constructor(readonly status:number, code:string) { super(code) }
}

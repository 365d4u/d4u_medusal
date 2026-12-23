import { chatFiles } from './chat-media'
import { archiveFor, archiveCondition } from './chat-archive'
import { chatFailure, chatStep } from './chat-diagnostics'
import { createHmac } from 'node:crypto'
import { AccountError } from '../modules/customer-account/errors'
import { open, seal } from '../modules/customer-account/cipher'
import { configuredChatSources, type ChatAccount, type ChatSources } from './chat-sources'
import type { ChatHistoryPage } from '../shared/contracts/customer-tools'

export type ChatQuery = { thread?: string; earlier?: string }
const invalid = () => new AccountError(400,'INVALID_INPUT')
const unavailable = () => new AccountError(503,'CHAT_UNAVAILABLE')
const empty = () => ({ threads: [], messages: [], selected: null, earlier: null })
const channels = ['instagram','whatsapp','imessage','facebook','email','apple_messages']
// Public handles from the storefront's Instagram directory (workspace 1).
// The chat reader only has access to channel account IDs, not account profiles.
const instagramHandles = new Map([
  ['1', '365d4u'],
  ['5', 'custom365d'],
  ['6', '365d4u_women'],
  ['9', '365d4u_ada'],
])
const pageSize = 30
const numeric = (s: unknown) => typeof s === 'string' && /^[1-9]\d{0,18}$/.test(s)

export function parseChatQuery(fields: Record<string,unknown>): ChatQuery {
  for (const [key,value] of Object.entries(fields)) {
    if (!['thread','earlier'].includes(key) || typeof value !== 'string' || !/^[A-Za-z0-9_-]{32,512}$/.test(value))
      throw invalid()
  }
  if (fields.earlier && !fields.thread) throw invalid()
  return fields as ChatQuery
}

export function parseChatMediaKey(fields: Record<string,unknown>) {
  const { key } = fields
  if (Object.keys(fields).length !== 1 || typeof key !== 'string' || !/^[A-Za-z0-9_-]{32,512}$/.test(key))
    throw invalid()
  return key
}

async function resolveOwner(source: ChatSources, email: string) {
  chatStep('flow_lookup')
  const crm_id = await source.crmId(email)
  return crm_id ? {crm_id} : null
}

// Restrict both the directory and every message page to the same active customer,
// channel and storefront workspace. Never follow merged or reassigned accounts.
const ownership = `FROM public.channel_conversations c
  JOIN public.customers u ON u.id=c.customer_id
  JOIN public.channel_accounts a ON a.id=c.channel_account_id AND a.workspace_id=c.workspace_id AND a.channel=c.channel`
const scope = `c.workspace_id=$1 AND c.customer_id=$2 AND c.channel=ANY($3::text[]) AND u.status='active'
  AND u.merged_into_customer_id IS NULL AND c.merged_into_customer_id IS NULL`
const visible = (archive:string) => `m.is_test IS FALSE AND m.is_deleted IS FALSE AND m.deleted_at IS NULL
  AND m.customer_suppressed IS FALSE AND m.system_event IS NULL AND m.timeline_at IS NOT NULL
  AND m.kind IN ('text','image','video','audio','file','share')
  AND (m.kind <> 'text' OR nullif(btrim(m.text_body),'') IS NOT NULL OR m.attachment_count>0)
  AND ((m.direction='inbound' AND m.sender_type='contact' AND m.status='received')
    OR (m.direction='outbound' AND m.sender_type='operator' AND m.status IN ('sent','delivered','read')
        AND (m.sent_at_verified IS TRUE OR m.delivered_at IS NOT NULL OR m.read_at IS NOT NULL
          OR (m.status='sent' AND m.sent_at_verified IS FALSE AND ${archive}))))`

// Exactly one approved message contains 30 files. Use the same eligibility
// check for ticket creation and redemption, including after edits or withdrawal.
const mediaLimit = (archive:string) =>
  `CASE WHEN m.attachment_count=30 AND ${archive} THEN 30 ELSE 20 END AS media_limit`

function threadKey(user:ChatAccount,workspace:string,owner:Record<string,unknown>,row:Record<string,unknown>) {
  return createHmac('sha256',user.secret).update(JSON.stringify([
    'chat-thread-v2',user.id,user.family,user.email,workspace,owner.crm_id,row.account,row.channel,row.id,
  ])).digest('base64url')
}

const mediaContext = (user:ChatAccount) => JSON.stringify(['chat-media-v1',user.id,user.family,user.email])
const mediaSignature = (user:ChatAccount,url:string) => createHmac('sha256',user.secret).update('chat-file-v1:'+url).digest('base64url')
type MediaKey = { thread:string; id:string; slot:number; signature:string; until:number }

export async function chatMedia(user:ChatAccount,key:string,provided?:ChatSources) {
  const missing = () => new AccountError(404,'MEDIA_UNAVAILABLE')
  try {
    chatStep('media_ticket')
    let ticket:MediaKey
    try { ticket = open<MediaKey>(user.secret,mediaContext(user),key) } catch { throw missing() }
    if (ticket.until <= Date.now() || !numeric(ticket.id)) throw missing()
    chatStep('configuration')
    const source = provided ?? configuredChatSources()
    const owner = await resolveOwner(source,user.email)
    chatStep('media_lookup')
    if (!owner) throw missing()
    const grant = archiveCondition(await archiveFor(user,source,owner.crm_id,ticket.id),5)
    const {rows} = await source.crm.query(`SELECT c.id::text AS id,c.channel,c.channel_account_id::text AS account,m.attachments,
      ${mediaLimit(grant.match)}
      ${ownership} JOIN public.messages m ON m.channel_conversation_id=c.id
      WHERE ${scope} AND m.id=$4 AND ${visible(grant.match)} LIMIT 1`,
      [source.workspace,owner.crm_id,channels,ticket.id,...grant.params])
    if (!rows.length || threadKey(user,source.workspace,owner,rows[0]) !== ticket.thread) throw missing()
    const file = chatFiles(rows[0].attachments,rows[0].media_limit)[ticket.slot]
    if (!file || mediaSignature(user,file.url)!==ticket.signature) throw missing()
    return file
  } catch (error) {
    chatFailure(error)
    if (error instanceof AccountError) throw error
    throw unavailable()
  }
}

type Cursor = { at: string; id: string }
async function read(source: ChatSources, user: ChatAccount, query: ChatQuery): Promise<ChatHistoryPage> {
  const owner = await resolveOwner(source,user.email)
  if (!owner) return empty()
  const args = [source.workspace,owner.crm_id,channels]
  const archive = await archiveFor(user,source,owner.crm_id)
  const directory = archiveCondition(archive,4)
  chatStep('threads')
  const list = await source.crm.query(`SELECT c.id::text AS id,c.channel,c.channel_account_id::text AS account,
    recent.timeline_at AS last_at ${ownership}
    JOIN LATERAL (SELECT m.timeline_at FROM public.messages m
      WHERE m.channel_conversation_id=c.id AND ${visible(directory.match)}
      ORDER BY m.timeline_at DESC,m.id DESC LIMIT 1) recent ON true
    WHERE ${scope} ORDER BY recent.timeline_at DESC,c.id DESC`,[...args,...directory.params])
  chatStep('select_thread')
  const threads = list.rows.map(row => {
    const key = threadKey(user,source.workspace,owner,row)
    const instagram_handle = source.workspace === '1' && row.channel === 'instagram'
      ? instagramHandles.get(row.account) ?? null
      : null
    return { key, channel: row.channel, instagram_handle, last_at: new Date(row.last_at).toISOString() }
  })
  if (!threads.length) return empty()
  const index = query.thread ? threads.findIndex(t => t.key === query.thread) : 0
  if (index < 0) throw new AccountError(404,'CHAT_UNAVAILABLE')
  const selected = threads[index].key
  const context = 'chat-earlier-v1:' + selected
  let cursor: Cursor | undefined
  if (query.earlier) {
    chatStep('cursor')
    try { cursor = open<Cursor>(user.secret,context,query.earlier) }
    catch { throw invalid() }
  }
  // Keep the exact PostgreSQL timestamp for pagination, even inside one millisecond.
  chatStep('messages')
  const grant = archiveCondition(archive,10)
  const result = await source.crm.query(`SELECT m.id::text AS id,m.timeline_at::text AS at,
    m.direction,m.text_body,m.kind,m.attachment_count,m.attachments,${mediaLimit(grant.match)} ${ownership}
    JOIN public.messages m ON m.channel_conversation_id=c.id
    WHERE ${scope} AND c.id=$4 AND c.channel_account_id=$8 AND c.channel=$9 AND ${visible(grant.match)}
      AND ($5::timestamptz IS NULL OR (m.timeline_at,m.id)<($5::timestamptz,$6::bigint))
    ORDER BY m.timeline_at DESC,m.id DESC LIMIT $7`,
    [...args,list.rows[index].id,cursor?.at ?? null,cursor?.id ?? null,pageSize+1,list.rows[index].account,list.rows[index].channel,...grant.params])
  chatStep('format_messages')
  const page = result.rows.slice(0,pageSize)
  if (!page.length) return empty()
  const end = page[page.length-1]
  const earlier = result.rows.length > pageSize ? seal(user.secret,context,{ at:end.at,id:end.id }) : null
  const messages: ChatHistoryPage['messages'] = page.reverse().map(m => ({
    media: chatFiles(m.attachments,m.media_limit).map((file,slot) => ({
      type: file.type,
      key: seal(user.secret,mediaContext(user),{
        thread:selected, id:m.id, slot, signature:mediaSignature(user,file.url), until:Date.now()+3600_000,
      }),
    })),
    side: m.direction === 'inbound' ? 'customer' : 'support',
    at: new Date(m.at).toISOString(),
    text: m.text_body || null,
    attachment: m.kind !== 'text' ? m.kind : m.attachment_count > 0 ? 'file' : null,
  }))
  return { threads,selected,messages,earlier }
}

export async function chatHistory(user: ChatAccount, query: ChatQuery, source?: ChatSources) {
  try {
    chatStep('configuration')
    return await read(source ?? configuredChatSources(),user,query)
  } catch (e) {
    chatFailure(e)
    if (e instanceof AccountError) throw e
    throw unavailable()
  }
}

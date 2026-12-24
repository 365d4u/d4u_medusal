import { chatOwner } from '../modules/customer-account/chat-owner'
import { chatFiles } from './chat-media'
import { archiveFor, archiveCondition } from './chat-archive'
import { chatFailure, chatStep } from './chat-diagnostics'
import { createHmac } from 'node:crypto'
import { AccountError } from '../modules/customer-account/errors'
import { open, seal } from '../modules/customer-account/cipher'
import { configuredChatSources, type ChatAccount, type ChatSources } from './chat-sources'
import type { Row } from '../modules/customization/store'
import { CHAT_ACCOUNT_LABELS as labels, type ChatHistoryPage } from '../shared/contracts/customer-tools'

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
// Official workspace only. The conversation's original business account is
// independent of the current contact menu and of any active provider route.
const accountLabels = new Map([
  ['whatsapp:2', labels.whatsapp.line7363],
  ['whatsapp:20', labels.whatsapp.line7891],
  ['imessage:14', labels.imessage.line9329],
  ['imessage:16', labels.imessage.line9325],
  ['imessage:17', labels.imessage.line7151],
  ['facebook:3', labels.facebook.women],
  ['facebook:4', labels.facebook.store],
  ['facebook:8', labels.facebook.custom],
  ['email:11', labels.email.custom],
  ['email:18', labels.email.support],
  ['email:19', labels.email.reply],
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

async function resolveOwner(source: ChatSources, user: ChatAccount) {
  if (source.directory) {
    chatStep('local_owner')
    return chatOwner(source.directory,user,email=>{
      chatStep('flow_lookup')
      return source.crmId(email)
    })
  }
  chatStep('flow_lookup')
  const crm_id = await source.crmId(user.email)
  return crm_id ? {crm_id,current:async()=>true} : null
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
    const owner = await resolveOwner(source,user)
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
    const recheck = async () => { if (!await owner.current()) throw missing() }
    await recheck()
    return {...file,recheck}
  } catch (error) {
    chatFailure(error)
    if (error instanceof AccountError) throw error
    throw unavailable()
  }
}

type Cursor = { at: string; id: string; target?: string }

// Preserve microseconds and use the replica's (channel_conversation_id,timeline_at,id) index.
// Only server-owned placeholders are interpolated. Values always travel as SQL parameters.
function messagePage(match:string, params:unknown[], cursor?:Cursor) {
  const before = cursor
    ? `AND (m.timeline_at,m.id)<($${params.push(cursor.at)}::timestamptz,$${params.push(cursor.id)}::bigint)`
    : ''
  return `SELECT m.id::text AS id,m.timeline_at::text AS at,m.direction,m.text_body,m.kind,
    m.attachment_count,m.attachments,${mediaLimit(match)}
    FROM public.messages m WHERE m.channel_conversation_id=c.id AND ${visible(match)} ${before}
    ORDER BY m.timeline_at DESC,m.id DESC LIMIT ${pageSize+1}`
}

async function read(source: ChatSources, user: ChatAccount, query: ChatQuery): Promise<ChatHistoryPage> {
  const owner = await resolveOwner(source,user)
  if (!owner) return empty()
  let cursor: Cursor | undefined
  if (query.earlier && query.thread) {
    chatStep('cursor')
    try { cursor = open<Cursor>(user.secret,'chat-earlier-v1:'+query.thread,query.earlier) }
    catch { /* Check live thread ownership before returning an invalid-cursor error. */ }
  }
  const grant = archiveCondition(await archiveFor(user,source,owner.crm_id),4)
  const args = [source.workspace,owner.crm_id,channels,...grant.params]
  const params:unknown[] = [...args]
  // On initial load and on every new cursor, return the directory and just one
  // bounded page in a single read-only statement and snapshot. The encrypted
  // target is only a hint. Recompute the user-bound thread key before returning it.
  const target = !query.thread ? 'c.rank=1'
    : cursor?.target ? `c.id=$${params.push(cursor.target)}::bigint` : null
  const payload = target
    ? `CASE WHEN ${target} THEN (SELECT json_agg(p) FROM (${messagePage(grant.match,params,cursor)}) p) END`
    : 'NULL'
  chatStep(target ? 'messages' : 'threads')
  const list = await source.crm.query(`SELECT c.id::text AS id,c.channel,c.channel_account_id::text AS account,
    c.last_at,${payload} AS payload FROM (
      SELECT c.id,c.channel,c.channel_account_id,c.workspace_id,c.customer_id,recent.timeline_at AS last_at,
        row_number() OVER (ORDER BY recent.timeline_at DESC,c.id DESC) AS rank ${ownership}
      JOIN LATERAL (SELECT m.timeline_at FROM public.messages m
        WHERE m.channel_conversation_id=c.id AND ${visible(grant.match)}
        ORDER BY m.timeline_at DESC,m.id DESC LIMIT 1) recent ON true
      WHERE ${scope}
    ) c ORDER BY c.rank`,params)
  chatStep('select_thread')
  const threads = list.rows.map(row => {
    const key = threadKey(user,source.workspace,owner,row)
    const instagram_handle = source.workspace === '1' && row.channel === 'instagram'
      ? instagramHandles.get(row.account) ?? null
      : null
    const account_label = source.workspace === '1' ? accountLabels.get(`${row.channel}:${row.account}`) : undefined
    return {
      key, channel: row.channel, instagram_handle, last_at: new Date(row.last_at).toISOString(),
      ...(account_label && { account_label }),
    }
  })
  if (!threads.length) return empty()
  const index = query.thread ? threads.findIndex(t => t.key === query.thread) : 0
  if (index < 0) throw new AccountError(404,'CHAT_UNAVAILABLE')
  const selected = threads[index].key
  const context = 'chat-earlier-v1:' + selected
  const row = list.rows[index]
  if (query.earlier && (!cursor || (cursor.target && cursor.target !== row.id))) throw invalid()
  let rows:Row[] = row.payload ?? []
  if (!target) {
    // Explicit thread switches and pre-upgrade cursors need the directory first.
    // Recheck all ownership columns in the second snapshot.
    chatStep('messages')
    const values:unknown[] = [...args,row.id,row.account,row.channel]
    const first = args.length+1
    rows = (await source.crm.query(`SELECT p.* ${ownership}
      CROSS JOIN LATERAL (${messagePage(grant.match,values,cursor)}) p
      WHERE ${scope} AND c.id=$${first} AND c.channel_account_id=$${first+1} AND c.channel=$${first+2}`,values)).rows
  }
  chatStep('format_messages')
  const page = rows.slice(0,pageSize)
  if (!page.length) return empty()
  const end = page[page.length-1]
  const earlier = rows.length > pageSize ? seal(user.secret,context,{ at:end.at,id:end.id,target:row.id }) : null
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
  if (!await owner.current()) return empty()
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

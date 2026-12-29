import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { ChatError, type Config } from '../config'
import { chatSequence, staffPreviewRequest, type PreviewHistoryPage, type StaffPreviewRequest } from '../contracts'
import { belongsToCustomer } from '../crm-bridge/history'
import { historyClient } from '../crm-bridge/history-client'
import { previewVisible, scope } from '../db/messages'
import { crmFiles, type Media } from '../media'
import { origin, streamPlayback } from '../playback'

type Dependencies = {pool:Pool;config:Config;media:Media}
type Message = PreviewHistoryPage['messages'][number]
type Cursor = {local?:string;remote?:string|null;after?:string}
type FileRef = {id:string;index:number;cursor?:string;fingerprint:string}
type Attachment = {uploadId:string;type:'image'|'video'|'file'|'audio';originalUrl?:string|null;mediaState?:string}
type Item = Omit<Message,'media'|'attachment'> & {id:string;files:Attachment[];cursor?:string}
const missing = ()=>new ChatError(404,'MEDIA_UNAVAILABLE')
const invalid = ()=>new ChatError(400,'INVALID_CURSOR')
const hash = (value:string)=>createHash('sha256').update(value).digest('base64url')
const pageSize = 30
const maxCrmPages = 4

function authenticate(config:Config,header:unknown,resource:string) {
  try {
    if (typeof header!=='string' || !/^[\w-]{1,7000}\.[\w-]{43}$/.test(header)) throw Error()
    const [data,sig] = header.split('.')
    const expected = createHmac('sha256',config.LIVE_CHAT_JWT_SECRET).update('staff-preview-v1.'+data).digest('base64url')
    if (!timingSafeEqual(Buffer.from(expected),Buffer.from(sig))) throw Error()
    const a = staffPreviewRequest.parse(JSON.parse(Buffer.from(data,'base64url').toString()))
    const now = Math.floor(Date.now()/1000)
    if (a.iat>now+5 || a.exp<=now || a.request.resource!==resource) throw Error()
    return a
  } catch { throw new ChatError(401,'PREVIEW_AUTH_REQUIRED') }
}

// Opaque tickets survive process changes. Never include the source URL or expose CRM cursors.
function tickets(c:Config,a:StaffPreviewRequest,crm:string|null) {
  const key = createHmac('sha256',c.LIVE_CHAT_JWT_SECRET).update('staff-preview-tickets-v1').digest()
  const context = (kind:string)=>Buffer.from(JSON.stringify([kind,c.CRM_WORKSPACE_ID,a.view,
    a.medusa_customer_id,a.flow_crm_id,a.allow_crm_history,crm]))
  return {
    seal(kind:string,value:Cursor|FileRef) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm',key,iv)
      cipher.setAAD(context(kind))
      const bytes = cipher.update(JSON.stringify({value,exp:Date.now()+300_000}))
      return Buffer.concat([iv,bytes,cipher.final(),cipher.getAuthTag()]).toString('base64url')
    },
    open<T>(kind:string,token:string):T {
      try {
        const bytes = Buffer.from(token,'base64url')
        const cipher = createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12))
        cipher.setAAD(context(kind))
        cipher.setAuthTag(bytes.subarray(-16))
        const data = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()]).toString())
        if (data.exp<=Date.now()) throw Error()
        return data.value
      } catch { throw kind==='media'?missing():invalid() }
    },
  }
}

async function binding(pool:Pool,a:StaffPreviewRequest) {
  const sub = a.medusa_customer_id
  const {rows:[b]} = await pool.query(`SELECT flow_crm_id,merged_flow_crm_id,live_chat_crm_id,allow_crm_history,
    history_backfilled_at,history_backfill_crm_id FROM chat_customer_bindings WHERE medusa_customer_id=$1`,[sub])
  // A stored Flow link (even a merge alone) requires a current match. A live-only
  // customer can keep their local history until Flow supplies a different identity.
  const bound = b?.merged_flow_crm_id ?? b?.flow_crm_id
  const conflict = b && (!b.allow_crm_history ||
    (bound && (a.flow_crm_id===null || (b.flow_crm_id!==a.flow_crm_id && bound!==a.flow_crm_id))) ||
    (!bound && b.live_chat_crm_id && a.flow_crm_id && b.live_chat_crm_id!==a.flow_crm_id))
  const limited = !a.allow_crm_history || !!conflict
  const id = chatSequence.safeParse(bound ?? a.flow_crm_id)
  const crm = limited || !id.success || id.data==='0' ? null : id.data
  const args = limited ? [sub] : scope({sub,flow_crm_id:b?.flow_crm_id ?? null,allow_crm_history:true})
  return {crm,sql:previewVisible(limited),args,
    identity:JSON.stringify([limited,b?.flow_crm_id,b?.merged_flow_crm_id,b?.live_chat_crm_id]),
    complete:!!b?.history_backfilled_at && b.history_backfill_crm_id===crm}
}

function fingerprint(f:Attachment) {
  return hash(JSON.stringify([f.type,f.originalUrl ?? f.uploadId]))
}

export async function preview(app:FastifyInstance,{pool,config,media}:Dependencies) {
  const read = historyClient(config,true)
  async function remote(a:StaffPreviewRequest,crm:string,cursor:string,signal:AbortSignal) {
    if (!read) throw new ChatError(503,'CHAT_UNAVAILABLE')
    const page = await read(crm,cursor || undefined,signal)
    const messages = page.messages.filter(m=>belongsToCustomer(m,crm,a.medusa_customer_id,config))
    // Check all matching IDs, including rows outside the local page, revoked rows and delete-first tombstones.
    const {rows} = await pool.query(`SELECT crm_message_id,external_message_id FROM chat_messages
      WHERE crm_message_id=ANY($1::text[]) OR external_message_id=ANY($2::text[])`,
    [messages.map(m=>m.crm_message_id),messages.map(m=>m.external_message_id).filter(Boolean)])
    const crmIds = new Set(rows.map(m=>m.crm_message_id))
    const extIds = new Set(rows.map(m=>m.external_message_id))
    return {next:page.next_cursor || null,oldest:page.messages.reduce((t,m)=>Math.min(t,Date.parse(m.occurred_at)),Infinity),
      messages:messages.filter(m=>!crmIds.has(m.crm_message_id) && !(m.external_message_id && extIds.has(m.external_message_id)))}
  }

  app.get('/messages',{exposeHeadRoute:false},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    const a = authenticate(config,req.headers['x-chat-preview'],'messages')
    if (a.request.resource!=='messages') throw invalid()
    const {channel='all',earlier} = a.request.query
    const owner = await binding(pool,a)
    const ticket = tickets(config,a,owner.crm)
    const kind = 'page:'+channel
    const start:Cursor = earlier ? ticket.open(kind,earlier) : {}
    const n = owner.args.length
    const {rows} = await pool.query(`SELECT m.sequence_id,m.channel,m.sender_role,m.occurred_at,m.text,m.attachments_json,m.cards_json
      ${owner.sql} AND ($${n+1}='all' OR m.channel=$${n+1})
      AND ($${n+2}::bigint IS NULL OR (m.occurred_at,m.sequence_id)<(
        SELECT occurred_at,sequence_id FROM chat_messages WHERE medusa_customer_id=$1 AND sequence_id=$${n+2}))
      ORDER BY m.occurred_at DESC,m.sequence_id DESC LIMIT ${pageSize+1}`,[...owner.args,channel,start.local])
    const local:Item[] = rows.map(m=>({id:m.sequence_id,channel:m.channel,side:m.sender_role,
      at:m.occurred_at.toISOString(),text:m.text ?? m.cards_json[0]?.title ?? null,files:m.attachments_json}))
    const history:Item[] = []
    const seen = new Set<string>()
    const cursors = new Set<string>()
    const signal = AbortSignal.timeout(6500)
    let cursor = !owner.crm || owner.complete ? null : start.remote===undefined ? '' : start.remote
    let boundary = Infinity
    let partial = false
    // The Open API pages newest first. Keep the first unconsumed page and resume within
    // it on the next click, even when a sparse channel needs several scans.
    for (let i=0;owner.crm && cursor!==null && i<maxCrmPages && history.length<=pageSize;i++) {
      let page
      try {
        cursors.add(cursor)
        page = await remote(a,owner.crm,cursor,signal)
        if (page.next && cursors.has(page.next)) throw Error()
      } catch {
        partial = true
        cursor = null
        break
      }
      boundary = Math.min(boundary,page.oldest)
      const sorted = page.messages.sort((x,y)=>Date.parse(y.occurred_at)-Date.parse(x.occurred_at))
      const offset = !i && start.after ? sorted.findIndex(m=>hash(m.crm_message_id)===start.after)+1 : 0
      if (!i && start.after && !offset) throw invalid()
      for (const [index,m] of sorted.entries()) {
        if (channel!=='all' && m.channel!==channel) continue
        if (seen.has('c'+m.crm_message_id) || (m.external_message_id && seen.has('e'+m.external_message_id))) continue
        seen.add('c'+m.crm_message_id)
        if (m.external_message_id) seen.add('e'+m.external_message_id)
        if (index<offset) continue
        history.push({cursor,id:hash(m.crm_message_id),channel:m.channel,side:m.direction==='inbound'?'customer':'support',
          at:m.occurred_at,text:m.text ?? m.cards[0]?.title ?? null,files:crmFiles(m)})
      }
      cursor = page.next
    }
    // Do not advance past unread remote history when the scan budget runs out.
    const candidates = cursor===null ? local : local.filter(m=>Date.parse(m.at)>=boundary)
    const page = [...candidates,...history].sort((x,y)=>Date.parse(y.at)-Date.parse(x.at)).slice(0,pageSize)
    const messages = page.map(({files,id,cursor,channel,side,at,text}):Message=>({
      channel,side,at,text,attachment:files[0]?.type ?? (text?null:'share'),
      media:files.flatMap((file,index)=>{
        const type = file.type
        if ((type!=='image' && type!=='video') || (file.mediaState && file.mediaState!=='ready')) return []
        return [{type,key:ticket.seal('media',{id,index,cursor,fingerprint:fingerprint(file)})}]
      }),
    }))
    // Leave space for the encrypted cursor under the web proxy's 1 MiB limit.
    let bytes = 0
    for (const [i,message] of messages.entries()) {
      bytes += Buffer.byteLength(JSON.stringify(message))+1
      if (i && bytes>1_000_000) {
        messages.length = page.length = i
        break
      }
    }
    const used = page.filter(m=>m.cursor!==undefined)
    const lastLocal = page.filter(m=>m.cursor===undefined).at(-1)
    const next = history[used.length]
    const previous = used.at(-1)
    const after = previous && next?.cursor===previous.cursor ? previous.id :
      next && next.cursor===start.remote ? start.after : undefined
    const more = !!next || cursor!==null || local.length>page.length-used.length
    if ((await binding(pool,a)).identity!==owner.identity) throw invalid()
    return {channel,messages:messages.reverse(),...(partial && {partial}),
      earlier:more ? ticket.seal(kind,{local:lastLocal?.id ?? start.local,remote:next?.cursor ?? cursor,after}) : null}
  })

  app.get('/media',{exposeHeadRoute:false},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    const a = authenticate(config,req.headers['x-chat-preview'],'media')
    if (a.request.resource!=='media') throw missing()
    const owner = await binding(pool,a)
    const ref = tickets(config,a,owner.crm).open<FileRef>('media',a.request.query.key)
    let file:Attachment|undefined
    let local = false
    let notice = false
    if (ref.cursor!==undefined) {
      if (!owner.crm) throw missing()
      const page = await remote(a,owner.crm,ref.cursor,AbortSignal.timeout(6000))
      const m = page.messages.find(row=>hash(row.crm_message_id)===ref.id)
      if (m) file = crmFiles(m)[ref.index]
    } else {
      const n = owner.args.length
      const {rows:[row]} = await pool.query(`SELECT m.is_local,m.message_source,m.attachments_json->$${n+2}::int AS file
        ${owner.sql} AND m.sequence_id=$${n+1}`,[...owner.args,ref.id,ref.index])
      notice = row?.message_source==='medusa_outbound'
      local = row?.is_local && !notice
      file = row?.file
    }
    if (!file || (file.type!=='image' && file.type!=='video') || fingerprint(file)!==ref.fingerprint ||
        (file.mediaState && file.mediaState!=='ready')) throw missing()
    const target = local ? await media.previewUpload(a.medusa_customer_id,file.uploadId)
      : origin(config,{...file,type:file.type,originalUrl:file.originalUrl ?? '',mediaState:file.mediaState ?? 'ready'},notice)
    if ((await binding(pool,a)).identity!==owner.identity) throw missing()
    return streamPlayback(target,file.type,req.headers.range,reply,'private, no-store')
  })
}

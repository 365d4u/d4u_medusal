import { createHmac, timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import type { FastifyReply } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { ChatError, type Config } from './config'
import { batchAnchors, chatOrderMediaUrl, liveChatKey, matchesChatMediaRange, parseChatMediaRange, type ChatMediaUrlResponse } from './contracts'
import { guestArgs, guestVisible, type GuestScope } from './db/notice'
import { inScope } from './db/replies'

const missing = ()=>new ChatError(404,'MEDIA_UNAVAILABLE')
const invalid = ()=>new ChatError(403,'INVALID_MEDIA_TICKET')
const claims = z.strictObject({cid:liveChatKey,mid:liveChatKey,idx:z.int().min(0).max(29),exp:z.int(),
  guest:z.strictObject({anchor_messages:batchAnchors.optional(),notice_link_id:z.uuid(),anchor_message_id:liveChatKey,external_message_id:liveChatKey}).optional(),
})
type Ticket = z.infer<typeof claims>
type File = {uploadId:string;originalUrl:string;mediaState:string;type:ChatMediaUrlResponse['type']}
const mimeByExtension:Record<string,string> = {
  mp4:'video/mp4',m4v:'video/mp4',mov:'video/quicktime',webm:'video/webm',ogv:'video/ogg',ogg:'video/ogg',
  jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',avif:'image/avif',bmp:'image/bmp',
  pdf:'application/pdf',
}
const accepted = {
  image:/^image\/(jpeg|png|webp|gif|avif|bmp)$/,
  video:/^video\/(mp4|quicktime|webm|ogg)$/,
  file:/^application\/(pdf|octet-stream)$/,
}
export function origin(config:Config,file:File,notice=false) {
  if (notice && (!chatOrderMediaUrl.safeParse(file?.originalUrl).success || !['image','video'].includes(file.type))) throw missing()
  if (!file || file.mediaState!=='ready' || !Object.hasOwn(accepted,file.type) || !URL.canParse(file.originalUrl)) throw missing()
  const target = new URL(file.originalUrl)
  if (target.protocol!=='https:' || target.username || target.password || !config.CRM_MEDIA_ORIGINS.includes(target.origin)) throw missing()
  return target
}

function mac(config:Config,id:string,data:string) {
  return createHmac('sha256',config.LIVE_CHAT_JWT_SECRET)
    .update(['chat-media-v1',config.CRM_WORKSPACE_ID,id,data].join('.')).digest('base64url')
}

function verify(config:Config,id:string,ticket:unknown) {
  if (typeof ticket!=='string' || ticket.length>8192 || !/^[\w-]+\.[\w-]{43}$/.test(ticket)) throw invalid()
  const [data,sig] = ticket.split('.')
  if (!timingSafeEqual(Buffer.from(sig),Buffer.from(mac(config,id,data)))) throw invalid()
  const value = claims.parse(JSON.parse(Buffer.from(data,'base64url').toString()))
  if (value.exp<=Math.floor(Date.now()/1000)) throw invalid()
  return value
}

function contentType(response:Response) {
  return response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
}

export async function externalGrant(config:Config,file:File,input:Pick<Ticket,'cid'|'mid'|'idx'>,guest?:GuestScope):Promise<ChatMediaUrlResponse> {
  const target = origin(config,file)
  const extension = /\.([a-z0-9]+)$/i.exec(target.pathname)?.[1].toLowerCase() ?? ''
  let mime = mimeByExtension[extension]
  // CRM also stores extensionless object hashes. Never download a body to discover their type.
  if (!accepted[file.type].test(mime)) {
    const head = await fetch(target,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(5000)}).catch(()=>{throw missing()})
    mime = contentType(head)
    if (head.status!==200 || !accepted[file.type].test(mime)) throw missing()
  }
  const now = Math.floor(Date.now()/1000)
  const exp = Math.min(now+300,guest?.exp ?? Infinity)
  if (exp<=now) throw invalid()
  const scope = guest && {notice_link_id:guest.notice_link_id,anchor_message_id:guest.anchor_message_id,
    anchor_messages:guest.anchor_messages,external_message_id:guest.external_message_id}
  const data = Buffer.from(JSON.stringify({...input,exp,guest:scope})).toString('base64url')
  const url = '/chat-api/v1/chat/media/'+file.uploadId+'/play?ticket='+data+'.'+mac(config,file.uploadId,data)
  return {url,expires_at:new Date(exp*1000).toISOString(),mime_type:mime,type:file.type}
}

export async function play(pool:Pool,config:Config,id:string,ticket:unknown,range:string|undefined,reply:FastifyReply) {
  const {cid,mid,idx,guest,exp} = verify(config,id,ticket)
  // Recheck deletion, relinks and current attachment identity for every seek.
  const {rows:[row]} = guest ? await pool.query(`SELECT m.message_source,m.attachments_json->$7::int AS file
    ${guestVisible} AND m.id=$6 AND (NOT m.is_local OR m.message_source='medusa_outbound')`,
  [...guestArgs({...guest,medusa_customer_id:cid,exp}),mid,idx]) : await pool.query('SELECT m.message_source,m.attachments_json->$3::int AS file '+
    'FROM chat_messages m JOIN chat_customer_bindings b USING(medusa_customer_id) '+
    "WHERE m.id=$1 AND m.medusa_customer_id=$2 AND NOT m.is_deleted AND m.recalled_at IS NULL AND "+
    "(NOT m.is_local OR m.message_source='medusa_outbound') AND "+inScope('m'),[mid,cid,idx])
  const file:File = row?.file
  if (file?.uploadId!==id) throw missing()
  const target = origin(config,file,row.message_source==='medusa_outbound')
  return streamPlayback(target,file.type,range,reply,guest?'private, no-store':undefined)
}

export async function streamPlayback(target:URL,type:File['type'],range:string|undefined,reply:FastifyReply,
  cache='private, max-age=60') {
  const requested = range===undefined ? null : parseChatMediaRange(range)
  reply.header('X-Content-Type-Options','nosniff').header('Accept-Ranges','bytes').header('Referrer-Policy','no-referrer')
  if (range!==undefined && !requested) throw new ChatError(416,'INVALID_RANGE')
  const controller = new AbortController()
  reply.raw.once('close',()=>controller.abort())
  const timer = setTimeout(()=>controller.abort(),15000)
  const response = await fetch(target,{redirect:'error',signal:controller.signal,
    headers:{'Accept-Encoding':'identity',...(range ? {Range:range} : {})},
  }).catch(()=>{throw missing()}).finally(()=>clearTimeout(timer))
  const partial = response.headers.get('content-range')
  const rawLength = response.headers.get('content-length') ?? ''
  const length = Number(rawLength)
  const mime = contentType(response)
  const limit = (type==='image'?32:512)*1024*1024
  const safeBody = accepted[type].test(mime) && /^[1-9]\d{0,11}$/.test(rawLength) &&
    length<=limit && (response.headers.get('content-encoding') ?? 'identity')==='identity'
  const unsatisfied = partial!==null && /^bytes \*\/\d{1,12}$/.test(partial)
  // Keep the 416 size hint even if the CDN sends an HTML/XML error page.
  if (response.status===416 && (!safeBody || !response.body || !unsatisfied)) {
    await response.body?.cancel()
    if (unsatisfied) reply.header('Content-Range',partial)
    if (accepted[type].test(mime)) reply.type(mime)
    return reply.code(416).header('Cache-Control',cache).header('Content-Length',0).send()
  }
  const validRange = response.status===206
    ? matchesChatMediaRange(requested,partial,length) && Number(partial?.split('/')[1])<=limit
    : response.status===416 ? unsatisfied : response.status===200 && partial===null
  if (!validRange || !response.body || !safeBody) {
    await response.body?.cancel()
    throw missing()
  }
  if (partial) reply.header('Content-Range',partial)
  if (type==='file') reply.header('Content-Disposition','attachment')
  return reply.code(response.status).type(mime).header('Cache-Control',cache)
    .header('Content-Length',length).send(Readable.fromWeb(response.body))
}

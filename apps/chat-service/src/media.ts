import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import type { FastifyReply } from 'fastify'
import type { Pool } from 'pg'
import { S3Client, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { liveChatUploadType, type ChatUploadPrepare, type LiveChatClaims, type ChatMediaUrlResponse, type CrmMediaGrant } from './contracts'
import { fastVideo, verifyVideo } from './video'
import { playable } from './db/video-upload'
import { externalGrant, origin, streamPlayback } from './playback'
import { ChatError, type Config } from './config'
import { checkTime, guestArgs, guestVisible, type GuestScope } from './db/notice'
import { scope, visible } from './db/messages'

const missing = ()=>new ChatError(404,'MEDIA_UNAVAILABLE')
const extensions = {'image/jpeg':'jpg','image/png':'png','image/gif':'gif','image/webp':'webp',
  'video/mp4':'mp4','video/quicktime':'mov','video/webm':'webm'}
export class Media {
  private readonly client?:S3Client
  constructor(private pool:Pool,private config:Config) {
    const {LIVE_CHAT_R2_ENDPOINT:endpoint,LIVE_CHAT_R2_ACCESS_KEY_ID:accessKeyId,LIVE_CHAT_R2_SECRET_ACCESS_KEY:secretAccessKey} = config
    if (endpoint && accessKeyId && secretAccessKey && config.LIVE_CHAT_R2_PRIVATE_BUCKET)
      this.client = new S3Client({endpoint,credentials:{accessKeyId,secretAccessKey},region:'auto',forcePathStyle:true,
        requestChecksumCalculation:'WHEN_REQUIRED',responseChecksumValidation:'WHEN_REQUIRED',maxAttempts:1})
  }
  close() { this.client?.destroy() }
  private storage() {
    if (!this.client) throw new ChatError(503,'UPLOAD_UNAVAILABLE')
    return this.client
  }
  async prepare(owner:string,input:ChatUploadPrepare,guest?:GuestScope) {
    const ttl = liveChatUploadType(input.mime_type)==='video'?900:300
    const signingDate = new Date()
    const expiresIn = guest ? Math.min(ttl,guest.exp-Math.floor(signingDate.getTime()/1000)) : ttl
    if (expiresIn<=0) throw new ChatError(401,'AUTH_REQUIRED')
    const uploadId = randomUUID()
    const key = 'live-chat-private/'+owner+'/'+uploadId+'.'+extensions[input.mime_type]
    const putUrl = await getSignedUrl(this.storage(),new PutObjectCommand({
      Bucket:this.config.LIVE_CHAT_R2_PRIVATE_BUCKET,Key:key,ContentType:input.mime_type,ContentLength:input.size_bytes,IfNoneMatch:'*',
    }),{expiresIn,signingDate,signableHeaders:new Set(['content-length','content-type','if-none-match'])})
    const insert = `INSERT INTO chat_media_uploads(id,medusa_customer_id,object_key,mime_type,file_name,size_bytes,status)
      VALUES($1,$2,$3,$4,$5,$6,'prepared')`
    const args = [uploadId,owner,key,input.mime_type,input.file_name,input.size_bytes]
    if (guest) {
      checkTime(guest)
      await this.pool.query(`WITH prepared AS (${insert} RETURNING id,medusa_customer_id)
        INSERT INTO chat_notice_guest_resources(notice_link_id,medusa_customer_id,kind,resource_id)
        SELECT $7,medusa_customer_id,'upload',id FROM prepared`,[...args,guest.notice_link_id])
    } else await this.pool.query(insert,args)
    return {uploadId,putUrl,headers:{'Content-Type':input.mime_type,'If-None-Match':'*'}}
  }
  async complete(owner:string,id:string) {
    const {rows:[m]} = await this.pool.query('SELECT * FROM chat_media_uploads WHERE medusa_customer_id=$1 AND id=$2 AND revoked_at IS NULL',[owner,id])
    if (!m) throw missing()
    const type = liveChatUploadType(m.mime_type)
    if (m.status!=='completed') {
      const head = await this.storage().send(new HeadObjectCommand({
        Bucket:this.config.LIVE_CHAT_R2_PRIVATE_BUCKET,Key:m.object_key,
      }),{abortSignal:AbortSignal.timeout(5000)}).catch(()=>{throw new ChatError(409,'UPLOAD_NOT_READY')})
      if (head.ContentLength!==m.size_bytes || head.ContentType!==m.mime_type) throw new ChatError(409,'UPLOAD_MISMATCH')
      const bucket = this.config.LIVE_CHAT_R2_PRIVATE_BUCKET
      if (type==='video' && !await verifyVideo(this.storage(),bucket,m.object_key,m.mime_type,m.size_bytes)) {
        // Invalidate the grant in PG even if object cleanup fails or the PUT is replayed.
        const removed = await this.pool.query(`DELETE FROM chat_media_uploads
          WHERE medusa_customer_id=$1 AND id=$2 AND status='prepared'`,[owner,id])
        if (removed.rowCount) await this.storage().send(new DeleteObjectCommand({Bucket:bucket,Key:m.object_key}),
          {abortSignal:AbortSignal.timeout(5000)}).catch(()=>console.warn('Live Chat invalid upload cleanup failed'))
        throw new ChatError(400,'INVALID_VIDEO')
      }
      const needsWork = type==='video' && this.config.CHAT_VIDEO_TRANSCODE_ENABLED &&
        !await fastVideo(this.storage(),bucket,m.object_key,m.mime_type,m.size_bytes)
      await this.pool.query(`UPDATE chat_media_uploads SET status='completed',completed_at=now(),transcode_status=$3
        WHERE medusa_customer_id=$1 AND id=$2 AND status='prepared' AND revoked_at IS NULL`,
      [owner,id,needsWork?'pending':'not_needed'])
    }
    return {uploadId:id,type,mimeType:m.mime_type,sizeBytes:m.size_bytes}
  }
  async signed(key:string,expiresIn:number,signingDate=new Date()) {
    return getSignedUrl(this.storage(),new GetObjectCommand({
      Bucket:this.config.LIVE_CHAT_R2_PRIVATE_BUCKET,Key:key,ResponseCacheControl:'private, no-store',
    }),{expiresIn,signingDate})
  }
  async previewUpload(owner:string,id:string) {
    const {rows:[upload]} = await this.pool.query(`SELECT * FROM chat_media_uploads
      WHERE medusa_customer_id=$1 AND id=$2 AND status='completed' AND revoked_at IS NULL`,[owner,id])
    if (!upload) throw missing()
    return new URL(await this.signed(playable(upload).object_key,300))
  }
  async forCrm(owner:string,id:string) {
    const {rows:[upload]} = await this.pool.query(`SELECT * FROM chat_media_uploads
      WHERE medusa_customer_id=$1 AND id=$2 AND status='completed' AND revoked_at IS NULL`,[owner,id])
    if (!upload) throw missing()
    const m = playable(upload)
    const expires_at = new Date(Date.now()+1800_000).toISOString()
    return {type:liveChatUploadType(m.mime_type),r2_key:m.object_key,url:await this.signed(m.object_key,1800),expires_at,mime_type:m.mime_type,size_bytes:m.size_bytes,file_name:m.file_name}
  }
  async refresh(input:{external_message_id:string;attachment_index:number}|{upload_id:string}):Promise<CrmMediaGrant> {
    const byId = 'upload_id' in input
    const {rows:[item]} = await this.pool.query(`SELECT m.medusa_customer_id,u.id
      FROM chat_messages m JOIN chat_media_uploads u USING(medusa_customer_id)
      WHERE m.is_local AND NOT m.is_deleted AND u.status='completed' AND u.revoked_at IS NULL
      AND ${byId ? "u.id=$1 AND m.attachments_json @> jsonb_build_array(jsonb_build_object('uploadId',$1::text))"
        : "m.external_message_id=$1 AND m.attachments_json->$2::int->>'uploadId'=u.id"} LIMIT 1`,
      byId?[input.upload_id]:[input.external_message_id,input.attachment_index])
    if (!item) throw missing()
    const {url,expires_at} = await this.forCrm(item.medusa_customer_id,item.id)
    return {ok:true,url,expires_at}
  }
  private async lookup(a:LiveChatClaims,id:string) {
    const {rows:[m]} = await this.pool.query(`SELECT * FROM chat_media_uploads
      WHERE medusa_customer_id=$1 AND id=$2 AND status='completed' AND revoked_at IS NULL`,[a.sub,id])
    if (m) return {local:true as const,m:playable(m)}
    const {rows:[history]} = await this.pool.query(`SELECT m.id,m.message_source,m.attachments_json ${visible}
      AND m.recalled_at IS NULL AND (NOT m.is_local OR m.message_source='medusa_outbound') AND m.attachments_json @> $4::jsonb LIMIT 1`,[...scope(a),JSON.stringify([{uploadId:id}])])
    if (!history) throw missing()
    const idx = history.attachments_json.findIndex((v:{uploadId:string})=>v.uploadId===id)
    const file = history.attachments_json[idx]
    if (!file || file.mediaState!=='ready' || !file.originalUrl) throw missing()
    const notice = history.message_source==='medusa_outbound'
    if (notice) origin(this.config,file,true)
    return {notice,local:false as const,file,mid:history.id,idx}
  }
  async guestUrl(a:GuestScope,id:string):Promise<ChatMediaUrlResponse> {
    // Never fall back to a customer-wide upload lookup. A visible message must reference the ID.
    const {rows:[row]} = await this.pool.query(`SELECT m.id,m.message_source,m.is_local,m.attachments_json
      ${guestVisible} AND m.attachments_json @> $6::jsonb LIMIT 1`,[...guestArgs(a),JSON.stringify([{uploadId:id}])])
    if (!row) throw missing()
    const idx = row.attachments_json.findIndex((v:{uploadId:string})=>v.uploadId===id)
    const file = row.attachments_json[idx]
    if (!file || !['image','video'].includes(file.type)) throw missing()
    const notice = row.message_source==='medusa_outbound'
    if (notice) origin(this.config,file,true)
    if (notice || !row.is_local) return externalGrant(this.config,file,{cid:a.medusa_customer_id,mid:row.id,idx},a)
    const {rows:[upload]} = await this.pool.query(`SELECT * FROM chat_media_uploads
      WHERE medusa_customer_id=$1 AND id=$2 AND status='completed' AND revoked_at IS NULL`,[a.medusa_customer_id,id])
    if (!upload) throw missing()
    const m = playable(upload)
    const signingDate = new Date()
    checkTime(a)
    const now = Math.floor(signingDate.getTime()/1000)
    const exp = Math.min(now+300,a.exp)
    return {url:await this.signed(m.object_key,exp-now,signingDate),expires_at:new Date(exp*1000).toISOString(),
      mime_type:m.mime_type,type:liveChatUploadType(m.mime_type)}
  }
  async url(a:LiveChatClaims,id:string):Promise<ChatMediaUrlResponse> {
    const record = await this.lookup(a,id)
    if (!record.local) return externalGrant(this.config,record.file,{cid:a.sub,mid:record.mid,idx:record.idx})
    const {m} = record
    return {url:await this.signed(m.object_key,300),expires_at:new Date(Date.now()+300_000).toISOString(),
      mime_type:m.mime_type,type:liveChatUploadType(m.mime_type)}
  }
  async read(a:LiveChatClaims,id:string,reply:FastifyReply) {
    const record = await this.lookup(a,id)
    reply.header('Referrer-Policy','no-referrer')
    if (record.local) return reply.redirect(await this.signed(record.m.object_key,300),302)
    const {file} = record
    if (record.notice) return streamPlayback(origin(this.config,file,true),file.type,reply.request.headers.range,reply,'private, no-store')
    const target = new URL(file.originalUrl)
    if (target.username || target.password || target.protocol!=='https:') throw missing()
    if (!this.config.CRM_MEDIA_ORIGINS.includes(target.origin) && !allowedFile(file)) throw missing()
    const response = await fetch(file.originalUrl,{redirect:'error',signal:AbortSignal.timeout(15000)})
    const mime = response.headers.get('content-type')?.split(';')[0].trim() ?? ''
    const size = Number(response.headers.get('content-length'))
    const valid = file.type==='image'? /^image\/(jpeg|png|webp|gif|avif|bmp)$/ :
      file.type==='video'? /^video\/(mp4|quicktime|webm|ogg)$/ :
      file.type==='audio'? /^audio\/(mpeg|mp4|ogg|wav|webm)$/ : /^application\/(pdf|octet-stream)$/
    if (file.type==='file') reply.header('Content-Disposition','attachment')
    if (response.status!==200 || !response.body || !valid.test(mime) ||
      !Number.isSafeInteger(size) || size<1 || size>(file.type==='image'?32:512)*1024*1024) {
      await response.body?.cancel()
      throw missing()
    }
    return reply.type(mime).header('X-Content-Type-Options','nosniff').send(Readable.fromWeb(response.body))
  }
}

// Same originalUrl allowlist as backend/adapters/chat-media. The URL stays server-side.
function allowedFile(item:{type:string;originalUrl:string}) {
  const origin = 'https://img.3654u.top/'
  const url = item?.originalUrl
  if (!['image','video'].includes(item?.type) || typeof url!=='string' || !url.startsWith(origin) || url.length>3100) return false
  try {
    const path = decodeURIComponent(url.slice(origin.length))
    const valid = item.type==='image'? /\.(?:avif|bmp|gif|jpe?g|png|webp)$/i : /\.(?:mp4|m4v|mov|webm|ogg|ogv)$/i
    return (valid.test(path) || /\/[a-f0-9]{64}$/.test(path)) &&
      /^(?:crm\/(?:background\/)?message|crm-inbox|crm-inbox-video|respond_conv_img|message-attachments|auto_send_old|auto_send_media|ar_(?:3d_jinzhou|3d_respond|flat_respond|prod_respond)|cos_convert|order_att|c365)\//.test(path) &&
      !path.split('/').some(p=>!p || p.startsWith('.')) && !/[\\%?#]/.test(path) &&
      !Array.from(path).some(c=>c.charCodeAt(0)<32 || c.charCodeAt(0)===127) &&
      origin+path.split('/').map(encodeURIComponent).join('/')===url
  } catch { return false }
}

export function crmFiles(data:import('./contracts').CrmVisibleMessage) {
  return data.attachments.map(f=>{
    const originalUrl = f.url ?? f.originalUrl
    const state = f.media_state ?? data.media_state
    return {uploadId:randomUUID(),type:f.type,originalUrl,
      mediaState:state==='pending'?'pending':originalUrl ? state ?? 'ready' : 'unavailable'}
  })
}

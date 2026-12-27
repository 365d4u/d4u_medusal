import { createHmac } from 'node:crypto'
import type { Task } from 'graphile-worker'
import type { Pool, QueryResultRow } from 'pg'
import { z } from 'zod'
import type { Config } from '../config'
import { liveChatKey, liveChatMaxVideoBytes } from '../contracts'
import { publicMessages, queueDelivery } from '../db/messages'
import { transaction } from '../db/migrate'
import { attachment, outputKey, scheduleVideo, waiting } from '../db/video-upload'
import type { Media } from '../media'
import type { Streams } from '../stream'

const extensions = new Map([['video/mp4','mp4'],['video/webm','webm'],['video/quicktime','mov']])
const acceptance = z.object({slot:z.int().nonnegative().max(2147483647),job_id:z.uuid()})
const result = z.discriminatedUnion('status',[
  z.object({status:z.enum(['queued','running'])}),
  z.object({status:z.literal('failed')}),
  z.object({status:z.literal('ready'),object_key:z.string(),mime_type:z.literal('video/mp4'),
    size_bytes:z.int().positive().max(liveChatMaxVideoBytes)}),
])
type Step = {state:'wait';delay:number;accepted?:z.infer<typeof acceptance>} |
  {state:'ready';size:number} | {state:'fallback_original'}
const fallback = {state:'fallback_original'} as const

// One signed control request per job, never hold database locks across HTTP.
async function step(c:Config,u:QueryResultRow):Promise<Step> {
  const origin = c.CHAT_VIDEO_TRANSCODE_PROCESSOR_URL
  const secret = c.CHAT_VIDEO_TRANSCODE_HMAC_SECRET
  const remaining = u.transcode_deadline_at.getTime()-Date.now()
  if (!c.CHAT_VIDEO_TRANSCODE_ENABLED || !origin || !secret || remaining<=0) return fallback
  const ext = extensions.get(u.mime_type)
  if (!ext || !liveChatKey.safeParse(u.medusa_customer_id).success ||
    u.object_key!=='live-chat-private/'+u.medusa_customer_id+'/'+u.id+'.'+ext) return fallback
  const job = u.transcode_status==='processing' ?
    acceptance.parse({slot:u.transcode_slot,job_id:u.transcode_job_id}) : null
  const method = job ? 'GET' : 'POST'
  const path = '/chat-video/jobs'+(job ? '/'+job.slot+'/'+job.job_id : '')
  const body = job ? '' : JSON.stringify({source_r2_key:u.object_key})
  const timestamp = String(Math.floor(Date.now()/1000))
  const signature = createHmac('sha256',secret).update([timestamp,method,path,body].join('\n')).digest('hex')
  const response = await fetch(origin+path,{method,body:body || undefined,redirect:'error',
    signal:AbortSignal.timeout(Math.min(remaining,20000)),headers:{
      'X-Timestamp':timestamp,'X-Signature':signature,'Content-Type':'application/json',
    }})
  if (response.status!==(job?200:202)) {
    await response.body?.cancel()
    return response.status===429 ? {state:'wait',delay:3+Math.random()*2} : fallback
  }
  const data = await response.json()
  if (!job) return {state:'wait',delay:2,accepted:acceptance.parse(data)}
  const poll = result.parse(data)
  if (poll.status==='ready') return poll.object_key===outputKey(u) ? {state:'ready',size:poll.size_bytes} : fallback
  return poll.status==='failed' ? fallback : {state:'wait',delay:2}
}

const pendingMessages = `FROM chat_messages WHERE medusa_customer_id=$1 AND is_local AND NOT is_deleted
  AND channel='live_chat' AND delivery_status='queued' AND crm_delivery_claimed_at IS NULL
  AND attachments_json @> jsonb_build_array(jsonb_build_object('uploadId',$2::text,'mediaState','pending'))`

export function transcodeTask(pool:Pool,c:Config,media:Media,streams:Streams):Task {
  return async payload=>{
    const {id} = z.object({id:z.uuid()}).parse(payload)
    const {rows:[upload]} = await pool.query(`SELECT * FROM chat_media_uploads WHERE id=$1 AND status='completed'`,[id])
    if (!upload) return
    if (upload.revoked_at) return media.deleteRevoked(id)
    if (!waiting(upload)) return
    const owner = upload.medusa_customer_id
    if (!(await pool.query('SELECT 1 '+pendingMessages+' LIMIT 1',[owner,id])).rowCount) return
    const next = await step(c,upload).catch(()=>fallback)
    const change = await transaction(pool,async tx=>{
      // Same lock order as send and recall. Include references added during the request.
      const {rows:[binding]} = await tx.query(`SELECT flow_crm_id,allow_crm_history FROM chat_customer_bindings
        WHERE medusa_customer_id=$1 FOR UPDATE`,[owner])
      const {rows:messages} = await tx.query('SELECT id,external_message_id '+pendingMessages+' ORDER BY sequence_id FOR UPDATE',[owner,id])
      const {rows:[current]} = await tx.query(`SELECT *,clock_timestamp()>=transcode_deadline_at AS expired
        FROM chat_media_uploads WHERE medusa_customer_id=$1 AND id=$2 FOR UPDATE`,[owner,id])
      if (current.revoked_at) return 'revoked'
      if (!messages.length || !waiting(current) || current.transcode_job_id!==upload.transcode_job_id) return
      const decision = current.expired ? fallback : next
      if (decision.state==='wait') {
        if (decision.accepted) await tx.query(`UPDATE chat_media_uploads SET transcode_status='processing',
          transcode_slot=$2,transcode_job_id=$3 WHERE id=$1`,[id,decision.accepted.slot,decision.accepted.job_id])
        await scheduleVideo(tx,id,decision.delay)
        return
      }
      const ready = decision.state==='ready'
      const {rows:[updated]} = await tx.query(`UPDATE chat_media_uploads SET transcode_status=$2,
        transcoded_object_key=$3,transcoded_mime_type=$4,transcoded_size_bytes=$5,
        transcoded_at=CASE WHEN $2='ready' THEN clock_timestamp() END WHERE id=$1 RETURNING *`,
      [id,decision.state,ready?outputKey(current):null,ready?'video/mp4':null,ready?decision.size:null])
      const {rows} = await tx.query(`UPDATE chat_messages SET attachments_json=$2,updated_at=clock_timestamp()
        WHERE id=ANY($1::text[]) AND NOT is_deleted RETURNING *`,
      [messages.map(m=>m.id),JSON.stringify([attachment(updated,true)])])
      for (const m of messages) await queueDelivery(tx,m.external_message_id,owner,c.LIVE_CHAT_MAX_ATTEMPTS)
      const auth = {sub:owner,flow_crm_id:binding.flow_crm_id,allow_crm_history:binding.allow_crm_history}
      return {auth,messages:await publicMessages(tx,auth,rows)}
    })
    if (change==='revoked') return media.deleteRevoked(id)
    if (change) for (const message of change.messages)
      await streams.publish(owner,change.auth,{type:'message.upserted',message})
  }
}

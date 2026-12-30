import type { FastifyInstance, FastifyRequest } from 'fastify'
import { verify } from 'jsonwebtoken'
import { z } from 'zod'
import type { Pool } from 'pg'
import { ChatError, type Config } from '../config'
import { chatSequence, chatUploadPrepare, chatUploadComplete, liveChatKey, noticeGuestAudience,
  noticeGuestClaims, noticeGuestPageQuery, noticeGuestSend, type NoticeGuestClaims } from '../contracts'
import { enqueue, publicMessage } from '../db/messages'
import { checkAnchor, checkTime, checkUploads, guestRows } from '../db/notice'
import type { Streams } from '../stream'
import type { Media } from '../media'

declare module 'fastify' {
  interface FastifyRequest { notice:NoticeGuestClaims }
}

function authenticate(req:FastifyRequest,config:Config) {
  try {
    const token = /^Bearer ([\w.-]+)$/i.exec(req.headers.authorization ?? '')?.[1]
    if (!token) throw Error()
    const claims = noticeGuestClaims.parse(verify(token,config.LIVE_CHAT_JWT_SECRET,
      {algorithms:['HS256'],audience:noticeGuestAudience}))
    const now = Math.floor(Date.now()/1000)
    if (claims.iat>now+5 || claims.guest_expires_at<=now || claims.exp<=now) throw Error()
    return claims
  } catch { throw new ChatError(401,'AUTH_REQUIRED') }
}

type Dependencies = {pool:Pool;config:Config;streams:Streams;media:Media}
export async function noticeGuest(app:FastifyInstance,{pool,config,streams,media}:Dependencies) {
  app.decorateRequest('notice')
  app.addHook('onRequest',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    const a = req.notice = authenticate(req,config)
    await streams.limit(a.medusa_customer_id,'notice-request',240)
    // chat_messages has a non-null FK to the binding. Dispatch already creates it
    // with session_iat=0 and allow_crm_history=false. No guest route calls bind().
    await checkAnchor(pool,a)
    checkTime(a)
  })
  app.get('/messages',async req=>{
    const q = noticeGuestPageQuery.parse(req.query)
    const rows = await guestRows(pool,req.notice,{...q,limit:q.limit+1})
    // No cross-scope reply hydration.
    const messages = rows.slice(0,q.limit).map(row=>publicMessage(row))
    return {messages:q.after_seq?messages:messages.reverse(),hasMore:rows.length>q.limit}
  })
  app.post('/messages',async(req,reply)=>{
    const guest = req.notice
    const sub = guest.medusa_customer_id
    const data = noticeGuestSend.parse(req.body)
    const key = req.headers['idempotency-key']
    if (key!==undefined && key!==data.client_message_id) throw new ChatError(400,'INVALID_KEY')
    await streams.limit(sub,'notice-send',20)
    const {rows:[binding]} = await pool.query(`SELECT flow_crm_id,allow_crm_history FROM chat_customer_bindings
      WHERE medusa_customer_id=$1 AND external_conversation_id IS NOT NULL`,[sub])
    if (!binding) throw new ChatError(403,'NOTICE_UNAVAILABLE')
    const actor = {sub,display_name:'Customer',flow_crm_id:binding.flow_crm_id,allow_crm_history:binding.allow_crm_history}
    const {message,changed} = await enqueue(pool,actor,data,config,guest)
    if (changed) await streams.publish(sub,actor,{type:'message.upserted',message})
    checkTime(guest)
    return reply.code(201).send(message)
  })
  app.post('/media/presign',async req=>{
    const a = req.notice
    await streams.limit(a.medusa_customer_id,'notice-upload',10)
    return media.prepare(a.medusa_customer_id,chatUploadPrepare.parse(req.body),a)
  })
  app.post('/media/complete',async req=>{
    const a = req.notice
    await streams.limit(a.medusa_customer_id,'notice-complete',20)
    const {upload_id} = chatUploadComplete.parse(req.body)
    await checkUploads(pool,a,[upload_id])
    checkTime(a)
    return media.complete(a.medusa_customer_id,upload_id)
  })
  app.get('/media/:id/url',async req=>{
    const {id} = z.object({id:liveChatKey}).parse(req.params)
    await streams.limit(req.notice.medusa_customer_id,'notice-url',120)
    return media.guestUrl(req.notice,id)
  })
  app.get('/stream',async(req,reply)=>{
    const q = z.strictObject({since_seq:chatSequence.optional()}).parse(req.query)
    const since = chatSequence.optional().parse(req.headers['last-event-id'] ?? q.since_seq)
    await streams.limit(req.notice.medusa_customer_id,'notice-stream',15)
    await streams.openGuest(pool,reply,req.notice,since)
  })
}

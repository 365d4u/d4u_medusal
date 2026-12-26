import type { FastifyInstance, FastifyRequest } from 'fastify'
import { verify } from 'jsonwebtoken'
import { z } from 'zod'
import type { Pool } from 'pg'
import { ChatError, type Config } from '../config'
import { chatPageQuery, chatPresenceRequest, chatStreamQuery, chatReactionRequest, chatRead, chatSend, chatSequence, chatUploadComplete, chatUploadPrepare,
  liveChatChannel,liveChatClaims,liveChatKey,liveChatMaxBytes,liveChatMaxVideoBytes,
  liveChatImageMime,liveChatMime,type LiveChatClaims } from '../contracts'
import { bind,enqueue,publicMessages,scope,unread,updateReaction,visible } from '../db/messages'
import { historyClient } from '../crm-bridge/history-client'
import { backfill } from '../crm-bridge/history'
import type { Streams } from '../stream'
import type { Media } from '../media'

type Dependencies = {pool:Pool;config:Config;streams:Streams;media:Media}
declare module 'fastify' {
  interface FastifyRequest { customer:LiveChatClaims }
}

function authenticate(req:FastifyRequest,config:Config) {
  try {
    const token = /^Bearer ([\w.-]+)$/i.exec(req.headers.authorization ?? '')?.[1]
    if (!token) throw Error()
    const auth = liveChatClaims.parse(verify(token,config.LIVE_CHAT_JWT_SECRET,{algorithms:['HS256']}))
    if (auth.iat>Math.floor(Date.now()/1000)+5) throw Error()
    return auth
  } catch { throw new ChatError(401,'AUTH_REQUIRED') }
}

export async function client(app:FastifyInstance,{pool,config,streams,media}:Dependencies) {
  const readHistory = historyClient(config)
  app.decorateRequest('customer')
  app.addHook('onRequest',async (req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    req.customer = authenticate(req,config)
    await bind(pool,req.customer)
  })
  // Older clients use a strict image-only bootstrap schema.
  app.get<{Querystring:{video?:string}}>('/bootstrap',async req=>({
    unreadCount:await unread(pool,req.customer),channels:req.customer.allow_crm_history ? liveChatChannel.options : ['live_chat'],realtime:true,
    uploads:{maxBytes:liveChatMaxBytes,maxAttachments:5,...(req.query.video==='1'
      ? {mimeTypes:liveChatMime.options,maxVideoBytes:liveChatMaxVideoBytes,maxVideos:1}
      : {mimeTypes:liveChatImageMime.options})},
  }))
  app.get('/messages',async req=>{
    const q = chatPageQuery.parse(req.query)
    const a = req.customer
    if (a.allow_crm_history) await backfill(pool,config,a,readHistory)
    // Timeline pagination follows event time, including older messages imported after live sends.
    // after_seq is the monotonic catch-up feed, like SSE.
    const {rows} = await pool.query(`SELECT m.* ${visible} AND ($4='all' OR m.channel=$4)
      AND ($5::bigint IS NULL OR (m.occurred_at,m.sequence_id)<(
        SELECT m.occurred_at,m.sequence_id ${visible} AND m.sequence_id=$5))
      AND ($6::bigint IS NULL OR m.sequence_id>$6)
      ORDER BY ${q.after_seq?'m.sequence_id ASC':'m.occurred_at DESC,m.sequence_id DESC'} LIMIT $7`,
      [...scope(a),q.channel,q.before_seq,q.after_seq,q.limit+1])
    const page = await publicMessages(pool,a,rows.slice(0,q.limit))
    return {messages:q.after_seq?page:page.reverse(),hasMore:rows.length>q.limit}
  })
  app.post('/messages',async (req,reply)=>{
    const a = req.customer
    const key = req.headers['idempotency-key']
    const data = chatSend.parse(key && typeof req.body==='object' && req.body!==null && !Array.isArray(req.body)
      ? {client_message_id:key,...req.body} :req.body)
    if (key!==undefined && key!==data.client_message_id) throw new ChatError(400,'INVALID_KEY')
    await streams.limit(a.sub,'send',30)
    const {message,changed} = await enqueue(pool,a,data,config.LIVE_CHAT_MAX_ATTEMPTS)
    if (changed) await streams.publish(a.sub,a,{type:'message.upserted',message})
    return reply.code(201).send(message)
  })
  app.post('/messages/:messageId/reaction',async req=>{
    const a = req.customer
    const {messageId} = z.object({messageId:liveChatKey}).parse(req.params)
    const input = chatReactionRequest.parse(req.body)
    await streams.limit(a.sub,'reaction',30)
    const {message,changed} = await updateReaction(pool,a,messageId,input,config)
    if (changed) await streams.publish(a.sub,a,{type:'message.upserted',message})
    return {message}
  })
  app.post('/read',async req=>{
    const a = req.customer
    const {last_read_sequence_id:seq} = chatRead.parse(req.body)
    const column = a.allow_crm_history ? 'last_read_sequence_id' : 'web_read_sequence_id'
    const {rows:[cursor]} = await pool.query(`INSERT INTO chat_read_cursors(medusa_customer_id,${column})
      SELECT $1,$4::bigint WHERE $4::bigint=0 OR EXISTS(SELECT 1 ${visible} AND m.sequence_id=$4)
      ON CONFLICT(medusa_customer_id) DO UPDATE SET updated_at=now(),
        ${column}=greatest(chat_read_cursors.${column},excluded.${column})
      RETURNING ${column} AS last_read_sequence_id`,[...scope(a),seq])
    if (!cursor) throw new ChatError(400,'INVALID_CURSOR')
    const unreadCount = await unread(pool,a)
    await streams.publish(a.sub,a,{type:'unread.updated',unreadCount})
    return {lastReadSequenceId:cursor.last_read_sequence_id,unreadCount}
  })
  const prepare = async (req:FastifyRequest)=>{
    const input = chatUploadPrepare.parse(req.body)
    await streams.limit(req.customer.sub,'upload',15)
    return media.prepare(req.customer.sub,input)
  }
  app.post('/uploads/prepare',prepare)
  app.post('/media/presign',prepare)
  app.post('/uploads/complete',async req=>{
    await streams.limit(req.customer.sub,'complete',30)
    return media.complete(req.customer.sub,chatUploadComplete.parse(req.body).upload_id)
  })
  app.post('/media/:uploadId/complete',async req=>{
    const {uploadId} = z.object({uploadId:liveChatKey}).parse(req.params)
    await streams.limit(req.customer.sub,'complete',30)
    return media.complete(req.customer.sub,uploadId)
  })
  app.get('/media/:uploadId/url',async req=>{
    const {uploadId} = z.object({uploadId:liveChatKey}).parse(req.params)
    await streams.limit(req.customer.sub,'media-url',120)
    return media.url(req.customer,uploadId)
  })
  app.get('/media/:uploadId',async(req,reply)=>{
    const {uploadId} = z.object({uploadId:liveChatKey}).parse(req.params)
    return media.read(req.customer,uploadId,reply)
  })
  app.post('/presence',async req=>{
    await streams.limit(req.customer.sub,'presence',120)
    await streams.presence.update(req.customer.sub,chatPresenceRequest.parse(req.body))
    return {ok:true}
  })
  app.get('/stream',async(req,reply)=>{
    const q = chatStreamQuery.parse(req.query)
    const since = chatSequence.optional().parse(req.headers['last-event-id'] ?? q.since_seq)
    await streams.open(pool,reply,req.customer,q,since)
  })
}

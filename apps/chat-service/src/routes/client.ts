import type { FastifyInstance, FastifyRequest } from 'fastify'
import { verify } from 'jsonwebtoken'
import { z } from 'zod'
import type { Pool } from 'pg'
import { ChatError, type Config } from '../config'
import { chatPageQuery, chatPresenceRequest, chatStreamQuery, chatReactionRequest, chatRead, chatSend, chatSequence, chatUploadComplete, chatUploadPrepare,
  liveChatChannel,liveChatClaims,liveChatKey,liveChatMaxBytes,liveChatMaxVideoBytes,
  chatEditRequest,liveChatMaxEditChars,liveChatImageMime,liveChatMime,type LiveChatClaims } from '../contracts'
import { bind,enqueue,publicMessages,scope,timeline,unreadSnapshot,updateReaction } from '../db/messages'
import { mutateMessage, publishQuotes } from '../db/mutations'
import { markRead } from '../db/read-receipts'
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
    const decoded = verify(token,config.LIVE_CHAT_JWT_SECRET,{algorithms:['HS256']})
    // Full chat has no audience. Reject scoped tokens before projecting claims or binding.
    if (typeof decoded==='string' || decoded.purpose==='notice_guest_chat' || decoded.aud!==undefined) throw Error()
    const auth = liveChatClaims.parse(decoded)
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
  app.get<{Querystring:{video?:string;read_version?:string;attribution?:string}}>('/bootstrap',async req=>{
    const {unreadCount,version} = await unreadSnapshot(pool,req.customer)
    return {
      unreadCount,...(req.query.read_version==='1'?{version}:{}),
      ...(req.query.attribution==='1' && config.CRM_LIVE_CHAT_SEND_ATTRIBUTION ? {attribution:true} : {}),
      editRecall:{enabled:config.LIVE_CHAT_EDIT_RECALL_ENABLED,editWindowSeconds:config.LIVE_CHAT_EDIT_WINDOW_SECONDS,
        recallWindowSeconds:config.LIVE_CHAT_RECALL_WINDOW_SECONDS,maxEditChars:liveChatMaxEditChars},
      channels:req.customer.allow_crm_history ? liveChatChannel.options : ['live_chat'],realtime:true,
      uploads:{maxBytes:liveChatMaxBytes,maxAttachments:5,...(req.query.video==='1'
        ? {mimeTypes:liveChatMime.options,maxVideoBytes:liveChatMaxVideoBytes,maxVideos:1}
        : {mimeTypes:liveChatImageMime.options})},
    }
  })
  app.get('/messages',async req=>{
    const q = chatPageQuery.parse(req.query)
    const a = req.customer
    if (a.allow_crm_history) await backfill(pool,config,a,readHistory)
    if (q.around_message_id || q.newer_than_seq) {
      // Keep both sides on one snapshot. Compare PostgreSQL timestamps in the
      // database so sub-millisecond ties and late history imports stay ordered.
      const {rows} = await pool.query(`WITH target AS (
        SELECT m.occurred_at,m.sequence_id ${timeline} AND ($4='all' OR m.channel=$4)
        AND (m.id=$5 OR m.sequence_id=$6::bigint) AND ($5::text IS NULL OR NOT m.is_deleted)
      ) (SELECT m.*,true AS prior ${timeline} AND ($4='all' OR m.channel=$4)
        AND $5::text IS NOT NULL AND (m.occurred_at,m.sequence_id)<(SELECT * FROM target)
        ORDER BY m.occurred_at DESC,m.sequence_id DESC LIMIT $7)
      UNION ALL
      (SELECT m.*,false AS prior ${timeline} AND ($4='all' OR m.channel=$4)
        AND (m.occurred_at,m.sequence_id)>=(SELECT * FROM target)
        AND ($6::bigint IS NULL OR m.sequence_id<>$6)
        ORDER BY m.occurred_at,m.sequence_id LIMIT $7)
      ORDER BY occurred_at,sequence_id`,[...scope(a),q.channel,q.around_message_id,q.newer_than_seq,q.limit+1])
      if (q.around_message_id && !rows.length) return {messages:[],target_found:false,hasMore:false}
      const split = rows.filter(m=>m.prior).length
      const start = Math.max(0,Math.min(split-Math.floor(q.limit/2),rows.length-q.limit))
      const page = rows.slice(start,start+q.limit)
      const more = start+page.length<rows.length
      return {messages:await publicMessages(pool,a,page),target_found:!!q.around_message_id || undefined,
        hasMore:q.around_message_id ? start>0 : more,
        before_seq:start>0 ? page[0].sequence_id : null,
        newer_than_seq:more ? page.at(-1)!.sequence_id : null}
    }
    // Timeline pagination follows event time, including older messages imported after live sends.
    // after_seq is the monotonic catch-up feed, like SSE.
    const {rows} = await pool.query(`SELECT m.* ${timeline} AND ($4='all' OR m.channel=$4)
      AND ($5::bigint IS NULL OR (m.occurred_at,m.sequence_id)<(
        SELECT m.occurred_at,m.sequence_id ${timeline} AND m.sequence_id=$5))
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
    const {message,changed} = await enqueue(pool,a,data,config)
    if (changed) await streams.publish(a.sub,a,{type:'message.upserted',message})
    return reply.code(201).send(message)
  })
  const mutate = async (req:FastifyRequest,recall:boolean)=>{
    if (!config.LIVE_CHAT_EDIT_RECALL_ENABLED) throw new ChatError(403,'FEATURE_DISABLED')
    const {messageId} = z.object({messageId:liveChatKey}).parse(req.params)
    const text = recall ? null : chatEditRequest.parse(req.body).text
    const a = req.customer
    await streams.limit(a.sub,'message-mutation',30)
    const {changed,message} = await mutateMessage(pool,a,messageId,text,config)
    if (changed && message.isDeleted) {
      await streams.publish(a.sub,a,{type:'message.deleted',id:messageId,isDeleted:true,recalledAt:message.recalledAt!})
    } else if (changed) {
      await streams.publish(a.sub,a,{type:'message.upserted',message})
      await publishQuotes(pool,streams,a,messageId)
    }
    return {message}
  }
  app.patch('/messages/:messageId',req=>mutate(req,false))
  app.post('/messages/:messageId/recall',req=>mutate(req,true))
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
    const input = chatRead.parse(req.body)
    const {lastReadSequenceId,unreadCount,version} = await markRead(pool,a,input,config)
    await streams.publish(a.sub,a,{type:'unread.updated',unreadCount,version})
    return {lastReadSequenceId,unreadCount,...(input.seen_live_chat_message_id || input.client_platform ? {version} : {})}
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

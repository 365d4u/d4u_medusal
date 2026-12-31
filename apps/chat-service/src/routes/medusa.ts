import { createHash, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { ChatError, type Config } from '../config'
import { checkAnchor } from '../db/notice'
import { outboundDisplayName, noticeGuestAnchor, medusaOutboundRequest, medusaOutboundResponse } from '../contracts'
import { authenticate } from '../crm-bridge/signature'
import { canonical } from '../crm-bridge/webhooks'
import { notify } from '../crm-bridge/events'
import { transaction } from '../db/migrate'
import { bumpUnreadVersion, conversationId, publicMessage } from '../db/messages'
import type { Streams } from '../stream'

const sha = (s:string)=>createHash('sha256').update(s).digest('hex')
type Dependencies = {pool:Pool;config:Config;streams:Streams}
export async function medusa(app:FastifyInstance,{pool,config,streams}:Dependencies) {
  app.addContentTypeParser('application/json',{parseAs:'buffer'},(_,body,done)=>done(null,body))
  app.addHook('onRequest',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    if (!config.MEDUSA_INTERNAL_WEBHOOK_SECRET || !req.headers['x-chat-signature']) throw new ChatError(401,'INVALID_SIGNATURE')
  })
  app.post('/notice-anchor',async (req,reply)=>{
    if (!Buffer.isBuffer(req.body)) throw new ChatError(401,'INVALID_SIGNATURE')
    authenticate(config.MEDUSA_INTERNAL_WEBHOOK_SECRET!,req.headers['x-chat-timestamp'],req.headers['x-chat-signature'],req.body)
    await checkAnchor(pool,noticeGuestAnchor.parse(JSON.parse(req.body.toString('utf8'))))
    return reply.code(204).send()
  })
  app.post('/outbound-messages',{bodyLimit:1048576},async req=>{
    if (!Buffer.isBuffer(req.body)) throw new ChatError(401,'INVALID_SIGNATURE')
    authenticate(config.MEDUSA_INTERNAL_WEBHOOK_SECRET!,req.headers['x-chat-timestamp'],req.headers['x-chat-signature'],req.body)
    const data = medusaOutboundRequest.parse(JSON.parse(req.body.toString('utf8')))
    const owner = data.medusa_customer_id
    const digest = sha(data.idempotency_key)
    // Slash is outside the CRM idempotency key alphabet.
    const key = 'medusa/'+digest
    const hash = sha(canonical(data))
    const mirror = config.CRM_LIVE_CHAT_MIRROR_OUTBOUND_ENABLED
    const {m,b,deduplicated} = await transaction(pool,async tx=>{
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[key])
      const {rows:[prior]} = await tx.query('SELECT * FROM chat_messages WHERE outbound_idempotency_key=$1',[key])
      // Live hints may change between attempts. Replay the original hints for
      // hash comparison, including messages accepted before hints were sent.
      const {customer_hints:hints,...message} = data
      if (prior && prior.payload_hash!==hash) {
        const original = prior.context_json?.customer_hints
        if (prior.payload_hash!==sha(canonical(original ? {...message,customer_hints:original} : message)))
          throw new ChatError(409,'IDEMPOTENCY_CONFLICT')
      }
      const {rows:[b]} = await tx.query(`INSERT INTO chat_customer_bindings
        (medusa_customer_id,external_conversation_id,session_iat,allow_crm_history,flow_crm_id,cus_code,verified_email,display_name)
        VALUES($1,$2,0,false,$3,$4,$5,$6) ON CONFLICT (medusa_customer_id) DO UPDATE SET
          flow_crm_id=COALESCE(chat_customer_bindings.flow_crm_id,EXCLUDED.flow_crm_id),
          cus_code=COALESCE(chat_customer_bindings.cus_code,EXCLUDED.cus_code),
          verified_email=COALESCE(chat_customer_bindings.verified_email,EXCLUDED.verified_email),
          display_name=COALESCE(chat_customer_bindings.display_name,EXCLUDED.display_name)
        RETURNING *`,
        [owner,conversationId(owner),hints?.crm_id,hints?.cus_code,hints?.verified_email,outboundDisplayName(hints?.display_name)])
      if (prior) return {m:prior,b,deduplicated:true}
      const files = data.attachments.map(f=>({uploadId:randomUUID(),type:f.kind,originalUrl:f.url,mediaState:'ready',
        mimeType:f.mime_type,sizeBytes:f.size_bytes,fileName:f.file_name,width:f.width,height:f.height}))
      const {rows:[m]} = await tx.query(`INSERT INTO chat_messages
        (id,medusa_customer_id,channel,direction,sender_role,sender_display_name,is_local,is_history,
         delivery_status,message_source,automation_origin,crm_mirror_status,kind,text,attachments_json,
         cards_json,context_json,external_message_id,outbound_idempotency_key,payload_hash,occurred_at,allow_crm_history)
        VALUES($1,$2,'live_chat','outbound','support','365D4U Support',true,false,'sent','medusa_outbound',
          $3,$4,$5,$6,$7,$8,$9,$10,$11,$12,clock_timestamp(),false) RETURNING *`,
      [randomUUID(),owner,data.automation_origin,mirror?'pending':'skipped',files.length?'media':'text',data.text,
        JSON.stringify(files),JSON.stringify(data.cards ?? []),{metadata:data.metadata,customer_hints:data.customer_hints},
        'wlc_sys_'+digest,key,hash])
      await bumpUnreadVersion(tx,owner)
      if (mirror) await tx.query(`SELECT graphile_worker.add_job('mirror_order_notice',$1::json,
        job_key:=$2,max_attempts:=$3)`,[{messageId:m.id},'mirror:'+m.external_message_id,config.LIVE_CHAT_MAX_ATTEMPTS])
      return {m,b,deduplicated:false}
    })
    if (!deduplicated) await notify(pool,streams,b,{message:publicMessage(m)})
    return medusaOutboundResponse.parse({message_id:m.id,external_message_id:m.external_message_id,
      conversation_id:b.external_conversation_id ?? conversationId(owner),deduplicated,
      crm_mirror_queued:m.crm_mirror_status!=='skipped'})
  })
}

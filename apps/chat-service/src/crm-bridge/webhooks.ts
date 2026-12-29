import { createHash } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { ChatError, type Config } from '../config'
import { crmOutbound, crmMediaRefresh, crmReference } from '../contracts'
import type { Streams } from '../stream'
import type { Media } from '../media'
import { outbound } from './events'
import { authenticate } from './signature'

// Key order and insignificant whitespace don't change the semantic request.
export function canonical(value:unknown):string {
  if (Array.isArray(value)) return '['+value.map(canonical).join(',')+']'
  if (value && typeof value==='object') return '{'+Object.keys(value).sort()
    .map(k=>JSON.stringify(k)+':'+canonical((value as Record<string,unknown>)[k])).join(',')+'}'
  return JSON.stringify(value)
}

type Dependencies = {pool:Pool;config:Config;streams:Streams;media:Media}
export async function webhooks(app:FastifyInstance,{pool,config,streams,media}:Dependencies) {
  app.addContentTypeParser('application/json',{parseAs:'buffer'},(_,body,done)=>done(null,body))
  app.addHook('preValidation',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    if (req.method!=='GET' && !Buffer.isBuffer(req.body)) throw new ChatError(400,'INVALID_INPUT')
    const raw = req.method==='GET'?Buffer.alloc(0):req.body as Buffer
    authenticate(config.CRM_LIVE_CHAT_WEBHOOK_SECRET,req.headers['x-chat-timestamp'],req.headers['x-chat-signature'],raw)
    if (req.method!=='GET') req.body = JSON.parse(raw.toString('utf8'))
  })
  app.post('/outbound',{bodyLimit:1048576},async req=>{
    const data = crmOutbound.parse(req.body)
    if (data.account_id!==config.CRM_LIVE_CHAT_ACCOUNT_ID) throw new ChatError(403,'ACCOUNT_MISMATCH')
    if (req.headers['idempotency-key']!==data.idempotency_key) throw new ChatError(400,'INVALID_KEY')
    const hash = createHash('sha256').update(canonical(req.body)).digest('hex')
    return outbound(pool,streams,data,hash)
  })
  app.get('/outbound/:idempotencyKey',async(req,reply)=>{
    const {idempotencyKey} = z.object({idempotencyKey:crmReference}).parse(req.params)
    const {rows:[row]} = await pool.query(`SELECT external_message_id,crm_message_id,occurred_at
      FROM chat_messages WHERE outbound_idempotency_key=$1 AND message_source='standard'`,[idempotencyKey])
    if (!row) return reply.code(404).send({ok:false,found:false})
    return {ok:true,found:true,...row}
  })
  app.post('/media-refresh',async req=>media.refresh(crmMediaRefresh.parse(req.body)))
}

import { connect } from 'amqplib'
import type { Pool } from 'pg'
import { z, ZodError } from 'zod'
import { ChatError, type Config } from '../config'
import { crmSyncEvent } from '../contracts'
import type { Streams } from '../stream'
import { ingest } from './events'

export function decodeEvent(c:Config,routingKey:string,body:Buffer) {
  const prefix = 'workspace.'+c.CRM_WORKSPACE_ID+'.'
  const raw = z.record(z.string(),z.unknown()).parse(JSON.parse(body.toString('utf8')))
  const type = routingKey.slice(prefix.length)
  if (!routingKey.startsWith(prefix) || (raw.type && raw.type!==type) ||
      (raw.event_type && raw.event_type!==type) || (raw.workspace_id && String(raw.workspace_id)!==c.CRM_WORKSPACE_ID))
    throw new ChatError(400,'ROUTING_MISMATCH')
  const data = z.record(z.string(),z.unknown()).parse(raw.data ?? raw.payload ?? raw)
  if ((data.workspace_id!==undefined && String(data.workspace_id)!==c.CRM_WORKSPACE_ID) ||
      (raw.schema_version!==undefined && raw.schema_version!==1)) throw new ChatError(400,'INVALID_ENVELOPE')
  for (const field of ['type','event_type','event_id','schema_version','workspace_id']) delete data[field]
  if (raw.revision!==undefined && data.revision===undefined) data.revision=raw.revision
  const event = crmSyncEvent.parse({type,data})
  if (event.type==='customer.visible_message.upserted' && event.data.channel==='web_live_chat' &&
      event.data.account_id && event.data.account_id!==c.CRM_LIVE_CHAT_ACCOUNT_ID)
    throw new ChatError(400,'ACCOUNT_MISMATCH')
  return event
}

export async function consume(config:Config,pool:Pool,streams:Streams,disconnected:()=>void) {
  if (!config.CRM_MQ_SYNC_ENABLED) return async()=>{}
  const conn = await connect(config.CRM_MQ_URL!)
  let closing = false
  conn.on('error',()=>console.error('Chat RabbitMQ disconnected'))
  conn.on('close',()=>{ if (!closing) disconnected() })
  const channel = await conn.createChannel()
  channel.on('error',()=>console.error('Chat queue unavailable'))
  channel.on('close',()=>{ if (!closing) disconnected() })
  const {CRM_MQ_QUEUE:queue,CRM_MQ_EXCHANGE:exchange} = config
  await channel.assertExchange(exchange,'topic',{durable:true})
  await channel.assertQueue(queue,{durable:true})
  await channel.bindQueue(queue,exchange,'workspace.'+config.CRM_WORKSPACE_ID+'.customer.#')
  await channel.prefetch(1)
  await channel.consume(queue,async msg=>{
    if (!msg) return disconnected()
    try {
      const event = decodeEvent(config,msg.fields.routingKey,msg.content)
      await ingest(pool,streams,event)
      channel.ack(msg)
    } catch (e) {
      // Invalid payloads/conflicts go to the broker-configured dead letter queue.
      const retry = !(e instanceof SyntaxError || e instanceof ZodError || e instanceof ChatError)
      if (retry) await new Promise(resolve=>setTimeout(resolve,1000))
      channel.nack(msg,false,retry)
    }
  })
  return async()=>{ closing=true; await conn.close().catch(()=>{}) }
}

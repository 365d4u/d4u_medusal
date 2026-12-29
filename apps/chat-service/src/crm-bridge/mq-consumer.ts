import { connect, type ChannelModel } from 'amqplib'
import { setTimeout as delay } from 'node:timers/promises'
import type { Pool } from 'pg'
import { z, ZodError } from 'zod'
import { ChatError, type Config } from '../config'
import { crmSyncEvent, unsupportedCrmChannel } from '../contracts'
import type { Streams } from '../stream'
import { ingest } from './events'

export function decodeEvent(c:Config,routingKey:string,body:Buffer) {
  const prefix = 'workspace.'+c.CRM_WORKSPACE_ID+'.'
  const raw = z.record(z.string(),z.unknown()).parse(JSON.parse(body.toString('utf8')))
  const type = routingKey.slice(prefix.length)
  const data = z.record(z.string(),z.unknown()).parse(raw.data ?? raw.payload ?? raw)
  if (!routingKey.startsWith(prefix)) throw new ChatError(400,'ROUTING_MISMATCH')
  for (const part of [raw,data]) {
    if ((part.type!==undefined && part.type!==type) || (part.event_type!==undefined && part.event_type!==type))
      throw new ChatError(400,'ROUTING_MISMATCH')
    if (part.workspace_id!==undefined && part.workspace_id!==c.CRM_WORKSPACE_ID &&
        part.workspace_id!==Number(c.CRM_WORKSPACE_ID)) throw new ChatError(400,'WORKSPACE_MISMATCH')
    if (part.schema_version!==undefined && part.schema_version!==1) throw new ChatError(400,'INVALID_ENVELOPE')
  }
  if (type==='customer.visible_message.upserted' && unsupportedCrmChannel(data.channel)) return
  if (raw.revision!==undefined && data.revision===undefined) data.revision=raw.revision
  const event = crmSyncEvent.parse({type,data})
  if ((event.type==='customer.visible_message.upserted' || event.type==='customer.visible_message.deleted') &&
      event.data.channel==='live_chat' &&
      event.data.account_id && event.data.account_id!==c.CRM_LIVE_CHAT_ACCOUNT_ID)
    throw new ChatError(400,'ACCOUNT_MISMATCH')
  return event
}

// Never log the payload, AMQP headers, parser messages or unrecognized routing keys.
const rejectionCodes = new Set(['ROUTING_MISMATCH','WORKSPACE_MISMATCH','INVALID_ENVELOPE','ACCOUNT_MISMATCH','CHAT_BINDING_CONFLICT'])
function warnDeadLetter(routingKey:string,error:unknown) {
  const type = crmSyncEvent.options.find(schema=>routingKey.endsWith('.'+schema.shape.type.value))?.shape.type.value
  const knownRoute = type && (routingKey==='workspace.1.'+type || routingKey==='workspace.2.'+type)
  const reason = error instanceof SyntaxError ? 'INVALID_JSON' : error instanceof ZodError ? 'INVALID_PAYLOAD' :
    error instanceof ChatError && rejectionCodes.has(error.message) ? error.message : 'INGEST_FAILED'
  // The MQ schemas use fixed object fields and array indexes only.
  const issues = error instanceof ZodError
    ? error.issues.slice(0,8).map(issue=>({path:issue.path.join('.'),code:issue.code}))
    : undefined
  console.warn(JSON.stringify({routing_key:knownRoute?routingKey:'unknown',event_type:type ?? 'unknown',reason,issues}))
}

export async function consume(config:Config,pool:Pool,streams:Streams) {
  if (!config.CRM_MQ_SYNC_ENABLED) return async()=>{}
  const {CRM_MQ_QUEUE:queue,CRM_MQ_EXCHANGE:exchange,CRM_MQ_INSTANCE_ID:crmMqInstanceId} = config
  let closing = false
  async function setup(model:ChannelModel) {
    const channel = await model.createChannel()
    channel.on('error',()=>console.warn('Chat queue unavailable'))
    if (config.CRM_MQ_PASSIVE_QUEUE) {
      // The broker owns the exchange, bindings, DLX and queue arguments.
      await channel.checkQueue(queue)
    } else {
      await channel.assertExchange(exchange,'topic',{durable:true})
      await channel.assertQueue(queue,{durable:true})
      await channel.bindQueue(queue,exchange,'workspace.'+config.CRM_WORKSPACE_ID+'.customer.#')
    }
    await channel.prefetch(1)
    let retired = false
    // Consumer cancellation or channel loss can leave the TCP connection alive.
    // Close this generation only so amqplib recreates its subscription.
    const reconnect = ()=>{
      if (closing || retired) return
      retired = true
      void model.close().catch(()=>{})
    }
    await channel.consume(queue,async msg=>{
      if (!msg) return reconnect()
      if (closing || retired) return
      let retry:boolean|undefined
      try {
        const event = decodeEvent(config,msg.fields.routingKey,msg.content)
        if (event) await ingest(pool,streams,event)
      } catch (e) {
        // One delayed broker redelivery for transient failures. Poison messages go to the DLX.
        retry = !msg.fields.redelivered && !(e instanceof SyntaxError || e instanceof ZodError ||
          (e instanceof ChatError && e.status<500 && e.status!==429))
        if (retry) await delay(1000)
        else warnDeadLetter(msg.fields.routingKey,e)
      }
      if (closing || retired) return
      try {
        if (retry===undefined) channel.ack(msg)
        else channel.nack(msg,false,retry)
      } catch { reconnect() }
    })
    channel.on('close',reconnect)
  }

  const connection = await connect(config.CRM_MQ_URL!,{
    timeout:10000,
    ...(crmMqInstanceId ? {clientProperties:{
      aliyun_rabbitmq_instance_id:crmMqInstanceId,
      connection_name:`{__${crmMqInstanceId}__}`,
      d4u_connection_name:'d4u-chat-service',
    }} : {}),
    recovery:{waitForConnect:false,initialDelay:1000,maxDelay:30000,factor:2,jitter:0.2,setup},
  })
  // Broker errors can contain the authenticated URL. Log only fixed text and retry counters.
  connection.on('error',()=>console.warn('Chat RabbitMQ connection error'))
  connection.on('reconnect-scheduled',({attempt,delay})=>
    console.warn('Chat RabbitMQ retry scheduled',attempt,delay))
  return async()=>{ closing=true; await connection.close().catch(()=>{}) }
}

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
  if (!routingKey.startsWith(prefix) || (raw.type && raw.type!==type) ||
      (raw.event_type && raw.event_type!==type) || (raw.workspace_id && String(raw.workspace_id)!==c.CRM_WORKSPACE_ID))
    throw new ChatError(400,'ROUTING_MISMATCH')
  const data = z.record(z.string(),z.unknown()).parse(raw.data ?? raw.payload ?? raw)
  if ((data.workspace_id!==undefined && String(data.workspace_id)!==c.CRM_WORKSPACE_ID) ||
      (raw.schema_version!==undefined && raw.schema_version!==1)) throw new ChatError(400,'INVALID_ENVELOPE')
  if (type==='customer.visible_message.upserted' && unsupportedCrmChannel(data.channel)) return
  for (const field of ['type','event_type','event_id','schema_version','workspace_id']) delete data[field]
  if (raw.revision!==undefined && data.revision===undefined) data.revision=raw.revision
  const event = crmSyncEvent.parse({type,data})
  if (event.type==='customer.visible_message.upserted' && event.data.channel==='live_chat' &&
      event.data.account_id && event.data.account_id!==c.CRM_LIVE_CHAT_ACCOUNT_ID)
    throw new ChatError(400,'ACCOUNT_MISMATCH')
  return event
}

export async function consume(config:Config,pool:Pool,streams:Streams) {
  if (!config.CRM_MQ_SYNC_ENABLED) return async()=>{}
  const {CRM_MQ_QUEUE:queue,CRM_MQ_EXCHANGE:exchange} = config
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
      }
      if (closing || retired) return
      try {
        if (retry===undefined) channel.ack(msg)
        else channel.nack(msg,false,retry)
      } catch { reconnect() }
    })
    channel.on('close',reconnect)
  }

  const connection = await connect(config.CRM_MQ_URL!,{timeout:10000,recovery:{
    waitForConnect:false,initialDelay:1000,maxDelay:30000,factor:2,jitter:0.2,setup,
  }})
  connection.on('error',()=>console.warn('Chat RabbitMQ connection error'))
  connection.on('reconnect-scheduled',({attempt,delay})=>
    console.warn('Chat RabbitMQ retry scheduled',attempt,delay))
  return async()=>{ closing=true; await connection.close().catch(()=>{}) }
}

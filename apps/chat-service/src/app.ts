import fastify from 'fastify'
import type { Pool } from 'pg'
import { ZodError } from 'zod'
import { ChatError, type Config } from './config'
import { webhooks } from './crm-bridge/webhooks'
import { Streams } from './stream'
import { Media } from './media'
import { play } from './playback'
import { preview } from './routes/preview'
import { medusa } from './routes/medusa'
import { noticeGuest } from './routes/notice-guest'
import { client } from './routes/client'
import { liveChatKey } from './contracts'
import { authenticate } from './crm-bridge/signature'

export async function createApp(pool:Pool,config:Config,clock?:()=>number) {
  const app = fastify({bodyLimit:256*1024,logger:false})
  const streams = new Streams(pool,config,clock)
  await streams.start()
  const media = new Media(pool,config)
  app.setErrorHandler((e:Error & {statusCode?:number},req,reply)=>{
    if (e instanceof ChatError) return reply.code(e.status).send({code:e.message})
    if (e instanceof SyntaxError || e instanceof ZodError || (e.statusCode && e.statusCode<500))
      return reply.code(e.statusCode ?? 400).send({code:'INVALID_INPUT'})
    console.error('Live Chat request failed',req.routeOptions.url)
    return reply.code(503).send({code:'CHAT_UNAVAILABLE'})
  })
  app.get('/health',async(_,reply)=>{
    const [pg,redis] = await Promise.allSettled([pool.query('SELECT 1'),streams.redis.ping()])
    const ok = pg.status==='fulfilled' && redis.status==='fulfilled'
    return reply.code(ok?200:503).send({pg:pg.status==='fulfilled',redis:redis.status==='fulfilled'})
  })
  app.register(preview,{prefix:'/internal/preview',pool,config,media})
  app.register(noticeGuest,{prefix:'/v1/chat/guest-notice',pool,config,streams,media})
  app.register(client,{prefix:'/v1/chat',pool,config,streams,media})
  // Native video elements cannot set a Bearer header. Only this route accepts a scoped ticket.
  app.get<{Params:{uploadId:string};Querystring:{ticket?:string}}>('/v1/chat/media/:uploadId/play',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    return play(pool,config,liveChatKey.parse(req.params.uploadId),req.query.ticket,req.headers.range,reply)
  })
  app.get<{Params:{medusaCustomerId:string}}>('/internal/presence/:medusaCustomerId',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    // Bind this read to one customer. Existing empty-body signatures must not authorize arbitrary lookups.
    const id = liveChatKey.parse(req.params.medusaCustomerId)
    authenticate(config.CRM_LIVE_CHAT_WEBHOOK_SECRET,req.headers['x-chat-timestamp'],req.headers['x-chat-signature'],
      Buffer.from('/internal/presence/'+id))
    return streams.presence.snapshot(id)
  })
  app.register(medusa,{prefix:'/internal/medusa',pool,config,streams})
  app.register(webhooks,{prefix:'/internal/webhooks/crm',pool,config,streams,media})
  app.addHook('preClose',async()=>streams.disconnect())
  app.addHook('onClose',async()=>{
    streams.stop()
    media.close()
  })
  await app.ready()
  return {app,streams,media}
}

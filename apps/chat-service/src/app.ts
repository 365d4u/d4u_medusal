import fastify from 'fastify'
import type { Pool } from 'pg'
import { ZodError } from 'zod'
import { ChatError, type Config } from './config'
import { webhooks } from './crm-bridge/webhooks'
import { Streams } from './stream'
import { Media } from './media'
import { client } from './routes/client'

export async function createApp(pool:Pool,config:Config) {
  const app = fastify({bodyLimit:256*1024,logger:false})
  const streams = new Streams(config.LIVE_CHAT_REDIS_URL,config.CRM_WORKSPACE_ID)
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
  app.register(client,{prefix:'/v1/chat',pool,config,streams,media})
  app.register(webhooks,{prefix:'/internal/webhooks/crm',pool,config,streams,media})
  app.addHook('preClose',async()=>streams.disconnect())
  app.addHook('onClose',async()=>{
    streams.stop()
    media.close()
  })
  await app.ready()
  return {app,streams,media}
}

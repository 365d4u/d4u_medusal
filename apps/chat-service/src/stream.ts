import type { FastifyReply } from 'fastify'
import type { Pool } from 'pg'
import { Redis } from 'ioredis'
import { chatStreamEvent, type ChatStreamEvent, type ChatStreamQuery, type LiveChatClaims } from './contracts'
import { timeline, scope, publicMessages } from './db/messages'
import { ChatError, type Config } from './config'
import { Presence } from './presence'

const prefix = 'chat:customer:'
type Listener = { send:(e:ChatStreamEvent,flow:string|null,history:boolean)=>void; close:()=>void }

export class Streams {
  readonly redis:Redis
  readonly presence:Presence
  private readonly subscriber:Redis
  readonly listeners = new Map<string,Set<Listener>>()
  private readonly workspace:string
  constructor(pool:Pool,config:Config,clock?:()=>number) {
    this.workspace = config.CRM_WORKSPACE_ID
    this.redis = new Redis(config.LIVE_CHAT_REDIS_URL,{maxRetriesPerRequest:1,commandTimeout:3000})
    this.presence = new Presence(this.redis,pool,config,clock)
    this.subscriber = this.redis.duplicate()
    for (const client of [this.redis,this.subscriber]) client.on('error',()=>console.warn('Chat Redis disconnected'))
    this.subscriber.on('close',()=>this.disconnect())
    this.subscriber.on('pmessage',(_,topic,body)=>{
      const group = this.listeners.get(topic.slice(prefix.length))
      if (!group) return
      try {
        const {event,flow,workspace,history=true} = JSON.parse(body)
        if (workspace!==this.workspace) return
        const validated = chatStreamEvent.parse(event)
        for (const item of group) item.send(validated,flow,history)
      } catch { console.warn('Ignored invalid chat event') }
    })
  }
  async start() {
    await this.subscriber.psubscribe(prefix+'*')
    this.presence.start()
  }
  disconnect() {
    for (const group of this.listeners.values()) for (const item of group) item.close()
  }
  stop() {
    this.disconnect()
    this.presence.stop()
    this.subscriber.disconnect()
    this.redis.disconnect()
  }
  async publish(id:string,scope:Pick<LiveChatClaims,'flow_crm_id'|'allow_crm_history'>,event:ChatStreamEvent) {
    try { await this.redis.publish(prefix+id,JSON.stringify({flow:scope.flow_crm_id,history:scope.allow_crm_history,event,workspace:this.workspace})) }
    catch { console.warn('Chat broadcast unavailable, clients must resync'); this.disconnect() }
  }
  async limit(id:string,action:string,max:number) {
    const n = await this.redis.eval(`local n=redis.call('INCR',KEYS[1])
      if n==1 then redis.call('EXPIRE',KEYS[1],60) end return n`,1,'chat:rate:'+action+':'+id)
    if (Number(n)>max) throw new ChatError(429,'RATE_LIMITED')
  }
  async open(pool:Pool,reply:FastifyReply,a:LiveChatClaims,query:ChatStreamQuery,since?:string) {
    if (this.subscriber.status!=='ready') throw new ChatError(503,'STREAM_UNAVAILABLE')
    const connection_id = await this.presence.open(a.sub,query)
    if (reply.raw.destroyed || this.subscriber.status!=='ready') {
      await this.presence.close(a.sub,connection_id)
      throw new ChatError(503,'STREAM_UNAVAILABLE')
    }
    const group = this.listeners.get(a.sub) ?? new Set<Listener>()
    if (group.size>=12) {
      await this.presence.close(a.sub,connection_id)
      throw new ChatError(429,'RATE_LIMITED')
    }
    reply.hijack()
    const res = reply.raw
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform',
      Connection:'keep-alive','X-Accel-Buffering':'no'})
    res.flushHeaders()
    let pending:ChatStreamEvent[]|undefined = []
    const write = (data:string) => {
      if (!res.destroyed && !res.writableEnded && !res.write(data)) res.destroy()
    }
    let latest = BigInt(since ?? '0')
    const push = (e:ChatStreamEvent) => {
      // Legacy clients parse unread.updated with a strict two-field schema.
      if (e.type==='unread.updated' && !query.read_version) e = {type:e.type,unreadCount:e.unreadCount}
      let id = ''
      if (e.type==='message.upserted' && BigInt(e.message.sequenceId)>latest) {
        latest = BigInt(e.message.sequenceId)
        id = 'id: '+latest+'\n'
      }
      write(id+'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n')
    }
    const item:Listener = {
      close:()=>res.end(),
      send:(event,flow,history)=>{
        if (history!==a.allow_crm_history) return item.close()
        if (!history && event.type==='message.upserted') {
          if (event.message.channel!=='live_chat') return
          if (event.message.replyTo && event.message.replyTo.channel!=='live_chat')
            event = {...event,message:{...event.message,replyTo:null}}
        }
        if (flow!==a.flow_crm_id || Date.now()>=a.exp*1000) return item.close()
        if (!pending) push(event)
        else if (pending.length<100) pending.push(event)
        else { push({type:'resync.required'}); item.close() }
      },
    }
    group.add(item)
    this.listeners.set(a.sub,group)
    const beat = setInterval(()=>{
      write(': ping\n\n')
      if (!res.destroyed && !res.writableEnded)
        void this.presence.beat(a.sub,connection_id).then(alive=>{ if (!alive) item.close() },item.close)
    },25000)
    const expiry = setTimeout(item.close,a.exp*1000-Date.now())
    res.once('error',()=>res.destroy())
    res.once('close',()=>{
      clearInterval(beat)
      clearTimeout(expiry)
      group.delete(item)
      if (!group.size) this.listeners.delete(a.sub)
      void this.presence.close(a.sub,connection_id)
    })
    push({type:'ready',connection_id})
    try {
      if (since!==undefined) {
        const {rows} = await pool.query(`SELECT m.* ${timeline} AND m.sequence_id>$4 ORDER BY m.sequence_id LIMIT 101`,
          [...scope(a),since])
        if (rows.length>100) push({type:'resync.required'})
        else for (const message of await publicMessages(pool,a,rows)) push({type:'message.upserted',message})
      }
      for (const event of pending) push(event)
      pending = undefined
    } catch { push({type:'resync.required'}); item.close() }
  }
}

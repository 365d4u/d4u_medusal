import { createHash, randomUUID } from 'node:crypto'
import type { Redis } from 'ioredis'
import type { Pool } from 'pg'
import { ChatError, type Config } from './config'
import { crmPresenceEventSchema, type ChatPresenceRequest, type ChatStreamQuery,
  type LiveChatCustomerPresenceSnapshot, type LiveChatClientPlatform, type LiveChatPresenceStatus,
  type LiveChatPresenceSurface } from './contracts'
import { signature } from './crm-bridge/signature'
import { presenceScript } from './presence-script'

type Operation = 'open'|'beat'|'update'|'close'|'read'|'scan'|'confirm'|'claim'
type State = {
  status:LiveChatPresenceStatus
  surface?:LiveChatPresenceSurface
  platform?:LiveChatClientPlatform
  count:number
  active?:number
  updated:number
  notify?:number
  claimed:boolean
  sent?:number
}
type PresenceRedis = Redis & {
  chatPresence(key:string,due:string,owner:string,op:Operation,id:string,data:string,time:string):Promise<string|null>
}
const shards = 8
const iso = (ms?:number)=>ms===undefined ? null : new Date(ms).toISOString()

export class Presence {
  private readonly redis:PresenceRedis
  private readonly pending = new Map<string,number>()
  private running = 0
  private timer?:NodeJS.Timeout
  private scanning = false
  private stopped = false
  private warned = 0

  constructor(redis:Redis,private pool:Pool,private config:Config,private clock?:()=>number) {
    redis.defineCommand('chatPresence',{numberOfKeys:2,lua:presenceScript})
    this.redis = redis as PresenceRedis
  }

  start() {
    this.timer = setInterval(()=>void this.scan().catch(()=>this.warn('scan_failed')),2000)
    this.timer.unref()
  }
  stop() {
    this.stopped = true
    clearInterval(this.timer)
    this.pending.clear()
  }
  private warn(reason:string) {
    if (Date.now()-this.warned<60000) return
    this.warned = Date.now()
    console.warn(JSON.stringify({event:'chat.presence.error',reason}))
  }
  private prefix(shard:number) {
    return `chat:presence:{${this.config.CRM_WORKSPACE_ID}:${this.config.CRM_LIVE_CHAT_ACCOUNT_ID}:${shard}}:`
  }
  private async apply(owner:string,op:Operation,id='',data?:ChatStreamQuery|ChatPresenceRequest) {
    const shard = createHash('sha256').update(owner).digest()[0]%shards
    const prefix = this.prefix(shard)
    const raw = await this.redis.chatPresence(prefix+'customer:'+owner,prefix+'due',owner,op,id,
      data ? JSON.stringify(data) : '',this.clock ? String(this.clock()) : '')
    if (raw==='limit') throw new ChatError(429,'RATE_LIMITED')
    if (!raw) return
    const state:State = JSON.parse(raw)
    if (state.notify) this.enqueue(owner,state.notify)
    return state
  }
  async open(owner:string,fields:ChatStreamQuery) {
    const id = randomUUID()
    await this.apply(owner,'open',id,fields)
    return id
  }
  async update(owner:string,input:ChatPresenceRequest) {
    if (!await this.apply(owner,input.leaving?'close':'update',input.connection_id,input))
      throw new ChatError(404,'CONNECTION_UNAVAILABLE')
  }
  async beat(owner:string,id:string) {
    return !!await this.apply(owner,'beat',id)
  }
  async close(owner:string,id:string) {
    try { await this.apply(owner,'close',id) }
    catch { this.warn('release_failed') } // The lease still expires after process or Redis failure.
  }
  async confirmed(owner:string) {
    if (!this.enabled()) return
    try { await this.apply(owner,'confirm') }
    catch { this.warn('confirmation_failed') }
  }
  async snapshot(owner:string):Promise<LiveChatCustomerPresenceSnapshot> {
    const state = await this.apply(owner,'read')
    return {status:state?.status ?? 'offline',surface:state?.surface ?? null,client_platform:state?.platform ?? null,
      last_active_at:iso(state?.active),updated_at:iso(state?.updated),active_connections:state?.count ?? 0}
  }
  async scan() {
    if (this.scanning || this.stopped) return
    this.scanning = true
    try {
      const [seconds,micros] = await this.redis.time()
      const now = this.clock?.() ?? Number(seconds)*1000 + Math.floor(Number(micros)/1000)
      // Never pop before processing. On a crash another instance can pick up the same deadlines.
      for (let shard=0;shard<shards && !this.stopped;shard++) {
        const owners = await this.redis.zrangebyscore(this.prefix(shard)+'due','-inf',now,'LIMIT',0,64)
        await Promise.all(owners.map(owner=>this.apply(owner,'scan')))
      }
    } finally { this.scanning = false }
  }

  private enabled() {
    return !this.stopped && this.config.CRM_LIVE_CHAT_SEND_PRESENCE &&
      !this.config.CRM_LIVE_CHAT_DRY_RUN && !!this.config.CRM_LIVE_CHAT_PRESENCE_WEBHOOK_URL
  }
  // A slow inbox must never hold up SSE, customer requests or the persistent message queue.
  private enqueue(owner:string,version:number) {
    if (!this.enabled()) return
    if (this.pending.size>=256 && !this.pending.has(owner)) return this.warn('queue_full')
    this.pending.set(owner,version)
    this.drain()
  }
  private drain() {
    while (this.pending.size && this.running<4) {
      const [owner,version] = this.pending.entries().next().value!
      this.pending.delete(owner)
      this.running++
      void this.deliver(owner,version).catch(()=>this.warn('delivery_failed')).finally(()=>{
        this.running--
        this.drain()
      })
    }
  }
  private async deliver(owner:string,version:number) {
    // Neither an auto-created binding nor a stale CRM ID in restricted scope proves a conversation.
    const {rows:[binding]} = await this.pool.query(`SELECT CASE WHEN allow_crm_history
        THEN coalesce(merged_flow_crm_id,flow_crm_id,live_chat_crm_id) END AS crm_id
      FROM chat_customer_bindings WHERE medusa_customer_id=$1 AND
        (CASE WHEN allow_crm_history THEN coalesce(merged_flow_crm_id,flow_crm_id,live_chat_crm_id) IS NOT NULL
         ELSE EXISTS (SELECT 1 FROM chat_messages WHERE medusa_customer_id=$1 AND channel='live_chat'
           AND is_local AND direction='inbound' AND NOT is_history AND NOT is_deleted
           AND delivery_status='delivered' AND crm_message_id IS NOT NULL) END)`,[owner])
    if (!binding || !this.enabled()) return
    const state = await this.apply(owner,'claim',String(version))
    if (!state?.claimed || !this.enabled()) return
    const event = crmPresenceEventSchema.parse({
      schema_version:1,event_type:'customer.presence.updated',external_event_id:'lc_pres_'+randomUUID(),
      account_id:this.config.CRM_LIVE_CHAT_ACCOUNT_ID,medusa_customer_id:owner,crm_id:binding.crm_id,
      status:state.status,surface:state.surface ?? null,client_platform:state.platform,
      occurred_at:iso(state.sent),last_active_at:iso(state.active),ttl_seconds:state.status==='offline'?0:180,
    })
    const body = JSON.stringify(event)
    const at = String(Math.floor(Date.now()/1000))
    const response = await fetch(this.config.CRM_LIVE_CHAT_PRESENCE_WEBHOOK_URL!,{
      method:'POST',body,redirect:'error',signal:AbortSignal.timeout(3000),headers:{
        'Content-Type':'application/json','Idempotency-Key':event.external_event_id,'X-Chat-Timestamp':at,
        'X-Chat-Signature':signature(this.config.CRM_LIVE_CHAT_WEBHOOK_SECRET,at,body),
      },
    })
    await response.body?.cancel()
    if (response.status!==200) this.warn('webhook_rejected')
  }
}

import { chatVideoLimit, sign } from '../container/policy.mjs'
import { chatFailed, outputKey, type ChatSource } from './chat-video.ts'
import type { PoolName, Settings, Target } from './router.ts'
import { reviewExtension, reviewKind, type ReviewSource } from './review-media.ts'

type Active = (Target | ChatSource | ReviewSource) & { id:string; start:number; touched:number }
const busy = () => Response.json({ok:false,code:'slots_busy'}, {status:429})
const expired = () => Response.json({ok:false,code:'job_missing'}, {status:404})
const ttl = 600000

// Synchronous SQLite KV reservations serialize requests before the first await.
// Only routing metadata and final receipts survive eviction, never signed URLs.
export class Slot {
  kv: SyncKvStorage
  env: Settings
  send: (request:Request)=>Promise<Response>
  pending = false

  constructor(kv:SyncKvStorage, env:Settings, send:Slot['send']) {
    this.kv = kv
    this.env = env
    this.send = send
  }

  async call(method:string, path:string, body='', upload?:ReadableStream<Uint8Array>) {
    const nonce = crypto.randomUUID()
    const ts = String(Math.floor(Date.now()/1000))
    const key = await sign(this.env.MEDIA_PROCESSOR_HMAC_SECRET!, 'container-v1')
    const signature = await sign(key,[ts,nonce,method,path,body].join('\n'))
    const artifact = path.endsWith('/artifact')
    const signal = AbortSignal.timeout(upload ? 120000 : artifact ? 45000 : 20000)
    const request = new Request('http://container'+path,{method,signal,
      ...(upload ? {body:upload, duplex:'half'} : {body:body || undefined}),
      headers:{'X-Nonce':nonce,'X-Timestamp':ts,'X-Signature':signature,
        'Content-Type':upload ? 'application/octet-stream' : 'application/json'}})
    // Bound port startup and small control replies, never buffer artifact bytes.
    const reply = this.send(request).then(async res=>{
      if (artifact || !res.body) return res
      if (!res.ok) {
        void res.body.cancel().catch(()=>{})
        return new Response(null,{status:res.status})
      }
      return new Response(await res.text(),{status:res.status})
    })
    return Promise.race([reply, new Promise<never>((_,reject)=>{
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
    })])
  }

  async startUpload(id: string, source: ChatSource | ReviewSource) {
    const { size, etag } = source
    const review = 'source_key' in source
    const key = review ? source.source_key : source.source_r2_key
    if (review ? !reviewKind(source) : !outputKey(key) || !Number.isSafeInteger(size) || size < 1 || size > chatVideoLimit)
      return chatFailed('invalid_source', false, 400)
    // Read only after reserving a slot. Pin the object version checked by the outer Worker.
    const bucket = review ? this.env.MEDIA_BUCKET : this.env.CHAT_MEDIA_BUCKET
    const object = await bucket.get(key, { onlyIf: { etagMatches: etag } })
    if (!object) return chatFailed('source_missing', false, 404)
    if (!('body' in object)) return chatFailed('source_changed', true, 409)
    try {
      if (object.size !== size) return chatFailed('source_changed', true, 409)
      // The signed path binds this single-use upload to the job and its exact length.
      const path = review ? '/review-media/' + id + '/' + size + '/' + reviewExtension(key)
        : '/chat-video/' + id + '/' + size
      const reply = await this.call('POST', path, '', object.body)
      if (reply.status === 202 || reply.status === 429) return reply
      return chatFailed('start_failed', true, 502)
    } finally {
      if (!object.body.locked) await object.body.cancel().catch(() => {})
    }
  }

  async fetch(req:Request) {
    const path = new URL(req.url).pathname
    const occupied = () => {
      const active = this.kv.get<Active>('active')
      return this.pending || (active && Date.now()-active.touched < ttl)
    }
    if (path === '/transcode') {
      if (occupied()) return busy()
      this.pending = true
      try { return await this.send(req) } finally { this.pending = false }
    }
    const [, channel, slotText, id] = path.split('/')
    const chat = channel === 'chat-video'
    const receiptKey = (chat ? 'receipt:chat:' : 'receipt:') + id
    const missing = () => chat ? chatFailed('job_missing', true, 404) : expired()
    const base = {ok:true,job_id:id,slot:Number(slotText)}
    const chatRunning = {status:'running',job_id:id,slot:Number(slotText)}
    const running = { ...base,status:'running',phase:'downloading',elapsed_ms:0 }
    const finish = (code:string) => {
      const receipt = chat ? {status:'failed',error:code,retryable:code!=='invalid_media'} : {...base,status:'failed',code}
      this.kv.put(receiptKey,{at:Date.now(),receipt})
      this.kv.delete('active')
      return Response.json(receipt)
    }
    if (req.method==='POST' && path.endsWith('/complete')) {
      const receipt = await req.json<{job_id:string;slot:number;status:string;object_key?:string}>()
      const cached = this.kv.get<{receipt:unknown}>(receiptKey)
      if (cached) return Response.json(cached.receipt)
      if (this.pending) return busy()
      const active = this.kv.get<Active>('active')
      if (active?.id!==id) return missing()
      if ('source_r2_key' in active) {
        if (!chat || receipt.status!=='ready' || receipt.object_key!==outputKey(active.source_r2_key)) return missing()
      } else if (chat || receipt.job_id!==id || receipt.slot!==base.slot || receipt.status!=='completed') return missing()
      this.pending = true
      try {
        this.kv.put(receiptKey,{at:Date.now(),receipt})
        this.kv.delete('active')
        await this.call('DELETE','/jobs/'+id).catch(()=>{})
        return new Response(null,{status:204})
      } finally { this.pending=false }
    }
    if (req.method === 'POST') {
      const job = await req.json<(Target & {download_url:string;filename:string}) | ChatSource | ReviewSource>()
      if (chat !== ('source_r2_key' in job)) return missing()
      if (occupied()) return busy()
      const start = Date.now()
      const cursor = this.kv.get<string>('gc')
      let last = ''
      for (const [key,row] of this.kv.list<{at:number}>({prefix:'receipt:',startAfter:cursor,limit:16})) {
        if (start-row.at>86400000) this.kv.delete(key)
        last = key
      }
      if (last) this.kv.put('gc',last)
      else this.kv.delete('gc')
      // Reserve in memory while starting. Persist only a confirmed job.
      this.pending = true
      try {
        let target: Target | ChatSource | ReviewSource, res: Response
        if ('source_r2_key' in job || 'source_key' in job) {
          target = job
          res = await this.startUpload(id,target)
        } else {
          const {stage,key_prefix,media_kind,max_bytes,download_url,filename} = job
          target = {stage,key_prefix,media_kind,max_bytes}
          res = await this.call('POST','/jobs',JSON.stringify({job_id:id,media_kind,max_bytes,download_url,filename}))
        }
        if (res.status!==202) {
          if (res.status===429) return busy()
          if (chat) return res
          const known = [400,401,403,404,405,408,413,422,500,502,503,504].includes(res.status)
          const code = known ? 'start_http_'+res.status : 'start_http_other'
          return Response.json({ok:false,code},{status:502})
        }
        const ack = await res.json<{job_id:string}>().catch(()=>null)
        if (ack?.job_id!==id) return chat ? chatFailed('start_invalid_ack',true,502)
          : Response.json({ok:false,code:'start_invalid_ack'},{status:502})
        this.kv.put('active',{id,...target,start,touched:Date.now()})
        return Response.json(chat ? chatRunning : {...base,status:'running'},{status:202})
      } catch {
        if (chat) return chatFailed('start_fetch_error',true,502)
        return Response.json({ok:false,code:'start_fetch_error'},{status:502})
      } finally { this.pending=false }
    }
    const cached = this.kv.get<{receipt:unknown}>(receiptKey)
    if (cached) return Response.json(cached.receipt)
    const current = this.kv.get<Active>('active')
    if (!current || current.id!==id || chat !== ('source_r2_key' in current)) return missing()
    running.elapsed_ms = Date.now()-current.start
    if (this.pending) return Response.json(chat ? chatRunning : running)
    this.pending = true
    const url = '/jobs/'+id
    try {
      this.kv.put('active',{...current,touched:Date.now()})
      const response = await this.call('GET',url)
      if (response.status===404) return finish('job_missing')
      if (!response.ok) throw Error()
      const data = await response.json<{status:string;phase:string;code?:string}>()
      if (data.status==='running') return Response.json(chat ? chatRunning : {...running,
        phase:data.phase==='transcoding'?'transcoding':'downloading'})
      if (data.status==='failed') return finish(data.code==='invalid_media'?'invalid_media':'processing_failed')
      if (data.status!=='ready') throw Error()
      if ('key_prefix' in current && (!this.env.ALLOWED_KEY_PREFIXES.split(',').includes(current.key_prefix) ||
        (this.env.POC_ONLY!=='false' && current.key_prefix!=='c365/order-media-poc'))) {
        await this.call('DELETE',url)
        return finish('prefix_disabled')
      }
      const artifact = await this.call('GET',url+'/artifact')
      // Forward the untouched stream. Only the outer Worker owns the R2 transfer.
      const headers = new Headers(artifact.headers)
      headers.set('X-Job-Artifact','1')
      if ('source_r2_key' in current) {
        headers.set('X-Chat-Source', current.source_r2_key)
        headers.set('X-Chat-Size', String(current.size))
      } else if ('source_key' in current) {
        const {source_key, size, etag, mime} = current
        headers.set('X-Job-Review', encodeURIComponent(JSON.stringify({source_key,size,etag,mime})))
      } else {
        const {stage,key_prefix,media_kind,max_bytes,start} = current
        headers.set('X-Job-Target',JSON.stringify({stage,key_prefix,media_kind,max_bytes,start}))
      }
      return new Response(artifact.body,{status:artifact.status,headers})
    } finally { this.pending=false }
  }
}

const pools = {
  live: {start:0, size:3, cursor:0},
  backfill: {start:3, size:13, cursor:0}
}
export function randomSlot(pool:PoolName) {
  const {start,size} = pools[pool]
  return start + Math.floor(Math.random()*size)
}
export async function dispatch(get:(slot:number)=>{fetch:(r:Request)=>Promise<Response>},
  slot:number|null,id:string,job?:unknown,receipt?:unknown,channel='jobs',pool:PoolName='live') {
  const range = pools[pool]
  const first = slot === null ? range.cursor++ : 0
  for (let i=0;i<(slot===null?range.size:1);i++) {
    const n = slot ?? range.start + (first+i)%range.size
    const path = 'http://slot/'+channel+'/'+n+'/'+id+(receipt ? '/complete' : '')
    const res = await get(n).fetch(new Request(path,
      job || receipt ? {method:'POST',body:JSON.stringify(receipt ?? job)} : {}))
    if (res.status!==429) return res
    await res.body?.cancel()
  }
  return busy()
}

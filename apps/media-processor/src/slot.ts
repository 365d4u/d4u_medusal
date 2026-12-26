import { sign } from '../container/policy.mjs'
import type { Settings, Target } from './router.ts'

type Active = Target & { id:string; start:number; touched:number }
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

  async call(method:string, path:string, body='') {
    const nonce = crypto.randomUUID()
    const ts = String(Math.floor(Date.now()/1000))
    const key = await sign(this.env.MEDIA_PROCESSOR_HMAC_SECRET!, 'container-v1')
    const signature = await sign(key,[ts,nonce,method,path,body].join('\n'))
    const artifact = path.endsWith('/artifact')
    const signal = AbortSignal.timeout(artifact ? 45000 : 20000)
    const request = new Request('http://container'+path,{method,signal,body:body || undefined,
      headers:{'X-Nonce':nonce,'X-Timestamp':ts,'X-Signature':signature,'Content-Type':'application/json'}})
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
    const [, , slotText, id] = path.split('/')
    const base = {ok:true,job_id:id,slot:Number(slotText)}
    const running = { ...base,status:'running',phase:'downloading',elapsed_ms:0 }
    const finish = (code:string) => {
      const receipt = {...base,status:'failed',code}
      this.kv.put('receipt:'+id,{at:Date.now(),receipt})
      this.kv.delete('active')
      return Response.json(receipt)
    }
    if (req.method==='POST' && path.endsWith('/complete')) {
      const receipt = await req.json<{job_id:string;slot:number;status:string}>()
      const cached = this.kv.get<{receipt:unknown}>('receipt:'+id)
      if (cached) return Response.json(cached.receipt)
      if (this.pending) return busy()
      if (receipt.job_id!==id || receipt.slot!==base.slot || receipt.status!=='completed' ||
        this.kv.get<Active>('active')?.id!==id) return expired()
      this.pending = true
      try {
        this.kv.put('receipt:'+id,{at:Date.now(),receipt})
        this.kv.delete('active')
        await this.call('DELETE','/jobs/'+id).catch(()=>{})
        return new Response(null,{status:204})
      } finally { this.pending=false }
    }
    if (req.method === 'POST') {
      const {stage,key_prefix,media_kind,max_bytes,download_url,filename} = await req.json<Target & {download_url:string;filename:string}>()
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
        const body = JSON.stringify({job_id:id,media_kind,max_bytes,download_url,filename})
        const res = await this.call('POST','/jobs',body)
        if (res.status!==202) {
          if (res.status===429) return busy()
          const known = [400,401,403,404,405,408,413,422,500,502,503,504].includes(res.status)
          const code = known ? 'start_http_'+res.status : 'start_http_other'
          return Response.json({ok:false,code},{status:502})
        }
        const ack = await res.json<{job_id:string}>().catch(()=>null)
        if (ack?.job_id!==id) return Response.json({ok:false,code:'start_invalid_ack'},{status:502})
        this.kv.put('active',{id,stage,key_prefix,media_kind,max_bytes,start,touched:Date.now()})
        return Response.json({...base,status:'running'},{status:202})
      } catch {
        return Response.json({ok:false,code:'start_fetch_error'},{status:502})
      } finally { this.pending=false }
    }
    const cached = this.kv.get<{receipt:unknown}>('receipt:'+id)
    if (cached) return Response.json(cached.receipt)
    const current = this.kv.get<Active>('active')
    if (!current || current.id!==id) return expired()
    running.elapsed_ms = Date.now()-current.start
    if (this.pending) return Response.json(running)
    this.pending = true
    const url = '/jobs/'+id
    try {
      this.kv.put('active',{...current,touched:Date.now()})
      const response = await this.call('GET',url)
      if (response.status===404) return finish('job_missing')
      if (!response.ok) throw Error()
      const data = await response.json<{status:string;phase:string;code?:string}>()
      if (data.status==='running') return Response.json({...running,
        phase:data.phase==='transcoding'?'transcoding':'downloading'})
      if (data.status==='failed') return finish(data.code==='invalid_media'?'invalid_media':'processing_failed')
      if (data.status!=='ready') throw Error()
      if (!this.env.ALLOWED_KEY_PREFIXES.split(',').includes(current.key_prefix) ||
        (this.env.POC_ONLY!=='false' && current.key_prefix!=='c365/order-media-poc')) {
        await this.call('DELETE',url)
        return finish('prefix_disabled')
      }
      const artifact = await this.call('GET',url+'/artifact')
      // Forward the untouched stream. Only the outer Worker owns the R2 transfer.
      const headers = new Headers(artifact.headers)
      headers.set('X-Job-Artifact','1')
      const {stage,key_prefix,media_kind,max_bytes,start} = current
      headers.set('X-Job-Target',JSON.stringify({stage,key_prefix,media_kind,max_bytes,start}))
      return new Response(artifact.body,{status:artifact.status,headers})
    } finally { this.pending=false }
  }
}

let cursor = 0
export async function dispatch(get:(slot:number)=>{fetch:(r:Request)=>Promise<Response>},
  slot:number|null,id:string,job?:unknown,receipt?:unknown) {
  const first = slot ?? cursor++ % 3
  for (let i=0;i<(slot===null?3:1);i++) {
    const n = (first+i)%3
    const path = 'http://slot/jobs/'+n+'/'+id+(receipt ? '/complete' : '')
    const res = await get(n).fetch(new Request(path,
      job || receipt ? {method:'POST',body:JSON.stringify(receipt ?? job)} : {}))
    if (res.status!==429) return res
    await res.body?.cancel()
  }
  return busy()
}

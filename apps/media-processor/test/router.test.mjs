import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { route } from '../src/router.ts'

const secret = randomUUID()
const settings = {
  MEDIA_PROCESSOR_HMAC_SECRET: secret, PUBLIC_CDN_BASE: 'https://img.3654u.top',
  ALLOWED_KEY_PREFIXES: 'c365/order-media,c365/order-media-poc',
  ALLOWED_DOWNLOAD_HOSTS: 'cdn.example.org,127.0.0.1,localhost,10.0.0.1'
}
const job = { key_prefix: 'c365/order-media-poc', stage: 'wax', media_kind: 'image',
  download_url: 'https://pds.aliyunfile.com/file', filename: 'foo.jpg' }
const mac = (key, value) => createHmac('sha256', key).update(value).digest('hex')
function signed(payload, path = '/process', offset = 0, key = secret) {
  const body = JSON.stringify(payload)
  const ts = String(Math.floor(Date.now() / 1000) + offset)
  return new Request('https://worker.example' + path, { method: 'POST', body, headers: {
    'X-Timestamp': ts, 'X-Signature': mac(key, [ts, 'POST', path, body].join('\n'))
  } })
}

test('health, authentication and size gate never wake container', async () => {
  let calls = 0
  const run = (req, env = settings) => route(req, env, () => { calls++ })
  assert.deepEqual(await (await run(new Request('https://worker.example/health'), {})).json(),
    { ok: true, service: 'd4u-media-processor' })
  assert.equal((await run(signed(job), {})).status, 503)
  for (const offset of [-61, 65]) assert.equal((await run(signed(job, '/process', offset))).status, 401)
  assert.equal((await run(signed(job, '/process', 0, 'bad'))).status, 401)
  assert.equal((await run(signed('a'.repeat(16384)))).status, 413)
  assert.equal(calls, 0)
})

test('reject unsafe URLs, invalid schema, production writes and traversal before dispatch', async () => {
  for (const override of [
    ...['http://pds.aliyunfile.com', 'file:///etc/passwd', 'https://127.0.0.1', 'https://10.0.0.1',
      'https://[::1]', 'https://localhost', 'https://sub.aliyunfile.com.evil.org', 'https://badaliyunfile.com',
      'https://foo@a.aliyuncs.com', 'https://a.aliyuncs.com:8080'].map(download_url => ({ download_url })),
    { stage: '../wax' }, { key_prefix: 'c365/order-media' }, { key_prefix: 'c365/order-media-poc/../other' },
    { media_kind: 'audio' }, { filename: 'bad.mp4' }, { filename: '../pic.jpg' }, { max_bytes: 52428801 }
  ]) {
    assert.equal((await route(signed({ ...job, ...override }), settings, assert.fail)).status, 400)
  }
})

test('signed dispatch, streamed R2 write, reuse cancellation and isolated cleanup', async () => {
  const file = Buffer.from('result')
  const sha = createHash('sha256').update(file).digest('hex')
  const key = job.key_prefix + '/wax/' + sha.slice(0, 2) + '/' + sha + '.webp'
  let heads = 0, puts = 0, cancels = 0
  const deleted = []
  const env = { ...settings, MEDIA_BUCKET: {
    head(k) { assert.equal(k, key); return heads++ > 0 ? {} : null },
    async put(k, stream, options) {
      puts++
      assert.equal(k, key)
      assert.deepEqual(options.customMetadata, { sha256: sha, stage: 'wax' })
      assert.equal(options.httpMetadata.cacheControl, 'public, max-age=31536000, immutable')
      assert.deepEqual(Buffer.from(await new Response(stream).arrayBuffer()), file)
    },
    delete(k) { deleted.push(k) }
  } }
  async function send(req) {
    const body = await req.text()
    assert.equal(req.url, 'http://container/transcode')
    assert.equal(req.headers.get('X-Signature'), mac(mac(secret, 'container-v1'),
      [req.headers.get('X-Timestamp'), req.headers.get('X-Nonce'), body].join('\n')))
    assert.equal(JSON.parse(body).max_bytes, 52428800)
    const stream = new ReadableStream({
      start(c) { c.enqueue(file); if (!heads) c.close() },
      cancel() { cancels++ }
    })
    return new Response(stream, { headers: {
      'Content-Type': 'image/webp', 'Content-Length': file.length, 'X-Media-Ext': 'webp',
      'X-Media-Sha256': sha, 'X-Media-Width': 2, 'X-Media-Height': 1, 'X-Media-Duration-Ms': 0,
      'X-Source-Bytes': 10, 'X-Output-Bytes': file.length, 'X-Download-Ms': 11, 'X-Transcode-Ms': 12
    } })
  }
  for (const reused of [false, true]) {
    const result = await (await route(signed(job), env, send)).json()
    assert.equal(result.reused, reused)
    assert.equal(result.public_url, env.PUBLIC_CDN_BASE + '/' + key)
    assert.equal(result.timings.download_ms, 11)
  }
  assert.deepEqual([heads, puts, cancels], [2, 1, 1])
  const cleanup = r2_key => route(signed({ r2_key }, '/poc/cleanup'), env, assert.fail)
  for (const invalid of [key.replace('-poc', ''), key + '/../x', [key], job.key_prefix + '/'])
    assert.equal((await cleanup(invalid)).status, 400)
  assert.equal((await cleanup(key)).status, 200)
  assert.deepEqual(deleted, [key])
})

test('allowlisted extension dispatch, invalid container metadata cancels before R2', async () => {
  let cancelled = false, calls = 0
  const req = signed({ ...job, download_url: 'https://cdn.example.org/sample',
    filename: 'sample.mov', media_kind: 'video', key_prefix: 'c365/order-media' })
  const res = await route(req, { ...settings, POC_ONLY: 'false' }, async request => {
    calls++
    assert.equal((await request.json()).max_bytes, 524288000)
    return new Response(new ReadableStream({ cancel() { cancelled = true } }),
      { headers: { 'X-Media-Sha256': '../invalid' } })
  })
  assert.equal(res.status, 502)
  assert.equal(calls, 1)
  assert.ok(cancelled)
})

test('cleanup rejects missing authentication and cross-route signature', async () => {
  const payload = { r2_key: 'c365/order-media-poc/wax/aa/' + 'a'.repeat(64) + '.webp' }
  const headers = signed(payload).headers
  const req = new Request('https://worker.example/poc/cleanup', { method: 'POST', headers, body: JSON.stringify(payload) })
  assert.equal((await route(req, settings, assert.fail)).status, 401)
  assert.equal((await route(signed(payload, '/poc/cleanup'), {}, assert.fail)).status, 503)
})

const output = Buffer.from('chunked media')
function chunked(body, extra = {}) {
  return new Response(body, { headers: {
    'Content-Type': 'image/webp', 'X-Media-Ext': 'webp',
    'X-Media-Sha256': createHash('sha256').update(output).digest('hex'),
    'X-Media-Width': 2, 'X-Media-Height': 1, 'X-Media-Duration-Ms': 0,
    'X-Source-Bytes': 100, 'X-Output-Bytes': output.length,
    'X-Download-Ms': 7, 'X-Transcode-Ms': 8, ...extra
  } })
}

test('chunked container output is piped into a known-length R2 stream', async t => {
  let fixed
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor(bytes) {
      super()
      this.bytes = bytes
      fixed = this
    }
  }
  t.after(() => { delete globalThis.FixedLengthStream })
  const bucket = {
    head: () => null,
    async put(key, stream) {
      assert.equal(stream, fixed.readable)
      assert.equal(fixed.bytes, output.length)
      assert.deepEqual(Buffer.from(await new Response(stream).arrayBuffer()), output)
    }
  }
  const env = { ...settings, MEDIA_BUCKET: bucket }
  const response = chunked(new ReadableStream({
    start(c) { c.enqueue(output.subarray(0, 3)); c.enqueue(output.subarray(3)); c.close() }
  }))
  assert.equal(response.headers.has('Content-Length'), false)
  const receipt = await route(signed(job), env, async () => response)
  assert.equal(receipt.status, 200)
  assert.equal((await receipt.json()).bytes, output.length)
  assert.ok(fixed)

  let cancelled = false
  bucket.put = async () => { throw Error(secret) }
  const failed = await route(signed(job), env, async () => chunked(new ReadableStream({
    start(c) { c.enqueue(output) },
    cancel() { cancelled = true }
  })))
  assert.equal(failed.status, 502)
  assert.deepEqual(await failed.json(), { ok: false, code: 'r2_put_failed' })
  assert.ok(cancelled)
})

test('diagnostics expose only fixed codes and reject conflicting lengths', async () => {
  const fail = () => { throw Error(secret + job.download_url) }
  const env = { ...settings, MEDIA_BUCKET: { head: fail, delete: fail } }
  const check = async (send, code, req = signed(job)) => {
    const res = await route(req, env, send)
    assert.equal(res.status, 502)
    assert.deepEqual(await res.json(), { ok: false, code })
  }
  await check(fail, 'container_fetch_failed')
  for (const status of [401, 502, 503, 599])
    await check(() => new Response(secret, { status }), 'container_http_' + (status === 599 ? 'other' : status))
  await check(() => chunked(output, { 'Content-Length': '1' }), 'metadata_invalid')
  await check(() => chunked(output), 'r2_head_failed')
  await check(fail, 'r2_delete_failed', signed({
    r2_key: 'c365/order-media-poc/wax/aa/' + 'a'.repeat(64) + '.webp'
  }, '/poc/cleanup'))
})

test('jobs require fresh method/path-bound signatures before any slot access', async () => {
  const url = 'https://worker.example/jobs/0/'+randomUUID()
  for (const req of [new Request(url),new Request(url,{headers:signed(job,'/jobs').headers}),
    signed(job,'/jobs',-90),signed(job,'/jobs',0,'wrong')]) {
    assert.equal((await route(req,settings,assert.fail,assert.fail)).status,401)
  }
  assert.equal((await route(signed(job,'/jobs'),{},assert.fail,assert.fail)).status,503)
  for (const key_prefix of ['c365/order-media','../poc']) {
    assert.equal((await route(signed({...job,key_prefix},'/jobs'),settings,assert.fail,assert.fail)).status,400)
  }
})

test('job submission waits for the container and reserves the slot until acknowledgement', async () => {
  const { Slot } = await import('../src/slot.ts')
  const data = new Map()
  const kv = {get:k=>data.get(k),put:(k,v)=>data.set(k,v),delete:k=>data.delete(k),list:()=>[]}
  const entered = Promise.withResolvers()
  const ack = Promise.withResolvers()
  const slot = new Slot(kv,settings,async req=>{
    entered.resolve(await req.json())
    return ack.promise
  })
  const submit = ()=>slot.fetch(new Request('http://slot/jobs/0/'+randomUUID(),{method:'POST',body:JSON.stringify(job)}))
  let returned = false
  const first = submit().then(res=>{returned=true;return res})
  const {job_id} = await entered.promise
  assert.equal((await submit()).status,429)
  assert.equal(returned,false)
  assert.equal(data.has('active'),false)
  ack.resolve(Response.json({job_id},{status:202}))
  const res = await first
  assert.equal(res.status,202)
  assert.equal(data.get('active').id,job_id)
  assert.deepEqual(await res.json(),{ok:true,job_id,slot:0,status:'running'})
})

test('startup errors are redacted, release reservations and 429 probes the next slot', async () => {
  const { Slot, dispatch } = await import('../src/slot.ts')
  const data = new Map()
  const kv = {get:k=>data.get(k),put:(k,v)=>data.set(k,v),delete:k=>data.delete(k),list:()=>[]}
  let status
  const slot = new Slot(kv,settings,async ()=>{
    if (!status) throw Error(secret)
    return new Response(secret,{status})
  })
  for (status of [401,404,502,503,599,202,0]) {
    const res = await dispatch(()=>slot,null,randomUUID(),job)
    const code = !status?'start_fetch_error':status===202?'start_invalid_ack':
      status===599?'start_http_other':'start_http_'+status
    assert.equal(res.status,502)
    assert.deepEqual(await res.json(),{ok:false,code})
    assert.equal(data.size,0)
  }
  status = 429
  const id = randomUUID()
  const probes = []
  const next = new Slot(kv,settings,async ()=>Response.json({job_id:id},{status:202}))
  const res = await dispatch(n=>{probes.push(n);return probes.length===1?slot:next},null,id,job)
  assert.equal(res.status,202)
  assert.equal(probes.length,2)
  assert.equal((await res.json()).slot,(probes[0]+1)%3)
})

test('only the outer worker writes artifacts and lost completion is recoverable', async () => {
  const { Slot, dispatch } = await import('../src/slot.ts')
  const id = randomUUID()
  const path = '/jobs/1/'+id
  const data = new Map([['active',{...job,id,start:Date.now(),touched:Date.now(),max_bytes:1024}]])
  const kv = {get:k=>data.get(k),put:(k,v)=>data.set(k,v),delete:k=>data.delete(k)}
  let writes=0, deletes=0, notifications=0
  const slot = new Slot(kv,settings,async req=>{
    if (req.method==='DELETE') {
      deletes++
      assert.ok(data.has('receipt:'+id))
      return new Response(null,{status:204})
    }
    return req.url.endsWith('/artifact') ? chunked(output) : Response.json({status:'ready'})
  })
  const outer = {...settings,MEDIA_BUCKET:{
    head:()=>writes>0,
    async put(key,body) {
      assert.equal(slot.pending,false)
      assert.deepEqual(Buffer.from(await new Response(body).arrayBuffer()),output)
      writes++
    }
  }}
  const get = ()=>({fetch(req) {
    if (req.url.endsWith('/complete') && ++notifications===1) throw Error(secret)
    return slot.fetch(req)
  }})
  const poll = async ()=>{
    const ts = String(Math.floor(Date.now()/1000))
    const req = new Request('https://worker.example'+path,{headers:{'X-Timestamp':ts,
      'X-Signature':mac(secret,[ts,'GET',path,''].join('\n'))}})
    const res = await route(req,outer,assert.fail,(...args)=>dispatch(get,...args))
    assert.equal(res.status,200)
    return res.json()
  }
  assert.equal((await route(signed({},path+'/complete'),outer,assert.fail,assert.fail)).status,404)
  assert.equal((await poll()).status,'completed')
  assert.ok(data.has('active'))
  const recovered = await poll()
  assert.equal(recovered.result.reused,true)
  assert.deepEqual(await poll(),recovered)
  assert.equal(data.has('active'),false)
  assert.deepEqual([writes,deletes,notifications],[1,1,2])
})

test('slot deadlines release pending on stalled status, artifact and delete', async t=>{
  const { Slot } = await import('../src/slot.ts')
  const id = randomUUID()
  const path = 'http://slot/jobs/0/'+id
  const data = new Map([['active',{...job,id,start:Date.now(),touched:Date.now()}]])
  const kv = {get:k=>data.get(k),put:(k,v)=>data.set(k,v),delete:k=>data.delete(k)}
  const deadlines = []
  const timeout = AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal,'timeout',ms=>{deadlines.push(ms);return timeout(10)})
  const keepAlive = setTimeout(()=>{},1000)
  t.after(()=>clearTimeout(keepAlive))
  let ready = false
  const slot = new Slot(kv,settings,async req=>{
    if (req.method==='GET' && !req.url.endsWith('/artifact')) {
      if (ready) return Response.json({status:'ready'})
      return new Response(new ReadableStream())
    }
    return new Promise(()=>{})
  })
  for (const flag of [false,true]) {
    ready=flag
    await assert.rejects(slot.fetch(new Request(path)),{name:'TimeoutError'})
    assert.equal(slot.pending,false)
  }
  const complete = new Request(path+'/complete',{method:'POST',
    body:JSON.stringify({job_id:id,slot:0,status:'completed'})})
  assert.equal((await slot.fetch(complete)).status,204)
  assert.equal(slot.pending,false)
  assert.deepEqual(deadlines,[20000,20000,45000,20000])
})

test('signed PDS requests stay in their pool even on saturation', async () => {
  const {dispatch, randomSlot} = await import('../src/slot.ts')
  for (const pool of [undefined,'live','backfill']) {
    const seen = new Set()
    const get = n => ({fetch: async () => {seen.add(n); return new Response(null,{status:429})}})
    const expected = pool==='backfill' ? Array.from({length:13},(_,i)=>i+3) : [0,1,2]
    const res = await route(signed({...job,pool},'/jobs'),settings,assert.fail,(...args)=>dispatch(get,...args))
    assert.equal(res.status,429)
    assert.deepEqual(seen,new Set(expected))
    let selected
    await route(signed({...job,pool}),settings,async (_,p)=>{selected=p;return new Response(null,{status:429})})
    assert.equal(selected,pool ?? 'live')
    assert.ok(seen.has(randomSlot(selected)))
  }
  for (const path of ['/process','/jobs']) for (const pool of [null,'other',0,{}])
    assert.equal((await route(signed({...job,pool},path),settings,assert.fail,assert.fail)).status,400)
})

test('PDS polls preserve the exact signed slot', async () => {
  const {dispatch} = await import('../src/slot.ts')
  for (const n of [...Array(16).keys(),16,-1,'01','1.5','1e1']) {
    const path = '/jobs/'+n+'/'+randomUUID()
    const ts = String(Math.floor(Date.now()/1000))
    const req = new Request('https://worker.example'+path,{headers:{
      'X-Timestamp':ts,'X-Signature':mac(secret,[ts,'GET',path,''].join('\n'))}})
    const res = await route(req,settings,assert.fail,(...args)=>dispatch(slot=>({
      fetch:async()=>Response.json({slot})}),...args))
    if (Number.isInteger(n) && n>=0 && n<=15) assert.deepEqual(await res.json(),{slot:n})
    else assert.equal(res.status,404)
  }
})

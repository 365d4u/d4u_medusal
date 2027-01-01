import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import sharp from 'sharp'
import { route } from '../src/router.ts'
import { dispatch, Slot } from '../src/slot.ts'
import { reviewKey } from '../src/review-media.ts'
import { createProcessor } from '../container/server.mjs'
import { reviewVideo } from '../container/transcode.mjs'

const secret = randomUUID()
const mac = (key, s) => createHmac('sha256',key).update(s).digest('hex')
const settings = { MEDIA_PROCESSOR_HMAC_SECRET: secret, POC_ONLY: 'false', ALLOWED_KEY_PREFIXES: 'c365/review-media-opt' }
const submit = '/review-media/jobs'
const probe = '/review-media/head'
const key = 'judgeme/视频.MOV'
function signed(path, data) {
  const body = JSON.stringify(data)
  const method = body ? 'POST' : 'GET'
  const ts = String(Math.floor(Date.now()/1000))
  return new Request('https://processor.test' + path, { method, body, headers: {
    'X-Timestamp': ts, 'X-Signature': mac(secret, [ts,method,path,body ?? ''].join('\n'))
  } })
}

test('only HMAC-authenticated public R2 keys, 120 MiB inclusive, isolated backfill pool', async () => {
  let size = 120 * 1024 ** 2
  const env = { ...settings, MEDIA_BUCKET: { head: () => ({ size, etag: 'a', httpMetadata: {contentType:'video/quicktime'} }) } }
  const body = { source_key: key }
  assert.equal((await route(new Request('https://processor.test'+submit,{method:'POST'}),env,assert.fail)).status,401)
  const call = (data, jobs = assert.fail) => route(signed(submit,data),env,assert.fail,jobs)
  for (const source_key of ['live-chat-private/u/a.mp4','c365/medusa-private/a.mp4','c365/../a.mp4',
    'c365/review-media-opt/aa/x.mp4','https://evil.test/video.mp4','c365/medusa/1.gif']) {
    assert.equal((await call({ source_key })).status,400)
  }
  assert.equal((await call({ ...body, target_key: key })).status,400)
  assert.equal((await call(body,(slot,id,source,receipt,channel,pool) => {
    assert.equal(pool,'backfill')
    assert.equal(source.size,125829120)
    return new Response(null,{status:202})
  })).status,202)
  size++
  assert.equal((await call(body)).status,413)
  assert.equal((await route(signed(probe,body),env,assert.fail,assert.fail)).status,200)
  assert.equal((await route(signed(submit,body),{ ...env, POC_ONLY:'true' },assert.fail,assert.fail)).status,400)
  assert.notEqual(await reviewKey(key,'0'.repeat(64),'mp4'),await reviewKey('reviews/other.mov','0'.repeat(64),'mp4'))
})

test('second pass only above 10 MiB, encoder settings and disk guard',async () => {
  for (const extra of [0,1]) {
    const calls = []
    await reviewVideo(args => calls.push(args.join(' ')), () => 10 * 1024 ** 2 + extra)
    assert.equal(calls.length,1+extra)
    assert.match(calls[0],/libx264 -preset veryfast -pix_fmt yuv420p -movflags \+faststart -crf 26 .*720.*force_divisible_by=2.*aac -b:a 96k -fs /)
    if (extra) assert.match(calls[1],/-crf 30 .*540/)
  }
})

test('stream R2 through the signed container, verify HEAD, reuse immutable output, clean temporary files', async t => {
  const root = await mkdtemp(join(tmpdir(),'review-media-'))
  const server = createProcessor({ root, secret:mac(secret,'container-v1'), open:assert.fail })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async () => { server.close(); await rm(root,{recursive:true,force:true}) })
  const video = join(root,'source.mov')
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=blue:s=1600x800:d=0.2',
    '-f','lavfi','-i','anullsrc','-t','0.2','-c:v','mpeg4','-c:a','aac',video])
  const mov = await readFile(video)
  await rm(video)
  const image = (width,height) => sharp({create:{width,height,channels:3,background:'blue'}})
  const inputs = new Map([
    [key,[mov,'video/quicktime',1440,720]],
    ['c365/medusa/shot.jpg',[await image(2000,1000).withMetadata({orientation:6}).jpeg().toBuffer(),'image/jpeg',800,1600]],
    ['reviews/shot.png',[await image(80,50).png().toBuffer(),'image/png',80,50]],
    ['reviews/shot.webp',[await image(80,50).webp().toBuffer(),'image/webp',80,50]],
    ['reviews/bad.png',[Buffer.from('bad'),'image/png']],
  ])
  const outputs = new Map()
  let corrupt = true
  const env = { ...settings, MEDIA_BUCKET: {
    head(k) {
      if (inputs.has(k)) {
        const [bytes,contentType] = inputs.get(k)
        return {size:bytes.length,etag:'v1',httpMetadata:{contentType}}
      }
      const stored = outputs.get(k)
      if (stored && corrupt) { corrupt = false; return {...stored,httpMetadata:{contentType:'text/html'}} }
      return stored
    },
    get(k, options) {
      assert.equal(options.onlyIf.etagMatches,'v1')
      const [bytes] = inputs.get(k)
      return { size: bytes.length, body:new Response(bytes).body }
    },
    async put(k, body, options) {
      assert.ok(!inputs.has(k) && !outputs.has(k))
      assert.equal(options.onlyIf.get('if-none-match'),'*')
      assert.equal(options.httpMetadata.cacheControl,'public, max-age=31536000, immutable')
      const bytes = Buffer.from(await new Response(body).arrayBuffer())
      assert.equal(createHash('sha256').update(bytes).digest('hex'),options.sha256)
      outputs.set(k,{ ...options, bytes, size:bytes.length, etag:'out' })
    }
  } }
  const kv = new Map()
  kv.list = () => []
  kv.put = kv.set.bind(kv)
  const slot = new Slot(kv,env,req => fetch('http://127.0.0.1:' + server.address().port + new URL(req.url).pathname,
    {headers:req.headers,method:req.method,body:req.body,duplex:'half'}))
  const call = (path,data) => route(signed(path,data),env,assert.fail,(...args) => dispatch(() => slot,...args))
  for (const [source_key,[,mime,width,height]] of inputs) {
    const started = await call(submit,{source_key})
    assert.equal(started.status,202)
    const job = await started.json()
    let receipt = job
    for (let i = 0; i < 200 && receipt.status === 'running'; i++) {
      await wait(20)
      const reply = await call('/jobs/'+job.slot+'/'+job.job_id)
      if (reply.status === 502 && source_key === key && (await reply.json()).code === 'r2_head_failed') continue
      assert.equal(reply.status,200)
      receipt = await reply.json()
    }
    assert.deepEqual(await readdir(root),[])
    if (!width) { assert.equal(receipt.code,'invalid_media'); continue }
    assert.equal(receipt.status,'completed')
    const result = receipt.result
    assert.equal(result.source.mime,mime)
    assert.equal(result.width,width)
    assert.equal(result.height,height)
    assert.match(result.r2_key,/^c365\/review-media-opt\/([0-9a-f]{2})\/\1[0-9a-f]{62}\.(mp4|webp)$/)
    const { bytes } = outputs.get(result.r2_key)
    if (source_key === key) {
      assert.ok(bytes.indexOf('moov') > 0 && bytes.indexOf('moov') < bytes.indexOf('mdat'))
      assert.equal(result.content_type,'video/mp4')
    } else assert.equal((await sharp(bytes).metadata()).format,'webp')
  }
  assert.equal(outputs.size,4)
})

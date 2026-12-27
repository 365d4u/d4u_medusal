import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createProcessor } from '../container/server.mjs'
import { route } from '../src/router.ts'
import { Slot, dispatch } from '../src/slot.ts'

const secret = randomUUID()
const mac = (key, value) => createHmac('sha256', key).update(value).digest('hex')
const internal = mac(secret, 'container-v1')
const path = '/chat-video/jobs'
const uuid = randomUUID()
const key = (owner = 'User_1-x', ext = 'mp4') => 'live-chat-private/' + owner + '/' + uuid + '.' + ext
const payload = { source_r2_key: key() }
const settings = { MEDIA_PROCESSOR_HMAC_SECRET: secret, PUBLIC_CDN_BASE: 'https://img.3654u.top' }
function signed(url, data, offset = 0) {
  const body = typeof data === 'string' ? data : JSON.stringify(data)
  const method = data === undefined ? 'GET' : 'POST'
  const ts = String(Math.floor(Date.now() / 1000) + offset)
  return new Request('https://worker.example' + url, { method, body, headers: {
    'X-Timestamp': ts, 'X-Signature': mac(secret, [ts, method, url, body ?? ''].join('\n'))
  } })
}

function storage(entries) {
  const data = new Map(entries)
  return { get: k => data.get(k), put: (k,v) => data.set(k,v), delete: k => data.delete(k),
    list: () => [...data].filter(([k]) => k.startsWith('receipt:')) }
}

test('chat authentication binds the raw body, method, path and trailing GET newline', async () => {
  const poll = path + '/0/' + uuid
  const badGet = signed(poll)
  badGet.headers.set('X-Signature', mac(secret, [badGet.headers.get('X-Timestamp'), 'GET', poll].join('\n')))
  const upper = signed(path, payload)
  upper.headers.set('X-Signature', upper.headers.get('X-Signature').toUpperCase())
  for (const req of [signed(path, payload, -61), signed(poll, undefined, 90), badGet, upper,
    new Request('https://worker.example' + poll),
    new Request('https://worker.example' + poll, { headers: signed('/jobs/0/' + uuid).headers }),
    new Request('https://worker.example' + path, { method: 'POST',
      headers: signed(path, payload).headers, body: JSON.stringify(payload) + ' ' })]) {
    assert.equal((await route(req, settings, assert.fail, assert.fail)).status, 401)
  }
  assert.equal((await route(signed(path, payload), {}, assert.fail, assert.fail)).status, 503)
  for (const url of [path + '/3/' + uuid, path + '/0/' + '-'.repeat(36), poll + '/complete'])
    assert.equal((await route(signed(url), settings, assert.fail, assert.fail)).status, 404)
})

test('only a single canonical source key reaches chat storage', async () => {
  let reads = 0
  const env = { ...settings, CHAT_MEDIA_BUCKET: { head: () => { reads++ } } }
  for (const data of [null, [], [payload], {}, '{', '{"source_r2_key":"bad","source_r2_key":"' + key() + '"}',
    ...['source_url', 'target_key', 'bucket', 'stage', 'max_bytes', 'download_url', 'key_prefix']
      .map(name => ({ ...payload, [name]: 'forbidden' })),
    ...[null, 23, [key()], key(''), key('x'.repeat(129)), key('a..b'), key('../x'), key('a\\b'),
      key('a//b'), key('a%2fb'), key('a.b'), key('你好'), key('transcoded/user'), key('u', 'avi'),
      key('u', 'MP4'), key() + '\n', key() + '?x', key().replace(uuid, uuid.toUpperCase().replace(/^./,'A')),
      key().replace(uuid, '1'.repeat(36)), key().replace('live-chat-private', 'c365/order-media'),
      'https://pds.aliyunfile.com/' + key()].map(source_r2_key => ({ source_r2_key }))]) {
    assert.equal((await route(signed(path, data), env, assert.fail, assert.fail)).status, 400, JSON.stringify(data))
  }
  assert.equal(reads, 0)
})

test('chat HEAD enforces 1..50 MiB and full slots return Retry-After without opening streams', async () => {
  let source, gets = 0
  const env = { ...settings, CHAT_MEDIA_BUCKET: { head: () => source, get: () => { gets++ } } }
  const kv = storage([['active', { id: randomUUID(), touched: Date.now(), key_prefix: 'c365/order-media' }]])
  const probes = []
  const get = n => { probes.push(n); return new Slot(kv, env, assert.fail) }
  const submit = () => route(signed(path, payload), env, assert.fail, (...args) => dispatch(get, ...args))
  assert.equal((await submit()).status, 404)
  for (const size of [0, -1, 52_428_801, '1', NaN]) {
    source = { size }
    assert.equal((await submit()).status, 413)
  }
  assert.deepEqual(probes, [])
  for (const size of [1, 52_428_800]) {
    source = { size, etag: 'version' }
    const reply = await submit()
    assert.equal(reply.status, 429)
    assert.equal(reply.headers.get('Retry-After'), '5')
    assert.deepEqual(new Set(probes.splice(0)), new Set([0, 1, 2]))
  }
  assert.equal(gets, 0)
})

test('changed or disappeared sources release the reservation and never start a container', async () => {
  let object, calls = 0
  const env = { ...settings, CHAT_MEDIA_BUCKET: {
    head: () => ({ size: 1, etag: 'original' }), get: () => object
  } }
  const kv = storage()
  const slot = new Slot(kv, env, () => { calls++ })
  for (object of [null, { size: 1 }, { size: 2, body: new Response('xx').body }]) {
    const response = await route(signed(path, payload), env, assert.fail, (...args) => dispatch(() => slot, ...args))
    assert.equal(response.status, object ? 409 : 404)
    assert.equal(kv.get('active'), undefined)
    assert.equal(slot.pending, false)
  }
  assert.equal(calls, 0)
})

async function processor(t) {
  const root = await mkdtemp(join(tmpdir(), 'chat-processor-'))
  let downloads = 0
  const server = createProcessor({ root, secret: internal, open() { downloads++; throw Error() } })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    await rm(root, { recursive: true, force: true })
    assert.equal(downloads, 0)
  })
  return { root, url: 'http://127.0.0.1:' + server.address().port }
}

async function clean(root) {
  for (let i = 0; i < 100 && (await readdir(root)).length; i++) await wait(10)
  assert.deepEqual(await readdir(root), [])
}

test('internal binary uploads require signed job and size, reject replays and enforce actual bytes', async t => {
  const { url, root } = await processor(t)
  function upload(size, raw, signedSize = size) {
    const prefix = '/chat-video/' + randomUUID() + '/'
    const ts = String(Math.floor(Date.now()/1000)), nonce = randomUUID()
    const headers = { 'X-Timestamp': ts, 'X-Nonce': nonce,
      'X-Signature': mac(internal, [ts, nonce, 'POST', prefix + signedSize, ''].join('\n')) }
    return () => fetch(url + prefix + size, { method: 'POST', headers, body: raw })
  }
  assert.equal((await upload(1, 'a', 2)()).status, 401)
  const replay = upload(52_428_801, 'a')
  assert.equal((await replay()).status, 413)
  assert.equal((await replay()).status, 401)
  assert.equal((await upload(2, 'a')()).status, 400)
  await clean(root)
  assert.equal((await upload(1, 'aa')()).status, 413)
  await clean(root)
})

test('real chat uploads stream through shared slots and commit private per-owner H.264/AAC faststart files', async t => {
  const { root, url } = await processor(t)
  const fixtures = await mkdtemp(join(tmpdir(), 'chat-files-'))
  t.after(() => rm(fixtures, { recursive: true, force: true }))
  const inputs = new Map(), writes = [], reads = []
  for (const ext of ['mp4', 'mov', 'webm']) {
    const file = join(fixtures, 'source.' + ext)
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x160:rate=25',
      '-f', 'lavfi', '-i', 'sine=frequency=300', '-t', '0.8',
      ...(ext === 'webm' ? ['-c:v', 'libvpx', '-c:a', 'libopus'] : ['-c:v', 'mpeg4', '-c:a', 'aac']), file])
    inputs.set(key(ext, ext), await readFile(file))
  }
  inputs.set(key('b'.repeat(128)), inputs.get(key('mp4')))
  assert.ok(inputs.get(key('mp4')).length > 16384)
  let publicCalls = 0, failPut = true
  const env = { ...settings,
    MEDIA_BUCKET: new Proxy({}, { get() { publicCalls++; throw Error() } }),
    CHAT_MEDIA_BUCKET: {
      head(k) { return { size: inputs.get(k).length, etag: 'v1' } },
      async get(k, options) {
        reads.push([k, options])
        const bytes = inputs.get(k)
        return { size: bytes.length, body: new ReadableStream({ start(c) {
          c.enqueue(bytes.subarray(0, 5))
          c.enqueue(bytes.subarray(5))
          c.close()
        } }) }
      },
      async put(k, body, options) {
        if (failPut) { failPut = false; throw Error(secret) }
        assert.ok(body instanceof ReadableStream)
        writes.push({ k, options, bytes: Buffer.from(await new Response(body).arrayBuffer()) })
      }
    } }
  const kv = storage()
  const slot = new Slot(kv, env, req => fetch(url + new URL(req.url).pathname,
    { headers: req.headers, method: req.method, body: req.body, duplex: 'half', signal: req.signal }))
  const get = n => n === 1 ? slot : { fetch: () => new Response(null, { status: 429 }) }
  const call = (url, data) => route(signed(url, data), env, assert.fail, (...args) => dispatch(get, ...args))
  async function run(source, invalid = false) {
    const res = await call(path, { source_r2_key: source })
    assert.equal(res.status, 202)
    const accepted = await res.json()
    const { job_id } = accepted
    assert.deepEqual(accepted, { slot: 1, job_id, status: 'running' })
    assert.equal((await call('/jobs/1/' + job_id)).status, 404)
    assert.equal((await slot.fetch(new Request('http://slot/transcode'))).status, 429)
    const poll = path + '/1/' + job_id
    let result = accepted
    for (let i = 0; i < 300 && result.status === 'running'; i++) {
      assert.deepEqual(result, accepted)
      await wait(20)
      const reply = await call(poll)
      if (reply.status === 502) {
        assert.deepEqual(await reply.json(), { status: 'failed', error: 'r2_put_failed', retryable: true })
        assert.equal(kv.get('active').id, job_id)
        continue
      }
      assert.equal(reply.status, 200)
      result = await reply.json()
    }
    assert.equal(kv.get('active'), undefined)
    assert.deepEqual(await (await call(poll)).json(), result)
    assert.equal((await call('/jobs/1/' + job_id)).status, 404)
    if (invalid) {
      assert.deepEqual(result, { status: 'failed', error: 'invalid_media', retryable: false })
      return
    }
    const { k, options, bytes } = writes.at(-1)
    const expected = 'live-chat-private/transcoded/' + source.split('/')[1] + '/' + uuid + '.mp4'
    assert.equal(k, expected)
    assert.deepEqual(options, { httpMetadata: { contentType: 'video/mp4', cacheControl: 'private, no-store' } })
    assert.deepEqual(result, { status: 'ready', object_key: k, mime_type: 'video/mp4', size_bytes: bytes.length,
      width: 320, height: 160, duration_ms: result.duration_ms })
    assert.ok(result.duration_ms >= 780 && result.duration_ms <= 900)
    assert.ok(bytes.indexOf('moov') > 0 && bytes.indexOf('moov') < bytes.indexOf('mdat'))
    const output = join(fixtures, 'result.mp4')
    await writeFile(output, bytes)
    const { streams } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json',
      '-show_entries', 'stream=codec_name,pix_fmt', output]))
    assert.deepEqual(streams, [{ codec_name: 'h264', pix_fmt: 'yuv420p' }, { codec_name: 'aac' }])
  }
  for (const source of inputs.keys()) await run(source)
  inputs.set(key('invalid'), Buffer.from('invalid media'))
  await run(key('invalid'), true)
  assert.deepEqual(reads, [...inputs.keys()].map(k => [k, { onlyIf: { etagMatches: 'v1' } }]))
  assert.equal(publicCalls, 0)
  assert.equal(writes.length, 4)
  assert.equal(new Set(writes.map(w => w.k)).size, 4)
  await clean(root)
})

test('chat polls cannot retrieve PDS jobs or receipts, or write malformed artifact targets', async () => {
  const poll = path + '/0/' + uuid
  const kv = storage([['active', { id: uuid, key_prefix: 'c365/order-media' }]])
  const slot = new Slot(kv, settings, assert.fail)
  const jobs = (...args) => dispatch(() => slot, ...args)
  assert.equal((await route(signed(poll), settings, assert.fail, jobs)).status, 404)
  kv.delete('active')
  kv.put('receipt:' + uuid, { receipt: { result: { public_url: settings.PUBLIC_CDN_BASE } } })
  assert.equal((await route(signed(poll), settings, assert.fail, jobs)).status, 404)
  let cancelled = false, writes = 0
  const env = { ...settings, CHAT_MEDIA_BUCKET: { put() { writes++ } } }
  const artifact = new Response(new ReadableStream({ cancel() { cancelled = true } }), { headers: {
    'X-Job-Artifact': '1', 'X-Chat-Source': 'c365/order-media/file.mp4', 'X-Chat-Size': '42'
  } })
  const reply = await route(signed(poll), env, assert.fail, () => artifact)
  assert.deepEqual(await reply.json(), { status: 'failed', error: 'metadata_invalid', retryable: true })
  assert.equal(writes, 0)
  assert.ok(cancelled)
})

test('production PDS sync and async keep public order-media URLs, SHA reuse and immutable caching', async () => {
  const bytes = Buffer.from('order video')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const expected = 'c365/order-media/wax/' + sha256.slice(0, 2) + '/' + sha256 + '.mp4'
  let writes = 0, chatCalls = 0
  const env = { ...settings, ALLOWED_KEY_PREFIXES: 'c365/order-media', POC_ONLY: 'false',
    CHAT_MEDIA_BUCKET: new Proxy({}, { get() { chatCalls++; throw Error() } }),
    MEDIA_BUCKET: {
      head(k) { assert.equal(k, expected); return writes ? {} : null },
      async put(k, body, options) {
        assert.equal(k, expected)
        assert.deepEqual(options, { httpMetadata: { contentType: 'video/mp4',
          cacheControl: 'public, max-age=31536000, immutable' }, customMetadata: { sha256, stage: 'wax' }, sha256 })
        assert.deepEqual(Buffer.from(await new Response(body).arrayBuffer()), bytes)
        writes++
      }
    } }
  const send = async req => {
    if (req.method === 'DELETE') return new Response(null, { status: 204 })
    if (req.method === 'GET' && !req.url.endsWith('/artifact')) return Response.json({ status: 'ready' })
    if (req.url.endsWith('/jobs')) return Response.json({ job_id: (await req.json()).job_id }, { status: 202 })
    return new Response(bytes, { headers: { 'Content-Type': 'video/mp4', 'X-Media-Ext': 'mp4',
      'X-Media-Sha256': sha256, 'X-Output-Bytes': bytes.length, 'X-Source-Bytes': 21,
      'X-Media-Width': 100, 'X-Media-Height': 50, 'X-Media-Duration-Ms': 500,
      'X-Download-Ms': 1, 'X-Transcode-Ms': 2 } })
  }
  const slot = new Slot(storage(), env, send)
  const call = (url, data) => route(signed(url, data), env, req => slot.fetch(req),
    (...args) => dispatch(() => slot, ...args))
  const job = { stage: 'wax', key_prefix: 'c365/order-media', media_kind: 'video', filename: 'order.mov',
    download_url: 'https://pds.aliyunfile.com/video' }
  const sync = await (await call('/process', job)).json()
  const start = await (await call('/jobs', job)).json()
  const poll = '/' + start.slot + '/' + start.job_id
  assert.equal((await call(path + poll)).status, 404)
  const receipt = await (await call('/jobs' + poll)).json()
  assert.equal(receipt.status, 'completed')
  assert.equal((await call(path + poll)).status, 404)
  for (const result of [sync, receipt.result]) {
    assert.equal(result.r2_key, expected)
    assert.equal(result.public_url, settings.PUBLIC_CDN_BASE + '/' + expected)
    assert.equal(result.sha256, sha256)
  }
  assert.deepEqual([sync.reused, receipt.result.reused, writes, chatCalls], [false, true, 1, 0])
})

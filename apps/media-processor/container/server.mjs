import { createServer } from 'node:http'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { tmpdir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { bodyLimit, chatVideoLimit, reviewInputLimit, fresh, verify, validJob } from './policy.mjs'
import { download, failure } from './download.mjs'
import { transcode } from './transcode.mjs'

async function receiveUpload(req, file, expected, signal) {
  let bytes = 0
  await pipeline(async function* () {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      bytes += chunk.length
      if (bytes > expected) throw failure(413)
      yield chunk
    }
  }, createWriteStream(file, { flags: 'wx' }), { signal })
  if (bytes !== expected) throw failure(400)
}

export function createProcessor({ secret = process.env.INTERNAL_SECRET, hosts = process.env.ALLOWED_DOWNLOAD_HOSTS,
  root = tmpdir(), open, ttl = 600000 } = {}) {
  const seen = new Map()
  let busy = false
  const json = { 'Content-Type': 'application/json' }
  let active
  const failed = new Map()
  async function processMedia(job, dir, signal, state) {
    const source = join(dir, 'source' + extname(job.filename))
    const start = state.upload?.start ?? Date.now()
    const count = state.upload?.bytes ?? await download(job, source, hosts, signal, open)
    state.phase = 'transcoding'
    const downloaded = Date.now()
    let result
    try {
      result = await transcode(dir, source, job.media_kind, signal, state.upload?.review)
    } finally {
      // Async jobs retain only the artifact until acknowledgement or TTL.
      if (state.upload?.review) await rm(source, { force: true })
    }
    return { output: result.output, headers: {
      'Content-Type': job.media_kind + '/' + result.ext, 'Content-Length': result.bytes,
      'X-Media-Sha256': result.sha, 'X-Media-Ext': result.ext,
      'X-Media-Width': result.width, 'X-Media-Height': result.height,
      'X-Media-Duration-Ms': result.duration, 'X-Source-Bytes': count,
      'X-Output-Bytes': result.bytes, 'X-Download-Ms': downloaded - start,
      'X-Transcode-Ms': Date.now() - downloaded
    } }
  }
  async function stream(artifact, res) {
    res.writeHead(200, artifact.headers)
    await pipeline(createReadStream(artifact.output), res)
  }
  async function release(state) {
    if (active !== state) return
    clearTimeout(state.timer)
    active = undefined
    try { await rm(state.dir, { recursive: true, force: true, maxRetries: 3 }) }
    finally { busy = false }
  }
  async function run(state, job) {
    try {
      state.artifact = await processMedia(job, state.dir, AbortSignal.timeout(3600000), state)
      state.status = 'ready'
      state.timer = setTimeout(() => release(state).catch(() => console.error('Cleanup failed')), ttl).unref()
    } catch (err) {
      failed.set(state.id, [400,413,422].includes(err.status) ? 'invalid_media' : 'processing_failed')
      setTimeout(() => failed.delete(state.id), ttl).unref()
      await release(state)
    }
  }
  return createServer(async (req, res) => {
    const abort = new AbortController()
    res.once('close', () => {
      if (!res.writableFinished) abort.abort()
    })
    let dir, acquired = false
    try {
      const sync = req.method === 'POST' && req.url === '/transcode'
      const review = req.method === 'POST' && /^\/review-media\/([a-f0-9-]{36})\/([1-9]\d{0,8})\/(mp4|mov|jpg|jpeg|webp|png)$/.exec(req.url)
      const upload = review || (req.method === 'POST' && /^\/chat-video\/([a-f0-9-]{36})\/([1-9]\d{0,8})$/.exec(req.url))
      const asyncPost = upload || (req.method === 'POST' && req.url === '/jobs')
      const match = /^\/jobs\/([a-f0-9-]{36})(\/artifact)?$/.exec(req.url)
      if (!sync && !asyncPost && !match) throw failure(404)
      if (!secret) throw failure(503)
      const chunks = []
      let size = 0
      if (!upload) {
        for await (const chunk of req) {
          size += chunk.length
          if (size > bodyLimit) throw failure(413)
          chunks.push(chunk)
        }
      }
      const body = Buffer.concat(chunks).toString()
      const { 'x-nonce': nonce, 'x-timestamp': ts, 'x-signature': sig } = req.headers
      if (!fresh(ts) || !/^[a-f0-9-]{36}$/.test(nonce)
        || !await verify(secret, (sync ? [ts, nonce, body] : [ts, nonce, req.method, req.url, body]).join('\n'), sig)) throw failure(401)
      for (const [id, expires] of seen) if (Date.now() > expires) seen.delete(id)
      if (seen.has(nonce)) throw failure(401)
      seen.set(nonce, Date.now() + 122000)
      if (match) {
        const id = match[1], state = active
        if (failed.has(id)) return res.writeHead(200, json).end(JSON.stringify({status:'failed', code:failed.get(id)}))
        if (state?.id !== id) throw failure(404)
        if (req.method === 'DELETE' && state.status === 'ready') {
          await release(state)
          return res.writeHead(204).end()
        }
        if (req.method !== 'GET') throw failure(400)
        if (!match[2]) return res.writeHead(200, json).end(JSON.stringify({
          status: state.status, phase: state.phase, elapsed_ms: Date.now() - state.start
        }))
        if (!state.artifact) throw failure(409)
        return await stream(state.artifact, res)
      }
      if (busy) throw failure(429)
      const job = upload ? { job_id: upload[1], filename: review ? 'review.' + review[3] : 'chat.mp4',
        media_kind: review && !['mp4','mov'].includes(review[3]) ? 'image' : 'video',
        max_bytes: review ? reviewInputLimit : chatVideoLimit } : JSON.parse(body)
      if (asyncPost && !/^[a-f0-9-]{36}$/.test(job.job_id)) throw failure(400)
      if (!review && !validJob(job)) throw failure(400)
      if (upload && Number(upload[2]) > job.max_bytes) throw failure(413)
      busy = acquired = true
      dir = await mkdtemp(join(root, 'media-'))
      let received
      if (upload) {
        received = { bytes: Number(upload[2]), start: Date.now(), review: !!review }
        await receiveUpload(req, join(dir, 'source' + extname(job.filename)), received.bytes,
          AbortSignal.any([abort.signal, AbortSignal.timeout(120000)]))
      }
      if (!asyncPost) {
        const artifact = await processMedia(job, dir, abort.signal, {})
        return await stream(artifact, res)
      }
      const state = active = { id: job.job_id, dir, start: Date.now(), phase: 'downloading', status: 'running', upload: received }
      acquired = false
      dir = undefined
      res.writeHead(202, json).end(JSON.stringify({ job_id: state.id }))
      run(state, job).catch(() => console.error('Job cleanup failed'))
    } catch (err) {
      if (!res.headersSent && !res.destroyed) res.writeHead(err.status || (err.name === 'TimeoutError' ? 504 : 502)).end()
      else res.destroy()
    } finally {
      try { if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 }) }
      catch { console.error('Temporary directory cleanup failed') }
      if (acquired) busy = false
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  createProcessor().listen(8080, '0.0.0.0')

import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { tmpdir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { bodyLimit, fresh, verify, validJob } from './policy.mjs'
import { download, failure } from './download.mjs'
import { transcode } from './transcode.mjs'

export function createProcessor({ secret = process.env.INTERNAL_SECRET, hosts = process.env.ALLOWED_DOWNLOAD_HOSTS,
  root = tmpdir(), open } = {}) {
  const seen = new Map()
  let busy = false
  return createServer(async (req, res) => {
    const abort = new AbortController()
    res.once('close', () => {
      if (!res.writableFinished) abort.abort()
    })
    let dir, acquired = false
    try {
      if (req.method !== 'POST' || req.url !== '/transcode') throw failure(404)
      if (!secret) throw failure(503)
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > bodyLimit) throw failure(413)
        chunks.push(chunk)
      }
      const body = Buffer.concat(chunks).toString()
      const { 'x-nonce': nonce, 'x-timestamp': ts, 'x-signature': sig } = req.headers
      if (!fresh(ts) || !/^[a-f0-9-]{36}$/.test(nonce)
        || !await verify(secret, [ts, nonce, body].join('\n'), sig)) throw failure(401)
      for (const [id, expires] of seen) if (Date.now() > expires) seen.delete(id)
      if (seen.has(nonce)) throw failure(401)
      if (busy) throw failure(429)
      seen.set(nonce, Date.now() + 122000)
      const job = JSON.parse(body)
      if (!validJob(job)) throw failure(400)
      busy = acquired = true
      dir = await mkdtemp(join(root, 'media-'))
      const source = join(dir, 'source' + extname(job.filename))
      const start = Date.now()
      const count = await download(job, source, hosts, abort.signal, open)
      const downloaded = Date.now()
      const result = await transcode(dir, source, job.media_kind, abort.signal)
      res.writeHead(200, {
        'Content-Type': job.media_kind + '/' + result.ext, 'Content-Length': result.bytes,
        'X-Media-Sha256': result.sha, 'X-Media-Ext': result.ext,
        'X-Media-Width': result.width, 'X-Media-Height': result.height,
        'X-Media-Duration-Ms': result.duration, 'X-Source-Bytes': count,
        'X-Output-Bytes': result.bytes, 'X-Download-Ms': downloaded - start,
        'X-Transcode-Ms': Date.now() - downloaded
      })
      await pipeline(createReadStream(result.output), res)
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

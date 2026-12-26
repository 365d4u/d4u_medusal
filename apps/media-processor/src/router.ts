import { allowedUrl, bodyLimit, fresh, limits, sign, validJob, verify } from '../container/policy.mjs'

export interface Settings {
  MEDIA_PROCESSOR_HMAC_SECRET?: string
  MEDIA_BUCKET: R2Bucket
  PUBLIC_CDN_BASE: string
  ALLOWED_DOWNLOAD_HOSTS?: string
  ALLOWED_KEY_PREFIXES: string
  POC_ONLY?: string
}
const poc = 'c365/order-media-poc'
const stages = ['sketch', 'cad', 'wax', 'casting', 'finished']
const error = (status: number) => Response.json({ ok: false }, { status })
const elapsed = (start: number) => Date.now() - start

async function readBody(request: Request) {
  if (!request.body || Number(request.headers.get('content-length')) > bodyLimit) return null
  const reader = request.body.getReader()
  const bytes = new Uint8Array(bodyLimit)
  let offset = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (offset + value.length > bodyLimit) {
      await reader.cancel()
      return null
    }
    bytes.set(value, offset)
    offset += value.length
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, offset))
}

function metadata(headers: Headers, kind: string, limit: number) {
  const number = (name: string, min = 0) => {
    const raw = headers.get('X-' + name)
    if (!raw || !/^\d+$/.test(raw) || !Number.isSafeInteger(+raw) || +raw < min) throw Error()
    return +raw
  }
  const sha256 = headers.get('X-Media-Sha256')
  const ext = kind === 'image' ? 'webp' : 'mp4'
  const content_type = kind + '/' + ext
  const bytes = number('Output-Bytes', 1)
  const source_bytes = number('Source-Bytes', 1)
  if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256) || headers.get('X-Media-Ext') !== ext
    || headers.get('Content-Type') !== content_type || headers.get('Content-Length') !== String(bytes)
    || source_bytes > limit || bytes > limits[kind as keyof typeof limits]) throw Error()
  return { sha256, ext, content_type, bytes, source_bytes, width: number('Media-Width', 1),
    height: number('Media-Height', 1), duration_ms: number('Media-Duration-Ms'),
    download_ms: number('Download-Ms'), transcode_ms: number('Transcode-Ms') }
}

export async function route(request: Request, env: Settings, send: (req: Request) => Promise<Response>) {
  const start = Date.now()
  const path = new URL(request.url).pathname
  if (request.method === 'GET' && path === '/health')
    return Response.json({ ok: true, service: 'd4u-media-processor' })
  if (request.method !== 'POST' || !['/process', '/poc/cleanup'].includes(path)) return error(404)
  const secret = env.MEDIA_PROCESSOR_HMAC_SECRET
  if (!secret) return error(503)
  const ts = request.headers.get('X-Timestamp')
  const signature = request.headers.get('X-Signature')
  if (!fresh(ts) || !signature) return error(401)
  let data
  try {
    const raw = await readBody(request)
    if (raw === null) return error(413)
    if (!await verify(secret, [ts, 'POST', path, raw].join('\n'), signature)) return error(401)
    data = JSON.parse(raw)
    if (!data || typeof data !== 'object') return error(400)
  } catch { return error(400) }

  let response: Response | undefined
  try {
    if (path === '/poc/cleanup') {
      const key = data.r2_key
      if (typeof key !== 'string' || !/^c365\/order-media-poc\/(sketch|cad|wax|casting|finished)\/([a-f0-9]{2})\/\2[a-f0-9]{62}\.(webp|mp4)$/.test(key))
        return error(400)
      await env.MEDIA_BUCKET.delete(key)
      return Response.json({ ok: true, r2_key: key })
    }
    const { stage, key_prefix, media_kind, filename, download_url } = data
    const max_bytes = data.max_bytes === undefined ? (media_kind === 'image' ? limits.image : limits.video) : data.max_bytes
    const job = { download_url, media_kind, filename, max_bytes }
    if (!stages.includes(stage) || ![poc, 'c365/order-media'].includes(key_prefix)
      || (env.POC_ONLY !== 'false' && key_prefix !== poc)
      || !env.ALLOWED_KEY_PREFIXES.split(',').includes(key_prefix)
      || !validJob(job) || !allowedUrl(download_url, env.ALLOWED_DOWNLOAD_HOSTS)) return error(400)

    const body = JSON.stringify(job)
    const nonce = crypto.randomUUID()
    const timestamp = String(Math.floor(Date.now() / 1000))
    const internal = await sign(secret, 'container-v1')
    const sent = Date.now()
    response = await send(new Request('http://container/transcode', { method: 'POST', body,
      headers: { 'Content-Type': 'application/json', 'X-Nonce': nonce, 'X-Timestamp': timestamp,
        'X-Signature': await sign(internal, [timestamp, nonce, body].join('\n')) } }))
    const container_ms = elapsed(sent)
    if (response.status !== 200 || !response.body)
      return error([413, 422, 429, 504].includes(response.status) ? response.status : 502)
    const { download_ms, transcode_ms, ...info } = metadata(response.headers, media_kind, max_bytes)
    const { sha256, ext, content_type } = info
    const r2_key = [key_prefix, stage, sha256.slice(0, 2), sha256 + '.' + ext].join('/')
    const headStart = Date.now()
    const reused = !!await env.MEDIA_BUCKET.head(r2_key)
    const r2_head_ms = elapsed(headStart)
    let r2_put_ms = 0
    if (!reused) {
      const putStart = Date.now()
      await env.MEDIA_BUCKET.put(r2_key, response.body, {
        httpMetadata: { contentType: content_type, cacheControl: 'public, max-age=31536000, immutable' },
        customMetadata: { sha256, stage }, sha256
      })
      r2_put_ms = elapsed(putStart)
    }
    return Response.json({ ok: true, ...info, reused, r2_key, public_url: env.PUBLIC_CDN_BASE + '/' + r2_key,
      timings: { download_ms, transcode_ms, container_ms, r2_head_ms, r2_put_ms, total_ms: elapsed(start) } })
  } catch { return error(502) }
  finally {
    if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {})
  }
}

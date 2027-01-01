import { allowedUrl, bodyLimit, chatVideoLimit, fresh, limits, sign, validJob, verify } from '../container/policy.mjs'
import { chatFailed, outputKey, type ChatSource } from './chat-video.ts'
import { reviewInputLimit, reviewOutputLimit } from '../container/policy.mjs'
import { reviewExtension, reviewKey, reviewKind, reviewOutput, reviewPrefix, type ReviewSource } from './review-media.ts'

export interface Settings {
  MEDIA_PROCESSOR_HMAC_SECRET?: string
  MEDIA_BUCKET: R2Bucket
  CHAT_MEDIA_BUCKET: R2Bucket
  PUBLIC_CDN_BASE: string
  ALLOWED_DOWNLOAD_HOSTS?: string
  ALLOWED_KEY_PREFIXES: string
  POC_ONLY?: string
}
const poc = 'c365/order-media-poc'
const stages = ['sketch', 'cad', 'wax', 'casting', 'finished']
const containerStatuses = [400, 401, 403, 404, 413, 422, 429, 500, 502, 503, 504] as const
type ErrorCode = 'not_found' | 'secret_missing' | 'unauthorized' | 'body_too_large' | 'invalid_request'
  | 'container_fetch_failed' | 'container_http_other' | `container_http_${typeof containerStatuses[number]}`
  | 'metadata_invalid' | 'r2_head_failed' | 'r2_put_failed' | 'r2_delete_failed'
const error = (status: number, code: ErrorCode) => Response.json({ ok: false, code }, { status })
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
    || headers.get('Content-Type') !== content_type
    || (headers.has('Content-Length') && headers.get('Content-Length') !== String(bytes))
    || source_bytes > limit || bytes > limits[kind as keyof typeof limits]) throw Error()
  return { sha256, ext, content_type, bytes, source_bytes, width: number('Media-Width', 1),
    height: number('Media-Height', 1), duration_ms: number('Media-Duration-Ms'),
    download_ms: number('Download-Ms'), transcode_ms: number('Transcode-Ms') }
}

async function putStream(bucket: R2Bucket, key: string, body: ReadableStream<Uint8Array>,
  bytes: number, options: R2PutOptions) {
  if (typeof FixedLengthStream === 'undefined') return bucket.put(key, body, options)

  // R2 needs a known length even when the container proxy returns chunked data.
  const fixed = new FixedLengthStream(bytes)
  const controller = new AbortController()
  const pipe = body.pipeTo(fixed.writable, { signal: controller.signal })
  try {
    await Promise.all([pipe, Promise.resolve().then(() => bucket.put(key, fixed.readable, options))])
  } catch (err) {
    controller.abort()
    // A rejected put may leave the producer blocked on backpressure.
    if (!fixed.readable.locked) await fixed.readable.cancel().catch(() => {})
    await pipe.catch(() => {})
    throw err
  }
}

function allowedPrefix(env:Settings, prefix:string) {
  return [poc,'c365/order-media'].includes(prefix) && (env.POC_ONLY==='false' || prefix===poc)
    && env.ALLOWED_KEY_PREFIXES.split(',').includes(prefix)
}

export type PoolName = 'live' | 'backfill'
type Jobs = (slot: number | null, id: string, job?: (Target & {filename:string;download_url:string}) | ChatSource | ReviewSource,
  receipt?: unknown, channel?: 'chat-video' | 'jobs', pool?: PoolName) => Promise<Response>

function reviewsEnabled(env: Settings) {
  return env.POC_ONLY === 'false' && env.ALLOWED_KEY_PREFIXES.split(',').includes(reviewPrefix)
}

async function reviewRequest(env: Settings, data: { source_key?: unknown }, probe: boolean, jobs: Jobs) {
  const key = data.source_key
  if (!reviewsEnabled(env) || Object.keys(data).length !== 1 || typeof key !== 'string' ||
    !(reviewExtension(key) || (probe && reviewOutput.test(key)))) return error(400, 'invalid_request')
  const head = await env.MEDIA_BUCKET.head(key)
  if (!head) return error(404, 'not_found')
  const source = { source_key: key, size: head.size, etag: head.etag,
    mime: head.httpMetadata?.contentType?.split(';')[0].trim().toLowerCase() || '' }
  if (probe) return Response.json(source)
  if (source.size > reviewInputLimit) return error(413, 'invalid_request')
  if (!reviewKind(source)) return error(400, 'invalid_request')
  return jobs(null, crypto.randomUUID(), source, undefined, 'jobs', 'backfill')
}

async function storeReview(env: Settings, artifact: Response) {
  let failure: ErrorCode = 'metadata_invalid'
  try {
    const source: ReviewSource = JSON.parse(decodeURIComponent(artifact.headers.get('X-Job-Review')!))
    const kind = reviewKind(source)
    if (!reviewsEnabled(env) || !kind || artifact.status !== 200 || !artifact.body) throw Error()
    const info = metadata(artifact.headers, kind, reviewInputLimit)
    if (info.source_bytes !== source.size || info.bytes > reviewOutputLimit ||
      (kind === 'video' && (!info.duration_ms || info.width % 2 || info.height % 2))) throw Error()
    const key = await reviewKey(source.source_key, info.sha256, info.ext)
    const bucket = env.MEDIA_BUCKET
    failure = 'r2_head_failed'
    if ((await bucket.head(source.source_key))?.etag !== source.etag) throw Error()
    if (!await bucket.head(key)) {
      failure = 'r2_put_failed'
      await putStream(bucket, key, artifact.body, info.bytes, {
        onlyIf: new Headers({ 'If-None-Match': '*' }), sha256: info.sha256,
        customMetadata: { sha256: info.sha256 },
        httpMetadata: { contentType: info.content_type, cacheControl: 'public, max-age=31536000, immutable' }
      })
    }
    failure = 'r2_head_failed'
    const stored = await bucket.head(key)
    if (stored?.size !== info.bytes || stored.httpMetadata?.contentType !== info.content_type ||
      stored.customMetadata?.sha256 !== info.sha256) throw Error()
    return Response.json({ ...info, source, r2_key: key })
  } catch { return error(502, failure) }
  finally {
    if (artifact.body && !artifact.body.locked) await artifact.body.cancel().catch(() => {})
  }
}

async function submitChat(bucket: R2Bucket, jobs: Jobs, source_r2_key: string) {
  let source
  try { source = await bucket.head(source_r2_key) }
  catch { return chatFailed('r2_head_failed', true, 502) }
  if (!source) return chatFailed('source_missing', false, 404)
  if (!Number.isSafeInteger(source.size) || source.size < 1 || source.size > chatVideoLimit)
    return chatFailed('invalid_size', false, 413)
  const response = await jobs(null, crypto.randomUUID(), {
    source_r2_key, size: source.size, etag: source.etag
  }, undefined, 'chat-video')
  if (response.status !== 429) return response
  await response.body?.cancel()
  return Response.json({ status: 'failed', error: 'slots_busy', retryable: true },
    { status: 429, headers: { 'Retry-After': '5' } })
}

async function pollChat(bucket: R2Bucket, jobs: Jobs, slot: number, id: string) {
  const artifact = await jobs(slot, id, undefined, undefined, 'chat-video')
  if (artifact.headers.get('X-Job-Artifact') !== '1') return artifact
  const { body, headers } = artifact
  try {
    // Derive the destination again at the write boundary. Never accept a target or CDN URL.
    const object_key = outputKey(headers.get('X-Chat-Source'))
    if (!object_key || !body || artifact.status !== 200) throw Error()
    const info = metadata(headers, 'video', chatVideoLimit)
    if (String(info.source_bytes) !== headers.get('X-Chat-Size')) throw Error()
    const { width, height, duration_ms, bytes: size_bytes, content_type: mime_type } = info
    try {
      await putStream(bucket, object_key, body, size_bytes, {
        httpMetadata: { contentType: 'video/mp4', cacheControl: 'private, no-store' }
      })
    } catch { return chatFailed('r2_put_failed', true, 502) }
    const receipt = { status: 'ready', object_key, mime_type, size_bytes, width, height, duration_ms }
    try {
      const ack = await jobs(slot, id, undefined, receipt, 'chat-video')
      await ack.body?.cancel()
    } catch { /* Repeating the same private write is safe if the acknowledgement was lost. */ }
    return Response.json(receipt)
  } catch { return chatFailed('metadata_invalid', true, 502) }
  finally {
    if (body && !body.locked) await body.cancel().catch(() => {})
  }
}

export async function route(request: Request, env: Settings, send: (req: Request, pool: PoolName) => Promise<Response>,
  jobs?: Jobs) {
  const start = Date.now()
  const path = new URL(request.url).pathname
  if (request.method === 'GET' && path === '/health')
    return Response.json({ ok: true, service: 'd4u-media-processor' })
  const chatPost = request.method === 'POST' && path === '/chat-video/jobs'
  const chatPoll = request.method === 'GET' && /^\/chat-video\/jobs\/([0-2])\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.exec(path)
  const poll = chatPoll || (request.method === 'GET' && /^\/jobs\/([0-9]|1[0-5])\/([a-f0-9-]{36})$/.exec(path))
  const reviewPost = request.method === 'POST' && ['/review-media/head', '/review-media/jobs'].includes(path)
  if (!poll && !chatPost && !reviewPost && (request.method !== 'POST' || !['/jobs','/process', '/poc/cleanup'].includes(path))) return error(404, 'not_found')
  const secret = env.MEDIA_PROCESSOR_HMAC_SECRET
  if (!secret) return error(503, 'secret_missing')
  const ts = request.headers.get('X-Timestamp')
  const signature = request.headers.get('X-Signature')
  if (!fresh(ts) || !signature) return error(401, 'unauthorized')
  let data
  try {
    const raw = poll ? '' : await readBody(request)
    if (raw === null) return error(413, 'body_too_large')
    if (!await verify(secret, [ts, request.method, path, raw].join('\n'), signature)) return error(401, 'unauthorized')
    data = poll ? {} : JSON.parse(raw)
    if (!data || typeof data !== 'object') return error(400, 'invalid_request')
    // Neither the field name nor an allowed key can contain a colon. Reject duplicate fields too.
    if (chatPost && (Object.keys(data).length !== 1 || !outputKey(data.source_r2_key)
      || raw.indexOf(':') !== raw.lastIndexOf(':'))) return error(400, 'invalid_request')
  } catch { return error(400, 'invalid_request') }

  if (chatPost || chatPoll) {
    try {
      return chatPoll
        ? await pollChat(env.CHAT_MEDIA_BUCKET, jobs!, Number(chatPoll[1]), chatPoll[2])
        : await submitChat(env.CHAT_MEDIA_BUCKET, jobs!, data.source_r2_key)
    } catch { return chatFailed('processing_failed', true, 502) }
  }

  let failure: ErrorCode = 'container_fetch_failed'
  let response: Response | undefined
  try {
    if (reviewPost) return await reviewRequest(env, data, path === '/review-media/head', jobs!)
    if (poll) {
      const slot = Number(poll[1]), job_id = poll[2]
      const artifact = await jobs!(slot,job_id)
      if (artifact.headers.get('X-Job-Artifact')!=='1') return artifact
      const review = artifact.headers.has('X-Job-Review')
      const target:Target & {start:number} = JSON.parse(artifact.headers.get('X-Job-Target') || '{}')
      if (!review && (!stages.includes(target.stage) || !allowedPrefix(env,target.key_prefix) ||
        !['image','video'].includes(target.media_kind) || !Number.isSafeInteger(target.max_bytes) ||
        !Number.isSafeInteger(target.start))) {
        await artifact.body?.cancel()
        return error(502,'metadata_invalid')
      }
      const stored = review ? await storeReview(env, artifact)
        : await storeArtifact(env,artifact,target,target.start,target.start)
      if (!stored.ok) return stored
      const receipt = {ok:true,job_id,slot,status:'completed',result:await stored.json()}
      // R2 already committed. A lost acknowledgement can be retried via HEAD.
      try {
        const ack = await jobs!(slot,job_id,undefined,receipt)
        await ack.body?.cancel()
      } catch { /* best effort */ }
      return Response.json(receipt)
    }
    if (path === '/poc/cleanup') {
      const key = data.r2_key
      if (typeof key !== 'string' || !/^c365\/order-media-poc\/(sketch|cad|wax|casting|finished)\/([a-f0-9]{2})\/\2[a-f0-9]{62}\.(webp|mp4)$/.test(key))
        return error(400, 'invalid_request')
      failure = 'r2_delete_failed'
      await env.MEDIA_BUCKET.delete(key)
      return Response.json({ ok: true, r2_key: key })
    }
    const { stage, key_prefix, media_kind, filename, download_url, pool = 'live' } = data
    if (pool !== 'live' && pool !== 'backfill') return error(400, 'invalid_request')
    const max_bytes = data.max_bytes === undefined ? (media_kind === 'image' ? limits.image : limits.video) : data.max_bytes
    const job = { download_url, media_kind, filename, max_bytes }
    if (!stages.includes(stage) || !allowedPrefix(env,key_prefix)
      || !validJob(job) || !allowedUrl(download_url, env.ALLOWED_DOWNLOAD_HOSTS)) return error(400, 'invalid_request')

    if (path === '/jobs') return await jobs!(null, crypto.randomUUID(), {...job,stage,key_prefix},undefined,'jobs',pool)
    const body = JSON.stringify(job)
    const nonce = crypto.randomUUID()
    const timestamp = String(Math.floor(Date.now() / 1000))
    const internal = await sign(secret, 'container-v1')
    const sent = Date.now()
    response = await send(new Request('http://container/transcode', { method: 'POST', body,
      headers: { 'Content-Type': 'application/json', 'X-Nonce': nonce, 'X-Timestamp': timestamp,
        'X-Signature': await sign(internal, [timestamp, nonce, body].join('\n')) } }), pool)
    return await storeArtifact(env, response, {stage,key_prefix,media_kind,max_bytes}, start, sent)
  } catch { return error(502, failure) }
}

export interface Target { stage:string; key_prefix:string; media_kind:string; max_bytes:number }
export async function storeArtifact(env:Settings, response:Response, job:Target, start:number, sent:number) {
  let failure: ErrorCode = 'metadata_invalid'
  try {
    const { stage, key_prefix, media_kind, max_bytes } = job
    const container_ms = elapsed(sent)
    if (response.status !== 200) {
      const status = containerStatuses.find(value => value === response?.status)
      return error([413, 422, 429, 504].includes(response.status) ? response.status : 502,
        status ? `container_http_${status}` : 'container_http_other')
    }
    failure = 'metadata_invalid'
    if (!response.body) return error(502, failure)
    const { download_ms, transcode_ms, ...info } = metadata(response.headers, media_kind, max_bytes)
    const { sha256, ext, content_type } = info
    const r2_key = [key_prefix, stage, sha256.slice(0, 2), sha256 + '.' + ext].join('/')
    failure = 'r2_head_failed'
    const headStart = Date.now()
    const reused = !!await env.MEDIA_BUCKET.head(r2_key)
    const r2_head_ms = elapsed(headStart)
    let r2_put_ms = 0
    if (!reused) {
      const putStart = Date.now()
      failure = 'r2_put_failed'
      await putStream(env.MEDIA_BUCKET, r2_key, response.body, info.bytes, {
        httpMetadata: { contentType: content_type, cacheControl: 'public, max-age=31536000, immutable' },
        customMetadata: { sha256, stage }, sha256
      })
      r2_put_ms = elapsed(putStart)
    }
    return Response.json({ ok: true, ...info, reused, r2_key, public_url: env.PUBLIC_CDN_BASE + '/' + r2_key,
      timings: { download_ms, transcode_ms, container_ms, r2_head_ms, r2_put_ms, total_ms: elapsed(start) } })
  } catch { return error(502, failure) }
  finally {
    if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {})
  }
}

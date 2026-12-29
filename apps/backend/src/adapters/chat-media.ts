import { setTimeout as pause } from 'node:timers/promises'
import type { ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { AccountError } from '../modules/customer-account/errors'
import { matchesChatMediaRange, parseChatMediaRange } from '../shared/contracts/chat-media-range'
import { chatFailure, chatStep } from './chat-diagnostics'

export type ChatFile = { type:'image' | 'video'; url:string }
const missing = () => new AccountError(404,'MEDIA_UNAVAILABLE')
const origin = 'https://img.3654u.top/'

// Only use originalUrl published by the CRM mirror. No fallback to externalUrl,
// caller-supplied destinations, redirects, previews or arbitrary file types.
export function chatFiles(attachments: unknown, limit:20 | 30 = 20): ChatFile[] {
  if (!Array.isArray(attachments)) return []
  const files: ChatFile[] = []
  for (const item of attachments.slice(0,limit)) {
    const type = item?.type
    const url = item?.originalUrl
    if ((type !== 'image' && type !== 'video') || typeof url !== 'string' || !url.startsWith(origin) || url.length>3100) continue
    try {
      const path = decodeURIComponent(url.slice(origin.length))
      const valid = type === 'image' ? /\.(?:avif|bmp|gif|jpe?g|png|webp)$/i : /\.(?:mp4|m4v|mov|webm|ogg|ogv)$/i
      if (!valid.test(path) && !/\/[a-f0-9]{64}$/.test(path)) continue
      if (!/^(?:crm\/(?:background\/)?message|crm-inbox|crm-inbox-video|respond_conv_img|message-attachments|auto_send_old|auto_send_media|ar_(?:3d_jinzhou|3d_respond|flat_respond|prod_respond)|cos_convert|order_att|c365)\//.test(path)) continue
      if (path.split('/').some(part => !part || part.startsWith('.')) ||
          /[\\%?#\x00-\x1f\x7f]/.test(path) || origin + path.split('/').map(encodeURIComponent).join('/') !== url) continue
      files.push({type,url})
    } catch { continue }
  }
  return files
}

export async function streamChatMedia(file:ChatFile | {type:'preview';url:string}, range:string | undefined, res:ServerResponse,
  request:typeof fetch=fetch, beforeStream?: () => Promise<void>) {
  chatStep('media_origin')
  const requested = range === undefined ? null : parseChatMediaRange(range)
  if (range !== undefined && !requested) throw new AccountError(416,'INVALID_RANGE')
  const controller = new AbortController()
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const cancel = () => {
    void reader?.cancel().catch(() => {})
    controller.abort()
  }
  res.once('close',cancel)
  const timer = setTimeout(cancel,15000)
  let checkingAccess = false
  try {
    // Retry transient errors before any response bytes have reached the client.
    // Keep one deadline for the entire set of attempts, including backoff.
    let upstream:Response | undefined
    for (let attempt=0;attempt<3;attempt++) {
      if (attempt) await pause(200*attempt,undefined,{signal:controller.signal})
      try {
        upstream = await request(file.url, {
          redirect:'error', cache:'no-store', credentials:'omit', signal:controller.signal,
          headers:{'Accept-Encoding':'identity',...(range ? {Range:range}:{})},
        })
        if (![502,503,504].includes(upstream.status)) break
        if (attempt === 2) chatFailure(null,'origin_status',upstream.status)
        await upstream.body?.cancel()
        upstream = undefined
      } catch (error) {
        upstream = undefined
        if (attempt === 2 || controller.signal.aborted) chatFailure(error)
        if (controller.signal.aborted) break
      }
    }
    if (!upstream) throw new AccountError(503,'MEDIA_UNAVAILABLE')
    const type = upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || ''
    const rawLength = upstream.headers.get('content-length') ?? ''
    const length = Number(rawLength)
    const partial = upstream.headers.get('content-range')
    const image = file.type === 'preview' ? type.startsWith('image/') : file.type === 'image'
    const validType = image ? /^image\/(?:jpeg|png|webp|gif|avif|bmp)$/ : /^video\/(?:mp4|quicktime|webm|ogg)$/
    if (upstream.status===416) throw new AccountError(416,'INVALID_RANGE')
    if (![200,206].includes(upstream.status) || !upstream.body || !validType.test(type) ||
        !/^[1-9]\d{0,11}$/.test(rawLength) || length>(image?32:512)*1024*1024 ||
        (upstream.status===206 && !matchesChatMediaRange(requested,partial,length))) {
      chatFailure(null,'invalid_media',upstream.status)
      await upstream.body?.cancel()
      throw missing()
    }
    // Headers can arrive well before the body. Keep the origin deadline and disconnect
    // guard active until we have a non-empty chunk, without piping any bytes yet.
    let first: Uint8Array | undefined
    if (beforeStream) {
      reader = upstream.body.getReader()
      if (controller.signal.aborted) throw new AccountError(503,'MEDIA_UNAVAILABLE')
      do {
        const chunk = await reader.read()
        if (controller.signal.aborted) throw new AccountError(503,'MEDIA_UNAVAILABLE')
        if (chunk.done) throw missing()
        first = chunk.value
      } while (!first.byteLength)
      checkingAccess = true
      await beforeStream()
      checkingAccess = false
      if (controller.signal.aborted) throw new AccountError(503,'MEDIA_UNAVAILABLE')
      reader.releaseLock()
      reader = undefined
    }
    clearTimeout(timer)
    const source = Readable.fromWeb(upstream.body as import('node:stream/web').ReadableStream)
    if (first) source.unshift(first)
    chatStep('media_stream')
    res.statusCode = upstream.status
    res.setHeader('Content-Type',type)
    res.setHeader('Content-Length',length)
    res.setHeader('Cache-Control','private, no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    if (upstream.headers.get('accept-ranges')==='bytes' || upstream.status===206) res.setHeader('Accept-Ranges','bytes')
    if (partial && upstream.status===206) res.setHeader('Content-Range',partial)
    res.setTimeout(30000,cancel)
    await pipeline(source,res)
  } catch (error) {
    if (checkingAccess) throw error // Preserve the caller's authorization failure. Finally aborts the origin.
    chatFailure(error)
    if (error instanceof AccountError) throw error
    throw missing()
  } finally {
    clearTimeout(timer)
    res.off('close',cancel)
    cancel()
    reader?.releaseLock()
  }
}

import { GetObjectCommand } from '@aws-sdk/client-s3'
import { probeDisplaySize } from '../shared/contracts/media-probe'
import { displayDimensions, type UploadDimensions } from '../shared/contracts/media-upload'
import { validAdminMediaUrl } from './store-management'
import { openStorage, type Storage } from './r2-direct-upload'

export function trustedMediaUrl(value: unknown): string | null {
  if (typeof value !== 'string' || /[?#\\\x00-\x1f\x7f]/.test(value)) return null
  // Public Woo imports predate the environment-scoped Medusa prefix.
  // They are read via the CDN only, never via a broader bucket permission.
  const imported = /^https:\/\/img\.3654u\.top\/c365\/20\d\d\/(?:0[1-9]|1[0-2])\/[^/]+$/.test(value)
  if (!imported && !validAdminMediaUrl(value)) return null
  try {
    const url = new URL(value)
    const parts = value.slice(url.origin.length+1).split('/').map(decodeURIComponent)
    if (parts.some(part => !part || /^pending-(?:media|video)$/.test(part) || part === '.' || part === '..' || /[/\\\x00-\x1f\x7f]|%[a-f\d]{2}/i.test(part))) return null
    return url.origin + '/' + parts.map(encodeURIComponent).join('/')
  } catch { return null }
}

// Both transports must prove they honored Range before reading a body.
// Keep one deadline and, across multiple requests, pin the original ETag.
export async function probe(target: string, storage?: Storage, expected?:{
  tag:string; bytes:number; contentType:string
}) {
  const signal = AbortSignal.timeout(6000)
  let tag = expected?.tag
  return probeDisplaySize(async (offset,length) => {
    const range = 'bytes=' + offset + '-' + (offset+length-1)
    const headers = { Range:range, ...(tag && {'If-Match':tag}) }
    const object = storage ? await storage.client.send(new GetObjectCommand({
      Bucket:storage.bucket, Key:target, Range:range, IfMatch:tag,
    }), { abortSignal:signal }) : undefined
    const response = !storage ? await fetch(target,{ headers, signal, redirect:'error' }) : undefined
    const body = object?.Body ?? response?.body
    const contentRange = object?.ContentRange ?? response?.headers.get('content-range')
    const count = Number(object?.ContentLength ?? response?.headers.get('content-length'))
    const total = Number(contentRange?.split('/')[1])
    const expectedLength = Math.min(length,total-offset)
    const etag = object?.ETag ?? response?.headers.get('etag')
    if (!body || (response && response.status !== 206) || !Number.isSafeInteger(total) || expectedLength <= 0 ||
        (expected && (total !== expected.bytes || object?.ContentType !== expected.contentType)) ||
        count !== expectedLength || contentRange !== 'bytes '+offset+'-'+(offset+expectedLength-1)+'/'+total ||
        (tag && tag !== etag)) {
      await response?.body?.cancel()
      if (object?.Body && 'destroy' in object.Body) object.Body.destroy()
      throw Error('Invalid media range')
    }
    tag = etag ?? undefined
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of body as AsyncIterable<Uint8Array>) {
      signal.throwIfAborted()
      size += chunk.length
      if (size > expectedLength) throw Error('Oversized media range')
      chunks.push(Buffer.from(chunk))
    }
    const bytes = Buffer.concat(chunks)
    if (expected && offset === 0) {
      const magic = (start:number) => bytes.toString('latin1',start,start+4)
      const valid = expected.contentType === 'video/mp4' ? magic(4) === 'ftyp'
        : magic(0) === 'RIFF' && magic(8) === 'WEBP' && bytes.readUInt32LE(4)+8 === total
      if (!valid) throw Error('Media type mismatch')
    }
    return { bytes,total }
  })
}

export async function publishedDimensions(storage: Storage, key: string, hint?: UploadDimensions) {
  return await probe(key,storage) ?? displayDimensions(hint?.width,hint?.height) ?? {width:null,height:null}
}

export async function probeMediaDimensions(value: unknown) {
  const url = trustedMediaUrl(value)
  if (!url) return null
  if (/^https:\/\/img\.3654u\.top\/(?:test_)?c365\/medusa\//.test(url) &&
      process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY) {
    let storage: Storage | undefined
    try {
      storage = openStorage()
      const key = decodeURIComponent(new URL(url).pathname.slice(1))
      return key.startsWith(storage.prefix) ? await probe(key,storage) : null
    } catch { return null } finally { storage?.client.destroy() }
  }
  return probe(url)
}

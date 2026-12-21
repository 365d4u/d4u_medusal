import { createHash } from 'node:crypto'
import { PutObjectCommand } from '@aws-sdk/client-s3'
import { reviewMediaType } from '../cos-media'
import { openStorage } from '../r2-direct-upload'
import { DIRECT_UPLOAD_CACHE_CONTROL } from '../../shared/contracts/media-upload'
import { SyncError, type Attachment } from './source'

export type Media = { type:'image'|'video'; media_url:string }

export function shipmentStorage(download: (file: Attachment) => Promise<Buffer>) {
  let storage: ReturnType<typeof openStorage> | undefined
  return {
    close() { storage?.client.destroy() },
    async transfer(file: Attachment): Promise<Media> {
      const bytes = await download(file)
      const kind = reviewMediaType(bytes.subarray(0,12))
      if (!kind) throw new SyncError('FORMAT')
      if (bytes.length > (kind.type === 'video' ? 50 : 10) * 1024 ** 2) throw new SyncError('TOO_LARGE')
      try {
        storage ??= openStorage()
        const digest = createHash('sha256').update(bytes).digest('hex')
        const key = storage.prefix + 'daily/' + digest + '.' + kind.ext
        await storage.client.send(new PutObjectCommand({
          Bucket:storage.bucket, Key:key, Body:bytes, ContentType:kind.mimeType, ContentLength:bytes.length,
          CacheControl:DIRECT_UPLOAD_CACHE_CONTROL,
        }), { abortSignal:AbortSignal.timeout(45000) })
        return { type:kind.type as Media['type'], media_url:storage.origin + '/' + key }
      } catch { throw new SyncError('STORAGE') }
    },
  }
}

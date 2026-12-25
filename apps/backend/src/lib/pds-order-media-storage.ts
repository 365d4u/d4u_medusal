import { GetObjectCommand } from '@aws-sdk/client-s3'
import { createHash } from 'node:crypto'
import type { OrderStageMediaBucket } from '../shared/contracts'
import { orderStageMediaOrigin } from '../shared/contracts'
import { AccountError } from '../modules/customer-account/errors'
import { headStageUpload, signStageUpload, verifyStageUpload, type StageUploadVerifier } from './order-stage-media-upload'
import { openStorage } from './r2-direct-upload'

export type PdsObject = {
  r2_key:string
  stage:OrderStageMediaBucket
  version_no:number
  media_type:'image'|'video'
  content_sha256:string
  byte_size:number
}
export const pdsMime = (type:PdsObject['media_type'])=>type==='image'?'image/webp':'video/mp4'

async function streamHash(key:string, size:number) {
  const storage = openStorage()
  try {
    const {Body} = await storage.client.send(new GetObjectCommand({Bucket:storage.bucket,Key:key}),
      {abortSignal:AbortSignal.timeout(120000)})
    if (!Body) throw new AccountError(502,'UPLOAD_VERIFICATION_FAILED')
    const hash = createHash('sha256')
    let bytes = 0
    for await (const chunk of Body as AsyncIterable<Uint8Array>) {
      bytes += chunk.byteLength
      if (bytes > size) throw new AccountError(409,'INVALID_UPLOADED_MEDIA')
      hash.update(chunk)
    }
    if (bytes!==size) throw new AccountError(409,'INVALID_UPLOADED_MEDIA')
    return hash.digest('hex')
  } catch (error) {
    if (error instanceof AccountError) throw error
    throw new AccountError(502,'UPLOAD_VERIFICATION_FAILED')
  } finally { storage.client.destroy() }
}

export const pdsStorage = {
  head:headStageUpload as StageUploadVerifier,
  hash:streamHash,
  sign:signStageUpload,
}
type Storage = typeof pdsStorage

export async function inspectPdsObject(item:PdsObject, sign:boolean, storage:Storage=pdsStorage) {
  const {r2_key,media_type,content_sha256,byte_size,version_no,stage} = item
  try {
    await storage.head(r2_key)
    return {r2_key,status:'already_exists',byte_size}
  } catch (error) {
    if (!(error instanceof AccountError && error.code==='UPLOAD_NOT_FOUND')) throw error
  }
  if (!sign) return {r2_key,status:'missing',byte_size}
  const signed = await storage.sign({stage_bucket:stage,version_no,media_type,content_sha256,
    byte_size,content_type:pdsMime(media_type),filename:r2_key.split('/').pop()!})
  if (signed.r2_key!==r2_key) throw new AccountError(409,'INVALID_PDS_PLAN')
  return {...signed,status:'upload',byte_size}
}

export async function verifyPdsObject(item:PdsObject, storage:Storage=pdsStorage) {
  const {r2_key,media_type,version_no,stage,byte_size,content_sha256} = item
  const head = await storage.head(r2_key)
  const {mime,bytes} = await verifyStageUpload({stage_bucket:stage,version_no,media_type,r2_key,
    media_url:orderStageMediaOrigin+'/'+r2_key,is_visible:true},async()=>head)
  if (bytes!==byte_size || mime!==pdsMime(media_type) ||
      (!head.ChecksumSHA256 && await storage.hash(r2_key,byte_size)!==content_sha256))
    throw new AccountError(409,'INVALID_UPLOADED_MEDIA')
}

// A shared content key is charged and signed once even when several orders reference it.
export async function mapPdsObjects<T>(items:PdsObject[],fn:(item:PdsObject)=>Promise<T>) {
  const unique = new Map<string,PdsObject>()
  for (const item of items) {
    const previous = unique.get(item.r2_key)
    if (previous && previous.byte_size!==item.byte_size) throw new AccountError(400,'PDS_SIZE_CONFLICT')
    unique.set(item.r2_key,item)
  }
  const queue = [...unique.values()].entries()
  const results:T[] = []
  let stopped = false
  await Promise.all(Array.from({length:Math.min(4,unique.size)},async()=>{
    for (const [i,item] of queue) {
      if (stopped) break
      try { results[i] = await fn(item) }
      catch (error) { stopped = true; throw error }
    }
  }))
  return results
}

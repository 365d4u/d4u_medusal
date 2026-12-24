import { HeadObjectCommand } from '@aws-sdk/client-s3'
import { createHash } from 'node:crypto'
import { AccountError } from '../modules/customer-account/errors'
import {
  DIRECT_UPLOAD_CACHE_CONTROL, orderStageMediaExtensions, orderStageMediaMaxBytes,
  orderStageMediaOrigin, orderStageMediaKey, type OrderStageMediaCommitRequest,
  type OrderStageMediaPresignRequest, type OrderStageMediaPresignResponse,
} from '../shared/contracts'
import { openStorage, presignPut, storageStatus } from './r2-direct-upload'

// Keep per-upload proof on the authenticated presign record. Shared R2 objects must
// not carry the identity of whichever order or staff member uploaded them first.
export function stageUploadBinding(orderId:string, actorId:string, version:number, key:string, mime:string, bytes:number) {
  return createHash('sha256').update(JSON.stringify([process.env.BUSINESS_ENVIRONMENT,orderId,
    actorId,version,key,mime,bytes])).digest('hex')
}

export async function signStageUpload(input:OrderStageMediaPresignRequest):
  Promise<OrderStageMediaPresignResponse> {
  const storage = openStorage()
  try {
    const key = orderStageMediaKey(input)
    const expires = 300
    return {
      upload_url:await presignPut(storage,key,input.content_type,input.byte_size,expires,
        {content_sha256:input.content_sha256}),
      method:'PUT',headers:{'Content-Type':input.content_type,'Cache-Control':DIRECT_UPLOAD_CACHE_CONTROL,'If-None-Match':'*'},
      expires_in_seconds:expires,media_url:orderStageMediaOrigin+'/'+key,r2_key:key,
    }
  } finally { storage.client.destroy() }
}

export async function headStageUpload(key:string) {
  const storage = openStorage()
  try {
    return await storage.client.send(new HeadObjectCommand({Bucket:storage.bucket,Key:key}),
      {abortSignal:AbortSignal.timeout(10000)})
  } catch (error) {
    if (storageStatus(error) === 404) throw new AccountError(409,'UPLOAD_NOT_FOUND')
    throw new AccountError(502,'UPLOAD_VERIFICATION_FAILED')
  } finally { storage.client.destroy() }
}

export type StageUploadVerifier = (key:string) => Promise<{
  ContentType?:string,ContentLength?:number,CacheControl?:string,ChecksumSHA256?:string
}>

export async function verifyStageUpload(input:OrderStageMediaCommitRequest,
  verify:StageUploadVerifier = headStageUpload) {
  const head = await verify(input.r2_key)
  const bytes = head.ContentLength ?? 0
  const [sha,ext] = input.r2_key.slice(input.r2_key.lastIndexOf('/')+1).split('.')
  const mime = head.ContentType
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > orderStageMediaMaxBytes[input.media_type] ||
      !mime || !mime.startsWith(input.media_type+'/') ||
      orderStageMediaExtensions[mime as keyof typeof orderStageMediaExtensions] !== (ext === 'jpeg' ? 'jpg' : ext) ||
      head.CacheControl !== DIRECT_UPLOAD_CACHE_CONTROL ||
      (head.ChecksumSHA256 !== undefined && head.ChecksumSHA256 !== Buffer.from(sha,'hex').toString('base64')))
    throw new AccountError(409,'INVALID_UPLOADED_MEDIA')
  return {mime,bytes}
}

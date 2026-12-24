import { HeadObjectCommand } from '@aws-sdk/client-s3'
import { createHash, randomBytes } from 'node:crypto'
import { AccountError } from '../modules/customer-account/errors'
import {
  DIRECT_UPLOAD_CACHE_CONTROL, orderStageMediaExtensions, orderStageMediaMaxBytes,
  orderStageMediaOrigin, orderStageMediaPrefix, type OrderStageMediaCommitRequest,
  type OrderStageMediaPresignRequest, type OrderStageMediaPresignResponse,
} from '../shared/contracts'
import { openStorage, presignPut, storageStatus } from './r2-direct-upload'

type Target = {stage_bucket:string,version_no:number,actor_id:string}

// The SDK signs the metadata in the query. No order or actor identifiers appear in the key or headers.
function binding(orderId:string, target:Target, key:string, mime:string, bytes:number) {
  return createHash('sha256').update(JSON.stringify([process.env.BUSINESS_ENVIRONMENT,orderId,
    target.stage_bucket,target.version_no,target.actor_id,key,mime,bytes])).digest('hex')
}

export async function signStageUpload(orderId:string, input:OrderStageMediaPresignRequest & Target):
  Promise<OrderStageMediaPresignResponse> {
  const storage = openStorage()
  try {
    const month = new Date().toISOString().slice(0,7).replace('-','')
    const ext = orderStageMediaExtensions[input.content_type]
    const key = orderStageMediaPrefix+input.stage_bucket+'/'+month+'/'+randomBytes(16).toString('hex')+'.'+ext
    const expires = 300
    return {
      upload_url:await presignPut(storage,key,input.content_type,input.byte_size,expires,
        {binding:binding(orderId,input,key,input.content_type,input.byte_size)}),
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
  ContentType?:string,ContentLength?:number,CacheControl?:string,Metadata?:Record<string,string>
}>

export async function verifyStageUpload(orderId:string, input:OrderStageMediaCommitRequest & Target,
  verify:StageUploadVerifier = headStageUpload) {
  const head = await verify(input.r2_key)
  const bytes = head.ContentLength ?? 0
  const ext = input.r2_key.split('.').pop()
  const mime = head.ContentType
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > orderStageMediaMaxBytes[input.media_type] ||
      !mime || !mime.startsWith(input.media_type+'/') ||
      orderStageMediaExtensions[mime as keyof typeof orderStageMediaExtensions] !== (ext === 'jpeg' ? 'jpg' : ext) ||
      head.CacheControl !== DIRECT_UPLOAD_CACHE_CONTROL ||
      head.Metadata?.binding !== binding(orderId,input,input.r2_key,mime,bytes))
    throw new AccountError(409,'INVALID_UPLOADED_MEDIA')
}

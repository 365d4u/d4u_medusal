import {
  CopyObjectCommand, DeleteObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { DIRECT_UPLOAD_CACHE_CONTROL } from '../shared/contracts/media-upload'
import { r2FileOptions } from './media-storage'

export class UploadError extends Error {
  constructor(readonly status: number, message: string, readonly code = 'UPLOAD_FAILED') {
    super(message)
  }
}

export function openStorage() {
  if ((process.env.MEDUSA_MEDIA_PROVIDER || 'r2') !== 'r2') {
    throw new UploadError(503, 'Media uploads are currently unavailable. Please try again later.', 'UPLOAD_UNAVAILABLE')
  }
  const { publicFiles: config } = r2FileOptions()
  return openR2Storage(config)
}

export function openR2Storage(config: ReturnType<typeof r2FileOptions>['publicFiles']) {
  if (!config.endpoint || !config.access_key_id || !config.secret_access_key || !config.prefix) {
    throw new UploadError(503, 'Media uploads are currently unavailable. Please try again later.', 'UPLOAD_UNAVAILABLE')
  }
  const client = new S3Client({
    endpoint: config.endpoint,
    region: 'auto',
    forcePathStyle: true,
    credentials: { accessKeyId: config.access_key_id, secretAccessKey: config.secret_access_key },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 1,
  })
  return { client, bucket: config.bucket, prefix: config.prefix, origin: config.file_url }
}

export type Storage = ReturnType<typeof openStorage>

export function presignPut(storage: Storage, key: string, contentType: string, bytes: number, expiresIn: number,
  immutable?: { content_sha256:string }) {
  // Browsers supply Host and Content-Length. Direct final objects must never be overwritten.
  const signableHeaders = new Set(['content-type','content-length'])
  if (immutable) {
    signableHeaders.add('cache-control')
    signableHeaders.add('if-none-match')
  }
  return getSignedUrl(storage.client, new PutObjectCommand({
    Bucket: storage.bucket,
    Key: key,
    ContentType: contentType,
    ContentLength: bytes,
    ...(immutable && {CacheControl:DIRECT_UPLOAD_CACHE_CONTROL,IfNoneMatch:'*',
      ChecksumSHA256:Buffer.from(immutable.content_sha256,'hex').toString('base64')}),
  }), { expiresIn, signableHeaders })
}

export function storageStatus(error: unknown) {
  return (error as { $metadata?: { httpStatusCode?: number } } | undefined)?.$metadata?.httpStatusCode
}

async function removeStaging(storage: Storage, key: string) {
  // Use a fresh deadline so a slow copy cannot exhaust the cleanup budget.
  await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: key }),
    { abortSignal: AbortSignal.timeout(5000) })
}

export async function discardInvalid(storage: Storage, key: string) {
  // A transient delete failure must not mask a validation error. Lifecycle handles orphans.
  await removeStaging(storage, key).catch(() => console.warn('R2 invalid upload cleanup failed'))
}

export async function alreadyPublished(storage: Storage, key: string, staging: string,
  contentType: string, bytes: number, abortSignal: AbortSignal) {
  let published
  try {
    published = await storage.client.send(new HeadObjectCommand({ Bucket: storage.bucket, Key: key }), { abortSignal })
  } catch (error) {
    if (storageStatus(error) === 404) return false
    throw error
  }
  if (published.ContentLength !== bytes || published.ContentType !== contentType) {
    throw new UploadError(409, 'Uploaded media does not match the selected file.', 'UPLOAD_CONFLICT')
  }
  // A previous complete may have lost its response or failed after the copy.
  await removeStaging(storage, staging)
  return true
}

export async function publish(storage: Storage, key: string, staging: string,
  contentType: string, etag: string, abortSignal: AbortSignal) {
  await storage.client.send(new CopyObjectCommand({
    Bucket: storage.bucket,
    Key: key,
    CopySource: '/' + storage.bucket + '/' + staging,
    CopySourceIfMatch: etag,
    MetadataDirective: 'REPLACE',
    ContentType: contentType,
    CacheControl: DIRECT_UPLOAD_CACHE_CONTROL,
  }), { abortSignal })
  await removeStaging(storage, staging)
}

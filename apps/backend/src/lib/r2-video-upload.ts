import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import type { MedusaResponse } from '@medusajs/framework/http'
import { generateEntityId } from '@medusajs/framework/utils'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import { reviewMediaType } from './cos-media'
import { r2FileOptions } from './media-storage'

type UploadOwner = { kind: 'review' } | { kind: 'admin'; actorId: string }
type Receipt = { filename: string; bytes: number; expires: number }
const contentType = 'video/mp4'
const uploadLifetime = 15 * 60
const videoLimits = { review: 10 * 1024 ** 2, admin: 50 * 1024 ** 2 }
const filenamePattern = /^(review|video)-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-[0-9A-HJKMNP-TV-Z]{26}\.mp4$/

class UploadError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

function validBytes(bytes: unknown, owner: UploadOwner): bytes is number {
  return typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes >= 12 &&
    bytes <= videoLimits[owner.kind]
}

function sign(value: string, owner: UploadOwner): Buffer {
  const secret = process.env.COOKIE_SECRET
  if (!secret) throw new Error('Medusa cookie secret is required')
  const scope = owner.kind === 'admin' ? owner.kind + ':' + owner.actorId : owner.kind
  return createHmac('sha256', secret).update('medusa-r2-video:' + scope + ':' + value).digest()
}

function readReceipt(value: unknown, owner: UploadOwner): Receipt {
  const invalid = () => new UploadError(400, 'Video upload expired or is invalid. Please upload it again.')
  if (typeof value !== 'string' || !/^[\w-]{1,512}\.[\w-]{43}$/.test(value)) throw invalid()
  const [body, signature] = value.split('.')
  const signatureBytes = Buffer.from(signature, 'base64url')
  if (signatureBytes.length !== 32 || !timingSafeEqual(signatureBytes, sign(body, owner))) throw invalid()
  const receipt = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Receipt
  if (!filenamePattern.test(receipt.filename) || !Number.isSafeInteger(receipt.expires) ||
      receipt.expires <= Date.now() || !validBytes(receipt.bytes, owner)) throw invalid()
  return receipt
}

function openStorage() {
  if ((process.env.MEDUSA_MEDIA_PROVIDER || 'r2') !== 'r2') {
    throw new UploadError(503, 'R2 video uploads are currently unavailable.')
  }
  const { publicFiles: config } = r2FileOptions()
  if (!config.endpoint || !config.access_key_id || !config.secret_access_key || !config.prefix) {
    throw new UploadError(503, 'R2 video uploads are currently unavailable.')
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

type Storage = ReturnType<typeof openStorage>

function stagingKey(storage: Storage, filename: string) {
  return storage.prefix + 'pending-video/' + filename
}

async function prepare(storage: Storage, bytes: number, owner: UploadOwner) {
  const filename = [owner.kind === 'review' ? 'review' : 'video', randomUUID(), generateEntityId()].join('-') + '.mp4'
  const body = Buffer.from(JSON.stringify({ filename, bytes, expires: Date.now() + uploadLifetime * 1000 })).toString('base64url')
  const url = await getSignedUrl(storage.client, new PutObjectCommand({
    Bucket: storage.bucket,
    Key: stagingKey(storage, filename),
    ContentType: contentType,
    ContentLength: bytes,
  }), { expiresIn: uploadLifetime, signableHeaders: new Set(['content-type', 'content-length']) })
  return {
    url,
    headers: { 'content-type': contentType },
    receipt: body + '.' + sign(body, owner).toString('base64url'),
  }
}

function missing(error: unknown) {
  const failure = error as { $metadata?: { httpStatusCode?: number } } | undefined
  return failure?.$metadata?.httpStatusCode === 404
}

async function complete(storage: Storage, receipt: Receipt) {
  const { client, bucket, origin, prefix } = storage
  const key = prefix + receipt.filename
  const options = { abortSignal: AbortSignal.timeout(30_000) }
  const result = { url: origin + '/' + key, type: 'video' as const }
  try {
    const published = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), options)
    if (published.ContentLength !== receipt.bytes || published.ContentType !== contentType) {
      throw new UploadError(409, 'Uploaded video does not match the selected file.')
    }
    return result
  } catch (error) {
    if (!missing(error)) throw error
  }

  const staging = stagingKey(storage, receipt.filename)
  const object = await client.send(new GetObjectCommand({
    Bucket: bucket,
    Key: staging,
    Range: 'bytes=0-11',
  }), options).catch(error => {
    if (missing(error)) throw new UploadError(409, 'R2 has not received this video. Please upload it again.')
    throw error
  })
  if (!object.Body || !object.ETag || object.ContentLength !== 12 ||
      object.ContentRange !== 'bytes 0-11/' + receipt.bytes || object.ContentType !== contentType) {
    if (object.Body instanceof Readable) object.Body.destroy()
    throw new UploadError(409, 'Uploaded video does not match the selected file.')
  }
  const header = Buffer.from(await object.Body.transformToByteArray())
  const isMp4 = receipt.filename.startsWith('review-')
    ? reviewMediaType(header)?.type === 'video'
    : header.toString('ascii', 4, 8) === 'ftyp'
  if (!isMp4) throw new UploadError(400, 'Uploaded file is not an MP4 video.')

  // Publish inside R2. A still-valid browser URL can only write to the staging key.
  await client.send(new CopyObjectCommand({
    Bucket: bucket,
    Key: key,
    CopySource: '/' + bucket + '/' + staging,
    CopySourceIfMatch: object.ETag,
    MetadataDirective: 'REPLACE',
    ContentType: contentType,
  }), options)
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: staging }), options).catch(() => undefined)
  return result
}

export async function handleR2VideoUpload(body: unknown, owner: UploadOwner, res: MedusaResponse) {
  res.setHeader('Cache-Control', 'no-store')
  const data = body as { action?: unknown; bytes?: unknown; receipt?: unknown } | null
  let storage: Storage | undefined
  try {
    if (data?.action === 'prepare' && validBytes(data.bytes, owner)) {
      storage = openStorage()
      return res.json(await prepare(storage, data.bytes, owner))
    }
    if (data?.action === 'complete') {
      const receipt = readReceipt(data.receipt, owner)
      storage = openStorage()
      return res.json(await complete(storage, receipt))
    }
    throw new UploadError(400, 'Please select an MP4 within the upload size limit.')
  } catch (error) {
    if (error instanceof UploadError) return res.status(error.status).json({ message: error.message })
    return res.status(502).json({ message: 'R2 video upload could not be confirmed. Please try again.' })
  } finally {
    storage?.client.destroy()
  }
}

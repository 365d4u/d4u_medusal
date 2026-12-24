import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import type { MedusaResponse } from '@medusajs/framework/http'
import { generateEntityId } from '@medusajs/framework/utils'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import { validUploadDimensions, type UploadDimensions } from '../shared/contracts/media-upload'
import { publishedDimensions } from './media-dimensions'
import { reviewMediaType } from './cos-media'
import {
  alreadyPublished, discardInvalid, openStorage, presignPut, publish, storageStatus, UploadError, type Storage,
} from './r2-direct-upload'

type UploadOwner = { kind: 'review' | 'admin' | 'daily'; actorId: string }
  | { kind: 'category'; actorId: string; asset: string }
  | { kind: 'guest-store-review'; actorId: string; guestToken?: string }
type Receipt = { filename: string; bytes: number; expires: number }
const contentType = 'video/mp4'
const uploadLifetime = 15 * 60
const videoLimits = { review: 10 * 1024 ** 2, admin: 50 * 1024 ** 2 }
const filenamePattern = /^(review|video|daily-video|category)-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-[0-9A-HJKMNP-TV-Z]{26}\.mp4$/

function validBytes(bytes: unknown, owner: UploadOwner): bytes is number {
  return typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes >= 12 &&
    bytes <= (owner.kind === 'admin' || owner.kind === 'daily' || owner.kind === 'category' ? videoLimits.admin : videoLimits.review)
}

function sign(value: string, owner: UploadOwner): Buffer {
  const secret = process.env.COOKIE_SECRET
  if (!secret) throw new Error('Medusa cookie secret is required')
  const scope = owner.kind + ':' + owner.actorId + (owner.kind === 'category' ? ':' + owner.asset : '')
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

function stagingKey(storage: Storage, filename: string) {
  return storage.prefix + 'pending-video/' + filename
}

async function prepare(storage: Storage, bytes: number, owner: UploadOwner, lifetime: number) {
  const prefix = owner.kind === 'category' ? 'category' : owner.kind === 'admin' ? 'video'
    : owner.kind === 'daily' ? 'daily-video' : 'review'
  const filename = [prefix,randomUUID(),generateEntityId()].join('-') + '.mp4'
  const body = Buffer.from(JSON.stringify({ filename, bytes, expires: Date.now() + lifetime * 1000 })).toString('base64url')
  const url = await presignPut(storage, stagingKey(storage, filename), contentType, bytes, lifetime)
  return {
    url,
    headers: { 'content-type': contentType },
    receipt: body + '.' + sign(body, owner).toString('base64url'),
    ...(owner.kind === 'guest-store-review' ? { guest_token:owner.guestToken } : {}),
  }
}

async function complete(storage: Storage, receipt: Receipt, owner: UploadOwner, hint: UploadDimensions) {
  const { client, bucket, origin, prefix } = storage
  const key = prefix + (owner.kind === 'category'
    ? 'category-assets/' + owner.asset + '-' + receipt.filename.split('-').at(-1)
    : receipt.filename)
  const options = { abortSignal: AbortSignal.timeout(30_000) }
  const result = async () => ({ url: origin + '/' + key, type: 'video' as const, ...await publishedDimensions(storage,key,hint) })
  const staging = stagingKey(storage, receipt.filename)
  if (await alreadyPublished(storage, key, staging, contentType, receipt.bytes, options.abortSignal)) return result()

  let expectedTag: string | undefined
  if (owner.kind === 'category') {
    const head = await client.send(new HeadObjectCommand({Bucket:bucket,Key:staging}),options)
    if (!head.ETag || head.ContentLength !== receipt.bytes || head.ContentType !== contentType) {
      await discardInvalid(storage,staging)
      throw new UploadError(409,'Uploaded video does not match the selected file.')
    }
    expectedTag = head.ETag
  }
  const object = await client.send(new GetObjectCommand({
    ...(expectedTag && { IfMatch:expectedTag }),
    Bucket: bucket,
    Key: staging,
    Range: 'bytes=0-11',
  }), options).catch(error => {
    if (storageStatus(error) === 404) throw new UploadError(409, 'The video was not received. Please upload it again.')
    throw error
  })
  if (!object.Body || !object.ETag || (expectedTag && object.ETag !== expectedTag) || object.ContentLength !== 12 ||
      object.ContentRange !== 'bytes 0-11/' + receipt.bytes || object.ContentType !== contentType) {
    if (object.Body instanceof Readable) object.Body.destroy()
    await discardInvalid(storage, staging)
    throw new UploadError(409, 'Uploaded video does not match the selected file.')
  }
  const header = Buffer.from(await object.Body.transformToByteArray())
  const isMp4 = receipt.filename.startsWith('review-')
    ? reviewMediaType(header)?.type === 'video'
    : header.toString('latin1', 4, 8) === 'ftyp'
  if (!isMp4) {
    await discardInvalid(storage, staging)
    throw new UploadError(400, 'Uploaded file is not an MP4 video.')
  }

  await publish(storage, key, staging, contentType, object.ETag, options.abortSignal)
  return result()
}

export async function handleR2VideoUpload(body: unknown, owner: UploadOwner, res: MedusaResponse, format: 'native' | 'catalog' = 'native') {
  res.setHeader('Cache-Control', 'no-store')
  const data = body as UploadDimensions & { action?: unknown; bytes?: unknown; receipt?: unknown } | null
  let storage: Storage | undefined
  try {
    if (data && !validUploadDimensions(data)) throw new UploadError(400,'Invalid video dimensions')
    if (owner.kind === 'category' && !/^[a-z0-9-]{1,150}$/.test(owner.asset))
      throw new UploadError(400, 'Invalid category asset')
    if (owner.kind === 'guest-store-review' && data) {
      const allowed = data.action === 'prepare' ? ['action','bytes'] : ['action','receipt']
      if (Object.keys(data).some(key => !allowed.includes(key))) {
        throw new UploadError(400, 'Please select your video again.')
      }
    }
    if (data?.action === 'prepare' && validBytes(data.bytes, owner)) {
      storage = openStorage()
      const lifetime = format === 'catalog' ? 300 : uploadLifetime
      const signed = await prepare(storage, data.bytes, owner, lifetime)
      return res.json(format === 'catalog' ? {
        upload_url: signed.url, method: 'PUT', headers: signed.headers,
        upload_ticket: signed.receipt, expires_in_seconds: lifetime,
      } : signed)
    }
    if (data?.action === 'complete') {
      const receipt = readReceipt(data.receipt, owner)
      storage = openStorage()
      return res.json(await complete(storage, receipt, owner, data))
    }
    throw new UploadError(400, 'Please select an MP4 within the upload size limit.')
  } catch (error) {
    if (owner.kind === 'category' && (storageStatus(error) === 404 || storageStatus(error) === 412))
      return res.status(409).json({code:'UPLOAD_CONFLICT',message:'Video missing or changed. Please upload again.'})
    if (error instanceof UploadError) return res.status(error.status).json({ message: error.message })
    return res.status(502).json({ message: 'Video upload could not be confirmed. Please try again.' })
  } finally {
    storage?.client.destroy()
  }
}

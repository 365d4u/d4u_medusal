import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import type { MedusaResponse } from '@medusajs/framework/http'
import { generateEntityId } from '@medusajs/framework/utils'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import {
  imageUploadFilenameSlug, isImageUploadMimeType, isImageUploadSize,
  validateDirectImageUploadComplete, validateDirectImageUploadPrepare,
  type DirectImageUploadCompleteRequest, type DirectImageUploadCompleteResponse, type DirectImageUploadPrepareRequest,
  type DirectImageUploadPrepareResponse, type ImageUploadMimeType,
} from '../shared/contracts/media-upload'
import { publishedDimensions } from './media-dimensions'
import { imageHeaderType } from './cos-media'
import { reviewUploadAccess, type FeedbackRequest } from './feedback-access'
import {
  alreadyPublished, discardInvalid, openStorage, presignPut, publish, storageStatus, UploadError, type Storage,
} from './r2-direct-upload'

type Scope = 'admin-product' | 'store-review' | 'admin-daily'
type Owner = { scope: Scope; actor_id: string; guest?: true }
  | { scope: 'admin-category'; actor_id: string; asset: string; guest?: never }
type Ticket = Owner & {
  pending_key: string
  expected_content_type: ImageUploadMimeType
  expected_size_bytes: number
  filename_slug: string
  publication_id: string
  exp: number
}

const lifetime = 300
const extension = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/png': 'png' } as const

function signature(body: string) {
  const secret = process.env.COOKIE_SECRET
  if (!secret) throw new Error('Medusa cookie secret is required')
  return createHmac('sha256', secret).update('medusa-r2-image:v1:' + body).digest('base64url')
}

function invalidTicket() {
  return new UploadError(403, 'Please upload the image again.', 'INVALID_UPLOAD_TICKET')
}

function readTicket(request: DirectImageUploadCompleteRequest, owner: Owner): Ticket {
  const [body, mac] = request.upload_ticket.split('.')
  // Compare canonical base64url text, including the final padding bits.
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(signature(body)))) throw invalidTicket()
  const ticket = JSON.parse(Buffer.from(body, 'base64url').toString()) as Ticket
  if (ticket.scope !== owner.scope ||
      (owner.scope === 'admin-category' && ticket.filename_slug !== owner.asset) ||
      ticket.guest !== owner.guest || ticket.actor_id !== owner.actor_id ||
      !Number.isSafeInteger(ticket.exp) || ticket.exp <= Date.now() / 1000 ||
      !isImageUploadMimeType(ticket.expected_content_type) || !isImageUploadSize(ticket.expected_size_bytes) ||
      !/^[a-z0-9-]{1,150}$/.test(ticket.filename_slug) || !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(ticket.publication_id))
    throw invalidTicket()
  return ticket
}

async function prepare(storage: Storage, owner: Owner, request: DirectImageUploadPrepareRequest):
  Promise<DirectImageUploadPrepareResponse> {
  const { filename, content_type, content_length } = request
  const id = randomUUID()
  const pending = storage.prefix + 'pending-media/' + owner.scope + '-' + id + '.' + extension[content_type]
  const ticket: Ticket = {
    ...owner,
    pending_key: pending,
    expected_content_type: content_type,
    expected_size_bytes: content_length,
    filename_slug: owner.scope === 'admin-category' ? owner.asset : owner.scope === 'store-review' ? 'review-' + id :
      owner.scope === 'admin-daily' ? 'daily-' + id : imageUploadFilenameSlug(filename)!,
    publication_id: generateEntityId(),
    exp: Math.floor(Date.now() / 1000) + lifetime,
  }
  const body = Buffer.from(JSON.stringify(ticket)).toString('base64url')
  return {
    upload_url: await presignPut(storage, pending, content_type, content_length, lifetime),
    method: 'PUT',
    headers: { 'Content-Type': content_type },
    upload_ticket: body + '.' + signature(body),
    expires_in_seconds: lifetime,
  }
}

async function complete(storage: Storage, ticket: Ticket, hint: DirectImageUploadCompleteRequest): Promise<DirectImageUploadCompleteResponse> {
  const { pending_key: staging, expected_content_type: mime, expected_size_bytes: bytes } = ticket
  const { prefix, origin, client, bucket } = storage
  if (!staging.startsWith(prefix + 'pending-media/' + ticket.scope + '-')) throw invalidTicket()
  const directory = ticket.scope === 'admin-category' ? 'category-assets/' : ''
  const key = prefix + directory + ticket.filename_slug + '-' + ticket.publication_id + '.' + extension[mime]
  const result = async () => ({ url: origin + '/' + key, key, content_type: mime, size_bytes: bytes,
    ...await publishedDimensions(storage,key,hint) })
  const abortSignal = AbortSignal.timeout(30_000)
  if (await alreadyPublished(storage, key, staging, mime, bytes, abortSignal)) return result()

  const source = { Bucket: bucket, Key: staging }
  const invalid = async (): Promise<never> => {
    await discardInvalid(storage, staging)
    throw new UploadError(400, 'Uploaded file does not match the declared image.', 'INVALID_MEDIA_FILE')
  }
  const head = await client.send(new HeadObjectCommand(source), { abortSignal })
  if (!head.ETag || !isImageUploadSize(head.ContentLength) || head.ContentLength !== bytes ||
      head.ContentType !== mime) return invalid()

  // Bind the probe and the copy to the very same object observed by HEAD.
  const probe = await client.send(new GetObjectCommand({
    ...source, Range: 'bytes=0-31', IfMatch: head.ETag,
  }), { abortSignal })
  const length = Math.min(bytes, 32)
  if (!probe.Body || probe.ETag !== head.ETag || probe.ContentLength !== length ||
      probe.ContentRange !== 'bytes 0-' + (length - 1) + '/' + bytes) {
    // Never buffer an unbounded response if the origin ignored Range.
    if (probe.Body instanceof Readable) probe.Body.destroy()
    return invalid()
  }
  const header = Buffer.from(await probe.Body.transformToByteArray())
  if (header.length !== length || imageHeaderType(header) !== mime) return invalid()

  await publish(storage, key, staging, mime, head.ETag, abortSignal)
  return result()
}

export async function handleR2MediaUpload(req: FeedbackRequest, res: MedusaResponse,
  scope: Scope, action: 'prepare' | 'complete') {
  res.setHeader('Cache-Control', scope === 'admin-product' ? 'private, no-store' : 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  let owner: Owner
  let input = req.body
  let guestToken: string | undefined
  if (scope === 'store-review') {
    const access = await reviewUploadAccess(req,res,action)
    if (!access) return
    input = access.input
    owner = { scope, actor_id:access.actorId }
    if (access.kind === 'guest-store-review') {
      owner.guest = true
      guestToken = access.guestToken
    }
  } else {
    if (req.auth_context?.actor_type !== 'user' || !req.auth_context.actor_id?.trim())
      return res.status(401).json({ message: 'Administrator sign-in is required.' })
    owner = { scope, actor_id:req.auth_context.actor_id }
  }

  return directImageUpload(input, res, owner, action, guestToken)
}

export async function directImageUpload(input: unknown, res: MedusaResponse, owner: Owner,
  action: 'prepare' | 'complete', guestToken?: string) {
  let storage: Storage | undefined
  try {
    if (action === 'prepare') {
      const request = validateDirectImageUploadPrepare(input)
      if (!request || (owner.scope === 'admin-category' && (request.content_type === 'image/gif' || !/^[a-z0-9-]{1,150}$/.test(owner.asset)))) throw new UploadError(400, 'Please select a supported image up to 10 MiB.', 'INVALID_MEDIA_FILE')
      storage = openStorage()
      const result = await prepare(storage, owner, request)
      return res.json(guestToken ? { ...result, guest_token:guestToken } : result)
    }
    const request = validateDirectImageUploadComplete(input)
    if (!request) throw invalidTicket()
    const ticket = readTicket(request, owner)
    storage = openStorage()
    return res.json(await complete(storage, ticket, request))
  } catch (error) {
    if (error instanceof UploadError) return res.status(error.status).json({ code: error.code, message: error.message })
    if (storageStatus(error) === 404 || storageStatus(error) === 412) {
      return res.status(409).json({ code: 'UPLOAD_CONFLICT', message: 'Image missing or changed. Please upload again.' })
    }
    return res.status(502).json({ code: 'UPLOAD_FAILED', message: 'Image upload failed. Please try again.' })
  } finally {
    storage?.client.destroy()
  }
}

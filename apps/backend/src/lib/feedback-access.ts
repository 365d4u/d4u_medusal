import type { MedusaRequest, MedusaStoreRequest, MedusaResponse } from '@medusajs/framework/http'
import { createHash, randomBytes } from 'node:crypto'
import { AccountError } from '../modules/customer-account/errors'
import { accountIp, requestLimiter } from './account-rate-limit'

const limit = requestLimiter()
const newsletterLimit = requestLimiter()
const guestReviewLimit = requestLimiter()
const guestUploadLimit = requestLimiter()
const tenMinutes = 10 * 60_000
const hour = 60 * 60_000
const day = 24 * 60 * 60_000

function dailyLimit(value: string | undefined, fallback: number) {
  const n = Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : fallback
}

function rateLimited(error: unknown, res: MedusaResponse) {
  if (!(error instanceof AccountError) || error.status !== 429) throw error
  res.setHeader('Retry-After',String(error.retryAfter))
  res.status(429).json({ code: error.code, message: 'Too many submissions. Please wait and try again.' })
}

export async function allowNewsletter(req: MedusaRequest, res: MedusaResponse) {
  try {
    await newsletterLimit([['newsletter:'+accountIp(req),10,tenMinutes]])
    return true
  } catch (error) {
    rateLimited(error,res)
    return false
  }
}

export async function allowGuestReview(req: MedusaRequest, res: MedusaResponse, email: string) {
  const ip = accountIp(req)
  try {
    await guestReviewLimit([
      ['guest-review:ip:'+ip,3,tenMinutes],
      ['guest-review:ip-hour:'+ip,10,hour],
      ['guest-review:email:'+email,2,hour],
      ['guest-review:email-day:'+email,5,day],
    ])
    return true
  } catch (error) {
    rateLimited(error,res)
    return false
  }
}

export function storeReviewScope(body: unknown): body is Record<string,unknown> & {scope:'store_review'} {
  return !!body && typeof body === 'object' && !Array.isArray(body) &&
    !('type' in body || 'purpose' in body || 'product_id' in body || 'parent_id' in body) &&
    Object.hasOwn(body,'scope') && (body as Record<string,unknown>).scope === 'store_review'
}

export type FeedbackRequest = MedusaRequest & Pick<MedusaStoreRequest,'auth_context'>

// Store images and videos share both quotas and the same explicit guest gate.
// The random per-upload secret travels separately from the signed ticket.
export async function reviewUploadAccess(req: FeedbackRequest, res: MedusaResponse, action: 'prepare' | 'complete') {
  const body = req.body
  const scoped = storeReviewScope(body)
  if (req.auth_context || !scoped) {
    const actorId = await feedbackActor(req,res,action === 'prepare' ? 'media' : 'media-complete')
    if (!actorId) return
    if (scoped) {
      const { scope, ...input } = body
      return { kind:'review' as const, actorId, input }
    }
    return { kind:'review' as const, actorId, input:body }
  }
  const ip = accountIp(req)
  const prepare = action === 'prepare'
  const key = 'guest-review:media:'+action+':'
  try {
    await guestUploadLimit([
      [key+'short:'+ip,prepare ? 8 : 12,tenMinutes],
      [key+'hour:'+ip,prepare ? 16 : 24,hour],
      [key+'day:'+ip,prepare ? 32 : 48,day],
    ])
  } catch (error) {
    rateLimited(error,res)
    return
  }
  const { scope, guest_token, ...input } = body
  const token = prepare ? randomBytes(32).toString('base64url') : guest_token
  if ((prepare && guest_token !== undefined) || typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) {
    res.status(403).json({ code:'INVALID_UPLOAD_TICKET', message:'Please upload the file again.' })
    return
  }
  const actorId = createHash('sha256').update(JSON.stringify([scope,process.env.BUSINESS_ENVIRONMENT,ip,token])).digest('hex')
  return { kind:'guest-store-review' as const, actorId, input, guestToken:prepare ? token : undefined }
}

export function feedbackCustomer(req: Pick<MedusaStoreRequest,'auth_context'>, res: MedusaResponse) {
  const actor = req.auth_context
  if (actor?.actor_type !== 'customer' || !actor.actor_id?.trim()) {
    res.status(401).json({ message: 'Please sign in to submit a review or question.' })
    return
  }
  return actor.actor_id
}

export async function feedbackActor(req: FeedbackRequest, res: MedusaResponse,
  action: 'feedback' | 'media' | 'media-complete') {
  const id = feedbackCustomer(req, res)
  if (!id) return
  try {
    if (action === 'feedback') {
      await limit([['feedback:short:'+id,5,tenMinutes],['feedback:hour:'+id,15,60 * 60_000]])
    } else if (action === 'media') {
      // Charge image and video preparation together, atomically across all windows.
      await limit([
        ['feedback:media:'+id,25,tenMinutes],
        ['feedback:media-day:'+id,dailyLimit(process.env.REVIEW_MEDIA_CUSTOMER_DAILY_LIMIT,100),day],
        ['feedback:media-ip-day:'+accountIp(req),dailyLimit(process.env.REVIEW_MEDIA_IP_DAILY_LIMIT,200),day],
      ])
    } else {
      // Completing a prepared upload does not consume another daily slot.
      await limit([['feedback:media-complete:'+id,25,tenMinutes]])
    }
    return id
  } catch (error) {
    rateLimited(error,res)
  }
}

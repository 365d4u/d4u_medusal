import type { MedusaRequest, MedusaStoreRequest, MedusaResponse } from '@medusajs/framework/http'
import { AccountError } from '../modules/customer-account/errors'
import { accountIp, requestLimiter } from './account-rate-limit'

const limit = requestLimiter()
const newsletterLimit = requestLimiter()
const tenMinutes = 10 * 60_000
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

export function feedbackCustomer(req: Pick<MedusaStoreRequest,'auth_context'>, res: MedusaResponse) {
  const actor = req.auth_context
  if (actor?.actor_type !== 'customer' || !actor.actor_id?.trim()) {
    res.status(401).json({ message: 'Please sign in to submit a review or question.' })
    return
  }
  return actor.actor_id
}

export async function feedbackActor(req: MedusaRequest & Pick<MedusaStoreRequest,'auth_context'>, res: MedusaResponse,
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

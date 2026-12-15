import type { MedusaRequest, MedusaStoreRequest, MedusaResponse } from '@medusajs/framework/http'
import { AccountError } from '../modules/customer-account/errors'
import { accountIp, requestLimiter } from './account-rate-limit'

const limit = requestLimiter()
const newsletterLimit = requestLimiter()
const tenMinutes = 10 * 60_000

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

export async function feedbackActor(req: Pick<MedusaStoreRequest,'auth_context'>, res: MedusaResponse,
  action: 'feedback' | 'media' | 'video-complete') {
  const actor = req.auth_context
  if (actor?.actor_type !== 'customer' || !actor.actor_id?.trim()) {
    res.status(401).json({ message: 'Please sign in to submit a review or question.' })
    return
  }
  const id = actor.actor_id
  try {
    if (action === 'feedback') {
      await limit([['feedback:short:'+id,5,tenMinutes],['feedback:hour:'+id,15,60 * 60_000]])
    } else {
      // Binary uploads and video preparation share a quota. Finishing an
      // already prepared upload never consumes a second upload slot.
      await limit([['feedback:'+action+':'+id,25,tenMinutes]])
    }
    return id
  } catch (error) {
    rateLimited(error,res)
  }
}

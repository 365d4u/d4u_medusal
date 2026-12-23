import { CustomizationError } from '../modules/customization/store'
import { timingSafeEqual } from 'node:crypto'
import type { MedusaRequest, MedusaResponse, MedusaNextFunction } from '@medusajs/framework/http'
import { sha256 } from '../modules/payment-shared/security'
import { accountIp, requestLimiter } from './account-rate-limit'
import { AccountError } from '../modules/customer-account/errors'

export function progressAccess(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control','private, no-store')
  res.setHeader('Referrer-Policy','no-referrer')
  const secret = process.env.ORDER_PROGRESS_LINK_TOKEN
  if (!secret?.trim()) {
    res.status(503).json({code:'NOT_CONFIGURED'})
    return false
  }
  const supplied = req.get('x-order-progress-token')
  if (!supplied || !timingSafeEqual(Buffer.from(sha256(supplied)),Buffer.from(sha256(secret)))) {
    res.status(401).json({code:'UNAUTHORIZED'})
    return false
  }
  return true
}

// Neither rotating IPs nor rotating tokens bypasses both budgets.
const limit = requestLimiter()
export async function limitProgress(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const token = (req.body as {token?:unknown} | undefined)?.token
  const keys: [string,number][] = [['progress-ip:' + accountIp(req),30]]
  if (typeof token === 'string') keys.push(['progress-token:' + sha256(token),30])
  try {
    await limit(keys)
  } catch (error) {
    if (!(error instanceof AccountError) || error.status !== 429) return next(error)
    res.setHeader('Retry-After', String(error.retryAfter))
    res.status(429).json({code:'RATE_LIMITED'})
    return
  }
  next()
}

export function progressError(res:MedusaResponse,error:unknown) {
  if (error instanceof CustomizationError) return res.status(error.httpStatus).json({code:error.code})
  return res.status(503).json({code:'PROGRESS_UNAVAILABLE'})
}

import type { MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { customizationRuntime } from '../../../adapters/medusa-customization-acl'
import { paymentIp } from '../../../lib/client-ip'
import { requestLimiter } from '../../../lib/account-rate-limit'
import { AccountError } from '../../../modules/customer-account/errors'
import { CustomizationError } from '../../../modules/customization/store'
import { sha256 } from '../../../modules/payment-shared/security'
import { assertGuestDepositRequest, ContractValidationError } from '../../../shared/contracts'
import { issueSelfServeDeposit } from '../../../workflows/customization/self-serve-deposit'

export const AUTHENTICATE = false
const limit = requestLimiter()

export async function POST(req: MedusaStoreRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  try {
    // The storefront verifies Origin and exchanges its path-scoped cookie for
    // this one-purpose credential. Never interpret it as a customer session.
    const session = req.get('x-d4u-deposit-session')
    if (req.get('origin') || !session || !/^[A-Za-z0-9_-]{43}$/.test(session))
      return res.status(403).json({ code: 'FORBIDDEN' })
    const { email, ...request } = assertGuestDepositRequest(req.body, req.headers['idempotency-key'])
    await limit([
      ['guest-deposit:ip:' + (paymentIp(req) || 'unknown'), 30],
      ['guest-deposit:email:' + sha256(email), 10],
      ['guest-deposit:session:' + sha256(session), 12],
    ], 'guest-deposit:replay:' + sha256(JSON.stringify([session, request.idempotency_key, email, request])))
    const result = await issueSelfServeDeposit(customizationRuntime(req.scope), request, { email, session },
      req.publishable_key_context?.sales_channel_ids ?? [])
    return res.status(201).json(result)
  } catch (error) {
    if (error instanceof AccountError && error.status === 429) {
      res.setHeader('Retry-After', String(error.retryAfter ?? 60))
      return res.status(429).json({ code: 'RATE_LIMITED' })
    }
    if (error instanceof ContractValidationError)
      return res.status(error.httpStatus).json({ code: error.code })
    if (error instanceof CustomizationError && ['NOT_FOUND', 'CARD_EXPIRED', 'PAYMENT_CONFLICT'].includes(error.code))
      return res.status(error.httpStatus).json({ code: error.code })
    // Never expose account resolution (including ambiguous matches) or backend details.
    return res.status(503).json({ code: 'DEPOSIT_UNAVAILABLE' })
  }
}

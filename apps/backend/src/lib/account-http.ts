import type { AuthenticatedMedusaRequest, MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { accounts } from '../modules/customer-account/account'
import { AccountError } from '../modules/customer-account/errors'
import { limitPassword, requestLimiter } from './account-rate-limit'
import { AccountInputError, accountInvalidCredentials, liveChatOrderRequired, type AccountRateLimited } from '../shared/contracts'
export { accountLimiter, limitAccountIp, limitPassword } from './account-rate-limit'

export function accountError(res: MedusaResponse,error: AccountError) {
  if (error.code === liveChatOrderRequired.code) return res.status(403).json(liveChatOrderRequired)
  if (error.code === accountInvalidCredentials.code) return res.status(401).json(accountInvalidCredentials)
  if (error.status === 429) {
    const body: AccountRateLimited = {code:'RATE_LIMITED',retry_after_seconds:error.retryAfter ?? 60}
    res.setHeader('Retry-After',String(body.retry_after_seconds))
    return res.status(429).json(body)
  }
  return res.status(error.status).json({ code:error.code })
}

type Request = AuthenticatedMedusaRequest
type Service = ReturnType<typeof accounts>
export function accountEndpoint(fn: (service: Service, req: Request) => Promise<unknown>) {
  return async (req: Request, res: MedusaResponse) => {
    try { res.status(200).json(await fn(accounts(req.scope),req)) }
    catch (error) {
      if (error instanceof AccountInputError) return res.status(400).json({ code: 'INVALID_INPUT', message: error.message })
      if (error instanceof AccountError) return accountError(res,error)
      // Provider and database errors can contain identities, credentials or SQL parameters.
      const logger = req.scope?.resolve?.<{ error?: (message: string) => void }>('logger', {
        allowUnregistered: true,
      })
      if (typeof logger?.error === 'function') logger.error('Account request failed')
      else console.error('Account request failed')
      return res.status(500).json({ code: 'ACCOUNT_UNAVAILABLE' })
    }
  }
}

const depositLimit = requestLimiter()
export async function limitSelfServeDeposits(req: MedusaRequest, res: MedusaResponse, next: (error?: unknown) => void) {
  try {
    const customer = accountActor(req as Request)
    await depositLimit([['self-serve-deposit:' + customer, 30]])
    next()
  } catch (error) {
    if (!(error instanceof AccountError)) return next(error)
    accountError(res, error)
  }
}

function nativeLoginEmail(req: MedusaRequest) {
  const email = (req.body as { email?: unknown } | undefined)?.email ?? req.query.email
  return typeof email === 'string' ? email.trim().toLowerCase() : undefined
}

export async function limitNativePasswordByEmail(req: MedusaRequest, res: MedusaResponse, next: (error?: unknown) => void) {
  try {
    // The legacy storefront calls these providers over a shared loopback connection.
    await limitPassword(req,nativeLoginEmail(req),false)
    next()
  } catch (error) {
    if (!(error instanceof AccountError)) return next(error)
    accountError(res,error)
  }
}

export function rejectWordpressLogin(_req: MedusaRequest, res: MedusaResponse) {
  res.status(401).json(accountInvalidCredentials)
}

export function validateAccountAccess(nativeRefresh = false) {
  return async (req: import('@medusajs/framework/http').MedusaRequest, res: MedusaResponse, next: (error?: unknown) => void) => {
    const claims = (req as Request).auth_context
    try {
      if (claims?.actor_type === 'customer') await accounts(req.scope).checkAccess(claims,nativeRefresh)
      next()
    } catch (error) {
      if (error instanceof AccountError) { res.status(error.status).json({ code: error.code }); return }
      next(error)
    }
  }
}

export function accountActor(req: Request) {
  const actor = req.auth_context
  if (actor?.actor_type !== 'customer' || !actor.actor_id) throw new AccountError(401,'AUTH_REQUIRED')
  return actor.actor_id
}

import type { AuthenticatedMedusaRequest, MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { accounts } from '../modules/customer-account/account'
import { AccountError } from '../modules/customer-account/errors'
import { AccountInputError } from '../shared/contracts'

type Request = AuthenticatedMedusaRequest
type Service = ReturnType<typeof accounts>
export function accountEndpoint(fn: (service: Service, req: Request) => Promise<unknown>) {
  return async (req: Request, res: MedusaResponse) => {
    try { res.status(200).json(await fn(accounts(req.scope),req)) }
    catch (error) {
      if (error instanceof AccountInputError) return res.status(400).json({ code: 'INVALID_INPUT', message: error.message })
      if (error instanceof AccountError) {
        if (error.retryAfter) res.setHeader('Retry-After',String(error.retryAfter))
        return res.status(error.status).json({ code: error.code })
      }
      // Provider and database errors can contain identities, credentials or SQL parameters.
      req.scope.resolve('logger').error('Account request failed')
      return res.status(500).json({ code: 'ACCOUNT_UNAVAILABLE' })
    }
  }
}

function nativeLoginEmail(req: MedusaRequest) {
  const email = (req.body as { email?: unknown } | undefined)?.email ?? req.query.email
  return typeof email === 'string' ? email.trim().toLowerCase() : undefined
}

export function limitNativePasswordByEmail(req: MedusaRequest, res: MedusaResponse, next: (error?: unknown) => void) {
  try {
    // The legacy storefront calls these providers over a shared loopback connection.
    passwordLimit(passwordEmailKeys(nativeLoginEmail(req)))
    next()
  } catch (error) {
    if (!(error instanceof AccountError)) return next(error)
    res.setHeader('Retry-After',String(error.retryAfter))
    res.status(error.status).json({ code: error.code })
  }
}

export async function validateWordpressLogin(req: MedusaRequest, res: MedusaResponse, next: (error?: unknown) => void) {
  try {
    const email = nativeLoginEmail(req)
    if (email) await accounts(req.scope).checkWordpressLogin(email)
    next()
  } catch (error) {
    if (error instanceof AccountError) { res.status(error.status).json({code:error.code}); return }
    next(error)
  }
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

export function accountLimiter(maxKeys = 32_768, clock = Date.now) {
  const attempts = new Map<string,number>()
  let reset = 0
  return (keys: [string,number][]) => {
    const now = clock()
    if (now >= reset) { attempts.clear(); reset = now + 60_000 }
    const added = keys.filter(([key]) => !attempts.has(key)).length
    if (attempts.size + added > maxKeys || keys.some(([key,max]) => (attempts.get(key) ?? 0) >= max))
      throw new AccountError(429,'RATE_LIMITED',Math.ceil((reset-now)/1000))
    for (const [key] of keys) attempts.set(key,(attempts.get(key) ?? 0)+1)
  }
}
const otpLimit = accountLimiter()
const passwordLimit = accountLimiter()
export function otpIp(req: Request) {
  const ip = req.ip ?? 'unknown'
  otpLimit([[ip,30]])
  return ip
}
export function limitPassword(req: MedusaRequest,email?: string) {
  passwordLimit([['ip:' + (req.ip ?? 'unknown'),30],...passwordEmailKeys(email)])
}
function passwordEmailKeys(email?: string): [string,number][] {
  return email && email.length <= 254 ? [['email:' + email.trim().toLowerCase(),8]] : []
}

import { sha256 } from '../modules/payment-shared/security'
import { paymentIp } from './client-ip'
import type { RequestHandler } from 'express'

// Keep address counters separate so high credential churn cannot evict the shared IP ceiling.
export function paymentReturnLimiter(capacity = 32_768, clock = () => Date.now()): RequestHandler {
  const addresses = new Map<string,number>()
  const credentials = new Map<string,number>()
  let resetAt = 0
  function charge(map: Map<string,number>, key: string) {
    if (!map.has(key) && map.size >= capacity) map.delete(map.keys().next().value!)
    map.set(key, (map.get(key) ?? 0) + 1)
  }
  return (req, res, next) => {
    const now = clock()
    if (now >= resetAt) {
      addresses.clear()
      credentials.clear()
      resetAt = now + 60_000
    }
    const ip = paymentIp(req)
    // A route credential takes precedence over any extra request body fields.
    const token = req.params?.token ?? req.params?.cardToken ?? req.params?.ref ??
      req.body?.rt ?? req.body?.return_ref ?? req.body?.return_token ?? req.body?.attempt_ref
    const key = typeof token === 'string' && token.trim() ? sha256(token.trim()) : ''
    if ((key && (credentials.get(key) ?? 0) >= 30) ||
        ((ip || !key) && (addresses.get(ip) ?? 0) >= (key ? 600 : 60))) {
      res.setHeader('Retry-After', String(Math.ceil((resetAt - now) / 1000)))
      res.status(429).json({ code: 'RATE_LIMITED', message: 'Try again later' })
      return
    }
    if (key) charge(credentials, key)
    if (ip || !key) charge(addresses, ip)
    next()
  }
}
export const limitPaymentReturns = paymentReturnLimiter()

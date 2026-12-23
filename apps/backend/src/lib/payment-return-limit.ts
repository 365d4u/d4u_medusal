import { sha256 } from '../modules/payment-shared/security'
import type { RequestHandler } from 'express'

// Limit direct backend traffic as well as the shared Nginx invoice zone. Use the
// server's client address. Bound memory even if every request has a different ref.
const attempts = new Map<string, number>()
let resetAt = 0
export const limitPaymentReturns: RequestHandler = (req, res, next) => {
  const now = Date.now()
  if (now >= resetAt) { attempts.clear(); resetAt = now + 60_000 }
  const keys = ['ip:' + req.ip]
  if (typeof req.body?.rt === 'string') keys.push('rt:' + sha256(req.body.rt))
  if (typeof req.body?.return_ref === 'string') keys.push('ref:' + req.body.return_ref.slice(0, 64))
  if (keys.some(key => (attempts.get(key) ?? 0) >= 30 || (!attempts.has(key) && attempts.size >= 32_768))) {
    res.setHeader('Retry-After', String(Math.ceil((resetAt - now) / 1000)))
    res.status(429).json({ code: 'RATE_LIMITED', message: 'Try again later' })
    return
  }
  for (const key of keys) attempts.set(key, (attempts.get(key) ?? 0) + 1)
  next()
}

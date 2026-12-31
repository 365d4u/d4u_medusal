import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import express from 'express'
import { AccountError } from '../modules/customer-account/errors'
import { SMS_CONSENT_ERRORS } from '../shared/contracts'
import { accountIp, requestLimiter } from './account-rate-limit'

const limit = requestLimiter()
const parse = express.json({ limit: '8kb' })

export async function limitSmsConsentRequest(req: Parameters<typeof accountIp>[0]): Promise<void> {
  await limit([['sms-consent:' + accountIp(req), 5, 10 * 60_000]])
}

// Run after publishable-key authentication, before parsing, validation or the honeypot.
export async function readSmsConsent(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  try {
    await limitSmsConsentRequest(req)
  } catch (error) {
    if (!(error instanceof AccountError) || error.status !== 429) return next(error)
    res.setHeader('Retry-After', String(error.retryAfter))
    res.status(429).json({ code: 'RATE_LIMITED', message: SMS_CONSENT_ERRORS.RATE_LIMITED, retry_after_seconds: error.retryAfter })
    return
  }

  // A parser error can include a fragment of the submitted JSON. Never log or echo it.
  parse(req, res, error => {
    if (!error) return next()
    if (error.status === 413) {
      res.status(413).json({ code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds 8 KiB limit.' })
    } else {
      res.status(400).json({ code: 'INVALID_BODY', message: SMS_CONSENT_ERRORS.INVALID_BODY })
    }
  })
}

import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { customizationRuntime } from '../adapters/medusa-customization-acl'
import { CustomizationError, type Row } from '../modules/customization/store'
import { confirmCustomWebhook } from '../workflows/customization/intents'

export function customIntentNumber(value: unknown): value is string {
  return typeof value === 'string' && /^d4u_ci_[a-f0-9-]{36}$/.test(value)
}
export async function customPaymentWebhook(req: MedusaRequest, res: MedusaResponse, kind: 'paypal' | 'ocean', no: string, body: Row) {
  res.setHeader('Cache-Control','no-store')
  try {
    await confirmCustomWebhook(customizationRuntime(req.scope), kind, no, { body, headers: req.headers, raw:req.rawBody })
  } catch (error) {
    if (kind==='ocean') {
      if (error instanceof CustomizationError) {
        if (['PAYMENT_PENDING','PAYMENT_FAILED','UNALLOCATED_NEEDS_REFUND','CAPTURE_REFUNDED'].includes(error.code))
          return res.type('text/plain').send('receive-ok')
        if (['NOT_FOUND','UNVERIFIED_PAYMENT'].includes(error.code)) return res.status(400).send('notification-rejected')
      }
      console.warn(JSON.stringify({event:'ocean_card_webhook_retry'}))
      return res.status(500).send('confirmation-unavailable')
    }
    if (error instanceof CustomizationError && ['PAYMENT_FAILED','PAYMENT_PENDING'].includes(error.code))
      return res.type('text/plain').send('OK')
    if (!(error instanceof CustomizationError)) return res.status(503).json({ code: 'CONFIRMATION_UNAVAILABLE' })
    if (!['UNALLOCATED_NEEDS_REFUND','CAPTURE_REFUNDED'].includes(error.code)) {
      if (['NOT_FOUND','SESSION_NOT_READY','UNVERIFIED_PAYMENT'].includes(error.code))
        return res.status(422).json({ code: 'UNVERIFIED_PAYMENT' })
      return res.status(error.httpStatus).json({ code: 'CONFIRMATION_UNAVAILABLE' })
    }
  }
  return res.type('text/plain').send(kind === 'ocean' ? 'receive-ok' : 'OK')
}

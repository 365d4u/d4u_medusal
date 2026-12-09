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
    await confirmCustomWebhook(customizationRuntime(req.scope), kind, no, { body, headers: req.headers })
    return res.type('text/plain').send(kind === 'ocean' ? 'receive-ok' : 'OK')
  } catch (error) {
    if (error instanceof CustomizationError) return res.status(error.httpStatus).json({ code: error.code, message: error.message })
    return res.status(503).json({ code: 'CONFIRMATION_UNAVAILABLE' })
  }
}

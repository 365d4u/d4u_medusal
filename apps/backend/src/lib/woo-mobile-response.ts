import type { MedusaResponse } from '@medusajs/framework/http'
import { requireWooMobileEnabled, type MobileRequest } from './woo-mobile-auth'
import { WooError, wooError } from './woocommerce-contract'

/** Return Woo REST errors without exposing credentials, SQL or customer data. */
export function wooMobileRoute(handler: (req: MobileRequest, res: MedusaResponse) => Promise<unknown>) {
  return async (req: MobileRequest, res: MedusaResponse) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
    try {
      requireWooMobileEnabled()
      return await handler(req, res)
    } catch (error) {
      const failure = error instanceof WooError
        ? error
        : wooError('woocommerce_rest_error', 'The mobile request could not be completed.', 500)
      if (!(error instanceof WooError)) {
        try { req.scope?.resolve('logger')?.error('Woo mobile request failed (details withheld).') } catch { /* Preserve the Woo error contract. */ }
      }
      return res.status(failure.status).json({
        code: failure.code, message: failure.message, data: { status: failure.status },
      })
    }
  }
}

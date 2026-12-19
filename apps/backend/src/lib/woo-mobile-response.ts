import { WooError, wooError } from './woocommerce-contract'

/** Return Woo REST errors without exposing credentials, SQL or customer data. */
export function wooMobileRoute(handler: (req: any, res: any) => Promise<any> | any) {
  return async (req: any, res: any) => {
    res.setHeader('Cache-Control', 'private, no-store')
    try {
      if (process.env.WOO_MOBILE_ENABLED !== 'true') {
        throw wooError('rest_no_route', 'Woo mobile access is disabled.', 404)
      }
      return await handler(req, res)
    } catch (error) {
      const failure = error instanceof WooError
        ? error
        : wooError('woocommerce_rest_error', 'The mobile request could not be completed.', 500)
      if (!(error instanceof WooError)) {
        req.scope?.resolve('logger')?.error('Woo mobile request failed: ' + req.method + ' ' + req.path)
      }
      return res.status(failure.status).json({
        code: failure.code, message: failure.message, data: { status: failure.status },
      })
    }
  }
}

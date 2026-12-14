import { mobileSiteIndex } from '../../lib/woo-mobile-discovery'
import { wooMobileRoute } from '../../lib/woo-mobile-response'

export const GET = wooMobileRoute(async (_req, res) => {
  res.json(mobileSiteIndex())
})

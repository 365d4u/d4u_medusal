import { requireWooMobileStaff, wooMobileOrigin } from '../../../../../lib/woo-mobile-auth'
import { listWooMobileProducts } from '../../../../../lib/woo-mobile-products'
import { wooMobileRoute } from '../../../../../lib/woo-mobile-response'

export const GET = wooMobileRoute(async (req,res) => {
  await requireWooMobileStaff(req,'read')
  const result=await listWooMobileProducts(req.scope,req.query || {},wooMobileOrigin())
  res.setHeader('X-WP-Total',String(result.total))
  res.setHeader('X-WP-TotalPages',String(result.pages))
  return res.json(result.products)
})

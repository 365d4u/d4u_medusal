import { requireWooMobileStaff, wooMobileReadOwner } from '../../../../../../../lib/woo-mobile-auth'
import { WooMobileOrders } from '../../../../../../../lib/woo-mobile-orders'
import { wooMobileRoute } from '../../../../../../../lib/woo-mobile-response'

export const GET = wooMobileRoute(async (req, res) => {
  const staff = await requireWooMobileStaff(req, 'read')
  const notes = await new WooMobileOrders(req.scope).notes(staff.id, String(req.params.id), wooMobileReadOwner(staff))
  return res.json(notes)
})

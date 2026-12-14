import { requireWooMobileStaff } from '../../../../../../lib/woo-mobile-auth'
import { mobileAdminSettings } from '../../../../../../lib/woo-mobile-dashboard-settings'
import { wooMobileRoute } from '../../../../../../lib/woo-mobile-response'

export const GET = wooMobileRoute(async (req, res) => {
  await requireWooMobileStaff(req, 'read')
  return res.json(mobileAdminSettings)
})

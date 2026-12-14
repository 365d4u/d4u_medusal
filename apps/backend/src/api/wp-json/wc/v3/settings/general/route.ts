import { requireWooMobileStaff } from '../../../../../../lib/woo-mobile-auth'
import { mobileGeneralSettings } from '../../../../../../lib/woo-mobile-discovery'
import { wooMobileRoute } from '../../../../../../lib/woo-mobile-response'

export const GET = wooMobileRoute(async (req, res) => {
  await requireWooMobileStaff(req, 'read')
  res.json(mobileGeneralSettings)
})

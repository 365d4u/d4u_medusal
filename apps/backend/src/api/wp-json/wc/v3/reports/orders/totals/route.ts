import { database } from '../../../../../../../modules/payment-shared/security'
import { requireWooMobileStaff, wooMobileReadOwner } from '../../../../../../../lib/woo-mobile-auth'
import { wooMobileRoute } from '../../../../../../../lib/woo-mobile-response'
import { wooOrdersCTE } from '../../../../../../../lib/woocommerce-repository'

const statusNames = {
  pending: 'Pending payment', processing: 'Processing', 'on-hold': 'On hold',
  completed: 'Completed', cancelled: 'Cancelled', refunded: 'Refunded', failed: 'Failed', paid: 'Paid',
}

export const GET = wooMobileRoute(async (req, res) => {
  const staff = await requireWooMobileStaff(req, 'read')
  const { rows } = await database(process.env.DATABASE_URL!).query(wooOrdersCTE + `
    SELECT status, count(*)::int AS total FROM orders
    WHERE $1::text IS NULL OR (source = 'medusa' AND COALESCE(metadata->>'woo_mobile_staff_id',metadata->>'invoice_created_by') = $1)
    GROUP BY status`, [wooMobileReadOwner(staff) ?? null])
  const totals = new Map(rows.map(row => [row.status, row.total]))
  res.json(Object.entries(statusNames).map(([slug, name]) => ({ slug, name, total: totals.get(slug) ?? 0 })))
})

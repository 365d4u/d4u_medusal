import { queryWithWooOrdersCTE } from '../../lib/woocommerce-repository'
import { database } from '../../modules/payment-shared/security'
import { requireWooMobileStaff, wooMobileOrigin, wooMobileReadOwner } from './auth'
import { mobileAdminSetting, mobileAdminSettings, mobileOnboardingGroups } from './dashboard-settings'
import { mobileGeneralSettings, mobileSiteIndex, mobileSystemStatus, mobileXmlRpc } from './discovery'
import { readMobileOrderNotes } from './order-draft-reads'
import { listWooMobileProducts } from './products'
import { wooMobileRoute } from './response'

export const xmlRpcMethodNotAllowed = wooMobileRoute(async (_req, res) => {
  res.setHeader('Allow', 'POST')
  res.status(405).type('text/plain').send('XML-RPC server accepts POST requests only.')
})

export const handleXmlRpc = wooMobileRoute(async (req, res) => {
  const response = await mobileXmlRpc(req.body, (username, password) => {
    const authorization = 'Basic ' + Buffer.from(username + ':' + password).toString('base64')
    return requireWooMobileStaff({ headers: { authorization } }, 'read')
  })
  res.type('text/xml').send(response)
})

export const siteIndex = wooMobileRoute(async (_req, res) => {
  res.json(mobileSiteIndex())
})

export const onboardingTasks = wooMobileRoute(async (req, res) => {
  await requireWooMobileStaff(req, 'read')
  return res.json(mobileOnboardingGroups)
})

export const orderNotes = wooMobileRoute(async (req, res) => {
  const staff = await requireWooMobileStaff(req, 'read')
  const notes = await readMobileOrderNotes(staff.id, String(req.params.id), wooMobileReadOwner(staff))
  return res.json(notes)
})

export const listProducts = wooMobileRoute(async (req,res) => {
  await requireWooMobileStaff(req,'read')
  const result=await listWooMobileProducts(req.scope,req.query || {},wooMobileOrigin())
  res.setHeader('X-WP-Total',String(result.total))
  res.setHeader('X-WP-TotalPages',String(result.pages))
  return res.json(result.products)
})

const statusNames = {
  pending: 'Pending payment', processing: 'Processing', 'on-hold': 'On hold',
  completed: 'Completed', cancelled: 'Cancelled', refunded: 'Refunded', failed: 'Failed', paid: 'Paid',
}

export const orderTotals = wooMobileRoute(async (req, res) => {
  const staff = await requireWooMobileStaff(req, 'read')
  const { rows } = await queryWithWooOrdersCTE(database(process.env.DATABASE_URL!), cte => cte + `
    SELECT status, count(*)::int AS total FROM orders
    WHERE $1::text IS NULL OR (source = 'medusa' AND COALESCE(metadata->>'woo_mobile_staff_id',metadata->>'invoice_created_by') = $1)
    GROUP BY status`, [wooMobileReadOwner(staff) ?? null])
  const totals = new Map(rows.map(row => [row.status, row.total]))
  res.json(Object.entries(statusNames).map(([slug, name]) => ({ slug, name, total: totals.get(slug) ?? 0 })))
})

export const generalSettings = wooMobileRoute(async (req, res) => {
  await requireWooMobileStaff(req, 'read')
  res.json(mobileGeneralSettings)
})

export const adminSettings = wooMobileRoute(async (req, res) => {
  await requireWooMobileStaff(req, 'read')
  return res.json(mobileAdminSettings)
})

export const adminSetting = wooMobileRoute(async (req, res) => {
  await requireWooMobileStaff(req, 'read')
  return res.json(mobileAdminSetting(req.params.id))
})

export const systemStatus = wooMobileRoute(async (req, res) => {
  await requireWooMobileStaff(req, 'read')
  res.json(mobileSystemStatus())
})

import { requireWooMobileStaff } from './auth'
import { mobileOrderResponse } from './order-response'
import { createWooMobileOrder, discardWooMobileOrderDraft, updateWooMobileOrder } from './orders'
import { wooMobileRoute } from './response'

export { readWooOrders } from './order-read-routes'

export const createMobileOrder = wooMobileRoute(async (req, res) => {
  const staff = await requireWooMobileStaff(req, 'create')
  const order = await createWooMobileOrder(req.scope, staff.id, req.body, req.headers['idempotency-key'])
  return res.status(201).json(mobileOrderResponse(order))
})

export const saveMobileDraft = wooMobileRoute(async (req, res) => {
  const staff = await requireWooMobileStaff(req, 'create')
  return res.json(mobileOrderResponse(await updateWooMobileOrder(req.scope, staff.id, String(req.params.id), req.body)))
})

export const discardMobileDraft = wooMobileRoute(async (req, res) => {
  const staff = await requireWooMobileStaff(req, 'create')
  return res.json(await discardWooMobileOrderDraft(req.scope, staff.id, String(req.params.id)))
})

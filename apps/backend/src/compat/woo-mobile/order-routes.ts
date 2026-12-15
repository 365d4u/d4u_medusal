import { authenticateWoo, listOptions, positiveId, WooError, wooError, wooStatuses, wpDate } from '../../lib/woocommerce-contract'
import { wooHandler } from '../../lib/woocommerce-http'
import { WooRepository } from '../../lib/woocommerce-repository'
import { requireWooMobileStaff, wooMobileReadOwner } from './auth'
import { mobileOrderDates, mobileOrderSearchOptions, orderSearchPredicate } from './order-search'
import { mobileOrderResponse } from './order-response'
import { createWooMobileOrder, discardWooMobileOrderDraft, getWooMobileOrderDraft, updateWooMobileOrder } from './orders'
import { wooMobileRoute } from './response'

// Existing consumers use configured service keys and retain their original read contract.
export function readWooOrders(action: 'list' | 'detail') {
  const legacyRead = wooHandler(action)
  const mobileRead = wooMobileRoute(async (req, res) => {
    const staff = await requireWooMobileStaff(req, 'read')
    const repo = new WooRepository(req.scope)
    if (action === 'detail') {
      const id = String(req.params.id)
      if (!positiveId(id)) throw wooError('woocommerce_rest_shop_order_invalid_id', 'Invalid ID.', 404)
      const draft = await getWooMobileOrderDraft(req.scope, staff.id, id)
      const fields = req.query?._fields
      if (draft) return res.json(mobileOrderResponse(draft,fields))
      const owner = wooMobileReadOwner(staff)
      if (fields === 'date_modified_gmt') {
        const [row] = await repo.summaries([id],owner)
        if (!row) throw wooError('woocommerce_rest_shop_order_invalid_id','Invalid ID.',404)
        return res.json({date_modified_gmt:wpDate(row.updated_at)})
      }
      return res.json(mobileOrderResponse((await repo.detail(id,owner)).order,fields))
    }
    const query = req.query || {}
    const status = String(query.status ?? 'any')
    const {zone,modifiedAfter} = mobileOrderDates(query,process.env.WOO_COMPAT_TIMEZONE || 'UTC')
    const options = listOptions({ ...query, status: 'any' },zone)
    if (status !== 'any' && !status.split(',').every(s => wooStatuses.includes(s) || s === 'auto-draft' || s === 'paid')) {
      throw wooError('rest_invalid_param', 'Invalid order status.')
    }
    const { search, ...filters } = mobileOrderSearchOptions(query)
    const result = await repo.list({ ...options, ...filters, modifiedAfter, status }, wooMobileReadOwner(staff), {
      term: search, predicate: orderSearchPredicate,
    })
    res.setHeader('X-WP-Total', String(result.total))
    res.setHeader('X-WP-TotalPages', String(result.pages))
    return res.json(result.orders.map(order => mobileOrderResponse(order,query._fields)))
  })
  return async (req: any, res: any) => {
    if (process.env.WOO_MOBILE_ENABLED !== 'true' || !req.headers?.authorization) return legacyRead(req, res)
    try {
      authenticateWoo(req.headers, req.query || {})
    } catch (error) {
      if (error instanceof WooError) return mobileRead(req, res)
      throw error
    }
    return legacyRead(req, res)
  }
}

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

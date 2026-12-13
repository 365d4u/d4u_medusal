import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { customizationRuntime } from '../adapters/medusa-customization-acl'
import type { OrderAccess } from '../adapters/order-center-query'
import { ContractValidationError, ORDER_FILTERS, parseOrderId, parseOrderQuery } from '../shared/contracts'
import { readOrderCenter } from '../modules/customization/order-center'
import { crmPrincipal } from './crm-integration-auth'
import { currentStaffGrant, financeGrant, type StaffGrant } from './staff-access'

type Request = AuthenticatedMedusaRequest & { staff_grant?: StaffGrant }
type Area = 'store' | 'admin'

async function orderAccess(req: Request, area: Area): Promise<OrderAccess> {
  if (crmPrincipal(req) || req.headers?.['x-d4u-integration-key'] !== undefined)
    throw new ContractValidationError('ORDER_ACCESS_DENIED', 'Order access denied')
  const ctx = req.auth_context
  if (!ctx?.actor_id?.trim() || ctx.actor_type !== (area === 'admin' ? 'user' : 'customer'))
    throw new ContractValidationError('ORDER_SIGN_IN_REQUIRED', 'Sign-in required')
  if (area === 'store') return { customerId: ctx.actor_id, kinds: [...ORDER_FILTERS.order_kind], finance: false }

  const grant = req.staff_grant ?? await currentStaffGrant(ctx.actor_id)
  const pages = { standard: 'orders', invoice: 'invoices', custom: 'custom-orders' }
  const kinds = ORDER_FILTERS.order_kind.filter(kind => grant?.super_admin === true || grant?.pages.includes(pages[kind]))
  if (grant?.enabled !== true || !kinds.length)
    throw new ContractValidationError('ORDER_ACCESS_DENIED', 'Order access denied')
  return { customerId: null, kinds, finance: financeGrant(grant) }
}

export function orderCenterEndpoint(area: Area, mode: 'list' | 'detail') {
  return async (req: Request, res: MedusaResponse) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    try {
      const access = await orderAccess(req, area)
      const id = mode === 'detail' ? parseOrderId(req.params.id) : undefined
      if (mode === 'detail' && Object.keys(req.query).length)
        throw new ContractValidationError('INVALID_ORDER_QUERY', 'Expected an order ID only')
      const query = parseOrderQuery(req.query)
      const { reader } = customizationRuntime(req.scope)
      const result = await readOrderCenter(reader, access, query, id)
      return res.status(200).json(result)
    } catch (error) {
      // Never fall back to a second ledger or reveal driver errors, policy data or customer IDs.
      const failure = error instanceof ContractValidationError
        && ['INVALID_ORDER_QUERY','ORDER_SIGN_IN_REQUIRED','ORDER_ACCESS_DENIED','ORDER_NOT_FOUND'].includes(error.code)
        ? error : new ContractValidationError('ORDER_SOURCE_UNAVAILABLE', 'Orders require reconciliation')
      return res.status(failure.httpStatus).json({ code: failure.code, message: failure.message })
    }
  }
}

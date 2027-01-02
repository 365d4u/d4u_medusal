import { sharedPool } from '../db/pool'
import { pgCustomizationRuntime } from '../adapters/pg-customization-acl'
import type { OrderAccess } from '../adapters/order-center-query'
import { readOrderCenter, readStaffOrderWindow } from '../modules/customization/order-center'
import { replayOrderEvent } from '../modules/customization/order-delivery'
import { UnpaidShippingBills } from '../modules/customization/shipping-guard'
import { CustomizationError } from '../modules/customization/store'
import { AUTOMATIC_PSP_REFUND_DISABLED } from '../modules/payment-shared/refund-guard'
import {
  ContractValidationError,
  ORDER_FILTERS,
  parseOrderId,
  parseOrderQuery,
} from '../shared/contracts'
import { crmPrincipal } from './crm-integration-auth'
import { denyTransition, FlowTransitionError } from './flow-transition-guards'
import {
  authorizedOrderKinds,
  currentStaffGrant,
  financeGrant,
  type StaffGrant,
} from './staff-access'

export type OrderCenterArea = 'store' | 'admin'

export type OrderCenterHttpRequest = {
  headers: Record<string, any>
  params: Record<string, any>
  query: Record<string, any>
  body?: unknown
  auth_context?: { actor_id?: string; actor_type?: string }
  staff_grant?: StaffGrant | null
}

export type OrderCenterHttpResponse = {
  setHeader(name: string, value: string | string[]): unknown
  status(code: number): { json(body: unknown): unknown }
}

export async function orderAccessPg(
  req: OrderCenterHttpRequest,
  area: OrderCenterArea,
  replay = false,
): Promise<OrderAccess> {
  if (crmPrincipal(req as any) || req.headers?.['x-d4u-integration-key'] !== undefined)
    throw new ContractValidationError('ORDER_ACCESS_DENIED', 'Order access denied')
  const ctx = req.auth_context
  if (!ctx?.actor_id?.trim() || ctx.actor_type !== (area === 'admin' ? 'user' : 'customer'))
    throw new ContractValidationError('ORDER_SIGN_IN_REQUIRED', 'Sign-in required')
  if (area === 'store')
    return { customerId: ctx.actor_id, kinds: [...ORDER_FILTERS.order_kind], finance: false }

  const grant = req.staff_grant ?? (await currentStaffGrant(ctx.actor_id))
  const kinds = authorizedOrderKinds(grant)
  if (grant?.enabled !== true || (!kinds.length && !(replay && grant.custom_order_role === 'admin')))
    throw new ContractValidationError('ORDER_ACCESS_DENIED', 'Order access denied')
  req.staff_grant = grant
  return {
    customerId: null,
    kinds,
    finance: financeGrant(grant),
    manage: kinds.includes('custom'),
    nativeFulfillment: kinds.includes('standard'),
    nativeAdmin: grant.super_admin === true,
  }
}

export function pgOrderCenterEndpoint(
  area: OrderCenterArea,
  mode: 'list' | 'detail' | 'replay',
) {
  return async (req: OrderCenterHttpRequest, res: OrderCenterHttpResponse) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    try {
      const access = await orderAccessPg(req, area, mode === 'replay')
      const rt = pgCustomizationRuntime({ pool: sharedPool() })
      if (mode === 'replay') {
        if (
          area !== 'admin' ||
          (!access.nativeAdmin && req.staff_grant?.custom_order_role !== 'admin')
        )
          throw new ContractValidationError('ORDER_ACCESS_DENIED', 'Order access denied')
        const replay = await replayOrderEvent(
          rt,
          req.auth_context!.actor_id!,
          req.body as Record<string, unknown>,
        )
        return res.status(202).json(replay)
      }
      const id = mode === 'detail' ? parseOrderId(req.params.id) : undefined
      if (mode === 'detail' && Object.keys(req.query).length)
        throw new ContractValidationError('INVALID_ORDER_QUERY', 'Expected an order ID only')
      const windowOnly = area === 'admin' && mode === 'list' && req.query.view === 'page'
      const input = { ...req.query }
      if (windowOnly) delete input.view
      const query = parseOrderQuery(input)
      const readAccess = area === 'admin' && !access.manage ? { ...access, readSelfServe: true } : access
      const result = windowOnly
        ? await readStaffOrderWindow(rt.reader, readAccess, query)
        : await readOrderCenter(rt.reader, readAccess, query, id)
      return res.status(200).json(result)
    } catch (error) {
      if (error instanceof CustomizationError && error.code === AUTOMATIC_PSP_REFUND_DISABLED)
        return res.status(403).json({ code: error.code, message: error.message })
      if (error instanceof FlowTransitionError) return denyTransition(req as any, res as any, error.reason)
      if (error instanceof UnpaidShippingBills) return res.status(409).json(error.response())
      if (
        mode === 'replay' &&
        (error instanceof ContractValidationError || error instanceof CustomizationError) &&
        ![
          'INVALID_ORDER_QUERY',
          'INVALID_ORDER_ACTION',
          'ORDER_SIGN_IN_REQUIRED',
          'ORDER_ACCESS_DENIED',
          'ORDER_NOT_FOUND',
          'ORDER_ACTION_PENDING',
          'ORDER_VERSION_CONFLICT',
        ].includes(error.code) &&
        error.httpStatus < 500
      ) {
        const status = error.httpStatus === 403 ? 403 : error.httpStatus === 404 ? 404 : 409
        const code =
          status === 403
            ? 'ORDER_ACCESS_DENIED'
            : status === 404
              ? 'ORDER_NOT_FOUND'
              : 'ORDER_ACTION_CONFLICT'
        return res.status(status).json({ code, message: 'Order operation unavailable' })
      }
      const failure =
        error instanceof ContractValidationError &&
        [
          'INVALID_ORDER_QUERY',
          'ORDER_SIGN_IN_REQUIRED',
          'ORDER_ACCESS_DENIED',
          'ORDER_NOT_FOUND',
          'INVALID_ORDER_ACTION',
          'ORDER_ACTION_PENDING',
          'ORDER_VERSION_CONFLICT',
        ].includes(error.code)
          ? error
          : new ContractValidationError('ORDER_SOURCE_UNAVAILABLE', 'Orders require reconciliation')
      return res.status(failure.httpStatus).json({ code: failure.code, message: failure.message })
    }
  }
}

import { AUTOMATIC_PSP_REFUND_DISABLED } from '../modules/payment-shared/refund-guard'
import { denyTransition, FlowTransitionError } from './flow-transition-guards'
import { UnpaidShippingBills } from '../modules/customization/shipping-guard'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { customizationRuntime } from '../adapters/medusa-customization-acl'
import type { OrderAccess } from '../adapters/order-center-query'
import { ContractValidationError, ORDER_FILTERS, parseOrderId, parseOrderQuery } from '../shared/contracts'
import { replayOrderEvent } from '../modules/customization/order-delivery'
import { readOrderCenter, readStaffOrderWindow } from '../modules/customization/order-center'
import { executeOrderCommand, nativeFulfillmentAction } from '../workflows/order-center'
import { CustomizationError, type Actor } from '../modules/customization/store'
import { crmPrincipal } from './crm-integration-auth'
import { authorizedOrderKinds, currentStaffGrant, financeGrant, type StaffGrant } from './staff-access'

type Request = AuthenticatedMedusaRequest & { staff_grant?: StaffGrant }
type Area = 'store' | 'admin'

export async function orderAccess(req: Request, area: Area, replay=false): Promise<OrderAccess> {
  if (crmPrincipal(req) || req.headers?.['x-d4u-integration-key'] !== undefined)
    throw new ContractValidationError('ORDER_ACCESS_DENIED', 'Order access denied')
  const ctx = req.auth_context
  if (!ctx?.actor_id?.trim() || ctx.actor_type !== (area === 'admin' ? 'user' : 'customer'))
    throw new ContractValidationError('ORDER_SIGN_IN_REQUIRED', 'Sign-in required')
  if (area === 'store') return { customerId: ctx.actor_id, kinds: [...ORDER_FILTERS.order_kind], finance: false }

  const grant = req.staff_grant ?? await currentStaffGrant(ctx.actor_id)
  const kinds = authorizedOrderKinds(grant)
  if (grant?.enabled !== true || (!kinds.length && !(replay && grant.custom_order_role==='admin')))
    throw new ContractValidationError('ORDER_ACCESS_DENIED', 'Order access denied')
  req.staff_grant=grant
  return {customerId:null,kinds,finance:financeGrant(grant),manage:kinds.includes('custom'),nativeFulfillment:kinds.includes('standard'),nativeAdmin:grant.super_admin===true}
}

export function orderCenterEndpoint(area: Area, mode: 'list' | 'detail' | 'action' | 'replay') {
  return async (req: Request, res: MedusaResponse) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    try {
      const access = await orderAccess(req, area, mode==='replay')
      if (mode==='replay') {
        if (area!=='admin' || (!access.nativeAdmin && req.staff_grant?.custom_order_role!=='admin')) throw new ContractValidationError('ORDER_ACCESS_DENIED','Order access denied')
        const replay=await replayOrderEvent(customizationRuntime(req.scope),req.auth_context.actor_id,req.body as Record<string,unknown>)
        return res.status(202).json(replay)
      }
      if (mode==='action') {
        if (area==='admin' && !access.manage &&
            !(access.nativeFulfillment && nativeFulfillmentAction((req.body as { action?: unknown })?.action)))
          throw new ContractValidationError('ORDER_ACCESS_DENIED','Order access denied')
        if (Object.keys(req.query).length) throw new ContractValidationError('INVALID_ORDER_ACTION','Unexpected query')
        const grant=req.staff_grant
        const actor: Actor=area==='store' ? {type:'customer',id:access.customerId!}
          : {type:'staff',id:req.auth_context.actor_id,is_superadmin:grant?.super_admin===true,can_supervise:grant?.can_supervise,
            role:grant?.super_admin?'admin':grant?.custom_order_role??'staff'}
        const result=await executeOrderCommand(customizationRuntime(req.scope),req.scope,actor,access,req.params.id,req.body,req.ip)
        return res.status(result.status==='pending'?202:200).json({receipt:result})
      }
      const id = mode === 'detail' ? parseOrderId(req.params.id) : undefined
      if (mode === 'detail' && Object.keys(req.query).length)
        throw new ContractValidationError('INVALID_ORDER_QUERY', 'Expected an order ID only')
      const windowOnly = area === 'admin' && mode === 'list' && req.query.view === 'page'
      const input = { ...req.query }
      if (windowOnly) delete input.view
      const query = parseOrderQuery(input)
      const { reader } = customizationRuntime(req.scope)
      // This additional scope is only passed to reads. Commands retain their original kinds.
      const readAccess = area==='admin' && !access.manage ? {...access,readSelfServe:true} : access
      const result = windowOnly
        ? await readStaffOrderWindow(reader, readAccess, query)
        : await readOrderCenter(reader, readAccess, query, id)
      return res.status(200).json(result)
    } catch (error) {
      if (error instanceof CustomizationError && error.code===AUTOMATIC_PSP_REFUND_DISABLED)
        return res.status(403).json({code:error.code,message:error.message})
      if (error instanceof FlowTransitionError) return denyTransition(req,res,error.reason)
      if (error instanceof UnpaidShippingBills) return res.status(409).json(error.response())
      // Never fall back to a second ledger or reveal driver errors, policy data or customer IDs.
      if ((mode==='action' || mode==='replay') && (error instanceof ContractValidationError || error instanceof CustomizationError)
          && !['INVALID_ORDER_QUERY','INVALID_ORDER_ACTION','ORDER_SIGN_IN_REQUIRED','ORDER_ACCESS_DENIED','ORDER_NOT_FOUND',
            'ORDER_ACTION_PENDING','ORDER_VERSION_CONFLICT'].includes(error.code) && error.httpStatus<500) {
        const status=error.httpStatus===403 ? 403 : error.httpStatus===404 ? 404 : 409
        const code=status===403?'ORDER_ACCESS_DENIED':status===404?'ORDER_NOT_FOUND':'ORDER_ACTION_CONFLICT'
        return res.status(status).json({code,message:'Order operation unavailable'})
      }
      const failure = error instanceof ContractValidationError
        && ['INVALID_ORDER_QUERY','ORDER_SIGN_IN_REQUIRED','ORDER_ACCESS_DENIED','ORDER_NOT_FOUND',
          'INVALID_ORDER_ACTION','ORDER_ACTION_PENDING','ORDER_VERSION_CONFLICT'].includes(error.code)
        ? error : new ContractValidationError('ORDER_SOURCE_UNAVAILABLE', 'Orders require reconciliation')
      return res.status(failure.httpStatus).json({ code: failure.code, message: failure.message })
    }
  }
}

import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { customizationRuntime } from '../adapters/medusa-customization-acl'
import { requireCustomOrderAdminMutations } from './flow-transition-guards'
import type { StaffGrant } from './staff-access'
import {
  cancelCard,
  captureCardIntent,
  capturePublicIntent,
  cardDetail,
  cardSessionFields,
  customerPayment,
  detail,
  endpointWithRuntime,
  issueCard,
  list,
  paymentFields,
  policies,
  sessionFields,
  workbenchContext,
  type Access,
  type Execute,
} from './customization-http-core'

export {
  cancelCard,
  captureCardIntent,
  capturePublicIntent,
  cardDetail,
  cardSessionFields,
  customerPayment,
  detail,
  issueCard,
  list,
  policies,
  sessionFields,
  workbenchContext,
}

type Request = AuthenticatedMedusaRequest & { staff_grant?: StaffGrant }

export function endpoint(access: Access, execute: Execute, status = 200, acceptedFields = paymentFields) {
  const handler = endpointWithRuntime(
    req => customizationRuntime(req.scope as any),
    access,
    execute,
    status,
    acceptedFields,
  )
  return (req: Request, res: MedusaResponse) => handler(req as any, res as any)
}

// Keep the legacy admin endpoints behind the same switch as unified orders.
export function customOrderMutation(execute: Execute, status = 200) {
  return endpoint(
    'staff',
    (rt, command) => {
      requireCustomOrderAdminMutations()
      return execute(rt, command)
    },
    status,
  )
}

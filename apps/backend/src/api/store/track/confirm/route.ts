import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { customizationRuntime } from '../../../../adapters/medusa-customization-acl'
import { confirmInput, confirmProgressLinkItems } from '../../../../modules/customer-account/order-progress'
import { progressError } from '../../../../lib/order-progress-http'
import type { OrderProgressConfirmRequest } from '../../../../shared/contracts'

export const AUTHENTICATE = false
export async function POST(req:MedusaRequest,res:MedusaResponse) {
  const parsed=confirmInput.safeParse(req.body)
  if (!req.is('application/json') || Object.keys(req.query).length || !parsed.success)
    return res.status(400).json({code:'INVALID_REQUEST'})
  try {
    return res.json(await confirmProgressLinkItems(customizationRuntime(req.scope),parsed.data as OrderProgressConfirmRequest))
  } catch (error) {
    return progressError(res,error)
  }
}

import { revokeProgressLink } from '../../../../../modules/customer-account/order-progress'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { progressAccess, progressError } from '../../../../../lib/order-progress-http'
import { customizationRuntime } from '../../../../../adapters/medusa-customization-acl'

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!progressAccess(req,res)) return
  try {
    return res.json(await revokeProgressLink(customizationRuntime(req.scope),req.params.id))
  } catch (error) {
    return progressError(res,error)
  }
}

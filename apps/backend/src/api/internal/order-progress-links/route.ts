import { customizationRuntime } from '../../../adapters/medusa-customization-acl'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { progressAccess, progressError } from '../../../lib/order-progress-http'
import { issueProgressLink, internalProgressInput } from '../../../modules/customer-account/order-progress'
import { database } from '../../../modules/payment-shared/security'

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!progressAccess(req,res)) return
  const parsed = internalProgressInput.safeParse(req.body)
  if (!req.is('application/json') || Object.keys(req.query).length || !parsed.success)
    return res.status(400).json({code:'INVALID_REQUEST'})
  try {
    const link = await issueProgressLink(database(process.env.DATABASE_URL!),parsed.data,
      input=>customizationRuntime(req.scope).acl.resolveOrEnsureCustomer(input))
    return res.status(201).json(link)
  } catch (error) {
    return progressError(res,error)
  }
}

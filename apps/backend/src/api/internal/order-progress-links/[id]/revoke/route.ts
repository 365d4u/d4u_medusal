import { revokeProgressLink } from '../../../../../modules/customer-account/order-progress'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { progressAccess, progressError } from '../../../../../lib/order-progress-http'
import { database } from '../../../../../modules/payment-shared/security'

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!progressAccess(req,res)) return
  try {
    return res.json(await revokeProgressLink(database(process.env.DATABASE_URL!),req.params.id))
  } catch (error) {
    return progressError(res,error)
  }
}

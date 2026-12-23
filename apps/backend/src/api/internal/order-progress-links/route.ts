import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { progressAccess } from '../../../lib/order-progress-http'
import { issueProgress, progressInput } from '../../../modules/customer-account/order-progress'
import { database } from '../../../modules/payment-shared/security'

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!progressAccess(req,res)) return
  const parsed = progressInput.safeParse(req.body)
  if (!req.is('application/json') || Object.keys(req.query).length || !parsed.success)
    return res.status(400).json({code:'INVALID_REQUEST'})
  try {
    const result = await issueProgress(database(process.env.DATABASE_URL!), parsed.data)
    return res.status(result.status).json(result.body)
  } catch {
    return res.status(503).json({code:'PROGRESS_UNAVAILABLE'})
  }
}

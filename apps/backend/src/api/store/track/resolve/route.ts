import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { z } from '@medusajs/framework/zod'
import { resolveProgressLink } from '../../../../modules/customer-account/order-progress'
import { database } from '../../../../modules/payment-shared/security'

export const AUTHENTICATE = false
const request = z.object({ token:z.string().regex(/^pt_[A-Za-z0-9_-]{43}$/) }).strict()

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const parsed = request.safeParse(req.body)
  if (!req.is('application/json') || Object.keys(req.query).length || !parsed.success)
    return res.status(400).json({code:'INVALID_REQUEST'})
  try {
    const result = await resolveProgressLink(database(process.env.DATABASE_URL!), parsed.data.token)
    return res.status(result.status === 'not_found' ? 404 : 200).json(result)
  } catch {
    return res.status(503).json({code:'PROGRESS_UNAVAILABLE'})
  }
}

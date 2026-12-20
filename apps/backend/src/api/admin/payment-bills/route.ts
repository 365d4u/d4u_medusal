import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { billAccess, listPaymentBills } from '../../../lib/payment-bills-query'

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control','private, no-store')
  res.json(await listPaymentBills(await billAccess(req),req.query))
}

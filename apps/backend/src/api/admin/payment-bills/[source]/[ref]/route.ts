import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { billAccess } from '../../../../../lib/payment-bills-query'
import { paymentBillDetail } from '../../../../../lib/payment-bills-detail'

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control','private, no-store')
  res.json(await paymentBillDetail(await billAccess(req),req.params,req.query.audit_before))
}

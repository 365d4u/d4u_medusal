import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { billAccess } from '../../../../lib/payment-bills-query'
import { paymentBillDetail } from '../../../../lib/payment-bills-detail'

// The single segment form accepts the deposit's custom order ID or bill_key.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control','private, no-store')
  const ref = req.params.source.replace(/^self_serve_deposit:/,'')
  res.json(await paymentBillDetail(await billAccess(req),{ source:'self_serve_deposit',ref },req.query.audit_before))
}

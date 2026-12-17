import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { invoiceAction } from '../../../../../lib/invoice-actions'

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const result = await invoiceAction(req.scope,req.params.number,req.auth_context.actor_id,'resend',req.get('idempotency-key'))
  res.status(202).json(result)
}

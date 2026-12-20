import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { respondToInvoiceMutation } from '../../../../../lib/invoice-mutations'
import { invoiceAction } from '../../../../../lib/invoice-actions'

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  await respondToInvoiceMutation(res,invoiceAction(req.scope,req.params.number,req.auth_context.actor_id,'resend',req.get('idempotency-key')),202)
}

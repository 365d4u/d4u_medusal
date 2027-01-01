import type { AuthenticatedMedusaRequest,MedusaResponse } from "@medusajs/framework/http"
import { denyTransition, flowTransitionCapabilities } from '../../../lib/flow-transition-guards'
import { createInvoice } from "../../../lib/invoices"
import { listInvoiceReport } from '../../../lib/invoice-reporting'
export async function GET(req:AuthenticatedMedusaRequest,res:MedusaResponse){
  res.json(await listInvoiceReport(req.scope,req.query))
}
export async function POST(req:AuthenticatedMedusaRequest,res:MedusaResponse){
  const target = (req.body as {target_order_id?:unknown} | undefined)?.target_order_id
  if (typeof target === 'string' && target.trim() && !flowTransitionCapabilities().custom_order_admin_mutations_enabled)
    return denyTransition(req,res,'TRANSITION_MANAGED_BY_FLOW')
  const invoice=await createInvoice(req.scope,req.body,req.auth_context.actor_id,String(req.headers['idempotency-key']||''),{writeChannel:'admin'})
  res.status(201).json({invoice})
}
